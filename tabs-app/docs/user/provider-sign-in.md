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
  For an ACP agent that reads credentials from its environment, use **Variables**
  on its row, then **Check connection**.

Keep sign-in links, codes and redirect addresses private. A different window
can see that sign-in is underway. Only the initiating dialog can answer its
prompts. Closing that dialog cancels its pending sign-in while connected.
After a disconnection, a pending request may need to expire before you retry.

## Check the account

Tabs checks the provider again after sign-in. Use **Check again** if the account
or its models are still loading. In the composer, **Choose model** returns you
to the picker. Your draft stays in place. **Manage sign-in** lets you change
accounts or disconnect when the provider supports it.
