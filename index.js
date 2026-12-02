/**
 * herdr for DeepSeek Harness.
 *
 * herdr ships two programs that speak over local IPC and never need a GUI:
 *
 * - `herdr-core` (`hc`): runs every terminal and agent. Terminals outlive the
 *   caller, can be read, typed into, waited on, and live on other machines.
 * - `herdr-app`: the window. Spaces, tabs, panes, layouts and mods.
 *
 * This plugin turns both into model-facing tools. It shells out to the two
 * CLIs (`hc`, `herdr-app`) with `execFile`, so it needs no SDK and stays
 * correct against whatever herdr-core the user is running.
 *
 * Every subprocess is started with `detached: true` and killed by process
 * group on timeout: the DSH sandbox reaps the direct child when the shell
 * exits, and a cooperative shutdown of `hc` would otherwise append
 * `[hc] still running as tN` to captured output.
 *
 * @module dsh-plugin-agent-teams
 */

import { execFile } from 'node:child_process'
import { existsSync, lstatSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name. */
export const name = 'plugin-agent-teams'
/** Tools and the system prompt are the only capabilities used. */
export const inject = ['tools', 'systemPrompt']

/** Default cap for one model-facing result. */
export const DEFAULT_MAX_RESULT_BYTES = 48 * 1024
/** Default seconds before a single `hc`/`herdr-app` call is abandoned. */
export const DEFAULT_TIMEOUT_SECONDS = 180
/** Hard ceiling for any single call; `hc wait` needs long budgets. */
export const MAX_TIMEOUT_SECONDS = 900

/** Configuration for the herdr tools.
 * @typedef {object} Config
 * @property {string} [hcPath] Explicit path to `hc`; otherwise PATH and the usual install folders.
 * @property {string} [appPath] Explicit path to `herdr-app`; otherwise PATH and the usual install folders.
 * @property {number} [maxResultBytes] Maximum UTF-8 bytes in one complete result.
 * @property {number} [timeoutSeconds] Seconds before one call is abandoned (1-900).
 * @property {boolean} [guidance] Add a short system-prompt section telling the model when to prefer herdr.
 */

/** Schemastery configuration for the herdr tools.
 * @type {import('@deepseek-ai/schemastery').default<Config>}
 */
export const Config = z.object({
  hcPath: z.string(),
  appPath: z.string(),
  maxResultBytes: z.number().step(1).min(1024).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_MAX_RESULT_BYTES),
  timeoutSeconds: z.number().step(1).min(1).max(MAX_TIMEOUT_SECONDS).default(DEFAULT_TIMEOUT_SECONDS),
  guidance: z.boolean().default(true),
})

/**
 * @typedef {object} CliResult
 * @property {number} code
 * @property {string} stdout
 * @property {string} stderr
 * @property {boolean} timedOut
 */

/**
 * @typedef {object} ResolvedBinaries
 * @property {string} [hc]
 * @property {string} [app]
 */

const HAMMERING_NOTE = 'A timed-out or interrupted call does not prove the program stopped; check with agentteams_list or agentteams_terminal_read before re-running it.'

const HOST_HINTS = [
  join(homedir(), '.local', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  join(homedir(), '.local', 'share', 'herdr-core', 'bin'),
]

/**
 * Locate a herdr program. A name that exists but does not resolve to a file is a
 * leftover link (for example after the app was moved or removed), which is reported
 * apart from a program that was never installed, so the fix is not misleading.
 * @returns {{ path: string } | { broken: string } | undefined}
 */
function findBinary(explicit, fallbackName) {
  if (explicit !== undefined && explicit.length > 0) return { path: explicit }
  const seen = []
  const dirs = [...(process.env.PATH ?? '').split(delimiter), ...HOST_HINTS]
  for (const dir of dirs) {
    if (dir.length === 0) continue
    const candidate = join(dir, fallbackName)
    if (existsSync(candidate)) return { path: candidate }
    if (lstatSync(candidate, { throwIfNoEntry: false }) !== undefined) seen.push(candidate)
  }
  return seen.length > 0 ? { broken: seen[0] } : undefined
}

function resolveBinaries(config) {
  return {
    hc: findBinary(config.hcPath, 'hc'),
    app: findBinary(config.appPath, 'herdr-app'),
  }
}

/** Build the error for a program that could not be located. */
function missingBinaryError(found, label, option, install) {
  if (found !== undefined && found.broken !== undefined) {
    return new Error(`${label} is missing: ${found.broken} exists but points to nothing (it was moved or removed). ${install}, or set the \`${option}\` plugin option.`)
  }
  return new Error(`${label} is not installed: it was not found on PATH or in ~/.local/bin. ${install}, or set the \`${option}\` plugin option.`)
}

/**
 * Run a CLI to completion. Output is captured and the process group is killed
 * on timeout, so a hung call never leaves a helper behind.
 */
function runCli(bin, args, timeoutSeconds, input) {
  return new Promise((resolve) => {
    // With stdin the child must stay in this process group so a timed-out
    // call can still be killed; otherwise it gets its own group, which
    // survives the sandbox reaping our direct child.
    const detached = input === undefined
    let settled = false
    let child
    let timer

    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(result)
    }

    const killTree = () => {
      const pid = child?.pid
      if (pid === undefined) return
      const signals = detached ? [-pid, pid] : [pid]
      for (const target of signals) {
        try {
          process.kill(target, 'SIGKILL')
          if (detached) return
        } catch {
          // try the next target
        }
      }
    }

    try {
      child = execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, detached }, (error, stdout, stderr) => {
        const err = error
        let code = 0
        if (err !== null) {
          code = typeof err.code === 'number' ? err.code : 1
        }
        finish({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut: false })
      })
      if (input === undefined) child.stdin?.end()
      else child.stdin?.end(input)
    } catch (error) {
      finish({ code: 1, stdout: '', stderr: `could not start ${bin}: ${error instanceof Error ? error.message : String(error)}`, timedOut: false })
      return
    }

    timer = setTimeout(() => {
      killTree()
      // Let 'close' report whatever was captured, then force the result.
      setTimeout(() => finish({ code: 124, stdout: '', stderr: `timed out after ${timeoutSeconds}s`, timedOut: true }), 250)
    }, timeoutSeconds * 1000)
  })
}

function truncate(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  const buffer = Buffer.from(text, 'utf8').subarray(0, maxBytes)
  // Do not split a multi-byte character.
  let end = buffer.length
  while (end > 0 && (buffer[end - 1] & 0xc0) === 0x80) end -= 1
  if (end > 0 && (buffer[end - 1] & 0x80) !== 0) end -= 1
  return `${buffer.subarray(0, end).toString('utf8')}\n…[truncated to ${maxBytes} bytes]`
}

/** Read `hc`'s JSON from either stream (errors arrive on stderr), or report its text unchanged. */
function parseJson(result) {
  for (const stream of [result.stdout, result.stderr]) {
    const text = stream.trim()
    if (text.length === 0) continue
    try {
      return JSON.parse(text)
    } catch {
      // not JSON; try the other stream
    }
  }
  return undefined
}

function errorFrom(result) {
  if (result.timedOut) return result.stderr
  const parsed = parseJson(result)
  if (parsed !== undefined && typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
    const error = parsed.error
    if (error !== null && typeof error === 'object' && 'message' in error) {
      const message = String(error.message)
      const hint = 'hint' in error ? ` (${String(error.hint)})` : ''
      return `${message}${hint}`
    }
    return String(error)
  }
  if (result.code !== 0) {
    const stderr = result.stderr.trim()
    return stderr.length > 0 ? stderr : `hc exited with code ${result.code}`
  }
  return undefined
}

function summariseTerminals(payload, maxBytes) {
  const terminals = payload?.terminals
  if (!Array.isArray(terminals)) return truncate(JSON.stringify(payload, null, 2), maxBytes)
  if (terminals.length === 0) return 'No live herdr terminals.'
  const rows = terminals.map((terminal) => {
    const bits = [terminal.address]
    if (terminal.name !== undefined && terminal.name !== null && terminal.name.length > 0) bits.push(`(${terminal.name})`)
    bits.push(`· ${terminal.agent ?? 'program'}`)
    if (terminal.status !== undefined && terminal.status !== null) bits.push(`· ${terminal.status}`)
    if (terminal.state !== undefined && terminal.state !== 'live') bits.push(`· ${terminal.state}`)
    if (terminal.parent !== undefined && terminal.parent !== null) bits.push(`· child of ${terminal.parent}`)
    if (terminal.cwd !== undefined && terminal.cwd !== null) bits.push(`\n    ${terminal.cwd}`)
    return bits.join(' ')
  })
  return truncate(rows.join('\n'), maxBytes)
}

const STATUS = ['idle', 'working', 'done', 'blocked', 'error']

/** herdr labels are key=value pairs; reject a bare word before it reaches hc. */
function forbidBareLabels(labels, tool) {
  for (const label of labels ?? []) {
    if (!label.includes('=')) {
      throw new Error(`${tool}: label "${label}" must be key=value, for example "team=ci".`)
    }
  }
}

// Output shapes mirror herdr-core's own `hc schema` (WaitResult, RunResult). Every
// field is optional because a program can end before a report arrives.
// herdr reports absent values as null (a still-running terminal has no exit
// code). The schema DSL has no `nullable`, so null is an explicit alternative.
const NULLABLE_STRING = { oneOf: [{ type: 'string' }, { type: 'null' }] }
const NULLABLE_INTEGER = { oneOf: [{ type: 'integer' }, { type: 'null' }] }
const WAIT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    terminal: { type: 'string' },
    reason: { type: 'string' },
    status: NULLABLE_STRING,
    exit_code: NULLABLE_INTEGER,
    signal: NULLABLE_INTEGER,
    ended: { type: 'boolean' },
    turn: { type: 'integer' },
  },
}
const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    text: { type: 'string' },
  },
}
const RUN_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    address: { type: 'string' },
    name: { type: 'string' },
    agent: { type: 'string' },
    cwd: { type: 'string' },
    state: { type: 'string' },
    output: NULLABLE_STRING,
    exit_code: NULLABLE_INTEGER,
    wait: WAIT_SCHEMA,
  },
}
const EXEC_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    code: NULLABLE_INTEGER,
    stdout: { type: 'string' },
    stderr: { type: 'string' },
    timed_out: { type: 'boolean' },
    truncated: { type: 'boolean' },
  },
}

/**
 * Serve the sidebar panel's data. The browser cannot run `hc`, so the host
 * answers for it: one read-only route returning the same terminal list the
 * tools see.
 * @param {any} webServer host webServer service
 * @param {() => Promise<any>} load reads the current terminals
 */
function mountPanelRoute(webServer, load) {
  return webServer.register({
    kind: 'exact',
    path: '/dsh-plugin-agent-teams/terminals',
    handler: async (request, response) => {
      const send = (status, body) => {
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify(body))
      }
      if (request.method !== 'GET') {
        response.writeHead(405, { allow: 'GET' })
        response.end()
        return
      }
      try {
        send(200, await load())
      } catch (error) {
        send(200, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  })
}

/** Render any value as one text block, keeping the canonical value structured. */
const textOf = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

/**
 * Register every herdr tool plus a short usage section.
 * @param {any} ctx Cordis context with tools and systemPrompt.
 * @param {Config} [config]
 */
export function apply(ctx, config = {}) {
  const maxResultBytes = config.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES
  const timeoutSeconds = config.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS
  const binaries = resolveBinaries(config)

  const requireHc = () => {
    if (binaries.hc?.path === undefined) {
      throw missingBinaryError(binaries.hc, 'herdr-core (`hc`)', 'hcPath', 'Install Herdr')
    }
    return binaries.hc.path
  }
  const requireApp = () => {
    if (binaries.app?.path === undefined) {
      throw missingBinaryError(binaries.app, 'Herdr.app (`herdr-app`)', 'appPath', 'Reinstall Herdr.app')
    }
    return binaries.app.path
  }

  /** Run `hc` and return its raw result; throws on a reported error. */
  const hcRaw = async (args, budget = timeoutSeconds) => {
    const result = await runCli(requireHc(), args, budget)
    const error = errorFrom(result)
    if (error !== undefined) throw new Error(error)
    return result
  }
  /** Run `hc` and return parsed JSON. */
  const hcJson = async (args, budget = timeoutSeconds) => {
    const result = await hcRaw([...args, '--json'], budget)
    const parsed = parseJson(result)
    return parsed === undefined ? { text: result.stdout } : parsed
  }
  const appRaw = async (args) => {
    const result = await runCli(requireApp(), args, timeoutSeconds)
    if (result.timedOut) throw new Error(result.stderr)
    if (/no Herdr window|Connection refused/i.test(result.stderr)) {
      throw new Error('Herdr.app is not running, so there is no window to change. Terminals do not need it: use the hc tools. Open Herdr.app first to drive spaces, tabs and panes.')
    }
    if (result.code !== 0) {
      const parsed = parseJson(result)
      const message = parsed !== undefined && typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? String(parsed.error)
        : result.stderr.trim()
      throw new Error(message.length > 0 ? message : `herdr-app exited with code ${result.code}`)
    }
    return result
  }

  // The sidebar panel reads through this route; a host without a web server
  // (Desktop loads modules over its own protocol) simply has no panel data.
  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx.get?.('webServer') ?? webCtx.webServer
    if (server === undefined || typeof server.register !== 'function') return
    webCtx.effect(() => mountPanelRoute(server, () => hcJson(['ls'])))
  })

  if (config.guidance !== false) {
    ctx.systemPrompt.section({
      name: 'tool:agent-teams',
      order: ctx.systemPrompt.getSectionOrder('TOOL_PTY'),
      text: 'herdr runs programs in persistent terminals that outlive this session and can be attached by the user in Herdr.app. '
        + 'Prefer the bash tool for bounded one-shot commands. Use herdr when work must survive, stay watchable or steerable, or run long (builds, test suites, dev servers): start it with agentteams_terminal_run (background), then agentteams_wait rather than polling. '
        + 'Never run hc server stop/restart: it affects every terminal on the machine. Only clean up terminals you started.',
    })
  }

  // ---------------------------------------------------------------- hc: list

  ctx.tools.register(defineTool({
    name: 'agentteams_list',
    description: 'List live herdr terminals (persistent programs and agents) with their address, program, status, working folder and parent. Use it to find an address for the other herdr tools, or to check whether a program is still running.',
    parameters: {
      all: { type: 'boolean', description: 'Include finished terminals as well as live ones.' },
      label: {
        type: 'array',
        items: { type: 'string' },
        description: 'Only terminals carrying every one of these labels, each as key=value.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      forbidBareLabels(args.label, 'agentteams_list')
      const argv = ['ls']
      if (args.all === true) argv.push('--all')
      for (const label of args.label ?? []) argv.push('--label', label)
      return summariseTerminals(await hcJson(argv), maxResultBytes)
    },
  }))

  // --------------------------------------------------------------- hc: run

  ctx.tools.register(defineTool({
    name: 'agentteams_terminal_run',
    description: 'Start a program in a new persistent herdr terminal. With background it returns the address immediately so the work survives this session and the user can watch or take it over; otherwise it streams to completion and returns the exit code. Pass a program with arguments, or one command string to run through the machine\'s shell.',
    parameters: {
      command: { type: 'string', required: true, description: 'Command line to run, executed through the machine\'s shell.' },
      name: { type: 'string', description: 'Unique name among live terminals, 1-32 of a-z 0-9 - _; also usable as the address.' },
      cwd: { type: 'string', description: 'Working directory. Defaults to this machine\'s home through the API; set it to the project folder for project work.' },
      background: { type: 'boolean', description: 'Start it and return at once instead of waiting (use this for servers, builds, test suites and agents).' },
      timeout: { type: 'integer', description: 'With background: seconds to wait for the start to be confirmed (default 180).' },
      remove_on_exit: { type: 'boolean', description: 'Remove the terminal once it exits and the exit code is collected.' },
      keep: { type: 'boolean', description: 'Replace the program with a shell in place if it is lost (crash, reboot), instead of leaving the terminal closed.' },
      on: { type: 'string', description: 'Run on another machine added to herdr-core (see agentteams_machine); the address then reads machine/tN.' },
      label: { type: 'array', items: { type: 'string' }, description: 'Labels for later lookup with agentteams_list, each as key=value.' },
    },
    output: {
      schema: RUN_SCHEMA,
      render: (_args, value) => textOf(value),
    },
    async execute(args) {
      forbidBareLabels(args.label, 'agentteams_terminal_run')
      const argv = ['run']
      if (args.background === true) argv.push('--bg')
      if (args.name !== undefined) argv.push('--name', args.name)
      if (args.cwd !== undefined) argv.push('--cwd', args.cwd)
      if (args.on !== undefined) argv.push('--on', args.on)
      if (args.keep === true) argv.push('--keep')
      if (args.remove_on_exit === true) argv.push('--rm', '--no-notify')
      for (const label of args.label ?? []) argv.push('--label', label)
      if (args.background !== true) argv.push('--json')
      argv.push('--', args.command)

      const budget = args.timeout !== undefined ? Math.min(args.timeout, MAX_TIMEOUT_SECONDS) * (args.background === true ? 1 : 2) : timeoutSeconds
      const result = await runCli(requireHc(), argv, budget)
      const error = errorFrom(result)
      if (error !== undefined) throw new Error(error)

      const parsed = parseJson(result)
      const detail = parsed !== undefined && typeof parsed === 'object' && parsed !== null ? parsed : {}
      if (args.background === true) return detail
      const wait = detail.wait
      // A finished program reports its exit code inside `wait`; otherwise trust the CLI's own.
      const exitCode = wait?.exit_code ?? detail.exit_code ?? result.code
      return { ...detail, exit_code: exitCode }
    },
  }))

  // -------------------------------------------------------------- hc: read

  ctx.tools.register(defineTool({
    name: 'agentteams_terminal_read',
    description: 'Print a terminal\'s screen and recent scrollback. Use it to see what a background program or agent produced after agentteams_wait returned.',
    parameters: {
      terminal: { type: 'string', required: true, description: 'Terminal address (t7), name, or machine/t7.' },
      lines: { type: 'integer', description: 'Lines of history above the visible screen (default 0: only the screen).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const argv = ['read', args.terminal]
      if (args.lines !== undefined) argv.push('--lines', String(Math.max(0, Math.trunc(args.lines))))
      const result = await hcRaw(argv)
      return truncate(result.stdout.trim().length > 0 ? result.stdout : '(empty screen)', maxResultBytes)
    },
  }))

  // ---------------------------------------------------------- hc: get + wait

  ctx.tools.register(defineTool({
    name: 'agentteams_terminal_status',
    description: 'Show one terminal\'s state: program, working folder, reported status, exit code and foreground process.',
    parameters: {
      terminal: { type: 'string', required: true, description: 'Terminal address (t7), name, or machine/t7.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const payload = await hcJson(['get', args.terminal])
      if (payload === undefined || typeof payload !== 'object') return '(no detail)'
      const status = payload.status
      const foreground = payload.foreground
      const lines = [
        `address: ${String(payload.address)}`,
        `state: ${String(payload.state)}${payload.exit_code !== null && payload.exit_code !== undefined ? ` (exit ${String(payload.exit_code)})` : ''}`,
        status !== null && status !== undefined && typeof status === 'object'
          ? `status: ${String(status.state ?? 'unknown')}${status.app !== undefined && status.app !== null ? ` (${String(status.app)})` : ''}`
          : 'status: not an agent (plain program)',
        `cwd: ${String(payload.cwd ?? '')}`,
        foreground !== null && foreground !== undefined && foreground.name !== undefined ? `foreground: ${foreground.name} (pid ${String(foreground.pid)})` : '',
        payload.title !== undefined && payload.title !== null && String(payload.title).length > 0 ? `title: ${String(payload.title)}` : '',
      ]
      return truncate(lines.filter((line) => line.length > 0).join('\n'), maxResultBytes)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'agentteams_wait',
    description: 'Wait for a terminal to stop working, or to print given text, without polling. Returns on the next change, not necessarily on completion, so read the screen when it returns. '
      + 'A timeout is a check-in, not a failure: wait again if the work is unfinished.',
    parameters: {
      terminal: { type: 'string', required: true, description: 'Terminal address (t7), name, or machine/t7.' },
      output: { type: 'string', description: 'For plain programs: return once output printed after the wait started contains this text (for example a server\'s ready line).' },
      timeout: { type: 'integer', description: `Seconds before it checks in (default ${DEFAULT_TIMEOUT_SECONDS}, at most ${MAX_TIMEOUT_SECONDS}). A first check-in is not a failure; wait again when the work is unfinished.` },
    },
    output: {
      schema: WAIT_SCHEMA,
      render: (_args, value) => textOf(value),
    },
    async execute(args) {
      const budget = Math.min(args.timeout ?? timeoutSeconds, MAX_TIMEOUT_SECONDS)
      const argv = ['wait', args.terminal, '--timeout', String(budget), '--json']
      if (args.output !== undefined) argv.push('--output', args.output)
      const result = await runCli(requireHc(), argv, budget + 30)
      const parsed = parseJson(result)
      if (parsed !== undefined && typeof parsed === 'object' && parsed !== null) return parsed
      if (result.timedOut) return { terminal: args.terminal, reason: 'timeout', status: `no answer within ${budget + 30}s` }
      return { terminal: args.terminal, reason: result.code === 0 ? 'exit' : 'error', exit_code: result.code }
    },
  }))

  // ----------------------------------------------------- hc: send + keys

  ctx.tools.register(defineTool({
    name: 'agentteams_send',
    description: 'Type text into a terminal and press Enter, for steering a running agent or a program waiting for input. Refuses while the program is blocked on a person unless forced.',
    parameters: {
      terminal: { type: 'string', required: true, description: 'Terminal address (t7), name, or machine/t7.' },
      text: { type: 'string', required: true, description: 'Text to type, then submit with Enter.' },
      if_status: { type: 'string', enum: [...STATUS], description: 'Only type when the reported status is exactly this (usually "idle").' },
      force: { type: 'boolean', description: 'Type even if the program is blocked. Only after the user made the decision the block is asking for.' },
      wait: { type: 'boolean', description: 'Then wait for the turn this send started to end.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const argv = ['send', args.terminal, args.text, '--json']
      if (args.if_status !== undefined) argv.push('--if', args.if_status)
      if (args.force === true) argv.push('--force')
      if (args.wait === true) argv.push('--wait', '--timeout', String(Math.min(timeoutSeconds, MAX_TIMEOUT_SECONDS)))
      const result = await runCli(requireHc(), argv, args.wait === true ? Math.min(timeoutSeconds, MAX_TIMEOUT_SECONDS) + 30 : timeoutSeconds)
      if (result.code === 9 && args.force !== true) {
        throw new Error(`${args.terminal} is blocked on a person. Read its screen, ask the user, then retry with force once they decide.`)
      }
      if (result.code === 10 && args.if_status !== undefined) {
        throw new Error(`Nothing was typed: ${errorFrom(result) ?? `status is not ${args.if_status}`}`)
      }
      const error = errorFrom(result)
      if (error !== undefined) throw new Error(error)
      const parsed = parseJson(result)
      return parsed !== undefined ? truncate(JSON.stringify(parsed), maxResultBytes) : 'sent'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'agentteams_keys',
    description: 'Press named keys in a terminal, for answering a prompt without typing text: enter, esc, tab, up, down, left, right, ctrl+c, f5, a single character.',
    parameters: {
      terminal: { type: 'string', required: true, description: 'Terminal address (t7), name, or machine/t7.' },
      keys: { type: 'array', items: { type: 'string' }, required: true, description: 'Key names in order, for example ["down","enter"] or ["ctrl+c"].' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      if (args.keys.length === 0) throw new Error('keys must not be empty')
      await hcRaw(['keys', args.terminal, ...args.keys])
      return `pressed ${args.keys.join(' ')} in ${args.terminal}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'agentteams_interrupt',
    description: 'Interrupt a terminal\'s current turn (the stop key) without ending its program, and report whether anything stopped.',
    parameters: {
      terminal: { type: 'string', required: true, description: 'Terminal address (t7), name, or machine/t7.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const argv = ['interrupt', args.terminal, '--json']
      const result = await runCli(requireHc(), argv, 40)
      const parsed = parseJson(result)
      const error = errorFrom(result)
      if (error !== undefined) return `no effect: ${error}`
      return parsed !== undefined ? truncate(JSON.stringify(parsed), maxResultBytes) : 'interrupted'
    },
  }))

  // ---------------------------------------------------------------- hc: put

  ctx.tools.register(defineTool({
    name: 'agentteams_put',
    description: 'Send a local file to a terminal so it sits beside that program on its machine, and return where it landed. Use it to hand a build artifact, a config or an image to a running agent or downloader, then mention the returned path with agentteams_send.',
    parameters: {
      terminal: { type: 'string', required: true, description: 'Terminal address (t7), name, or machine/t7.' },
      file: { type: 'string', required: true, description: 'Path to a readable local file on this machine.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          path: { type: 'string' },
          bytes: { type: 'integer' },
          terminal: { type: 'string' },
        },
      },
      render: (_args, value) => textOf(value),
    },
    async execute(args) {
      if (!existsSync(args.file)) throw new Error(`agentteams_put: ${args.file} is not a readable file on this machine.`)
      const payload = await hcJson(['put', args.terminal, args.file])
      const path = payload?.path
      if (path === undefined) throw new Error('agentteams_put: herdr-core did not report where the file landed.')
      return { path: String(path), bytes: payload?.bytes, terminal: args.terminal }
    },
  }))

  // ------------------------------------------------------------- hc: kill

  ctx.tools.register(defineTool({
    name: 'agentteams_terminal_kill',
    description: 'End a terminal\'s program, then optionally remove the terminal. Ends only terminals you started unless the user asks for another.',
    parameters: {
      terminal: { type: 'string', required: true, description: 'Terminal address (t7), name, or machine/t7.' },
      remove: { type: 'boolean', description: 'Also remove the finished terminal.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      await hcRaw(['kill', args.terminal])
      if (args.remove !== true) return `ended ${args.terminal}`
      const removed = await runCli(requireHc(), ['rm', args.terminal], timeoutSeconds)
      const error = errorFrom(removed)
      return error === undefined ? `ended and removed ${args.terminal}` : `ended ${args.terminal}, but removing it failed: ${error}`
    },
  }))

  // ------------------------------------------------------ hc: templates + machines

  ctx.tools.register(defineTool({
    name: 'agentteams_templates',
    description: 'List ready-made herdr agent templates (name, description, command) that agentteams_terminal_run can launch by name with a task.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      const payload = await hcJson(['templates'])
      const templates = payload?.templates
      if (!Array.isArray(templates) || templates.length === 0) return 'No herdr templates are defined (~/.config/herdr-core/templates).'
      const rows = templates.map((entry) => {
        const record = entry
        return `- ${String(record.name ?? '?')}: ${String(record.description ?? '')}\n    command: ${JSON.stringify(record.command ?? '')}`
      })
      return truncate(rows.join('\n'), maxResultBytes)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'agentteams_machine',
    description: 'List the other machines herdr-core can reach over SSH, their state, and whether their programs survive logout. Use an address prefix like "vps/" with agentteams_terminal_run (on), agentteams_exec (on) or a terminal address.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      const payload = await hcJson(['machine', 'ls'])
      const machines = payload?.machines
      if (!Array.isArray(machines) || machines.length === 0) return 'No other machines are added to herdr-core. Add one with `hc machine add <ssh-host>` in a terminal.'
      const rows = machines.map((entry) => {
        const record = entry
        const notes = []
        if (record.state !== undefined) notes.push(String(record.state))
        if (record.keeps_running_after_logout === false) notes.push('programs stop at logout')
        if (record.needs_login === true) notes.push('needs login: hc machine login <name>')
        return `- ${String(record.name ?? '?')}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`
      })
      return truncate(rows.join('\n'), maxResultBytes)
    },
  }))

  // --------------------------------------------------------- hc: exec + file

  ctx.tools.register(defineTool({
    name: 'agentteams_exec',
    description: 'Run one short command through herdr-core without a terminal, here or on another machine, and return exactly what it wrote plus the exit code. Use it for remote shells and remote file edits; the built-in bash tool only reaches this machine.',
    parameters: {
      command: { type: 'string', required: true, description: 'Program and arguments, run as given (no shell interpretation).' },
      cwd: { type: 'string', description: 'Working directory. On another machine, paths start at that machine\'s home unless set here.' },
      on: { type: 'string', description: 'Run on another machine added to herdr-core.' },
      timeout: { type: 'integer', description: 'Seconds before it and everything it started are ended (default 60, at most 600). Long work belongs in agentteams_terminal_run.' },
    },
    output: {
      schema: EXEC_SCHEMA,
      render: (_args, value) => textOf(value),
    },
    async execute(args) {
      const budget = Math.min(args.timeout ?? 60, 600)
      const argv = ['exec']
      if (args.on !== undefined) argv.push('--on', args.on)
      if (args.cwd !== undefined) argv.push('--cwd', args.cwd)
      argv.push('--timeout', String(budget), '--json', '--', args.command)
      const result = await runCli(requireHc(), argv, budget + 20)
      const detail = parseJson(result)
      const decode = (value) => {
        if (typeof value !== 'string') return value === undefined || value === null ? '' : String(value)
        return Buffer.from(value, 'base64').toString('utf8')
      }
      if (result.timedOut) return { code: 124, stdout: '', stderr: `no answer within ${budget + 20}s (${HAMMERING_NOTE})`, timed_out: true }
      const stdout = detail?.stdout !== undefined ? decode(detail.stdout) : result.stdout
      const stderr = detail?.stderr !== undefined ? decode(detail.stderr) : result.stderr
      const code = detail?.code !== undefined && detail.code !== null ? detail.code : result.code
      return {
        code,
        stdout: truncate(stdout.trimEnd(), maxResultBytes),
        stderr: truncate(stderr.trimEnd(), maxResultBytes),
        timed_out: detail?.timed_out === true,
        truncated: detail?.truncated === true,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'agentteams_file',
    description: 'Read or edit a text file on another machine through herdr-core, for hosts the built-in file tools cannot reach. Read prints the file or a line range; edit replaces exact text that occurs once, all changes or none.',
    parameters: {
      action: { type: 'string', required: true, enum: ['read', 'edit', 'write'], description: 'read prints the file; edit replaces exact text; write replaces the whole file.' },
      path: { type: 'string', required: true, description: 'File path. On another machine, start at that machine\'s home.' },
      on: { type: 'string', description: 'The machine added to herdr-core. Omit for this machine.' },
      offset: { type: 'integer', description: 'First line to print for read (1-based).' },
      limit: { type: 'integer', description: 'Maximum lines to print for read.' },
      old: { type: 'string', description: 'For edit: exact existing text, which must occur exactly once.' },
      new: { type: 'string', description: 'For edit: replacement text. For write: the complete new contents.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const base = ['file', args.action]
      if (args.on !== undefined) base.push('--on', args.on)
      if (args.action === 'read') {
        base.push(args.path)
        if (args.offset !== undefined) base.push('--offset', String(Math.trunc(args.offset)))
        if (args.limit !== undefined) base.push('--limit', String(Math.trunc(args.limit)))
        const result = await hcRaw(base)
        return truncate(result.stdout, maxResultBytes)
      }
      if (args.action === 'edit') {
        if (args.old === undefined || args.new === undefined) throw new Error('edit needs both old and new')
        base.push(args.path, '--old', args.old, '--new', args.new)
        const result = await runCli(requireHc(), base, timeoutSeconds)
        const error = errorFrom(result)
        if (error !== undefined) {
          throw new Error(error.includes('edit_failed') || /not found|occur/i.test(error)
            ? `${error} — include more surrounding context so the old text is unique.`
            : error)
        }
        return `edited ${args.path}`
      }
      // write: the contents travel on stdin.
      const result = await runCli(requireHc(), [...base, args.path], timeoutSeconds, args.new ?? '')
      const error = errorFrom(result)
      if (error !== undefined) throw new Error(error)
      return `wrote ${args.path}`
    },
  }))

  // ------------------------------------------------- herdr-app: window control

  ctx.tools.register(defineTool({
    name: 'agentteams_window',
    description: 'Drive the Herdr window: list spaces, tabs and panes, or run a window command that changes them (open a tab in a space, close a pane, switch a layout, open a mod). Commands apply to what the user sees in Herdr.app.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'status', 'command'], description: 'list shows spaces and their tabs; status shows the shown layout, focus and any layout/mod errors; command runs one window command.' },
      command: { type: 'string', description: 'For command: a herdr-app command name, for example space.new, tab.new, pane.split:right, pane.close, tab.select, layout.switch, mod.open, app.theme.' },
      args: { type: 'object', additionalProperties: true, description: 'For command: the command\'s named arguments, for example {"name":"fix login","argv":["claude"],"task":"look at the login bug"}.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      if (args.action === 'list') {
        const result = await appRaw(['ls'])
        return truncate(result.stdout.trim(), maxResultBytes)
      }
      if (args.action === 'status') {
        const result = await appRaw(['status'])
        return truncate(result.stdout.trim(), maxResultBytes)
      }
      if (args.command === undefined || args.command.length === 0) throw new Error('command is required for action=command')
      const argv = ['do', args.command]
      for (const [key, value] of Object.entries(args.args ?? {})) {
        if (value === undefined || value === null) continue
        argv.push(`--${key}`, typeof value === 'string' ? value : JSON.stringify(value))
      }
      const result = await appRaw(argv)
      return truncate(result.stdout.trim().length > 0 ? result.stdout.trim() : `${args.command} done`, maxResultBytes)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'agentteams_window_commands',
    description: 'List every Herdr window command with its argument names and what it does, so agentteams_window can be called with the right command and arguments.',
    parameters: {
      query: { type: 'string', description: 'Only commands whose name or description contains this text, case-insensitive.' },
    },
    output: {
      schema: SUMMARY_SCHEMA,
      render: (_args, value) => textOf(value),
    },
    async execute(args) {
      const result = await appRaw(['commands'])
      const parsed = parseJson(result)
      const all = Array.isArray(parsed) ? parsed : parsed?.commands
      if (!Array.isArray(all)) return { text: truncate(result.stdout.trim(), maxResultBytes) }
      const needle = (args.query ?? '').trim().toLowerCase()
      const kept = needle.length === 0
        ? all
        : all.filter((c) => String(c.name).toLowerCase().includes(needle) || String(c.about ?? '').toLowerCase().includes(needle))
      if (kept.length === 0) return { text: `No Herdr command matches "${args.query}".` }
      const rows = kept.map((c) => {
        const required = (c.args ?? []).filter((a) => a.required).map((a) => a.name)
        const optional = (c.args ?? []).filter((a) => !a.required).map((a) => a.name)
        const sig = [...required.map((n) => `<${n}>`), ...optional.map((n) => `[${n}]`)].join(' ')
        return `- ${c.name}${sig.length > 0 ? ` ${sig}` : ''}\n    ${String(c.about ?? '')}`
      })
      const header = `${kept.length} of ${all.length} commands. Pass the command name and an args object to agentteams_window.`
      return { text: truncate(`${header}\n\n${rows.join('\n')}`, maxResultBytes) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'agentteams_shot',
    description: 'Save the current Herdr window frame as a PNG and return its path. Read that path with the image-reading tool to actually see the window: check spacing, colours, overlays, a layout or a mod before reporting it works. Requires Herdr.app to be running.',
    parameters: {
      file: { type: 'string', description: 'Where to save the PNG. Defaults to a file in the system temp folder.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          path: { type: 'string' },
          bytes: { type: 'integer' },
        },
      },
      render: (_args, value) => textOf(value),
    },
    async execute(args) {
      const target = args.file ?? join(tmpdir(), `herdr-shot-${Date.now()}.png`)
      const result = await appRaw(['shot', target])
      // herdr-app prints the absolute path it wrote.
      const written = result.stdout.trim().split('\n').pop()?.trim() || target
      if (!existsSync(written)) throw new Error(`agentteams_shot: no image was written (Herdr reports: ${result.stdout.trim() || 'nothing'}). Herdr.app must be running with a visible frame.`)
      const bytes = statSync(written).size
      return { path: written, bytes }
    },
  }))
}
