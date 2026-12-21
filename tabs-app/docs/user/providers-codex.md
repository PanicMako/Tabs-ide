# Codex accounts

## Use multiple accounts

In **Settings → Providers**, add one Codex account for each sign-in. Give
the accounts distinct names so you can identify them in the composer.

To continue the same native Codex conversation across CLI sign-ins, use
the same Codex home path for both accounts. Set a separate account folder
(shadow home) for each additional login. Start with a new folder. If you
sign in with the Codex CLI, point `CODEX_HOME` at that account folder
for the login. Never copy credentials between the folders.

The accounts share sessions, settings, plugins and worktree history.
Each account keeps its own login, sign-in lock and model cache. Tabs
opens shared databases in the original folder, respecting an explicit
`CODEX_SQLITE_HOME` value. When the Codex home path is blank for an
existing CLI installation, the instance's `CODEX_HOME` takes precedence
over the machine default.

For independent native histories, use different Codex home paths. If
you switch accounts inside an existing Tabs thread, the next prompt can
still carry earlier messages through a [portable handoff](portable-handoffs.md).
Start a new thread when the other account should receive no earlier messages.

Choose another account in the [composer](composer.md#switch-models-or-accounts)
and send your next message. The divider in the conversation shows the switch.
Each machine resolves its own account folders.

## Sign-in permissions

To manage sign-ins or install a provider, you need permission to operate
threads and change settings on that machine. Thread control alone lets you
choose an available account. It does not grant access to sign-in links.

If the machine disconnects during sign-in, reconnect and reopen setup.
Tabs never forwards a pending sign-in to a replacement connection. Keep
redirect URLs out of chat, terminal commands and support reports.
