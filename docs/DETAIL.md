# Agent Teams

Gives the agent herdr's two programs as tools. The name covers the shape of the
work (long-lived terminals and agents you keep returning to); the implementation is
herdr, and `herdr-core` (`hc`) plus `herdr-app` are what it drives:

- **`hc`** (herdr-core) runs the terminals and agents. A terminal started here keeps
  running after the session ends, and the person can attach to it in Herdr.app.
- **`herdr-app`** is the Herdr window: spaces, tabs, panes, layouts.

Both are driven as local commands, so nothing is uploaded and no account is needed.

## Requirements

- **Herdr** installed, which provides `herdr-core` (`hc`) and `herdr-app` in
  `~/.local/bin`. The model-facing terminal tools need only `hc`; the window tools
  need Herdr.app to be open.
- No network access, credentials, or API keys.

If a command is missing, the plugin says so instead of failing silently. Set
`hcPath` or `appPath` in the plugin configuration when the binaries live elsewhere.

## Tools

| Tool | What it does |
|---|---|
| `agentteams_list` | Live terminals with address, program, status, folder and parent |
| `agentteams_terminal_run` | Start a program; `background` returns its address at once |
| `agentteams_terminal_read` | Print a terminal's screen and scrollback |
| `agentteams_terminal_status` | One terminal's state, agent status, exit code and foreground process |
| `agentteams_wait` | Wait for a terminal to stop working or print given text — no polling |
| `agentteams_send` | Type text and press Enter, to steer a running agent or program |
| `agentteams_keys` | Press named keys: `enter`, `esc`, `up`, `ctrl+c`, `f5` |
| `agentteams_interrupt` | Stop the current turn without ending the program |
| `agentteams_terminal_kill` | End a program, optionally removing the terminal |
| `agentteams_templates` | Ready-made agent templates that can be launched by name |
| `agentteams_machine` | Other machines reachable over SSH |
| `agentteams_put` | Send a local file to sit beside a terminal on its machine |
| `agentteams_exec` | Run one short command, here or on another machine, without a terminal |
| `agentteams_file` | Read, write or edit a file on another machine |
| `agentteams_window` | List spaces and tabs, or run a Herdr window command |
| `agentteams_window_commands` | Every window command with its arguments and description |
| `agentteams_shot` | Save the window frame as a PNG and return its path |

## When the agent uses it

The built-in shell tool is still right for quick, bounded commands. herdr is used
for work that must **outlive the session, stay watchable, or run long**: builds,
test suites, dev servers, and agents the person may want to take over. In those
cases the agent starts the work in the background and then waits on it, rather
than holding the turn open or polling.

`agentteams_wait` returns on the next change, not necessarily on completion, so the
agent reads the screen before reporting success. A timeout is a check-in, not a
failure.

## Behaviour worth knowing

- **A timed-out call does not prove the program stopped.** The call is abandoned
  and its helper killed, but a program asked to wait longer keeps running; check
  with `agentteams_list` before re-running.
- **Blocked programs are not forced.** If a terminal is blocked on a person
  (a permission prompt or a question), `agentteams_send` refuses until the person decides
  and the agent retries with `force`.
- **Only its own terminals are cleaned up.** The plugin lists every live terminal on
  the machine, including the person's other work, and does not touch it.
- **`hc server stop` and `restart` are not exposed.** They affect every terminal on
  the machine.
- **The window tools need Herdr.app open.** Terminals keep running whether or not
  the window is open, so the terminal tools keep working when it is closed.
- **Screenshots are seen, not described.** `agentteams_shot` returns a path; reading that
  path with the image-reading tool is what lets the agent actually inspect a layout
  or a panel instead of guessing from command output.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `hcPath` | auto | Path to `hc` |
| `appPath` | auto | Path to `herdr-app` |
| `maxResultBytes` | 49152 | Cap on one result |
| `timeoutSeconds` | 180 | Ceiling for one call (1–900) |
| `guidance` | `true` | Add the short usage note to the system prompt |
