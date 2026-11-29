# Paint context in Tabs

25 November 2026 · Product research

## The interaction

**Write “Fix this.” Then paint what “this” means.**

From any tool in the current project, open **Paint context** in Quick Actions. The workspace enters a temporary selection mode. The exact things already attached to the current draft stay clear. Other visible material dims. Brush over two lines of code, tap the exact error in Dock, and click the button you mean in Browser. A second pass can erase what you picked. Close the mask and the result is an ordinary editable agent draft with three typed attachments and one short sentence.

Make the launch clip start with a mistake people recognize. The developer has the current local error on screen, but yesterday’s staging error is still attached. Turning on the mask lights up staging. They erase it, paint the correct error and two lines of the retry check, and point to the disabled button. The draft now names precisely those three sources. Tabs stays on the same project and the message remains unsent until the developer sends it.

The key is **an editable view of the outgoing message projected back onto the workspace**, with selection boundaries that mean something to the receiving agent. Code is a pinned excerpt, terminal output is the selected text and its source, and a browser target is a structured element reference. The interaction should work with human-authored context and feel quick enough to use for “this looks wrong” and “why did this happen?” every day. The novelty is in how you compose and inspect the draft in place.

## Where the interaction comes from

| Precedent | What it already does | Design consequence |
| --- | --- | --- |
| **Photoshop Quick Mask** | Temporarily overlays the image and lets you paint parts into and out of the selection before returning to normal editing. [Adobe Quick Mask](https://helpx.adobe.com/photoshop/desktop/create-masks/layer-masks/create-a-temporary-quick-mask.html) | Keep the workspace recognizable. The overlay is temporary, reversible and exact about the selection. |
| **Cursor Design Mode** | Points at multiple browser elements and associates annotations with structured element data and spatial context. [Cursor Design Mode](https://cursor.com/blog/design-mode) | Browser pointing is already strong prior art. The useful Tabs extension is one editable draft selection across Code, Dock and Browser, including items that were already attached. |
| **Lasso and Design Mode** | Pointing and visual annotation can package page or simulator context for an agent. [Visual context in Lasso](https://thomasfevre.github.io/lasso/) · [Design Mode browser editor](https://designmode.app/) | Use source-aware selections and show exactly which browser material will travel. A general screen capture is a different input type. |
| **VS Code and Cursor context inspection** | VS Code offers explicit references, terminal context and screenshot markup. Its Chat Debug view inspects a specific request where supported. Cursor has a context usage report with a token breakdown. [VS Code context](https://code.visualstudio.com/docs/chat/copilot-chat-context) · [Chat Debug](https://code.visualstudio.com/docs/agents/agent-troubleshooting/chat-debug-view) · [Cursor’s report](https://cursor.com/changelog/canvas-improvements) | Put the check and the correction at the source before sending. Retain the ordinary composer as the text alternative. |

A VS Code issue reports a mismatch between a folder attachment and the files available to a chat. Microsoft also documents a troubleshooting loop that includes inspecting a request after sending, adding an explicit attachment, and retrying. These show that models, harnesses and attachments introduce distinct failure modes. A paint interaction can fix the draft selection before sending. It cannot establish how the model will use the evidence. [VS Code issue](https://github.com/microsoft/vscode/issues/301432) · [Microsoft’s context troubleshooting](https://code.visualstudio.com/docs/agents/agent-troubleshooting/chat-debug-view)

I set aside two visually interesting candidates with close substitutes. Inliner’s author already demonstrated editable nested code excerpts in VS Code, and AdAnt documents an agent-generated live tuning panel that writes your chosen values back into source. Neither on its own clears the bar for this release. [Inliner author demo](https://www.reddit.com/r/programming/comments/n99kv1/inliner_pull_blocks_of_code_into_a_single_file/) · [Agent-generated tuning](https://adant.ai/skills/tweakpane-live-tuning)

## What Tabs can reuse

Tabs already has typed context records for terminal excerpts and picked browser elements, a browser picker with structured data, and composer dispatch paths that combine attachments and message text. The mask should be another way to edit the **same draft**, with ordinary attachment removal reflected in the mask. This keeps the UI and the actual draft synchronized. Code needs an explicit selection adapter from the embedded editor that carries the rendered range and the document version. Reuse the existing source text path where it can carry a bounded excerpt faithfully. [Composer contract](../tabs-app/packages/contracts/src/composerContext.ts) · [Terminal selection](../tabs-app/apps/web/src/components/ThreadTerminalDrawer.tsx) · [Browser picker wiring](../tabs-app/apps/web/src/components/WorkspaceShell.tsx) · [Composer dispatch](../tabs-app/apps/web/src/components/ChatView.tsx)

- **The mask is labeled “In this message.”** The agent’s earlier history, provider instructions and future tool access are separate. The mask is a selection tool, and the tool-access display remains authoritative for permissions.
- **Keep the selected text stable.** Terminal output moves, and source can change while you decide. Freeze the selected excerpt and keep its origin. When an attachment’s original view cannot be located, list it as an off-screen attachment that can still be inspected or removed. Never draw a highlight on a different line to make the selection appear live.
- **Make both input paths complete.** Drag or click to select on a pointer. For keyboard use, select lines in the active tool and add or remove them with a command that announces the result. Escape restores normal focus. Panning, code editing and terminal input regain their normal handling on exit.
- **Preview the bytes where possible.** Browser element records can include more than the label on the button, such as markup and styles. Show the captured fields in the draft, make image capture explicit, and require an explicit send. Unsupported providers and queued drafts should preserve the existing semantics and make drops or omissions visible.

## The test that would earn a launch

Start with Code and Dock. Add Browser once the selection behaves consistently over its native view. Give users a request that actually requires both code and a failing terminal excerpt. Seed a stale attachment, then compare normal attachment controls with the mask in counterbalanced trials. At the end, inspect the actual outgoing payload and check exact line ranges, stale context removal, and unsent-draft behavior separately from agent answer quality.

The interaction prototype uses synthetic panes. I verified drag and keyboard selection, stale attachment removal, and draft retention at desktop and narrow widths. In the repository, the existing context schemas accepted fixture terminal and element records, and the real terminal prompt helper included only the chosen excerpt. Real Code OSS selection rendering, terminal scrollback anchoring and native Browser masking still need verification. A prototype is worth continuing if people can tell what will be sent with one glance, assemble the message faster, and reach for the gesture again without being prompted.
