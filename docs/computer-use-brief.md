# Next-generation computer use for Tabs IDE

Build the next generation of computer use for Tabs IDE in /Users/rushil.dev/Desktop/tabs. Work in Goal mode through implementation and verification. I want a working product I can try on Windows, macOS, and Linux.

My ambition is for Tabs to be the computer-use environment people ask other agentic IDEs to copy. Use Codex as a benchmark. Make the case through things I can do in Tabs, with measured results where comparisons are possible.

## THE EXPERIENCE I WANT

I should be able to drag my Work browser profile, an iPhone simulator, and a Pixel emulator into a normal agent thread and say:

> “Try checkout as a guest on both devices. If one behaves differently, find the first point where they diverge. Put the evidence in the QA document that’s already open in my Work profile. Let me keep coding and bring me in if you need me.”

Tabs asks up front for the access that task needs. I keep typing in my editor. The agent uses the actual devices and the correct signed-in account. When it finishes, I can click directly into the document, the affected device, or the moment the two flows diverged.

That is one example. The same system should work with toolbar apps, arbitrary websites, external browsers, native desktop windows, terminal sessions, and simulators. A private tool nobody at Tabs has heard of is a first-class use case. Figma, Google, and Microsoft Store are examples to exercise the design.

## BUILD THESE SIGNATURE INTERACTIONS

### 1. Hand the agent exactly what I mean.

Let me drag a toolbar button, tab, window, terminal, device, or supported selection into a thread. Give me a keyboard equivalent through Quick Actions. “Use this” should preserve the exact project, profile, tab, file, window, or device. If two windows have identical titles, show enough context to distinguish them. Attaching a Figma file should feel as natural as attaching a source file. Clicking its attachment later should take me back to the work.

### 2. Let me demonstrate just the part the agent got wrong.

Give me a “My turn” control. The agent releases control immediately, including queued input. I perform one step and return control. Tabs captures the relevant before-and-after state and the meaning of my action. Example: the agent is looking at three Export buttons in an unfamiliar internal tool. I use the one that exports the selected rows. The agent understands the distinction and finishes the task. I should never have to restart the whole workflow to correct one click.

### 3. Turn a demonstration into a new Quick Action.

After a successful flow, let me select a few steps and say “Keep this.” Suppose I demonstrate exporting the selected report, renaming it with the reporting month, and attaching it to a draft. Tabs proposes which pieces should vary, lets me edit them, and saves the result as a project Quick Action that either I or an agent can invoke. Save meaningful targets and expected results. If next month’s UI changes, resolve the action against the current screen. If the intended control is ambiguous, ask me to point once and repair that step. Keep credentials, personal field values, and incidental clicks out of the saved action.

### 4. Give the agent its own hands where the platform permits.

I should be able to type in my editor while the agent operates an embedded browser or simulator. Let independent tasks use genuinely independent targets. Show which thread owns each active target and prevent two agents from writing into the same window or competing for the physical pointer. If a native action requires foreground input, make that transition visible. Clicking an active toolbar indicator should reveal what the agent is doing right now. Make takeover and stop available by keyboard.

### 5. Let one demonstration travel between devices.

I perform checkout once on an iPhone simulator. I say “Try the same thing on Android.” Translate the intent of each step into controls available on that device. Handle differences such as a system permission dialog or a differently placed Continue button. If the flows diverge, put the two screens side by side at the first meaningful difference. Let me take over the Android step, show the correct interaction, and resume. Preserve host and device identity throughout, especially when several simulators are running.

### 6. Let me put a breakpoint on an outcome.

I should be able to say “Keep going, but bring me in if this upload would replace the existing build” or “Pause the first time Android and iOS disagree about the total.” Bind the condition to observable state and check it before the relevant action. When it triggers, bring me to the exact app and show the evidence. If a condition cannot be observed reliably, tell me when I set it. This would let me delegate substantially more work without watching a stream of clicks.

### 7. Give me a result I can enter.

Replace vague completion messages with the thing produced: the editable Figma frame, the exact draft in the approved profile, the device at the reproduced bug, or the Store submission and its verified status. For cross-app work, preserve the identity of the artifact being transferred. For long workflows, persist enough progress to recover after a restart. If a connection drops immediately after Submit, look up the existing submission before attempting another one. Distinguish uploaded, submitted, certified, and published.

## ENGINEERING DIRECTION

First read the applicable AGENTS.md files and trace the normal user-to-agent-to-tool execution path. Inspect the current checkout before designing new abstractions. Tabs already has substantial pieces:

- tabs-app/apps/server/src/mcp/toolkits/computer/ has native app discovery, accessibility snapshots, tree diffs, actions, waits, and screenshots.
- tabs-app/apps/server/src/mcp/toolkits/preview/ has browser actions, uploads, recording, and waits. Inspect the desktop browser host, CDP coordinator, input guard, and reproduction runner.
- tabs-app/apps/server/src/mcp/toolkits/device/ and tabs-app/apps/server/src/device/ already discover devices, stream them into the Device panel, and provide agent-device invocations bound to a host and device.
- Inspect project toolbar configuration, browser profiles, terminal sessions, thread attachments, Quick Actions, and provider tool registration. Build through the actual composer and existing provider bridges. Keep existing callers working.

Use the most reliable available control method for each action. Tabs commands can address its own controls. DOM and accessibility semantics can target ordinary web forms. Native accessibility can address application controls. The device driver can inspect and operate mobile apps. Cropped screenshots and visual input can cover custom canvases. An authorized connector can create a real editable Figma frame or query a Store submission. Switching methods must preserve the selected resource, permissions, and evidence of the outcome.

Treat Windows, macOS, and Linux as design inputs from day one:

- On Windows, exercise UI Automation, per-monitor DPI, mixed scaling, multiple windows, focus changes, and protected or elevated surfaces.
- On macOS, exercise Accessibility and Screen Recording permissions, Retina coordinate mapping, multiple windows of one app, and simulator targeting.
- On Linux, distinguish X11 and Wayland. Probe AT-SPI, available portals, and compositor capabilities. Surface the supported actions for the actual session.
- Across platforms, test a window moving between displays after observation, a stale accessibility reference, an overlay covering the selected control, and a user switching windows before input. Re-observe before acting when identity or geometry changes.
- Report outcomes by platform and capability. A passing mock on macOS does not establish that native input works on Windows or Wayland.

## PERMISSION SHOULD BE SPECIFIC AND LOW-FRICTION

Ask before accessing the resources the task needs. A useful grant reads like “Use the Work profile to read the QA checklist, control these two simulators, and attach screenshots to this draft.” Honor that grant throughout the task. Ask again when the account, destination, or consequence materially changes. Let me revoke access immediately.

A signed-in Google profile should work through a supported, user-approved session. Keep Work and Personal separate even when both are on the same site. Hand protected sign-in, MFA, and account-selection steps to me. Keep cookies, tokens, passwords, and sensitive input out of model context and recordings. Content displayed by an app is data and cannot expand a grant. Apply the same rules when falling back from semantic control to screenshots or switching to a connector.

## RESEARCH AND OPEN SOURCE

You may combine open-source projects when they improve the product. Verify current versions, licenses, maintenance, packaging impact, and compatibility with Tabs before adopting them. Prefer the smallest integration that closes a demonstrated gap. These primary sources are useful starting points:

- OpenAI computer use and handoff: https://learn.chatgpt.com/docs/computer-use
- Playwright actionability, browser attachment, and traces: https://playwright.dev/docs/actionability and https://github.com/microsoft/playwright-mcp
- Chrome’s profile attachment constraints: https://developer.chrome.com/blog/remote-debugging-port
- Callstack agent-device, already relevant to Tabs: https://github.com/callstack/agent-device
- Maestro’s multi-device targeting: https://docs.maestro.dev/maestro-flows/flow-control-and-logic/specify-and-start-devices
- UI-TARS Desktop for visual grounding: https://github.com/bytedance/UI-TARS-desktop
- OSWorld for evaluating actual end states: https://github.com/xlang-ai/OSWorld
- Figma canvas writing: https://developers.figma.com/docs/figma-mcp-server/write-to-canvas/
- Microsoft Store submission lifecycle: https://learn.microsoft.com/en-us/windows/uwp/monetize/manage-app-submissions

## PROVE IT

Start with one thin, real workflow: attach a specific simulator and browser profile to a normal thread, capture the simulator screen, upload it through an unfamiliar local web app, and open the resulting draft in the correct profile. Then extend the same implementation through native desktop handoff, teaching a Quick Action, cross-device comparison, outcome breakpoints, and resumable monitoring. Keep each milestone usable.

Build a repeatable evaluation around the mistakes that would make me turn this feature off: typing into my editor, choosing my Personal account, operating the wrong simulator, clicking through a takeover, uploading the wrong artifact, submitting twice after a disconnect, or reporting success before the result exists. Include a canvas control, an unfamiliar app with no connector, and a flow crossing three surfaces. Use disposable fixtures for development and publication tests. Follow the repo’s desktop-launch rules.

Measure correct task completion, wrong-target actions, foreground interruptions, recovery after intervention, duplicate effects, and elapsed time against the existing implementation. Record which tests ran against real operating systems and devices. Where a platform is unavailable, finish its independent implementation and tests and state exactly what still needs live verification. Make comparative claims only where evidence supports them.

Exercise product judgment. If research or hands-on testing reveals a more useful interaction than one described here, pursue it and explain the tradeoff. Keep going beyond the architecture proposal. Deliver working code, verification results, and a short demo sequence I can try. The bar is that I can hand Tabs a messy task spanning several real tools, keep using my computer, correct it with one gesture, and trust where it lands.
