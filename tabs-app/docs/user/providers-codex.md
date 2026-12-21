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

## Connect a ChatGPT account

In the composer’s model picker or **Settings → Providers → Accounts and agents**,
choose **Add provider → Codex**. Name the account, choose **ChatGPT**, then
**Add and connect**. **Existing CLI** remains the default for a CLI sign-in.

1. Check the machine and runtime. Tabs can use a compatible local Codex
   installation. If one is missing, **Install Codex** downloads it to the
   selected machine. Cancelling an installation affects that machine’s other
   Codex accounts.
2. Choose **Continue with ChatGPT** and allow token sharing on OpenAI.
   The desktop app receives the response on this computer. If the browser
   cannot return, expand **Paste a redirect URL** and paste the final local
   address, even if the page failed to load.
3. After the account is ready, **Choose model** returns to the composer.
   The current conversation and draft stay in place until you choose and send.
   **Finish later** leaves the account in provider settings.

Use **Manage ChatGPT** on a connected account to see plan usage, disconnect,
or change accounts. ChatGPT reports usage across connected apps. To see
individual limits or use speed controls in Tabs, use a Codex CLI login.

A saved connection lets you sign in again with its original account on OpenAI.
**Use a different account** starts a new registration. Removing an incomplete
registration leaves completed ones intact. Changing a sign-in or disconnecting
can stop active sessions. Threads keep their history.

For a disconnected managed account, **Use existing CLI** switches back to the
machine’s CLI without copying credentials. An extra account keeps a separate
login folder. Use **Sign in** on its row to open the right terminal.

## Sign-in permissions

To manage sign-ins or install a provider, you need permission to operate
threads and change settings on that machine. Thread control alone lets you
choose an available account. It does not grant access to sign-in links.

If the machine disconnects during sign-in, reconnect and reopen setup.
Tabs never forwards a pending sign-in to a replacement connection. Keep
redirect URLs out of chat, terminal commands and support reports.
