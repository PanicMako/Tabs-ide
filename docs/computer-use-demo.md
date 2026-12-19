# Try computer use in Tabs

This is a short demo you can follow on your own Mac. The trial logs, timings, log links and regression notes are in [computer-use-evidence.md](computer-use-evidence.md). The first-run checklist and the live checks still open are in [computer-use-acceptance.md](computer-use-acceptance.md).

## Try a selection, then a window

This exercise needs only Tabs and a text editor. Use a disposable document.

1. Enable **Settings → Labs → Computer use** and choose **Tabs**. Open two editor windows with the same title. Put different sample text in each.
2. Highlight one sentence in the first window. In chat choose **Desktop window → Selected text**. Check the title, position and size, then choose **Review selection**. The same picker is available under **Quick Actions → More actions → Add to conversation → Desktop window**.
3. Confirm that the preview shows only the sentence you highlighted and choose **Add to draft**. Change the original sentence in the editor. Send `Suggest a shorter version of the attached sentence.` The agent should see the original copy in `Selected text.txt`. Neither editor has been shared.
4. Now choose **Desktop window → Window access**, select the first editor, turn on **Read only** and choose **Attach read-only**. The grant covers the whole window immediately. Send `@computer Read this window and tell me which sentence changed. Leave the document untouched.` Check that both documents stay as you left them.
5. Choose **Stop agent**. To try **Codex native**, select it under **Preferred controller** in Settings. In a Codex conversation, send `@computer Open Calculator and check what 183 × 24 equals.` Codex handles its own approvals. Check the visible result against **4,392**. If Tabs can’t confirm the plugin, the composer offers the window picker. The old editor stays stopped.

The [computer use guide](../tabs-app/docs/user/computer-use.md) covers background edits, physical input, image checks and returning control after a correction.

## Prerequisites

- A Mac with Xcode and an iOS Simulator runtime. Boot an iPhone simulator. `xcrun simctl list devices available` lists simulator UDIDs.
- For Android, install **Platform-Tools**, **Android Emulator**, and **Command-line Tools (latest)**. Boot a Chrome-equipped Android emulator. `adb devices -l` lists its serial, and `adb -s <serial> shell pm path com.android.chrome` confirms Chrome is installed. Set `ANDROID_HOME` if the SDK is in a custom location.
- Tabs desktop with Codex signed in. From a prepared checkout in `tabs-app`, run `bun run dev:desktop`. See [desktop setup](../tabs-app/README.md#run-the-desktop-app).
- In **Settings → Browser Profiles**, enable **Let agents use the browser**. Create disposable **Work** and **Personal** profiles, and set **New tabs use profile** to **Work**.
- In **Settings → Devices**, enable **Let agents use devices?** In the Device panel, choose **Install and start** or **Use hub**, then **Finish setup**, then **Refresh devices**.
- Start a fresh Codex thread for each run.

Use disposable accounts and data only. Fixture drafts stay in memory and are discarded when the fixture stops.

For the first time you attach a device screenshot to a Work draft, see [Device screenshot to draft](computer-use-evidence.md#device-screenshot-to-draft).

## Short desktop demo

This takes about 10–15 minutes once Tabs and both devices are running. Detail: [Checkout comparison](computer-use-evidence.md#checkout-comparison).

1. From `tabs-app`, run `bun apps/server/scripts/fixtures/deviceDraft.ts --verify-checkout` and keep it running. In a Work tab, open the printed `/Work` URL and choose **Guest checkout QA checklist**.
2. On the iPhone simulator, open `http://127.0.0.1:PORT/checkout/ios` in Safari. On the Android emulator, open `http://10.0.2.2:PORT/checkout/android` in Chrome. Replace `PORT` with the fixture's printed port.
3. Attach the Work tab and both Device tabs to the conversation. Approve the Work page for the thread.
4. Ask Tabs to compare guest checkout through **Review order** on both devices. Ask it to pause if the USD totals differ and to save both screenshots to the checklist. Check the devices, app IDs and draft in the review, then choose **Approve**.
5. When the comparison pauses, choose **Open first difference · Step 2**. Confirm **USD 20.00** on the iPhone and **USD 22.00** on Android.
6. Choose **Open live** for the Android device, then **My turn**. Tap **Apply demo discount**, then choose **Resume replay**. The replay should finish at **Review order**. Leave **Place demo order** alone.
7. Choose **Open draft**. Its status line should say the draft is verified. Check the original QA notes and both screenshots.
8. In the separate Personal profile, open the fixture's `/Personal` page, then the saved draft and image URLs. Each should return HTTP 404.
9. Restart Tabs with the fixture running, reopen the draft from the original conversation, and confirm both hashes still match. Press Ctrl+C in the fixture to print its summary. `checkoutVerification.passed` should be true.

## Correct one click

Use this when an agent is about to act on a page and you want to show it a better step.

1. In a companion browser tab, choose **Browser tools → Allow this thread to use this tab**.
2. Choose **My turn**. The agent's input to that tab pauses.
3. Click the intended control. Review the detected label and group, optionally describe the difference, and choose **Return to agent**.

Tabs queues a continuation in the original thread, even if the earlier turn has ended.

**Mod+Alt+Shift+Y** gives **My turn** on the active agent target. **Mod+Alt+Shift+X** requests Stop in the open conversation. When you select physical input in the window picker, look for **Cmd+Option+Shift+X** on Mac or **Ctrl+Alt+Shift+X** on Windows and Linux. If registered, it can revoke physical input across the local Tabs desktop even with another app in front. If the shortcut is unavailable, use **Stop agent** in Tabs. When the title bar shows physical input activity, its square Stop button ends the displayed window grant. Use Codex’s own controls for Codex native.

Detail: [Correct one click](computer-use-evidence.md#correct-one-click).

## Teach a Quick Action

1. Open the fixture's Work home page in a project browser tab and follow **Monthly QA report**. In the Browser capture menu, choose **Record issue or Quick Action**.
2. Click **Export selected rows**, enter `November` as the reporting month, and click **Attach report to draft**. Stop recording. Name the action **Attach monthly report**, check the suggested `report_month` parameter, pick the visible CSV link as the result, enter `qa-report-{report_month}.csv` as the expected filename, and save.
3. Reload the report page and change the selected rows. In the same conversation, ask "Run my Attach monthly report Quick Action." Choose **Review Quick Action** in the work log, select the Work tab, enter `December`, and approve one run.

Detail: [Quick Actions](computer-use-evidence.md#quick-actions).

## Record and replay across devices

1. Open both devices in one thread. In the iPhone Device panel, choose **Compare devices**, enter `com.apple.mobilesafari`, and choose **Start demonstration**. Tap **Checkout as guest**, **Continue** and **Place demo order** on the live iPhone screen, waiting for each step to record.
2. Finish recording. Approve the Pixel and its Chrome package (`com.android.chrome`). Turn on the total comparison for both sides in USD, then replay. The comparison pauses before **Place demo order** at the total mismatch.
3. In the Work browser tab, choose **Browser tools → Attach both first-difference screenshots**, then send the attachment to save once and verify both hashes after reload.
4. On the Android device tab, choose **My turn**, tap **Apply demo discount**, check that the total reads $20, and choose **Resume replay**. Tabs should place one demo order.

Replay pauses before any consequential tap unless the same kind of tap was in the recording you approved.

Detail: [Checkout comparison](computer-use-evidence.md#checkout-comparison).

## Upload breakpoint and Submit recovery

1. From `tabs-app`, run `bun apps/server/scripts/fixtures/browserSubmission.ts --staged-upload --idempotent-submit`. Open the printed Work URL in the Work profile and approve thread access. In **Fixture controls**, turn on the replacement warning, then use **Build package** to pick a small disposable file.
2. Ask the thread to arm the replacement breakpoint for the staged upload. When it pauses, choose **Open draft**, clear the warning, and choose **Return to agent**. Ask the thread to check the workflow again, then choose **Approve one upload**. Tabs checks the file and the warning again before it uploads.
3. After **Uploaded** appears, the next Submit needs its own approval.
4. On ordinary sites, Tabs leaves Submit to you. Click the site's Submit yourself, then choose **Check submission status**. Tabs accepts only a status shown after the click, on the same draft ID. If the reply is lost, press **It didn't send** or **It sent** to release an uncertain Submit or Upload.

Submit keys are an opt-in convention. A site adds `data-tabs-submit-idempotency` to its form, with one hidden `submission_key` input, and Tabs then checks it on Submit. Ordinary sites do not need it.

Detail: [Upload and Submit workflows](computer-use-evidence.md#upload-and-submit-workflows).

## Attach terminals, toolbar apps and native windows

- **Terminals.** Drag a terminal session into the composer, or focus it and choose **Use this in thread** in Quick Actions. Ask for a command, then click **Review terminal input** in the work log. Check the session, directory, text and Enter, then approve. Approval expires when you type, when the session restarts, or when a different program runs. Expired requests offer **Ask the agent again**.
- **Toolbar apps.** Drag a project toolbar button into the composer. Clicking the sent attachment returns to that tab.
- **Native windows.** Turn on **Settings → Labs → Computer use**. To try Tabs, choose **Desktop window**, select a disposable window and choose **Allow and attach**. Start the message with `@computer`. To try Codex native, select it in Settings and name the app in a new Codex task without attaching a window. See [Computer use](../tabs-app/docs/user/computer-use.md) for permissions, handoffs and how to read the result. Windows native control is in preview. Wayland window capture and physical input remain unavailable.

Detail: [Attachments, terminals and native windows](computer-use-evidence.md#attachments-terminals-and-native-windows).

## Platform coverage

| Platform | Exercised | Still needs a live trial |
| --- | --- | --- |
| macOS 27.2.1 | An iPhone 16 simulator supplied a PNG. Two same-title AppKit windows took scoped background clicks, and refusals were verified. | Screen Recording granted, physical input, multiple monitors, full Electron conversation |
| Linux X11 | Debian 13 VM with GTK, Qt, Xvfb and two virtual Xorg outputs. Tests covered background edits, one-time reviews, long selections, capture, Stop during a drag and a foreground click below 1,420 rows. | Physical mixed-scale displays, full Electron conversation |
| Linux Wayland | Weston and Sway in a VM. One background click each, and ScreenCast detected on Sway. | Live graphical desktops and more compositors. Physical input and capture are unavailable. |
| Windows (Preview) | Guard tests and simulations passed. The runtime parsed and its pinned asset staged. | Live UI Automation, mixed DPI, protected windows, physical input, capture, full Electron conversation |
| Android | A Pixel 7 emulator replayed an iPhone demonstration. Both frozen PNGs reached the Work draft. | Electron rendering of the Android stream, physical devices |

Detail: [Native platforms](computer-use-evidence.md#native-platforms).

## Other checks

- [Signed-in Google and account changes](computer-use-evidence.md#signed-in-google-and-account-changes): Google sign-in, Figma frames and account changes.
- [Partner Center status lookup](computer-use-evidence.md#partner-center-status-lookup): checking a submission status in Partner Center.
- [Local evaluation](computer-use-evidence.md#local-evaluation) and [Verification from this checkout](computer-use-evidence.md#verification-from-this-checkout): benchmarks and test commands.
- [Reference points and Codex benchmark protocol](computer-use-evidence.md#reference-points-and-codex-benchmark-protocol): how to run the paired desktop comparison.
