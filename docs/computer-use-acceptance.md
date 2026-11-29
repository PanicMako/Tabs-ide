# Tabs computer-use acceptance

## Evidence levels

- No run so far used the Tabs desktop app with a model choosing actions.
- The strongest runs used real emulators with the production server services and a standalone Chromium.
- "Agent-led" runs used scripted tool calls, not a model choosing actions.
- The paired Codex desktop benchmark has not been run. Only a tool-inventory probe exists.
- The workspace runs skipped tests: 46 on the server and 35 on the desktop.
- Automated evidence predates the latest fixes and needs re-running before it counts as current.

Full results and log links are in [computer-use-evidence.md](computer-use-evidence.md).

## First run on this Mac

1. From `/Users/rushil.dev/Desktop/tabs/tabs-app` run `bun run dev:desktop` if Tabs is closed. To use the prepared Pixel in the same session, start with the [Android environment below](#use-the-prepared-pixel). The changes are in the local `chore/sync-vscode-1.148.0` checkout.
2. If Codex reports a revoked token, open **Settings → Providers → Codex → Connection**. Choose **Sign out**, wait for the command to finish, and close the dialog. Choose **Sign in**, finish the browser authorization, and close the dialog. Wait for **Authenticated**.
3. In **Settings → Browser Profiles**, enable **Let agents use the browser** and select a disposable **Work** profile under **New tabs use profile**. Enable **Agents can use devices** in **Settings → Devices**. Start a fresh Codex conversation.
4. In the right companion pane, open **Device → Tabs QA iPhone 16**. If it is missing, choose **Refresh devices**. Check that the screen and its controls fit when you narrow the pane. You can close the floating Git card with its own **×**. The **Toggle workspace actions** button brings it back.
5. In that same right pane, select the globe icon to open a companion browser tab. Check that its profile is **Work**, then visit `http://127.0.0.1:61964/Work`. If the fixture stopped, run `bun apps/server/scripts/fixtures/deviceDraft.ts` from `tabs-app` and use its printed Work URL. Keep the fixture running through reopening.
6. On **QA drafts**, choose **Browser tools → Attach screenshot from → Tabs QA iPhone 16 → Confirm**. Keep the transfer chip in the composer and send this message.

   > Request access to Settings (`com.apple.Preferences`) on the attached iPhone simulator. After I approve, open Settings, attach its screenshot to Device evidence, and save the Work draft once. Take a browser snapshot of the saved draft, reload, and take another. Report the saved SHA-256 from `verifiedScreenshotDraft` when Tabs verifies it.

7. Open **Review device access** in chat. Confirm **Settings** and the QA iPhone, then choose **Approve app access**. After the agent reports a verified save, click the original sent transfer chip. Record the resulting `/draft/…` URL and displayed SHA-256. In the agent’s snapshot result, `verifiedScreenshotDraft.sha256` should match the draft.
8. Reopen the original sent chip after a Tabs restart while the fixture is running. Expect the same draft and SHA-256. In a separate disposable **Personal** browser profile, visit the fixture's `/Personal` URL, then try the saved draft and image URLs. Both should return 404.

If the simulator is shut down, boot **Tabs QA iPhone 16** from Simulator or run `xcrun simctl boot 7B3EDB88-BDD4-4C7C-83F4-14945209BFEF`.

## Use the prepared Pixel

Start from the same local checkout in a zsh terminal. Close any existing Tabs development instance before starting another.

```sh
cd /Users/rushil.dev/Desktop/tabs/tabs-app
source /Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/acceptance-android/environment.zsh
bun run dev:desktop -- --env-mode=loose
```

In the Device panel choose **TabsQAPixel7** (`emulator-5622`). Its **Tabs QA Checkout** app (`dev.tabs.fixture.webcheckout`) is open at the basket. In the two-device prompt and approval, choose that Android app in place of Chrome. It loads the same local checkout in a WebView. The Chrome bundled with this Android image crashed on startup. That claim is not corroborated by [check-checkout.log](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/acceptance-android/check-checkout.log), which shows Chrome launching. The prepared app exposed **Checkout as guest**, **Continue**, and **Apply demo discount**. A live Pixel check read **$22.00** before the discount and **$20.00** afterward, then reopened the basket. [Device discovery](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/acceptance-android/hub-devices.json) · [Pixel control check](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/acceptance-android/web-checkout/verified-controls.json)

If the Pixel has stopped, run the [Pixel launcher](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/acceptance-android/start.zsh) with `zsh` and leave that terminal running. After boot, open **Tabs QA Checkout** from the device app list. If you restarted the fixture on another port, run the [checkout launcher](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/acceptance-android/web-checkout/build-and-open.zsh) with `zsh` and the new port as its argument.

## Finish the live checks

Use the separate checkout fixture at `http://127.0.0.1:61106/Work` for checkout. Open `http://127.0.0.1:61106/checkout/ios` in iPhone Safari. The prepared Pixel app uses `http://10.0.2.2:61106/checkout/android`. If the fixture stops, run `bun apps/server/scripts/fixtures/deviceDraft.ts --verify-checkout` again and use the new port on all three surfaces.

| Trial | Pass condition |
| --- | --- |
| [Agent-led two-device checkout](computer-use-evidence.md#ask-the-agent-to-compare-both-checkouts) | Checkout pauses with **$20.00** on iPhone and **$22.00** on Pixel. Keep typing during replay. Apply the demo discount after **My turn** and resume to **Review order**. Verify one Work save, two matching PNG hashes, preserved draft notes, zero orders, and 404 in Personal. Reopen the draft from the original thread after restarting Tabs. |
| [Record and replay a checkout yourself](computer-use-evidence.md#record-your-own-demonstration) | Tap the iPhone screen in Tabs to record the demonstrated steps. Replay on Pixel, correct the total with **My turn**, and resume. If your recording included **Place demo order**, verify one order per device. |
| [Attachment and correction](computer-use-demo.md#correct-one-click) | Drag an exact Work tab or one of two same-title windows into chat, then reopen it from the sent attachment. Try the keyboard **Use this in thread** path. Correct one Export click with **My turn** and **Return to agent**. The same conversation should continue and save the selected rows. |
| [Quick Action and terminal approval](computer-use-demo.md#teach-a-quick-action) | Save the corrected report export with the month as a parameter. Run it after the UI rearranges and verify the downloaded CSV. Propose `pwd` in an attached disposable terminal, approve its exact session, and check that only that terminal runs it. |
| [Upload breakpoint and Submit recovery](computer-use-demo.md#upload-breakpoint-and-submit-recovery) | With the replacement warning visible, expect zero uploads. Clear it, review one file and verify **Uploaded**. On the separate dropped-reply fixture, check the original Work receipt for **Submitted** and confirm one applied submission and zero Personal effects. |
| [Google Work profile](computer-use-evidence.md#check-signed-in-google-in-work) | Approve one disposable document. Changing the document or account requires fresh approval. |
| [Figma](computer-use-evidence.md#create-an-editable-figma-frame) | Approve one write to a disposable design. Reopen the exact editable frame from chat. |
| [Partner Center](computer-use-evidence.md#partner-center-status-lookup) | Approve a read of one disposable submission. Check the reported raw status and reopen the original Work draft. |
| [macOS native fixture](computer-use-evidence.md#native-smoke-fixtures) | Verify authorized Retina capture and foreground input. With displays at different scales, move the same window and check that the earlier coordinates are rejected. |
| [Windows native fixture (Preview)](computer-use-evidence.md#native-smoke-fixtures) | Verify live UI Automation, foreground input, scoped capture, capture refusal, and moving the window between monitors with different DPI. |
| [Linux native fixture](computer-use-evidence.md#native-smoke-fixtures) | In a graphical X11 session with two displays at different scales, verify refusal after moving the selected window. The live Xorg fixture already exercised stale geometry on two virtual outputs. |
| [Paired Codex desktop benchmark](computer-use-evidence.md#reference-points-and-codex-benchmark-protocol) | Run matching export, checkout and submission tasks in both desktop products. Record verified artifacts, wrong targets, duplicate effects, unprompted focus losses, and time from correction to receipt. Record missing controls when the product cannot run a scenario. |

## Automated evidence

The results below predate the latest fixes. Re-run them before relying on them. The detailed narratives are in [computer-use-evidence.md](computer-use-evidence.md).

The simulator capture supplied a 3,176,741-byte PNG. The registered tool and Chromium adapter saved one Work draft, verified its SHA-256 after reload, and checked Personal isolation in 1.143 seconds from capture to verification. This ran with a real iPhone simulator and a fixture browser host. Opening the result in the signed-in Tabs desktop conversation is part of the run above. [Simulator transfer](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-simulator-to-work.log)

The browser host separately verified a **244,292-byte** Settings screenshot from the real simulator in **959 ms** after capture. The Chromium adapter saved one Work draft and returned HTTP 404 for both the draft and PNG in Personal. With the printed digest unchanged, Tabs rejected a substitute PNG before verification and again after recreating the browser host. Restoring the original bytes reopened the exact draft. [Single screenshot and re-entry](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/live-single-screenshot-reopen.log)

A repeat added the agent’s text-only verification signal. The real iPhone simulator supplied a **245,152-byte** PNG. All 241 Chromium host tests passed, including withholding the receipt for a different thread, a changed PNG, or a missing bookmark. The registered MCP tool preserved the receipt in text-only mode. [Simulator and host tests](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/single-screenshot-agent-receipt-live.log)

The live Safari and Chrome checkout passed in **31.4 seconds** after boot on the iPhone and Pixel emulators. Replay paused at the total mismatch, accepted one correction, and saved both PNGs with the original Work notes. Personal returned 404 for the draft and both images. Neither device placed an order. The production Device service and registered tools ran against the real emulators. Standalone Chromium supplied the Work and Personal profiles. [Live checkout report](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/live-browser-checkout/README.md)

The prepared Pixel app also passed through the registered Tabs tools with iPhone Safari in **33.3 seconds** after boot. After opening the Pixel app, Tabs rechecks once if the initial accessibility tree is empty or lacks the expected total. Replay reached the step 2 total mismatch in **6.1 seconds**, saved two verified PNGs and the original notes to one Work draft, then completed both steps after one discount tap. Personal received 404 for the draft and both PNGs. Neither device placed an order. This used the real emulators and a standalone Chromium profile fixture. [Prepared Pixel replay](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/acceptance-replay/final/result.json)

In a Debian 13.8 graphical guest, the X11 runtime preserved the sibling window’s focus during a **156 ms** background click, captured a **322 × 185** PNG, refused capture over a protected field, and refused covered input. A nested Weston desktop accepted one scoped AT-SPI click in **84 ms** on the repeat run, with zero sibling effects or focus changes. It reported that window capture and physical input were unavailable and refused both operations. [X11 result](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/graphical-linux-x11-result.json) · [Wayland result](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/graphical-linux-wayland-result.json)

The device stream client received the screen configuration from the real iPhone helper in 407 ms and reported touch ready. The installed hub sends `0x82` for that frame. Tabs now uses that tag for the touch status. The probe ran against the disposable simulator and loopback hub. [Live device socket](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-live-ios-touch-readiness.log)

The production Tabs proxy and session store passed a separate loopback check with the same simulator. The Device client received the real screen configuration in 302 ms. The fixture denied the first Home command and Settings stayed in front. After the fixture allowed input, a second Home command opened SpringBoard in 925 ms. Missing and revoked sessions received HTTP 401 for new socket upgrades. A read-only session received HTTP 403. The test supplied a fixture host and input policy to the proxy. [Authenticated socket run](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/authenticated-ios-touch-and-input.log) · [Probe](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/verify-authenticated-ios-touch.mjs)

A repeat revoked the operator session while the Device socket was open. The client saw the socket close in 3 ms and a new connection was refused. The two-session regression also verified that another authorized socket stays connected and can still exchange frames. [Live revocation run](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/authenticated-ios-device-revocation.log) · [Regression](../tabs-app/apps/server/src/device/DeviceHubProxy.test.ts)

With the real MJPEG feed and control socket open together, revocation ended video in **6 ms** and closed the socket in **7 ms**. Both new requests returned HTTP 401. The HTTP regression verified that ending the response released the upstream stream and that revoking another session left it running. [Live video and input run](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/authenticated-ios-device-video-revocation.log) · [Probe](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/verify-live-device-video-revocation.mjs)

The matched Chromium export fixture verified **3/3** selected-row CSVs with **zero** wrong exports. The original locator verified **1/3** and made **two** wrong exports. Both had zero duplicate saves and Personal exports. The current fixture took **327 ms** across three trials, with **102–113 ms** from scripted correction to first receipt. These clocks exclude human and model time. [Export comparison](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-browser-target-benchmark.log)

The desktop build and all 16 workspace typecheck tasks passed. The 80-test Chromium renderer run covered device replay, browser handoff, Quick Actions, and in-app Codex recovery. The native runtime suite passed 105 tests, including PowerShell simulations. The six-case checkout fixture passed with the real Codex app-server transport on the agent-led cases and Chromium adapters for the devices and browser. [Desktop build](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-desktop-build.log) · [Typecheck](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-typecheck.log) · [Renderer](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-renderer-browser-tests.log) · [Native runtime](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-native-runtime-tests.log) · [Codex checkout](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-codex-checkout.log)

The full workspace rerun passed **all 18 tasks**, including 8,804 server tests and 2,593 web tests. The migration tests now cover Relay Notebook migration 62, and the legacy terminal test double keeps signals inside the fixture. All 32 conversation browser tests also passed, including opening the companion pane and toggling the workspace rail. Workspace formatting still reports five existing issues outside these changes. [Workspace tests](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-workspace-tests-rerun.log) · [Conversation renderer](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-chat-browser-tests.log) · [Formatting](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/overnight-workspace-check.log)

After adding the agent’s screenshot receipt, the full workspace passed **all 18 tasks**, including **8,806 server** and **2,593 web** tests. The desktop build, 16 typecheck tasks, and 27 focused MCP tests passed. [Workspace rerun](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/single-screenshot-agent-receipt-workspace-final.log) · [Desktop build](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/single-screenshot-agent-receipt-build.log) · [Typecheck](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/single-screenshot-agent-receipt-typecheck.log) · [MCP tests](/Users/rushil.dev/.t3/scratch/2026-11-25-goal-build-the-next-generation-8475d360/single-screenshot-agent-receipt-mcp-final.log)
