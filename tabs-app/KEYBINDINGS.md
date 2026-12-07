# Keybindings

Tabs reads keybindings from:

- `~/.tabs/keybindings.json`

The file must be a JSON array of rules:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

See the full schema for more details: [`packages/contracts/src/keybindings.ts`](packages/contracts/src/keybindings.ts)

## Defaults

```json
[
  { "key": "mod+j", "command": "terminal.toggle" },
  { "key": "mod+d", "command": "terminal.split", "when": "terminalFocus" },
  { "key": "mod+shift+d", "command": "terminal.splitVertical", "when": "terminalFocus" },
  { "key": "mod+n", "command": "terminal.new", "when": "terminalFocus" },
  { "key": "mod+w", "command": "terminal.close", "when": "terminalFocus" },
  { "key": "mod+n", "command": "chat.new", "when": "!terminalFocus" },
  { "key": "mod+shift+o", "command": "chat.new", "when": "!terminalFocus" },
  { "key": "mod+shift+n", "command": "chat.newLocal", "when": "!terminalFocus" },
  { "key": "mod+o", "command": "editor.openFavorite" }
]
```

### Preview shortcuts

| Shortcut                 | Action                                          |
| ------------------------ | ----------------------------------------------- |
| Cmd/Ctrl+Alt+Shift+J     | Open or close Browser in the Agents right panel |
| Cmd/Ctrl+Shift+J         | Close the focused right-panel Browser           |
| Cmd/Ctrl+L               | Select the address                              |
| Cmd/Ctrl+R               | Reload the preview page                         |
| Cmd/Ctrl+F               | Find in the preview page                        |
| Cmd/Ctrl++ or Cmd/Ctrl+= | Zoom in                                         |
| Cmd/Ctrl+-               | Zoom out                                        |
| Cmd/Ctrl+0               | Reset preview zoom                              |

Address, reload, find and zoom shortcuts apply when the preview page or its controls have focus.

For the current defaults, see [`DEFAULT_KEYBINDINGS`](packages/shared/src/keybindings.ts).

## Configuration

### Rule Shape

Each entry supports:

- `key` (required): shortcut string, like `mod+j`, `ctrl+k`, `cmd+shift+d`
- `command` (required): action ID
- `when` (optional): boolean expression controlling when the shortcut is active

Invalid rules are ignored. Invalid config files are ignored. Warnings are logged by the server.

### Available Commands

- `terminal.toggle`: open/close terminal drawer
- `terminal.split`: split the focused terminal group side by side
- `terminal.splitVertical`: split the focused terminal group top to bottom
- `terminal.new`: create new terminal (in focused terminal context by default)
- `terminal.previous` and `terminal.next` cycle terminals in the focused drawer or panel. Use Cmd+Shift+[ or ] on macOS and Ctrl+Alt+[ or ] on Windows and Linux.
- `terminal.close`: close/kill the focused terminal (in focused terminal context by default)
- `chat.new`: create a new chat thread preserving the active thread's branch/worktree state
- `chat.newLocal`: create a new chat thread for the active project in a new environment (local/worktree determined by app settings (default `local`))
- `editor.openFavorite`: open current project/worktree in the last-used editor
- `script.{id}.run`: run a project script by id (for example `script.test.run`)

### Key Syntax

Supported modifiers:

- `mod` (`cmd` on macOS, `ctrl` on non-macOS)
- `cmd` / `meta`
- `ctrl` / `control`
- `shift`
- `alt` / `option`

Examples:

- `mod+j`
- `mod+shift+d`
- `ctrl+l`
- `cmd+k`

### `when` Conditions

Currently available context keys:

- `terminalFocus`
- `isMac`
- `terminalOpen`
- `previewFocus`
- `previewOpen`

Supported operators:

- `!` (not)
- `&&` (and)
- `||` (or)
- parentheses: `(` `)`

Examples:

- `"when": "terminalFocus"`
- `"when": "terminalOpen && !terminalFocus"`
- `"when": "terminalFocus || terminalOpen"`

Unknown condition keys evaluate to `false`.

### Precedence

- Rules are evaluated in array order.
- For a key event, the last rule where both `key` matches and `when` evaluates to `true` wins.
- That means precedence is across commands, not only within the same command.
