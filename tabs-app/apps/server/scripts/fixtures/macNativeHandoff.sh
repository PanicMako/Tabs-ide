#!/bin/bash
# Run from tabs-app on macOS with Accessibility permission for the terminal.
# TABS_QA_REQUIRE_CAPTURE=1 requires Screen Recording for the capture trial.
# TABS_QA_PHYSICAL=1 prompts you to focus the exact fixture for a physical click, Space, and intercepted secure-field checks.
# TABS_QA_MIXED_SCALE=1 prompts you to move the exact fixture to a display with different scale.
set -eu
probe_dir=$(mktemp -d)
trap 'rm -rf "$probe_dir"' EXIT
bundle="$probe_dir/TabsNativeGuardFixture.app"
mkdir -p "$bundle/Contents/MacOS"
cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.tabs.native-guard-fixture</string>
<key>CFBundleName</key><string>TabsNativeGuardFixture</string>
<key>CFBundleExecutable</key><string>TabsNativeGuardFixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
PLIST
cat > "$probe_dir/Fixture.swift" <<'SWIFT'
import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.finishLaunching()
let window = NSWindow(contentRect: NSRect(x: 150, y: 140, width: 420, height: 220),
                      styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "Tabs Native Guard Fixture"
window.isReleasedWhenClosed = false
let button = NSButton(title: "Save test item", target: nil, action: nil)
button.frame = NSRect(x: 20, y: 50, width: 160, height: 36)
class Controller: NSObject {
    @objc func save(_ sender: NSButton) {
        sender.title = sender.title == "Saved test item" ? "Corrected test item" : "Saved test item"
    }
    @objc func saveSibling(_ sender: NSButton) {
        sender.title = "Saved sibling item"
    }
    @objc func exportReport(_ sender: NSButton) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.75) {
            sender.title = "Report ready"
        }
    }
}
let controller = Controller()
button.target = controller
button.action = #selector(Controller.save(_:))
window.contentView?.addSubview(button)
let cover = NSButton(title: "Cover test item", target: controller, action: #selector(Controller.saveSibling(_:)))
cover.frame = button.frame
let ordinary = NSTextField(frame: NSRect(x: 20, y: 150, width: 180, height: 28))
ordinary.setAccessibilityLabel("Fixture text field")
ordinary.stringValue = "fixturetext"
// NSTextView owns its selection even without the key window's shared field editor.
let excerpt = NSTextView(frame: NSRect(x: 20, y: 95, width: 180, height: 48))
excerpt.isRichText = false
// AppKit can advertise a missing AXIdentifier as a generic AX error.
// Use an identifiable editor. The adapter rejects an unreadable identity.
excerpt.setAccessibilityIdentifier("fixture-excerpt")
excerpt.setAccessibilityLabel("Fixture excerpt")
// Put the selected range beyond the whole-field read limit and after surrogate pairs.
excerpt.string = String(repeating: "Draft 💡\n", count: 2_000) + "Private opening 💡東京📊\n2 / 大阪📊\n3 private tail"
let exportButton = NSButton(title: "Export report", target: controller, action: #selector(Controller.exportReport(_:)))
exportButton.frame = NSRect(x: 214, y: 150, width: 180, height: 36)
let toggle = NSButton(checkboxWithTitle: "Include headers", target: nil, action: nil)
let section = NSView(frame: NSRect(x: 216, y: 104, width: 180, height: 30))
section.setAccessibilityElement(true)
section.setAccessibilityRole(.group)
section.setAccessibilityLabel("Report A")
toggle.frame = section.bounds
section.addSubview(toggle)
let secure = NSSecureTextField(frame: NSRect(x: 20, y: 100, width: 180, height: 28))
secure.setAccessibilityLabel("Fixture password field")
secure.stringValue = "fixture-only-password"
window.collectionBehavior = [.canJoinAllSpaces, .stationary]
window.orderBack(nil)
let sibling = NSWindow(contentRect: NSRect(x: 620, y: 140, width: 320, height: 220),
                       styleMask: [.titled, .closable], backing: .buffered, defer: false)
sibling.title = window.title
sibling.isReleasedWhenClosed = false
let siblingButton = NSButton(title: "Save test item", target: controller, action: #selector(Controller.saveSibling(_:)))
siblingButton.frame = button.frame
sibling.contentView?.addSubview(siblingButton)
sibling.collectionBehavior = window.collectionBehavior
sibling.orderBack(nil)
// Expose both fixture windows even when AppKit's default AXWindows omits a background window.
app.setAccessibilityWindows([window, sibling])

// Change the fixture without raising it. Only set field focus in the key window.
let marker = URL(fileURLWithPath: CommandLine.arguments[2])
Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { _ in
    if let request = try? String(contentsOf: marker, encoding: .utf8) {
        if request == "move" {
            window.setFrameOrigin(NSPoint(x: window.frame.minX + 40, y: window.frame.minY))
        } else if request == "correct" {
            button.performClick(nil)
            try? siblingButton.title.write(to: marker.appendingPathExtension("sibling"), atomically: true, encoding: .utf8)
        } else if request == "cover" {
            window.contentView?.addSubview(cover, positioned: .above, relativeTo: button)
        } else if request == "uncover" {
            cover.removeFromSuperview()
        } else if request == "protect" {
            window.contentView?.addSubview(secure)
        } else if request == "unprotect" {
            secure.removeFromSuperview()
        } else if request == "show-excerpt" || request == "restore-excerpt" {
            if request == "show-excerpt" { window.contentView?.addSubview(excerpt) }
            excerpt.setSelectedRange((excerpt.string as NSString).range(of: "東京📊\n2"))
        } else if request == "select-entire-excerpt" {
            excerpt.setSelectedRange(NSRange(location: 0, length: excerpt.string.utf16.count))
        } else if request == "change-excerpt" {
            excerpt.setSelectedRange((excerpt.string as NSString).range(of: "大阪📊\n3"))
        } else if request == "hide-excerpt" {
            excerpt.removeFromSuperview()
        } else if request == "show-report" {
            window.contentView?.addSubview(ordinary)
            window.contentView?.addSubview(exportButton)
            window.contentView?.addSubview(section)
        } else if request == "switch-report" {
            section.setAccessibilityLabel("Report B")
        } else if request == "complete-early" {
            ordinary.stringValue = "Report already published"
        } else if request == "start-draft" {
            ordinary.stringValue = String(repeating: "x", count: 120) + "a"
        } else if request == "revise-draft" {
            ordinary.stringValue = String(repeating: "x", count: 120) + "b"
        } else if request == "hide-report" {
            ordinary.removeFromSuperview()
            ordinary.stringValue = "fixturetext"
            exportButton.removeFromSuperview()
            section.removeFromSuperview()
        } else if (request == "focus-text" || request == "select-text") && app.isActive && window.isKeyWindow {
            window.contentView?.addSubview(ordinary)
            if window.makeFirstResponder(ordinary) {
                ordinary.currentEditor()?.selectedRange = NSRange(location: "fixture".utf16.count,
                    length: request == "select-text" ? "text".utf16.count : 0)
            }
        } else if request == "focus-secure" && app.isActive && window.isKeyWindow {
            window.contentView?.addSubview(secure)
            window.makeFirstResponder(secure)
        }
        try? FileManager.default.removeItem(at: marker)
    }
}
let pid = ProcessInfo.processInfo.processIdentifier
try? String(pid).write(toFile: CommandLine.arguments[1], atomically: true, encoding: .utf8)
app.run()
SWIFT
swiftc "$probe_dir/Fixture.swift" -o "$bundle/Contents/MacOS/TabsNativeGuardFixture" || exit
codesign --force --sign - "$bundle" >/dev/null 2>&1 || exit
trap 'if test -s "$probe_dir/id"; then kill "$(cat "$probe_dir/id")" 2>/dev/null || true; fi; rm -rf "$probe_dir"' EXIT
open -g -n "$bundle" --args "$probe_dir/id" "$probe_dir/correct" || exit
for ((wait_try = 0; wait_try < 75; wait_try++)); do
  if test -s "$probe_dir/id"; then break; fi
  sleep 0.1
done
test -s "$probe_dir/id" || exit 1
sleep 0.8
TABS_NATIVE_FIXTURE_PROBE_PID=$(cat "$probe_dir/id")
export TABS_NATIVE_FIXTURE_PROBE_PID
export TABS_NATIVE_FIXTURE_CORRECTION="$probe_dir/correct"
bun - <<'JS'
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ComputerUseError } from "./apps/server/src/computerUse/ComputerUseError.ts";
import { make as makeComputer } from "./apps/server/src/computerUse/ComputerUseService.ts";
import { JXA_RUNTIME } from "./apps/server/src/computerUse/jxaScript.ts";
import { parseKeySpec } from "./apps/server/src/computerUse/keySpec.ts";
import { NativeWindows } from "./apps/server/src/computerUse/nativeWindows.ts";
import { controlRegion } from "./apps/server/src/computerUse/windowImage.ts";
const server = process.cwd() + "/apps/server";
const Effect = await import(Bun.resolveSync("effect/Effect", server));
const Semaphore = await import(Bun.resolveSync("effect/Semaphore", server));
const pid = Number(process.env.TABS_NATIVE_FIXTURE_PROBE_PID);
const marker = process.env.TABS_NATIVE_FIXTURE_CORRECTION;
async function fixtureAction(action) {
  writeFileSync(marker + ".pending", action);
  renameSync(marker + ".pending", marker);
  for (let attempt = 0; attempt < 40 && existsSync(marker); attempt++) await Bun.sleep(50);
  assert.ok(!existsSync(marker), `The fixture did not apply ${action}`);
}
const fixtureRuntime = JXA_RUNTIME + `
var fixtureRunningApps = runningApps;
runningApps = function () {
  return fixtureRunningApps().filter(function (app) { return Number(app.processIdentifier) === ${pid}; });
};
`;
const noPhysicalInput = "\nmouseEvent = function () { fail('fixture_input_blocked', 'No input was posted.'); };";
const invoke = (op, code = fixtureRuntime) => {
  const result = spawnSync("osascript", ["-l", "JavaScript", "-"], {
    input: code, encoding: "utf8",
    env: { ...process.env, COMPUTER_USE_REQUEST: JSON.stringify({ ...op, pid }) },
    timeout: 12000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout);
};
const listing = invoke({ op: "listWindows" });
assert.ok(listing.permissions?.accessibility, "Grant Accessibility to the terminal to test the fixture");
if (process.env.TABS_QA_REQUIRE_CAPTURE === "1") {
  assert.ok(listing.permissions.capabilities.windowCapture,
    "Grant Screen Recording to the terminal and relaunch it before the required capture trial.");
}
const candidates = listing.windows.filter(window => window.pid === pid);
const bound = candidates.find(window => window.frame.width === 420);
const sibling = candidates.find(window => window.frame.width === 320);
if (!bound || !sibling) {
  const debug = invoke({ op: "listWindows" }, fixtureRuntime.replace(
    "result.windows = chooseWindows();",
    "result.cgFrames = windowRows(req.pid).map(cgFrame); result.axFrames = windowsOf($.AXUIElementCreateApplication(req.pid)).map(axFrame);",
  ));
  throw new Error(`Fixture windows unavailable. ${JSON.stringify(debug)}`);
}
assert.equal(bound.title, sibling.title);
assert.notEqual(bound.id, sibling.id);
console.log(JSON.stringify({ sameTitle: true, selectableFixtureWindows: candidates.length }));
const frontmostPid = () => invoke({}, `
ObjC.import('AppKit');
function run() {
  return JSON.stringify({ pid: Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier) });
}`).pid;
const app = { kind: "window", id: bound.id };
if (frontmostPid() !== pid) {
  const status = invoke({ app, op: "windowFrame", native: { foreground: false } });
  assert.equal(status.frontmost, false);
  assert.notEqual(frontmostPid(), pid);
  console.log(JSON.stringify({ focusCheckedInBackground: true }));
}
const read = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: false } });
if (!read.ok) {
  console.log(JSON.stringify(read));
  process.exit(1);
}
const snapshot = read.snapshot;
assert.equal(snapshot.truncated, false);
// Simulate an AX timeout only while reading this real AppKit window's children.
const partialRuntime = fixtureRuntime.replace(
  "var err = $.AXUIElementCopyAttributeValue(el, $(name), ref);",
  "var err = name === 'AXChildren' && $.CFEqual(el, exactWindow) ? -25204 : $.AXUIElementCopyAttributeValue(el, $(name), ref);",
);
const partial = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: false } }, partialRuntime);
assert.ok(partial.ok);
assert.equal(partial.snapshot.truncated, true);
assert.doesNotMatch(partial.snapshot.treeText, /Save test item/);
console.log(JSON.stringify({ incompleteChildReadDetected: true }));
const match = snapshot.treeText.match(/^\s*(\d+) Button "Save test item"/m);
console.log(JSON.stringify({ exactSnapshot: snapshot.window.key === app.id, frame: snapshot.window.frame, scale: snapshot.scale, buttonFound: !!match }));
if (!match) { console.log(snapshot.treeText); process.exit(1); }
const screenshotPath = marker + ".png";
const captureScope = { foreground: false, frame: snapshot.window.frame, display: snapshot.display, scale: snapshot.scale };
// Resolve a real button through Accessibility even when the host does not grant pixel access.
const index = Number(match[1]);
const buttonTarget = { app, elementIndex: index, maxNodes: 80,
  native: { ...captureScope, elements: { [index]: snapshot.elements[index - 1] } } };
const readField = (before, elementIndex, selectionOnly = false) => invoke({
  app, op: "readText", elementIndex, maxNodes: 80, selectionOnly,
  native: { foreground: false, frame: before.window.frame, title: before.window.title,
    ...(selectionOnly ? { focused: before.elements[elementIndex - 1] } : {}),
    display: before.display, scale: before.scale, elements: { [elementIndex]: before.elements[elementIndex - 1] } },
}, fixtureRuntime + noPhysicalInput);
assert.equal(readField(snapshot, index).code, "unsupported_capability");
const controlProbe = fixtureRuntime + `
snapshot = function (app) { return screenshotControlFrame(app, nativeRequest); };
`;
const bounds = invoke({ ...buttonTarget, op: "snapshot" }, controlProbe);
assert.ok(bounds.ok, JSON.stringify(bounds));
const buttonCrop = controlRegion(snapshot.window.frame, bounds.snapshot);
assert.ok(buttonCrop && buttonCrop.width > 0 && buttonCrop.width < bound.frame.width && buttonCrop.height < bound.frame.height);
const changedControl = invoke({ ...buttonTarget, op: "snapshot",
  native: { ...captureScope, elements: { [index]: "stale" } } }, controlProbe);
assert.equal(changedControl.code, "stale_observation");
console.log(JSON.stringify({ buttonCrop, staleCloseUpRefused: true }));
const captureGuardProbe = fixtureRuntime + `
var realCaptureGuard = checkScreenshotContent;
canCapture = function () { return true; };
checkScreenshotContent = function () {
  realCaptureGuard();
  fail('fixture_capture_guard_passed', 'The content guard passed and capture was not dispatched.');
};
`;
const guardPath = marker + ".guard.png";
const verifyCaptureGuard = () => invoke({ app, op: "screenshot", path: guardPath, native: captureScope }, captureGuardProbe);
const safeGuard = verifyCaptureGuard();
assert.equal(safeGuard.code, "fixture_capture_guard_passed", JSON.stringify(safeGuard));
const capture = invoke({ app, op: "screenshot", path: screenshotPath,
  native: captureScope });
if (listing.permissions.capabilities.windowCapture) {
  assert.ok(capture.ok, JSON.stringify(capture));
  const png = readFileSync(screenshotPath);
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), snapshot.window.frame.width * snapshot.scale);
  assert.equal(png.readUInt32BE(20), snapshot.window.frame.height * snapshot.scale);
  const scoped = invoke({ ...buttonTarget, op: "screenshot", path: marker + ".button.png" });
  assert.ok(scoped.ok, JSON.stringify(scoped));
  assert.deepEqual(controlRegion(snapshot.window.frame, scoped.action.controlFrame), buttonCrop);
} else {
  assert.equal(capture.code, "permission_denied");
  assert.equal(existsSync(screenshotPath), false);
}
assert.equal(existsSync(screenshotPath + ".capture.png"), false);

await fixtureAction("protect");
const protectedRead = invoke({ app, op: "snapshot", maxNodes: 80, native: captureScope });
assert.ok(protectedRead.ok, JSON.stringify(protectedRead));
const secureField = protectedRead.snapshot.treeText.match(/^\s*(\d+) TextField\/SecureTextField.*\(secure\)/m);
assert.ok(secureField, protectedRead.snapshot.treeText);
assert.doesNotMatch(JSON.stringify(protectedRead.snapshot), /fixture-only-password|Fixture password field/);
const secureIndex = Number(secureField[1]);
const protectedText = readField(protectedRead.snapshot, secureIndex);
assert.equal(protectedText.code, "sensitive_field");
assert.doesNotMatch(JSON.stringify(protectedText), /fixture-only-password|Fixture password field/);
const refused = invoke({ app, op: "setValue", value: "fixture-replacement", elementIndex: secureIndex,
  maxNodes: 80, native: { ...captureScope, elements: { [secureIndex]: protectedRead.snapshot.elements[secureIndex - 1] } } });
assert.equal(refused.code, "sensitive_field");
const secureGuard = verifyCaptureGuard();
assert.equal(secureGuard.code, "sensitive_field", JSON.stringify(secureGuard));
assert.equal(existsSync(guardPath), false);
assert.equal(existsSync(guardPath + ".capture.png"), false);
if (listing.permissions.capabilities.windowCapture) {
  const protectedPath = marker + ".protected.png";
  const blocked = invoke({ app, op: "screenshot", path: protectedPath, native: captureScope });
  assert.equal(blocked.code, "sensitive_field");
  assert.equal(existsSync(protectedPath), false);
  assert.equal(existsSync(protectedPath + ".capture.png"), false);
}
await fixtureAction("unprotect");
console.log(JSON.stringify({ secureFieldRedacted: true, secureInputRefused: true, secureReadRefused: true,
  captureGuardPassedOnSafeWindow: true, captureGuardRefusedSecureWindow: true,
  secureCaptureRefused: listing.permissions.capabilities.windowCapture ? true : null }));

// Exercise the native foreground gate while the fixture is behind the editor.
// Intercept the event even if the fixture is brought forward during the run.
const foreground = invoke({ app, op: "click", target: { kind: "point", x: 10, y: 10 },
  button: "left", clickCount: 1, foreground: true, maxNodes: 80,
  native: { foreground: true, frame: snapshot.window.frame, display: snapshot.display, scale: snapshot.scale },
}, fixtureRuntime + noPhysicalInput);
assert.equal(foreground.code, listing.permissions.capabilities.foregroundInput ? "focus_changed" : "permission_denied");
console.log(JSON.stringify({ screenRecording: listing.permissions.screenRecording,
  windowCapture: capture.ok ? "verified" : capture.code,
  foregroundInput: listing.permissions.capabilities.foregroundInput,
  backgroundPhysicalAction: foreground.code }));
const packet = { app, op: "click", target: { kind: "element", index }, clickCount: 1, button: "left", maxNodes: 80, foreground: false,
  native: { foreground: false, frame: snapshot.window.frame, display: snapshot.display, scale: snapshot.scale, elements: { [index]: snapshot.elements[index - 1] } } };
const stale = invoke({ ...packet, native: { ...packet.native, scale: snapshot.scale + 1 } });
const paused = invoke({ ...packet, controlFile: "missing-fixture-control-" + pid });
const result = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: false } });
console.log(JSON.stringify({ stale: stale.code, takeover: paused.code, unchanged: result.snapshot?.treeText.includes("Save test item") }));
if (stale.code !== "stale_observation" || paused.code !== "user_turn" || !result.snapshot?.treeText.includes("Save test item")) process.exit(1);
// Move the disposable window between the tree read and the final layout check.
const moving = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: false } }, fixtureRuntime + `
var fixtureNodeToken = nodeToken;
var fixtureMoveStarted = false;
nodeToken = function (node) {
  if (fixtureMoveStarted) return fixtureNodeToken(node);
  fixtureMoveStarted = true;
  var targetX = axFrame(exactWindow).x + 40;
  if (!$('move').writeToFileAtomicallyEncodingError($(${JSON.stringify(marker)}), true, $.NSUTF8StringEncoding, null))
    fail('fixture_move_failed', 'Could not schedule the fixture window move.');
  for (var attempt = 0; attempt < 40; attempt++) {
    var frame = axFrame(exactWindow);
    if (frame && frame.x === targetX && matchCG(exactWindow, windowRows(${pid}))) return fixtureNodeToken(node);
    sleep(0.05);
  }
  fail('fixture_move_failed', 'The fixture window did not move during the read.');
};
`);
assert.equal(moving.code, "stale_observation", JSON.stringify(moving));
let moved;
for (let attempt = 0; attempt < 5; attempt++) {
  moved = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: false } }).snapshot;
  if (moved?.window.frame.x === snapshot.window.frame.x + 40) break;
  await Bun.sleep(50);
}
assert.ok(moved, "The moved window could not be observed");
assert.equal(moved.window.frame.x, snapshot.window.frame.x + 40);
const staleGeometry = invoke(packet);
assert.equal(staleGeometry.code, "stale_observation");
assert.equal(moved.window.key, snapshot.window.key);
assert.match(moved.treeText, /Save test item/);
console.log(JSON.stringify({ movingSnapshotRefused: moving.code, freshSnapshotMatchesWindow: true }));

let droppedReply;
let loseSiblingClickReply = false;
let siblingDispatches = 0;
const windows = new NativeWindows(
  (request) => Effect.suspend(() => {
    const runtime = request.foreground === true ? fixtureRuntime + noPhysicalInput : fixtureRuntime;
    const result = invoke(request, runtime);
    if (request.op === "click" && request.app.kind === "window" && request.app.id === sibling.id) {
      siblingDispatches++;
      if (loseSiblingClickReply && result.ok) {
        droppedReply = result;
        return Effect.fail(new ComputerUseError({ code: "accessibility_error", message: "Fixture reply lost after input." }));
      }
    }
    return result.ok
      ? Effect.succeed(result)
      : Effect.fail(new ComputerUseError({ code: result.code, message: "Fixture runtime refused the request." }));
  }),
  Semaphore.makeUnsafe(1),
);
const threadId = "native-correction-fixture";
const siblingThreadId = "native-correction-sibling";
const run = Effect.runPromise;
const canTestForeground = listing.permissions.capabilities.foregroundInput;
const current = await run(windows.control({ op: "list", threadId }));
const attached = await run(windows.control({
  op: "attach", threadId, windowId: bound.id, foreground: canTestForeground,
  reviewedWindow: current.windows.find(window => window.id === bound.id),
  replaces: null, foregroundReviewId: current.foregroundReviewId,
}));
const selected = { kind: "attachment", selector: attached.grant.selector };
const occupied = await run(Effect.flip(windows.control({
  op: "attach", threadId: siblingThreadId, windowId: bound.id, foreground: false,
})));
assert.equal(occupied.code, "window_busy");
const attachedSibling = await run(windows.control({
  op: "attach", threadId: siblingThreadId, windowId: sibling.id, foreground: false,
}));
const siblingApp = { kind: "attachment", selector: attachedSibling.grant.selector };
const inspect = { app: selected, op: "snapshot", maxNodes: 80 };
assert.equal((await run(Effect.flip(windows.run(inspect, siblingThreadId)))).code, "window_grant_required");
const click = (app, index) => ({
  app, op: "click", target: { kind: "element", index },
  button: "left", clickCount: 1, foreground: false, maxNodes: 80,
});
const status = windows.control({ op: "status", threadId });
let primaryBefore = await run(windows.run(inspect, threadId));
assert.equal(primaryBefore.snapshot.window.key, bound.id);
if (canTestForeground) {
  const front = frontmostPid();
  assert.ok(front > 0 && front !== pid, "Leave another app in front for the foreground refusal trial.");
  const point = { app: selected, op: "click", target: { kind: "point", x: 10, y: 10 },
    button: "left", clickCount: 1, foreground: true, maxNodes: 80 };
  assert.equal((await run(status)).activity, "background");
  const result = await run(Effect.flip(windows.run(point, threadId, primaryBefore.snapshot.id)));
  assert.equal(result.code, "focus_changed");
  assert.equal((await run(status)).activity, "needs_foreground");
  assert.equal((await run(windows.control({ op: "status", threadId: siblingThreadId }))).activity, undefined);
  primaryBefore = await run(windows.run(inspect, threadId));
  assert.equal((await run(status)).activity, "needs_foreground");
  const hold = await run(windows.control({ op: "take", threadId, selector: selected.selector }));
  assert.equal(hold.grant.mode, "user");
  assert.equal(hold.activity, undefined);
  assert.equal((await run(Effect.flip(windows.run(point, threadId, primaryBefore.snapshot.id)))).code, "user_turn");
  const returned = await run(windows.control({
    op: "resume", threadId, selector: selected.selector, takeoverId: hold.grant.takeoverId,
  }));
  assert.equal(returned.continuationId, undefined);
  assert.equal(returned.activity, undefined);
  assert.equal(frontmostPid(), front);
  assert.match(primaryBefore.snapshot.treeText, /Save test item/);
  primaryBefore = await run(windows.run(inspect, threadId));
  console.log(JSON.stringify({ foregroundActivity: "needs_foreground", exactThread: true,
    preservedOnSnapshot: true, clearedByTakeover: true, backgroundPhysicalDispatch: false }));
}
const movedButton = primaryBefore.snapshot.treeText.match(/^\s*(\d+) Button "Save test item"/m);
assert.ok(movedButton);
const oldClick = click(selected, Number(movedButton[1]));
const frontBefore = frontmostPid();
assert.ok(frontBefore > 0 && frontBefore !== pid, "Leave another app in front for the background input trial.");
const actionAt = performance.now();
const beforeHandoff = await run(windows.run(oldClick, threadId, primaryBefore.snapshot.id));
const backgroundClickMs = Math.round(performance.now() - actionAt);
assert.equal(frontmostPid(), frontBefore);
assert.equal(beforeHandoff.action.delivery, "background");
assert.equal(beforeHandoff.snapshot.window.key, bound.id);
assert.match(beforeHandoff.snapshot.treeText, /Saved test item/);
console.log(JSON.stringify({ delivery: beforeHandoff.action.delivery,
  realMoveGuard: staleGeometry.code, changed: true, backgroundClickMs, foregroundAppUnchanged: true }));

const takeStarted = performance.now();
const taken = await run(windows.control({ op: "take", threadId, selector: selected.selector }));
const takeMs = Math.round(performance.now() - takeStarted);
assert.equal(taken.grant.mode, "user");
assert.equal((await run(Effect.flip(windows.run(oldClick, threadId, beforeHandoff.snapshot.id)))).code, "user_turn");

await fixtureAction("correct");
const seenAt = performance.now();
const resume = { op: "resume", threadId, selector: selected.selector, takeoverId: taken.grant.takeoverId };
const returned = await run(windows.control(resume));
const returnMs = Math.round(performance.now() - seenAt);
assert.equal(returned.grant.mode, "agent");
assert.ok(returned.continuationId);
assert.deepEqual(await run(windows.control(resume)), returned);
assert.equal((await run(Effect.flip(windows.run(oldClick, threadId, beforeHandoff.snapshot.id)))).code, "stale_observation");
const corrected = await run(windows.run(inspect, threadId, undefined, true));
const correctionObservedMs = Math.round(performance.now() - seenAt);
const correctedButton = corrected.snapshot.treeText.match(/^\s*(\d+) Button "Corrected test item"/m);
assert.ok(correctedButton);
assert.match(corrected.handoff, /changed/);
const changedControls = corrected.handoff.match(/current controls include ([\d, ]+)/)?.[1]?.split(", ");
assert.ok(changedControls?.includes(correctedButton[1]), corrected.handoff);
const siblingInspect = { ...inspect, app: siblingApp };
const siblingBefore = await run(windows.run(siblingInspect, siblingThreadId));
assert.equal(siblingBefore.snapshot.window.key, sibling.id);
const siblingMatch = siblingBefore.snapshot.treeText.match(/^\s*(\d+) Button "Save test item"/m);
assert.ok(siblingMatch);
assert.doesNotMatch(siblingBefore.snapshot.treeText, /Corrected test item/);
assert.equal(readFileSync(marker + ".sibling", "utf8"), "Save test item");

const frontBeforeSibling = frontmostPid();
assert.ok(frontBeforeSibling > 0 && frontBeforeSibling !== pid);
const siblingActionAt = performance.now();
const siblingClick = windows.run(click(siblingApp, Number(siblingMatch[1])), siblingThreadId, siblingBefore.snapshot.id);
loseSiblingClickReply = true;
assert.equal((await run(Effect.flip(siblingClick))).code, "accessibility_error");
const siblingClickMs = Math.round(performance.now() - siblingActionAt);
assert.equal(frontmostPid(), frontBeforeSibling);
assert.equal(droppedReply?.action.delivery, "background");
assert.equal(droppedReply.snapshot.window.key, sibling.id);
assert.equal((await run(Effect.flip(siblingClick))).code, "stale_observation");
assert.equal(siblingDispatches, 1);
const siblingAfter = await run(windows.run(siblingInspect, siblingThreadId));
assert.equal(siblingAfter.snapshot.window.key, sibling.id);
assert.match(siblingAfter.snapshot.treeText, /Saved sibling item/);
const primaryAfter = await run(windows.run(inspect, threadId));
assert.match(primaryAfter.snapshot.treeText, /Corrected test item/);
assert.doesNotMatch(primaryAfter.snapshot.treeText, /Saved sibling item/);
await run(windows.revokeThread(threadId));
await run(windows.revokeThread(siblingThreadId));
console.log(JSON.stringify({ exactWindowCorrection: true, independentlyAttached: true,
  duplicateGrantRefused: occupied.code, crossThreadSelectorRefused: true, siblingUnchangedByPrimary: true,
  primaryUnchangedBySibling: true, foregroundAppUnchanged: true, staleClickRefused: true,
  continuationReceipt: true, correctedControl: Number(correctedButton[1]), takeMs, returnMs,
  correctionObservedMs, siblingClickMs,
  lostReplyRetryRefused: true, siblingDispatches }));

// Exercise the same service that backs the model tools. Only the disposable PID
// is visible, and no mouse or keyboard event can be posted in this trial.
await fixtureAction("show-report");
const foregroundBeforeReport = frontmostPid();
const excerptSource = "Draft 💡\n".repeat(2_000) + "Private opening 💡東京📊\n2 / 大阪📊\n3 private tail";
let reportPresses = 0;
let reportObservations = 0;
const computer = await run(makeComputer(async request => {
  assert.ok(["listWindows", "snapshot", "click", "setValue", "readText"].includes(request.op));
  assert.ok(!request.foreground && !request.native?.foreground);
  if (request.op !== "listWindows") assert.equal(request.app.id, bound.id);
  if (request.op === "readText") {
    assert.equal(request.selectionOnly, true);
    if (!request.native.selectionScope) assert.equal(request.native.focused, undefined);
    assert.ok(request.native.elements[request.elementIndex]);
  }
  if (request.op === "click") reportPresses++;
  if (request.op === "snapshot") reportObservations++;
  const reply = invoke(request, fixtureRuntime + noPhysicalInput);
  if (request.op === "snapshot" && request.native?.selectionScope) {
    assert.doesNotMatch(reply.snapshot.treeText, /Draft|Private opening|private tail|東京|大阪|value=/);
    assert.equal(reply.snapshot.elements.filter(Boolean).length, reply.snapshot.selectionElementIndex ? 1 : 0);
  }
  if (request.op === "readText" && reply.ok) {
    const text = reply.fieldText.selectedText;
    assert.ok(text === "東京📊\n2" || text === "大阪📊\n3");
    const start = excerptSource.indexOf(text);
    assert.ok(start > 10_000);
    assert.deepEqual(reply, { ok: true, fieldText: { selectedText: text, fieldLength: excerptSource.length,
      selection: { start, end: start + text.length } } });
  }
  return { stdout: JSON.stringify(reply), stderr: "" };
}, "darwin"));
// Switch to the picker while the editor stays in the background. The
// reviewed copy is the entire response and creates no continuing access.
await fixtureAction("show-excerpt");
const choices = await run(computer.control({ op: "list", threadId }));
const reviewedWindow = choices.windows.find(choice => choice.id === bound.id);
assert.ok(reviewedWindow);
const reviewStart = performance.now();
const preview = await run(computer.control({ op: "reviewSelection", threadId, reviewedWindow }));
const reviewMs = Math.round(performance.now() - reviewStart);
assert.deepEqual(preview, { grant: null, selectionPreview: { windowId: bound.id, text: "東京📊\n2" } });
await fixtureAction("select-entire-excerpt");
const oversized = await run(Effect.flip(computer.control({ op: "reviewSelection", threadId, reviewedWindow })));
assert.equal(oversized.code, "selection_too_long");
assert.doesNotMatch(oversized.message, /private|Draft|東京|大阪|snapshot/i);
await fixtureAction("restore-excerpt");
assert.equal(computer.grant(threadId), undefined);
assert.deepEqual(await run(computer.control({ op: "status", threadId })), { grant: null });
assert.equal(frontmostPid(), foregroundBeforeReport);
console.log(JSON.stringify({ oneTimeSelection: true, reviewMs, noGrant: true, oversizedPreviewRefused: true,
  noPreviewInStatus: true, foregroundAppUnchanged: true }));
const reportGrant = await run(computer.control({ op: "attach", threadId, windowId: bound.id, foreground: false }));
const reportApp = { kind: "attachment", selector: reportGrant.grant.selector };
const find = async (role, label, state, within) => {
  const result = await run(computer.execute({ ...inspect, app: reportApp }, threadId, { control: { role, label, state, within } }));
  assert.equal(result.matchCount, 1, result.tree);
  assert.ok(result.matchingIndexes[0], result.tree);
  return { observationId: result.observationId, index: result.matchingIndexes[0] };
};
// Read the same selection by index through a separate, explicit grant.
assert.ok(foregroundBeforeReport > 0 && foregroundBeforeReport !== pid);
const excerptField = await find("TextArea");
const excerptView = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: false } }).snapshot;
const tooLarge = readField(excerptView, excerptField.index);
assert.equal(tooLarge.code, "unsupported_capability");
assert.equal(tooLarge.fieldText, undefined);
const selectedPage = (field, start) => computer.execute({
  op: "readText", app: reportApp, elementIndex: field.index, maxNodes: 80,
  selectionOnly: true, start, maxCharacters: 3,
}, threadId, { observationId: field.observationId });
const excerptFirst = await run(selectedPage(excerptField, 0));
assert.deepEqual(excerptFirst, { observationId: excerptField.observationId, treeIsDiff: false,
  textPage: { scope: "selection", text: "東京📊", totalCharacters: 5, start: 0, nextStart: 3 } });
const excerptLast = await run(selectedPage(excerptField, excerptFirst.textPage.nextStart));
assert.deepEqual(excerptLast, { observationId: excerptField.observationId, treeIsDiff: false,
  textPage: { scope: "selection", text: "\n2", totalCharacters: 5, start: 3 } });
assert.equal(frontmostPid(), foregroundBeforeReport);
// Only the range changes. The field, value and number of selected characters stay fixed.
await fixtureAction("change-excerpt");
const staleExcerpt = await run(Effect.flip(selectedPage(excerptField, 0)));
assert.equal(staleExcerpt.code, "stale_observation");
assert.doesNotMatch(JSON.stringify(staleExcerpt), /Private opening|private tail|東京|大阪/);
const revisedField = await find("TextArea");
assert.equal(revisedField.index, excerptField.index);
assert.deepEqual((await run(selectedPage(revisedField, 0))).textPage,
  { scope: "selection", text: "大阪📊", totalCharacters: 5, start: 0, nextStart: 3 });
await fixtureAction("hide-excerpt");
assert.equal(frontmostPid(), foregroundBeforeReport);
console.log(JSON.stringify({ backgroundIndexedSelection: true, unicodePages: 2,
  sourceFieldUnits: excerptSource.length, nativeExcerptOnly: true, wholeFieldRefused: true,
  staleRangeRefused: true, newRangeConfirmed: true, foregroundAppUnchanged: true }));
const input = await find("TextField", "Fixture text field");
const written = await run(computer.execute({
  op: "setValue", app: reportApp, value: "Résumé — 東京", elementIndex: input.index, maxNodes: 80,
}, threadId, { observationId: input.observationId }));
assert.equal(written.delivery, "background");
assert.equal(written.verificationState, "verified", written.verification);
assert.match(written.tree, /Résumé — 東京/);
// The window, identity, geometry and rendered prefix all stay the same.
// A human edit after observation must win over the pending replacement.
await fixtureAction("start-draft");
const draft = await find("TextField", "Fixture text field");
const draftView = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: false } }).snapshot;
assert.match(draftView.treeText, /x{100}\.\.\./);
const completeDraft = readField(draftView, draft.index);
assert.deepEqual(completeDraft, { ok: true, fieldText: { value: "x".repeat(120) + "a" } });
await fixtureAction("revise-draft");
const changedDraft = readField(draftView, draft.index);
assert.equal(changedDraft.code, "stale_observation");
assert.equal(changedDraft.fieldText, undefined);
const staleWrite = await run(Effect.flip(computer.execute({
  op: "setValue", app: reportApp, value: "outdated replacement", elementIndex: draft.index, maxNodes: 80,
}, threadId, { observationId: draft.observationId })));
assert.equal(staleWrite.code, "stale_observation");
const preserved = await run(computer.execute({ ...inspect, app: reportApp }, threadId));
assert.match(preserved.tree, /x{100}\.\.\./);
assert.doesNotMatch(preserved.tree, /outdated replacement/);
// The app changes reports without moving, replacing or relabeling the checkbox.
const previous = await find("CheckBox", "Include headers", "unchecked", "Report A");
await fixtureAction("switch-report");
const wrongReport = await run(Effect.flip(computer.execute(click(reportApp, previous.index), threadId, {
  observationId: previous.observationId,
})));
assert.equal(wrongReport.code, "stale_observation");
const refusedPresses = reportPresses;
const checkbox = await find("CheckBox", "Include headers", "unchecked", "Report B");
assert.equal(checkbox.index, previous.index);
const checked = await run(computer.execute(click(reportApp, checkbox.index), threadId, {
  observationId: checkbox.observationId,
  expect: { control: { label: "Include headers", state: "checked" } },
}));
assert.equal(checked.verificationState, "verified", checked.tree);
const alreadyChecked = await run(Effect.flip(computer.execute(click(reportApp, checkbox.index), threadId, {
  observationId: checked.observationId,
  expect: { control: { label: "Include headers", state: "checked" } },
})));
assert.match(alreadyChecked.message, /already holds/);
assert.equal(reportPresses - refusedPresses, 1);
// Completion elsewhere in the app must prevent a duplicate press even when
// the original button, its title and the window geometry have not changed.
const pendingExport = await find("Button", "Export report", "enabled");
const incompleteStart = await run(Effect.flip(computer.execute(click(reportApp, pendingExport.index), threadId, {
  observationId: pendingExport.observationId, expect: { text: "Report already published" },
})));
assert.match(incompleteStart.message, /partial view.*No input was sent/);
assert.equal(reportPresses - refusedPresses, 1);
await fixtureAction("complete-early");
const completedEarly = await run(Effect.flip(computer.execute(click(reportApp, pendingExport.index), threadId, {
  observationId: pendingExport.observationId,
  expect: { control: { role: "TextField", label: "Fixture text field", value: "Report already published" } },
})));
assert.match(completedEarly.message, /already holds.*No input was sent/);
assert.equal(reportPresses - refusedPresses, 1);
const exportControl = await find("Button", "Export report", "enabled");
const beforeExport = reportObservations;
const exportStart = performance.now();
const ready = await run(computer.execute(click(reportApp, exportControl.index), threadId, {
  observationId: exportControl.observationId,
  expect: { control: { role: "Button", label: "Report ready" }, stable: true, timeoutMs: 6000 },
}));
assert.equal(ready.verificationState, "verified", ready.verification);
assert.match(ready.verification, /two consecutive reads/);
assert.match(ready.tree, /Report ready/);
assert.equal(reportPresses - refusedPresses, 2);
assert.equal(frontmostPid(), foregroundBeforeReport);
console.log(JSON.stringify({ exactReadback: true, fullDraftRead: true, staleReadRefused: true,
  lateEditProtected: true, checkedOnce: true, duplicateToggleBlocked: true,
  changedGroupRefused: true, clippedStartBlocked: true, lateCompletionBlocked: true, exportPresses: reportPresses - refusedPresses - 1, followUpObservations: reportObservations - beforeExport - 1,
  verifiedExportMs: Math.round(performance.now() - exportStart), stableResult: true, foregroundAppUnchanged: true }));
await run(computer.revokeAll);
await fixtureAction("hide-report");

if (process.env.TABS_QA_PHYSICAL === "1") {
  assert.ok(listing.permissions.capabilities.foregroundInput, "macOS denied synthetic input.");
  const fixtureSnapshot = () => {
    const read = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: true } });
    assert.ok(read.ok, JSON.stringify(read));
    assert.equal(read.snapshot.window.key, app.id);
    return read.snapshot;
  };
  const physicalScope = (before) => ({
    foreground: true, frame: before.window.frame, display: before.display, scale: before.scale,
  });
  const clickCorrectedItem = (code) => {
    const before = fixtureSnapshot();
    const button = Number(before.treeText.match(/^\s*(\d+) Button "Corrected test item"/m)?.[1]);
    assert.ok(button > 0);
    return invoke({
      app, op: "click", target: { kind: "element", index: button },
      button: "left", clickCount: 1, foreground: true, maxNodes: 80,
      native: { ...physicalScope(before), elements: { [button]: before.elements[button - 1] } },
    }, code);
  };

  console.log("Within 30 seconds, bring the fixture window whose button reads Corrected test item fully to the front. Click its title bar and leave it focused.");
  const deadline = Date.now() + 30_000;
  let ready;
  do {
    ready = clickCorrectedItem(fixtureRuntime + noPhysicalInput);
    if (ready.code === "fixture_input_blocked") break;
    assert.ok(["focus_changed", "target_occluded"].includes(ready.code), JSON.stringify(ready));
    await Bun.sleep(250);
  } while (Date.now() < deadline);
  assert.equal(ready.code, "fixture_input_blocked", `The exact fixture control was never unobstructed and focused. ${JSON.stringify(ready)}`);

  await fixtureAction("cover");
  const covered = clickCorrectedItem(fixtureRuntime + noPhysicalInput);
  assert.equal(covered.code, "target_occluded", JSON.stringify(covered));
  assert.equal(covered.message, "Another control covers the selected control.");
  await fixtureAction("uncover");
  const clickStarted = performance.now();
  const clicked = clickCorrectedItem();
  assert.ok(clicked.ok, JSON.stringify(clicked));
  assert.equal(clicked.action.path, "synthetic");
  assert.equal(clicked.action.delivery, "foreground");
  let confirmed = clicked.snapshot;
  for (let attempt = 0; attempt < 5 && !confirmed?.treeText.includes('Button "Saved test item"'); attempt++) {
    await Bun.sleep(100);
    confirmed = fixtureSnapshot();
  }
  assert.match(confirmed?.treeText ?? "", /Button "Saved test item"/);
  console.log(JSON.stringify({ sameWindowOverlayRefused: true, physicalClick: "verified",
    scale: confirmed.scale, observeAndClickMs: Math.round(performance.now() - clickStarted) }));

  // Native keys post directly to the fixture PID. Intercept that call as well as mouse dispatch.
  const keyDispatch = "    $.CGEventPostToPid(Number(app.processIdentifier), ev);";
  assert.equal(fixtureRuntime.split(keyDispatch).length, 2, "Update the fixture's keyboard dispatch interceptor.");
  const interceptedInput = fixtureRuntime.replace(keyDispatch,
    "    fail('fixture_input_blocked', 'No input was posted.');") + noPhysicalInput;
  const space = parseKeySpec("Space");
  assert.ok(space.ok && space.key.insertsText);
  const focusedToken = (before, field) => {
    const index = Number(before.treeText.match(field)?.[1]);
    assert.ok(index > 0 && before.focusedElementIndex === index, before.treeText);
    const token = before.elements[index - 1];
    assert.ok(token);
    return token;
  };
  const spaceRequest = (before, focused) => ({
    app, op: "key", key: space.key, foreground: true, maxNodes: 80,
    native: { ...physicalScope(before), focused },
  });

  await fixtureAction("select-text");
  const selectedText = fixtureSnapshot();
  assert.deepEqual(readField(selectedText, selectedText.focusedElementIndex, true),
    { ok: true, fieldText: { selectedText: "text", fieldLength: 11, selection: { start: 7, end: 11 } } });
  await fixtureAction("focus-text");
  assert.equal(readField(selectedText, selectedText.focusedElementIndex).code, "stale_observation");
  const textBefore = fixtureSnapshot();
  const textToken = focusedToken(textBefore, /^\s*(\d+) TextField(?:\/\w+)? "Fixture text field" value="fixturetext"/m);
  const ordinarySpace = spaceRequest(textBefore, textToken);
  const readyToType = invoke(ordinarySpace, interceptedInput);
  assert.equal(readyToType.code, "fixture_input_blocked", JSON.stringify(readyToType));
  const typed = invoke(ordinarySpace);
  assert.ok(typed.ok, JSON.stringify(typed));
  assert.equal(typed.action.path, "synthetic");
  assert.equal(typed.action.delivery, "foreground");
  const textAfterSpace = /^\s*(\d+) TextField(?:\/\w+)? "Fixture text field" value="fixture text"/m;
  let typedSnapshot = typed.snapshot;
  for (let attempt = 0; attempt < 5 && !textAfterSpace.test(typedSnapshot?.treeText ?? ""); attempt++) {
    await Bun.sleep(100);
    typedSnapshot = fixtureSnapshot();
  }
  assert.equal(typedSnapshot?.window.key, app.id);
  focusedToken(typedSnapshot, textAfterSpace);
  console.log(JSON.stringify({ physicalSpace: "verified", delivery: typed.action.delivery, value: "fixture text" }));

  await fixtureAction("focus-secure");
  const secureBefore = fixtureSnapshot();
  const secureToken = focusedToken(secureBefore, /^\s*(\d+) TextField\/SecureTextField.*\(secure\)/m);
  assert.doesNotMatch(JSON.stringify(secureBefore), /fixture-only-password|Fixture password field/);
  const secureSpace = invoke(spaceRequest(secureBefore, secureToken), interceptedInput);
  assert.equal(secureSpace.code, "sensitive_field", JSON.stringify(secureSpace));
  assert.match(secureSpace.message, /protected/);

  // Use a window-local point from the secure element's observed AX frame to exercise hit testing.
  const secureFrame = JSON.parse(secureToken).find(part => part?.width > 0 && part?.height > 0);
  assert.ok(secureFrame?.width > 0 && secureFrame.height > 0);
  const securePoint = invoke({
    app, op: "click", target: { kind: "point",
      x: secureFrame.x + secureFrame.width / 2 - secureBefore.window.frame.x,
      y: secureFrame.y + secureFrame.height / 2 - secureBefore.window.frame.y },
    button: "left", clickCount: 1, foreground: true, maxNodes: 80, native: physicalScope(secureBefore),
  }, interceptedInput);
  assert.equal(securePoint.code, "sensitive_field", JSON.stringify(securePoint));
  await fixtureAction("unprotect");
  console.log(JSON.stringify({ secureSpaceRefused: secureSpace.code, securePointRefused: securePoint.code,
    secureInputDispatched: false }));
}

if (process.env.TABS_QA_MIXED_SCALE === "1") {
  const readWindow = (allowMoving = false) => {
    const read = invoke({ app, op: "snapshot", maxNodes: 80, native: { foreground: false } });
    if (allowMoving && ["window_stale", "stale_observation"].includes(read.code)) return null;
    assert.ok(read.ok, JSON.stringify(read));
    assert.equal(read.snapshot.window.key, app.id);
    return read.snapshot;
  };
  const original = readWindow();
  assert.ok(original.display && original.scale > 0, "Place the fixture fully on a display before starting the trial.");
  const label = process.env.TABS_QA_PHYSICAL === "1" ? "Saved test item" : "Corrected test item";
  console.log(`Within 60 seconds, drag the fixture whose button reads ${label} fully onto a display with a different backing scale (currently ${original.scale}×).`);
  const deadline = Date.now() + 60_000;
  let relocated;
  do {
    const current = readWindow(true);
    if (current?.display && current.display !== original.display && current.scale > 0 && current.scale !== original.scale) {
      await Bun.sleep(500);
      const settled = readWindow(true);
      if (settled?.display === current.display && settled.scale === current.scale &&
          JSON.stringify(settled.window.frame) === JSON.stringify(current.window.frame)) {
        relocated = settled;
        break;
      }
    }
    await Bun.sleep(250);
  } while (Date.now() < deadline);
  assert.ok(relocated, "The fixture did not settle on a display with a different backing scale.");
  const native = { foreground: false, frame: relocated.window.frame, display: relocated.display, scale: relocated.scale };
  const refused = invoke({ app, op: "snapshot", maxNodes: 80, native: { ...native, scale: original.scale } });
  assert.equal(refused.code, "stale_observation", JSON.stringify(refused));
  const fresh = invoke({ app, op: "snapshot", maxNodes: 80, native });
  assert.ok(fresh.ok, JSON.stringify(fresh));
  assert.equal(fresh.snapshot.window.key, app.id);
  console.log(JSON.stringify({ mixedScale: { previousDisplay: original.display, previousScale: original.scale,
    display: relocated.display, scale: relocated.scale, oldScaleRefused: refused.code } }));
}

if (process.env.TABS_QA_REVEAL === "1") {
  const revealed = invoke({ app, op: "focusApp" });
  console.log(JSON.stringify({ revealed: revealed.ok, code: revealed.code }));
  if (!revealed.ok) process.exit(1);
}
JS
