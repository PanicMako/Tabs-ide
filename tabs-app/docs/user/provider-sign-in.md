# Sign in to a provider

Choose **Settings → Providers**, open the provider’s **Connection** view, and
select **Sign in**. Extra accounts appear under **Accounts and agents**. When
you add a provider from the composer, Tabs can also show sign-in there. If the
agent is still starting, choose **Check again**.

Check the machine name at the top of the dialog. Sign-in changes the provider
on that machine. Sessions that share its credentials may stop. Thread history
is kept. For [Codex and ChatGPT](providers-codex.md), you can use a separate
login folder or a managed account.

## Choose a method

Tabs shows the methods the installed provider supports.

- For a browser request, check the destination before you choose **Open sign-in page**
  or **Copy link**. Either action approves the request. Only enter a device code
  on the matching provider’s site.
- If asked for a one-time code, paste the code alone. For a redirect URL, copy
  the entire final address from the browser, even if the local page failed to load.
- A terminal opens on the selected machine. Follow the provider’s prompts.
  Press Tab to reach **Cancel sign-in**.
- If the provider asks for credential fields, fill them in and choose **Connect**.
  For an ACP agent that reads credentials from its environment, choose
  **Edit → Variables** on its row, then **Save changes**.

Keep sign-in links, codes and redirect addresses private. A different window
can see that sign-in is underway. Only the initiating dialog can answer its
prompts. Closing that dialog cancels its pending sign-in while connected.
After a disconnection, a pending request may need to expire before you retry.

## Check the account

Tabs checks the provider again after sign-in. Use **Check again** if the account
or its models are still loading. In the composer, **Choose model** returns you
to the picker. Your draft stays in place. **Manage sign-in** lets you change
accounts or disconnect when the provider supports it.

## Save or remove a coding key

In **Connection**, choose **Add key** for OpenRouter or Droid, or **Add token**
for GitHub Copilot. Enter the value and choose **Save**. A disabled account
stays disabled. **Replace key** or **Replace token** opens a blank field.
**Remove** asks for confirmation. Closing the form discards an unsaved value.

Tabs keeps these keys in the selected server’s private files, separate from
its settings file. The settings screen can show that a key is saved without
reading it back. Changing the server address clears the saved key or vault
reference. Re-enter it only after checking the destination. Older desktop
Keychain entries can still supply an enabled default account at its original
service. Removing a key in Tabs stops that fallback and leaves the original
Keychain entry intact.

OpenRouter for coding and [OpenRouter for dictation](voice-input.md) have
separate credentials.

## Edit an account on a connected machine

Go to **Settings → Providers → Accounts and agents**. When another machine
is connected, select it beside **Add provider**. The selector applies to this
section. The provider directory above it still shows this machine.

- For a local built-in, open **Connection → Edit settings** in the directory.
  For a remote built-in, choose it under **Built-in account** and select **Edit**.
- For an extra account, select **Edit** on its row. Change the name or color
  while a reply is in progress. These two changes keep the session running.
  Changing the executable, credentials or variables can restart it. Check
  the machine and ID shown at the top of the dialog.
- Set the executable and launch options the driver supports. For a local
  ACP command, give each argument its own row. Spaces stay within that argument.
- On **Variables**, choose **Private**, **Plain text** or a configured vault.
  For a vault, enter a reference such as `op://Team/Router/key`. Leave a
  saved private value blank to keep it. To rename one, remove it and add it
  again with its new name and value.

Choose **Save changes** once. After a disconnect or a conflicting edit,
reopen the account and check its current settings. An unavailable machine
stays selected until you reconnect or choose another one. Updating accounts
requires provider management access and a server that supports checked edits.
Removing an extra account keeps the thread history. Choose another account
in the composer to continue.

## Choose an Antigravity sign-in method

In **Edit settings** or **Edit**, choose **Sign-in method** and save.

| Method                     | What you need                                                             |
| -------------------------- | ------------------------------------------------------------------------- |
| Google account             | Personal Google sign-in in the browser                                    |
| Gemini Enterprise          | Google sign-in, a GCP project and a location                              |
| Gemini API key             | A key or a vault reference                                                |
| Agent Platform (Vertex AI) | A key, or a GCP project and location with Application Default Credentials |

Use **Connect Google account** for browser sign-in. API keys and Agent
Platform can incur usage charges. Review previously saved fields when
switching methods. Use **Remove** to clear an unused key.
