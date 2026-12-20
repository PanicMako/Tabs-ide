# Messages and formatting

The message box takes plain Markdown. Tabs can write the symbols for you.

## Switch models or accounts

Open the model name below your draft or type `/model`. Choose an account and a
model. When you have several accounts for one provider, a small number beside
the icon identifies the account. Hover over it to check its name.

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
