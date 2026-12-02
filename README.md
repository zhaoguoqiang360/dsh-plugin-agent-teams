# dsh-plugin-agent-teams

English | [中文](README.zh.md)

Long-lived terminals and agents for DeepSeek Harness. Work started with this plugin
keeps running after the session ends, can be watched and steered, and can be picked
up by you in the [Herdr](https://herdr.app) window.

> **What this is, precisely.** The package is named for the shape of the work it
> enables — persistent terminal/agent sessions you keep returning to. The
> implementation is [herdr](https://herdr.app): the tools drive `herdr-core` (`hc`)
> and `herdr-app`. It does not add DSH's own sub-agent coordination; that is built in.
>
> **Not the same as other "agent teams" packages.** DSH ships its own Agent Teams
> feature (subagent orchestration) and several unrelated community packages use
> similar names. This one is a **terminal/agent session manager**: it starts
> long-lived programs, reads and steers them, waits on them, and arranges them in the
> Herdr window. If you are looking for subagent orchestration, you do not need this.

## Requirements

- **Herdr** installed, providing `hc` and `herdr-app` in `~/.local/bin`.
  The terminal tools need only `hc`; the window tools need Herdr.app open.
- No API keys or network access.

## Install

```sh
dsh plugin --profile <profile> add dsh-plugin-agent-teams
```

Or add this directory in **Plugins → Add plugin**.

## Tools

| Tool | What it does |
|---|---|
| `agentteams_list` | Live terminals with address, program, status, folder and parent |
| `agentteams_terminal_run` | Start a program; `background` returns its address at once |
| `agentteams_terminal_read` | Print a terminal's screen and scrollback |
| `agentteams_terminal_status` | One terminal's state, agent status, exit code, foreground process |
| `agentteams_wait` | Wait for a terminal to stop working or print given text — no polling |
| `agentteams_send` | Type text and press Enter to steer a running agent |
| `agentteams_keys` | Press named keys: `enter`, `esc`, `up`, `ctrl+c`, `f5` |
| `agentteams_interrupt` | Stop the current turn without ending the program |
| `agentteams_put` | Send a local file to sit beside a terminal on its machine |
| `agentteams_terminal_kill` | End a program, optionally removing the terminal |
| `agentteams_templates` | Ready-made agent templates launchable by name |
| `agentteams_machine` | Other machines reachable over SSH |
| `agentteams_exec` | Run one short command, here or on another machine |
| `agentteams_file` | Read, write or edit a file on another machine |
| `agentteams_window` | List spaces and tabs, or run a Herdr window command |
| `agentteams_window_commands` | Every window command with its arguments |
| `agentteams_shot` | Save the window frame as a PNG and return its path |

## When to use it

The built-in shell tool is still right for quick, bounded commands. These tools are
for work that must **outlive the session, stay watchable, or run long**: builds, test
suites, dev servers, and agents you may want to take over. Start it in the background,
then wait on it rather than polling.

## Behaviour worth knowing

- **A timed-out call does not prove the program stopped.** Check with
  `agentteams_list` before re-running.
- **Blocked programs are not forced.** If a terminal is blocked on a person,
  `agentteams_send` refuses until you decide and retry with `force`.
- **Only its own terminals are cleaned up.** The plugin lists every terminal on the
  machine, including your other work, and does not touch it.
- **`hc server stop` / `restart` are not exposed** — they affect every terminal.
- **Screenshots are seen, not described.** `agentteams_shot` returns a path; reading
  it with the image tool is what lets the agent inspect a layout.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `hcPath` | auto | Path to `hc` |
| `appPath` | auto | Path to `herdr-app` |
| `maxResultBytes` | 49152 | Cap on one result |
| `timeoutSeconds` | 180 | Ceiling for one call (1–900) |
| `guidance` | `true` | Add the short usage note to the system prompt |

## License

MIT
