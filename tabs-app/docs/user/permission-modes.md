# Agent permissions

Open **Permissions** next to the model in the composer. In a narrow chat, open the **builds** or **plans** menu and look under **Access**. The setting belongs to this thread on this machine.

| Mode              | What to expect                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| Supervised        | The agent asks before commands and changes. Some read-only actions can proceed.                       |
| Auto-accept edits | Edits can proceed automatically. Commands can still need approval.                                    |
| Auto              | The provider reviews routine actions. You decide requests it leaves open.                             |
| Full access       | Commands and changes can proceed without prompts, subject to provider and administrator restrictions. |

With **Auto-accept edits**, Tabs checks each file an ACP agent names in its request and earlier updates for that tool. A change within this thread’s folders can proceed. Tabs asks you to review an outside file, an unclear destination or a link that leaves the workspace. A stricter sandbox can deny the operation. Antigravity can read files attached to the chat, but cannot write back to the attachment store.

Pi can automatically edit with its built-in write and edit tools inside the folder it started in. A replacement tool, an ambiguous path or a file with other hard links needs review. Pi uses Supervised for Auto and has no dedicated Plan mode. Its confirmation prompts do not provide an operating-system sandbox.

## When a mode is unavailable

A machine administrator can set a maximum for all threads. If you open an older thread above that maximum, lower its access to continue.

Claude also checks the selected account and the working folder. A lock in the permissions menu explains which setting applies. If Full access is blocked, Claude uses Auto when permitted. If Auto is also blocked, or if Tabs cannot verify the settings, it uses Supervised. Reopen the menu after a few seconds to check a change. Tabs checks again before the next prompt and keeps your saved choice for other accounts and folders.

Codex lists the modes that match its managed sandbox requirements. A saved mode that is no longer allowed falls back to Supervised. If the read-only sandbox is also unavailable, choose an offered mode explicitly. Older CLIs may omit the list. Codex still enforces its own rules when it runs.

When you [send to several models](./composer.md), each worktree checks the account that will run there. A mode available for one account may be restricted for another.

## Reviewing a request

When a tool needs your decision, the composer shows the request and its available choices. Review the command and its arguments before approving. **Allow for session** can authorize future uses of the tool in the current session. It cannot change the thread's permission mode. If the provider offers only a mode change, Tabs applies the approval to the current action alone. **Decline** refuses that action, while **Cancel turn** asks the agent to stop.

For ACP agents, check the file paths on the card, including both ends of a move. **Always allow** can save a rule in the agent beyond the current session. Tabs never chooses that option automatically. If it is the only way to allow an action, you decide whether to save the rule or cancel.

If a Codex subagent asks for approval, answer in the parent conversation. The request can come from several levels down. Check the command before deciding. **Approve once** applies to that request alone. The parent conversation shows the result when the agent finishes.
