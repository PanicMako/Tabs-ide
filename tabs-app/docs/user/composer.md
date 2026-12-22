# Messages and formatting

The message box takes plain Markdown. Tabs can write the symbols for you.

## Preview attachments

Click the paperclip or drop a file on the composer. An image preview uses
the format Tabs stored, even if the display name changes. SVG and XHTML
previews can show styles, but scripts stay disabled. Interactive HTML
opens in a separate sandbox. Downloads keep literal text such as `%20`
in the filename.

If you replace a file in a waiting message, the earlier attachment keeps
its own contents. Retrying the same upload keeps the same preview. Older
queued files with a recorded filename may open as downloads.

When you open a workspace HTML report, keep its styles, scripts, images,
audio and video beside the page or in a visible subfolder. A folder such
as `.reports` can contain the page. Hidden files below it and links to
other folders stay out of the preview.

## Switch models or accounts

Open the model name below your draft or type `/model`. Choose an account and a
model. When you have several accounts for one provider, a small number beside
the icon identifies the account. Hover over it to check its name. The picker
uses your saved account name even for the default account or the only
account on a machine. A name that already contains a number keeps it.

If you switch from Plan to a Pi or Muse account, your draft stays in Plan until you decide how to continue. Choose **Build** to let that account work directly, or pick a different model to keep planning. The same check applies to all the models in a batch before Tabs creates any worktrees. You can still change access under **Permissions**.

Type in the open picker to search all available accounts on this machine.
Use a model ID or combine the account and model names, such as `Studio Opus`.
The account appears with each match. Press **Enter** to choose the first
match, or move through the results with the arrow keys.

- **Shift+Tab** or **Left** in an empty search field returns to the accounts.
  Move along the icons with the arrow keys and press **Enter** to open an
  account. **Right** returns to search in the wide picker, **Down** in the
  compact picker.
- **Cmd+Shift+Up/Down** moves between accounts. **Cmd+1** through **Cmd+9**
  choose a visible model in order. Use **Ctrl** instead of **Cmd** on
  Windows and Linux. **Esc** closes the picker.

A model or effort change on the current account applies to the next turn.
Selecting another account leaves the current session available for pending
questions and approvals. You can change your mind before sending. When you
send, Tabs continues the conversation on the chosen account on this machine.
That account can receive earlier messages as context and may bill separately.
If it becomes unavailable, choose another account before continuing.

A divider above the next prompt shows what changed. Hover over it to see
both models, their effort settings, and whether Tabs carried conversation
context to the new account. Each reply keeps its original account label
even when you change the selection for your next message.

See [What carries over when you switch](portable-handoffs.md) for details on
history, context limits and starting fresh with `/clear`.

## Add an account from a draft

Open the model picker and choose **+ Add provider** at the end of the
account list. With the keyboard, move to the accounts, press **End**, then
**Enter**. Check the machine name at the top. Adding an account requires
permission to manage settings on that machine and to operate its threads.
Older servers may offer setup only from their own Settings.

1. Choose a provider, name the account and optionally pick a colour.
2. For Codex or Claude, use a separate login folder. The suggested folder
   follows the account ID until you edit the path. **Advanced** lets you
   change the ID or point to a specific CLI.
3. Choose **Add**. If the account is ready, **Choose model** opens its
   catalog. Closing it keeps your current account and draft. You can sign
   in from **Settings → Providers** on the machine that owns the account.

**Browse ACP registry** lists agents compatible with the chosen machine.
Search by name, author or description. **Show more** reveals the next batch.
Press **Escape** once to clear a search. The machine reuses its downloaded
index for five minutes and checks again before preparing an agent. Older
machines may show only the first 20 matches.
**Use your own command** runs an installed ACP agent on that machine.
Only add commands you trust. If the connection changes during setup, reopen
the picker and check the account list before trying again.

## Organize your models

In **Settings → Providers**, open **Models** for a provider. You can hide
models, change their order or turn on **Favorites first**. Star a model in
the picker to keep it above **Show more**. A pin puts it in the separate
**Pinned Models** list on this device.

Favorites, visibility and order follow the account on the connected machine.
On updated machines, hiding the results of a search leaves changes outside
that search alone, even when someone edits the list from another device.
Older machines use the settings format they support.

## Custom models and defaults

A model name belongs to one account on one machine. Renaming a built-in
changes the label in the picker and keeps the model ID, effort choices
and other capabilities. A project default takes precedence over the machine’s
default for a new thread.

Open **Settings → Providers → Accounts and agents**. Choose the machine,
select **Edit** beside the account and open **Models**. Filter by name or ID.
The provider directory also has **Manage models** for its built-in account.

- Choose a built-in model to change its display name. **Reset name** restores
  the provider’s label.
- Choose **Add model** and enter the exact ID. An optional display name
  makes a long ID easier to recognize. To change a saved ID, add the new
  one and remove the old one.
- Use **Copy from…** to fill in missing options from a built-in model.
  The list leaves out choices that require special provider handling.
  You can also add a preset, a toggle, or a list of values. Select the
  checkmark for a default choice. Only add options your agent supports.

Use **Save changes** to apply the edit to this account. Enter saves a
standalone model edit. Escape discards the current model edit and returns
to the list. If someone changes the account on another device, reopen it
to review their changes before editing again.

If you manage settings as JSON, use the account’s `config.customModels`
list. A plain string adds an ID. An object gives the ID a display name.
For example, this list renames a built-in and adds a model from a router.

```json
[
  { "slug": "gpt-5.4", "name": "Studio release" },
  { "slug": "acme/cedar", "name": "Cedar Pro" }
]
```

Use the exact ID your provider accepts. Adding a name does not grant access
to a model. Accounts with a managed catalog can only use the models offered
by the service. Search the picker by name or ID to find a saved model.

For an ACP agent, Tabs can send a saved model ID even if it is missing from
the agent’s list. If the agent cannot select that model, choose another
model or check the ID. Tabs stops before sending the prompt.

## Continue after a usage limit

When an account runs out of usage, the notice names the account that
stopped and shows the reset in your local time zone when available.

- Choose **Switch account**, pick another account and model on this
  machine, then choose **Continue with** that account. Tabs sends a
  continuation with the earlier context. Your unsent draft stays in place.
- **Resume at reset** schedules one continuation on the original account.
  You can cancel it before it runs. **Snooze until reset** hides the
  thread until the reset. Choose **Wake now** to end just that snooze.
  A later manual snooze delays the scheduled continuation.
- If the provider gives no reset time, or it has passed, choose **Retry now**.
  If the provider refuses an automatic continuation without a new reset,
  Tabs retries after 2, 5, and 15 minutes, then stops.

A new message supersedes a scheduled continuation. Marking the thread
done cancels recovery. Resolve pending questions and approvals first.

## Compare models in separate worktrees

Start a new draft in a Git project. In the model picker, hold **Shift**
and click another model. You can also focus a model and press **Shift+Enter**.
Tabs keeps your first selection, so you can compare the same model on two
different accounts. Remove a chip to drop a target, or choose a model
normally to return to a single send.

Check the branch under **Separate worktrees** before sending. Each account
receives a copy of the message and attachments and can bill independently.
The new threads run on the current Tabs machine. Their titles start with
the account and model so you can tell them apart in the sidebar. You can
keep writing in the original composer.

If a launch is unconfirmed, only those targets remain selected. Send the
unchanged draft again to retry. If you wrote something else in the meantime,
**Restore prompt** puts the earlier prompt back once that composer is empty.
The retry selection lasts for this app session. If a worktree fails during
setup after the thread appears, open that thread to review the failure.

## Formatting shortcuts

Select some text and press:

| Keys             | Result                     |
| ---------------- | -------------------------- |
| **Cmd/Ctrl + B** | Bold (`**text**`)          |
| **Cmd/Ctrl + I** | Italic (`*text*`)          |
| **Cmd/Ctrl + E** | Inline code (`` `text` ``) |

Press the same keys on text that is already formatted to take the formatting off. The draft stays
plain Markdown, so what you send is exactly what you see.

Turn the shortcuts off in **Settings → General → Message box**.

## Work in a desktop app

Choose **Desktop window → Selected text** to review a highlight and attach a copy
without sharing the window. For a live task, start a message with `@computer` or
`/computer`. [Computer use](computer-use.md) explains how to choose a controller,
share one window and take control back.
