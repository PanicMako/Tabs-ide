# Computer use

Turn on **Settings → Labs → Computer use** in the Tabs desktop app. Choose a
**Preferred controller** for live tasks. Start a desktop request with `@computer`
or `/computer`.

If you only want feedback on a paragraph, [share a copy](#share-just-the-selected-text).
You can do that without giving the agent any window access.

## Choose a controller

**Tabs** is the default. In the chat toolbar, choose **Desktop window**. You can
also use **Quick Actions → More actions → Add to conversation → Desktop window**.
Search by title, app or process ID. Check the size and position if two windows have
the same title. Under **Window access**, choose one window and review the permission.

- **Read only → Attach read-only** lets the agent inspect the whole window, including
  inline images when available. Tabs blocks clicks, typing, scrolling and saving
  screenshots to disk through these tools.
- **Allow and attach** also lets the agent use accessibility controls to press buttons
  and edit supported fields in the background. Physical mouse and keyboard input
  require a separate choice.

You can also drag a window from the list to the composer and review the request.
**Window access starts as soon as you approve**, even before you send the message.
Removing the attachment from the draft leaves access active. Choose **Stop agent**
to end it. Approving another window replaces the current grant and its reference in
your draft. To change permissions, choose the window again and review the new access.

> @computer Check the report in this window. Include column headers, export it once,
> and tell me when the app shows “Report ready”.

**Codex native** asks a Codex thread to use its connected desktop plugin for a new task.
Name the app in your message. **Codex native connected** means Tabs confirmed the
desktop plugin for that request. Codex manages its own approvals. If the composer
shows **Couldn’t confirm Codex native**, choose **Desktop window** to give Tabs
access instead. Attaching a window always selects Tabs for that window. A controller
preference alone grants no window access.

> @computer Open Calculator and check what 183 × 24 equals.

After **Stop agent**, attach the window again to continue. To start an unrelated task
with Codex native, begin with `@computer Open`, `@computer Launch` or `@computer Switch to`
and name the destination. A message like “continue” keeps the previous window stopped.

## Share just the selected text

1. Highlight a passage in one supported field. If this conversation already has
   a window attached, choose **Stop agent** first.
2. Choose **Desktop window → Selected text**, choose the source window and select
   **Review selection**. Check the source and the entire excerpt. In the preview,
   markers such as `⟦U+202E⟧` identify hidden characters.
3. Choose **Add to draft**. Tabs attaches a plain text copy named `Selected text.txt`.
   It keeps the original characters and line breaks. The file contains no window
   reference. Changing the source later leaves this copy unchanged.
4. Ask an ordinary question and send the draft when ready. The agent receives the
   file when you send it. Cancel the preview or remove the file before sending to
   keep the excerpt out of the conversation.

> Suggest a shorter version of the attached paragraph. Keep the dates and amounts.

If switching to Tabs leaves one clear highlight, the picker can still preview it.
Some apps clear the selection or expose several ranges. If Tabs cannot verify it,
select one shorter passage and try again. The limit is 10,000 UTF-16 units in a
field of up to 250,000 units. Most letters count as one unit and many emoji count
as two.

## Read a selection in an attached window

Select text in a supported field, attach the window as **Read only** and ask for the
selection before asking the agent to inspect the window. Keep the selection in the
focused field. If the app loses focus, choose **Show attached window** and check the
selection again.

> @computer Read only the selected paragraph. Suggest a shorter version here.
> Leave the draft unchanged. If you can't confirm the selection, stop.

The same length limits apply. For this request, Tabs checks the focused field
locally and sends only the selected text to the model. A change to the field,
focus or selection can interrupt a longer read. If Tabs cannot confirm one
selection, the read returns no text.

**Read only still covers the whole window.** A separate snapshot can include a
preview of the field. Use **Selected text** above to share only an excerpt.

## Stay in control

- Window content and requested images can be sent to the model in this thread.
  Provider history and expanded tool details can contain that content. Tabs returns
  screenshots inline and removes temporary captures by default. A request to save
  a screenshot can leave a local PNG file.
- For fine detail, ask for a close-up of a specific control or chart. Tabs can use its
  accessibility bounds to crop the image. It checks the control before and after
  capture and sends only the crop. From an overview, the agent can also zoom in on
  a rectangle or on the area that just changed. Tabs reads that part of the original
  window again, so small text can be clearer than in the overview. Protected fields
  anywhere in the window can block capture.
- If you switch documents, change a selection or edit a field during a task,
  Tabs may ask the agent to inspect the window again. It checks the control and
  its containing group, even when a different report reuses the same button.
- For a long draft, ask the agent to read the field through to the end before
  editing it. Tabs can page through supported fields up to 10,000 UTF-16 units
  and preserve line breaks. A changed field or selection invalidates the read.
- Typing can replace selected text in macOS fields and single-line Linux inputs.
  On Windows, typing appends to the existing value. To replace the whole field,
  say so in your request.
- For a canvas, drag, or keyboard shortcut, you may need to allow physical input in the
  picker. When you select physical input, check the emergency shortcut shown there.
  Tabs checks that the shortcut is registered and the desktop can reach the backend.
  If it’s unavailable, use **Stop agent** in Tabs.
  Tabs can check focus without raising the window. Bring the window
  to the front with **Show attached window**. Keep it uncovered
  while the agent uses the pointer or keyboard. For a click in a close-up of a
  control, Tabs checks that the point still hits that control. It also checks for held modifier keys
  and mouse buttons before physical input. If the toolbar reports a blocked step,
  finish what you're doing and check the window before continuing.
- Choose **My turn** to stop agent input and make a correction or handle a sign-in.
  An action already in progress may still take effect. For example, releasing the
  mouse during a drag can register a click. Check the app before repeating a step.
  Finish the private step before returning control. You can describe what changed
  without including a password or code. Choose **Return to agent** to let Tabs inspect
  the current state again. If a view was incomplete, add a note so the agent knows
  what you did. If Tabs can't verify the window, you keep control and
  your note stays in the draft. Make sure the window is visible, then choose
  **Return to agent** again.
- If the conversation is also open in a pop-out, both windows refresh when
  control changes. When the current turn has already resumed work, Tabs skips
  the queued handoff. Messages you send yourself stay in the queue.
- **Stop agent** ends the Tabs window grant. When the title bar shows physical
  input activity, select the conversation name to open it or the square Stop button
  to end that window’s access from where you are. An old chat attachment cannot
  restore access. If access is unknown after a disconnect, choose **Check access**.
- For an emergency stop, press **Cmd+Option+Shift+X** on Mac or **Ctrl+Alt+Shift+X**
  on Windows or Linux. When the system accepts the global shortcut, it works even
  with another app in front. It revokes physical input across the local Tabs desktop
  and also requests Stop in the open conversation. Check the app before repeating
  any action that was underway. Use Codex’s own controls for a Codex native session.

## Check the outcome

**Verified** means the app reported the requested state or returned the exact field value.
**No change** means the accessible view stayed the same and Tabs observed no visual
change in any images it could compare. On a canvas, ask for a visual check. Tabs can
compare the same area before and after input and point out where pixels changed.

For an animation, ask the agent to click once and wait for a specific area to settle.
Tabs can recheck that entire area before clicking, then watch it locally. It sends
one updated image after two consecutive matching samples differ from the starting
image. A smaller area can exclude blinking cursors and unrelated animations.
If the area changed before the click, Tabs stops without clicking.

If an app stops responding during a read, Tabs can still show the controls it could
inspect. An incomplete view can't confirm that a dialog disappeared or that the
window stayed the same. Ask the agent to check again before repeating an action.

You can also ask the agent to wait for a specific state, such as an enabled
**Export** button. If the app briefly says “Ready” while it loads, ask Tabs to
confirm the same status twice in a row. Changes elsewhere in the window, such as
a ticking clock, won't reset that check. When the window has too many controls to
show at once, Tabs gives the agent the controls that confirmed the result and
their surrounding groups. The toolbar shows when Tabs finds the state or can't
confirm it. **My turn** stops the wait.

**Unverified** means Tabs couldn't confirm the result. An animation can change pixels
too. For a slow export or submission, ask the agent to check the status before trying again.

> @computer Check whether the export finished. Don't press Export again. If the
> chart changed, zoom in on the changed area and read the new total.

## Platform support

- On macOS, enable **Accessibility** for Tabs. **Screen Recording** is optional for
  window images. You can continue with accessibility alone.
- Windows support is in preview. Tabs downloads and verifies its PowerShell runtime
  when enabled. Elevated windows are excluded. Selection reads require an unprotected
  Edit field whose UI Automation text range agrees with its full value.
- On Linux, accessibility depends on AT-SPI. X11 pointer and keyboard input also need
  `xdotool`. Wayland support is in preview and offers accessibility actions only.

If the tools are missing after you turn computer use on, start a new thread.
The permissions shown in Settings describe the Tabs controller on this machine.
