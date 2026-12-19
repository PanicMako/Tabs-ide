import { MAX_MAX_NODES, MAX_SELECTION_FIELD_LENGTH, MAX_TYPE_LENGTH } from "./commands.ts";
import { BLOCKED_APP_FRAGMENTS, SENSITIVE_LABEL_SOURCE, SENSITIVE_SUBROLE } from "./sensitive.ts";

/**
 * The macOS runtime: JavaScript for Automation, run with `osascript -l JavaScript -` so Tabs needs
 * no compiled helper. Orca ships a signed Swift helper for this; JXA reaches the same
 * accessibility (AXUIElement) and CoreGraphics event APIs through the ObjC bridge. Each call
 * starts a fresh process, so element indexes are re-derived by walking the window the same way
 * the snapshot did. Each exact action checks the window and control again before dispatching input.
 *
 * Keep this source free of backticks and dollar-brace sequences; it lives in a template literal.
 */
export const JXA_RUNTIME = String.raw`
ObjC.import('ApplicationServices');
ObjC.import('AppKit');
ObjC.import('CoreGraphics');

var SENSITIVE_SUBROLE = ${JSON.stringify(SENSITIVE_SUBROLE)};
var SENSITIVE_RE = new RegExp(${JSON.stringify(SENSITIVE_LABEL_SOURCE)}, 'i');
var BLOCKED_APPS = ${JSON.stringify(BLOCKED_APP_FRAGMENTS)};
var EDITABLE_ROLES = { AXTextField: 1, AXTextArea: 1, AXComboBox: 1, AXSearchField: 1 };
var TRANSPARENT_ROLES = { AXGroup: 1, AXUnknown: 1, AXScrollArea: 1, AXSplitGroup: 1, AXLayoutArea: 1, AXLayoutItem: 1 };
var VALUE_ROLES = { AXTextField: 1, AXTextArea: 1, AXComboBox: 1, AXSearchField: 1, AXCheckBox: 1, AXRadioButton: 1, AXSlider: 1, AXPopUpButton: 1, AXSwitch: 1, AXProgressIndicator: 1, AXIncrementor: 1, AXStepper: 1 };
var MAX_DEPTH = 40;

function fail(code, message) { throw { fail: true, code: code, message: message }; }
function sleep(seconds) { $.NSThread.sleepForTimeInterval(seconds); }

function axGet(el, name, status) {
  var ref = Ref();
  var err = $.AXUIElementCopyAttributeValue(el, $(name), ref);
  if (err === 0 && ref[0] != null) return ref[0];
  // Unsupported and no value are normal for optional attributes. A stale
  // element or an unresponsive app must not look like an empty branch.
  if (status && err !== -25205 && err !== -25212) status.unreadable = true;
  return undefined;
}
function axObject(value) {
  return value === undefined ? undefined : ObjC.castRefToObject(value);
}
function axText(value) {
  if (value === undefined) return '';
  var unwrapped = ObjC.unwrap(axObject(value));
  if (typeof unwrapped === 'string') return unwrapped;
  if (typeof unwrapped === 'number' || typeof unwrapped === 'boolean') return String(unwrapped);
  return '';
}
function axStr(el, name, status) {
  var value = axGet(el, name, status);
  if (!status || name === 'AXValue' || value === undefined) return axText(value);
  var text = ObjC.unwrap(axObject(value));
  if (typeof text === 'string') return text;
  status.unreadable = true;
  return '';
}
function axBool(el, name, status) {
  var v = axObject(axGet(el, name, status));
  return v === undefined ? undefined : !!ObjC.unwrap(v);
}
function axArray(el, name, status) {
  var values = axObject(axGet(el, name, status));
  var out = [];
  if (values === undefined) return out;
  for (var i = 0; i < Number(values.count); i++) out.push(values.objectAtIndex(i));
  return out;
}
function axChildren(el, status) {
  // Keep the NSArray lazy. Some grids expose tens of thousands of siblings.
  return axObject(axGet(el, 'AXChildren', status));
}
function axPair(value, a, b) {
  if (value === undefined) return null;
  return axObjectPair(axObject(value), a, b);
}
// NSArray.objectAtIndex returns an object, unlike a raw AX copy-out reference.
function axObjectPair(value, a, b) {
  var d = String(ObjC.unwrap(value.description));
  var m = new RegExp(a + ':[ ]*(-?[0-9.]+)[, ]+' + b + ':[ ]*(-?[0-9.]+)').exec(d);
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
}
function axFrame(el, status) {
  var pos = axPair(axGet(el, 'AXPosition', status), 'x', 'y');
  var size = axPair(axGet(el, 'AXSize', status), 'w', 'h');
  if (!pos || !size) return null;
  return { x: pos[0], y: pos[1], width: size[0], height: size[1] };
}
function clip(text, max) {
  var flat = String(text).replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ');
  if (flat.length > max && flat.codePointAt(max - 1) > 0xffff) max++;
  return flat.length > max ? flat.slice(0, max) + '...' : flat;
}
// AX role identifiers are unquoted in the tree. A malformed identifier
// cannot establish the field's protection or supply its own state markers.
function validRoles(node) {
  function valid(value) { return value && value.length <= 128 && !/[^A-Za-z0-9_.:-]/.test(value); }
  return valid(node.role) && (!node.subrole || valid(node.subrole));
}

function runningApps() {
  var list = $.NSWorkspace.sharedWorkspace.runningApplications;
  var out = [];
  for (var i = 0; i < list.count; i++) out.push(list.objectAtIndex(i));
  return out;
}
function appInfo(app) {
  return {
    name: ObjC.unwrap(app.localizedName) || '',
    bundleId: ObjC.unwrap(app.bundleIdentifier) || null,
    pid: Number(app.processIdentifier)
  };
}
function resolveApp(sel) {
  var apps = runningApps().filter(function (a) { return Number(a.activationPolicy) !== 2; });
  if (sel.kind === 'pid') {
    var byPid = apps.filter(function (a) { return Number(a.processIdentifier) === sel.pid; });
    if (byPid.length) return byPid[0];
    fail('app_not_found', 'No running app has pid ' + sel.pid + '. Call computer_list_apps.');
  }
  var q = sel.query.toLowerCase();
  var exact = apps.filter(function (a) {
    var i = appInfo(a);
    return (i.bundleId || '').toLowerCase() === q || i.name.toLowerCase() === q;
  });
  if (exact.length === 1) return exact[0];
  var partial = exact.length ? exact : apps.filter(function (a) {
    var i = appInfo(a);
    return i.name.toLowerCase().indexOf(q) >= 0 || (i.bundleId || '').toLowerCase().indexOf(q) >= 0;
  });
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    fail('app_not_found', 'App "' + sel.query + '" is ambiguous: ' + partial.slice(0, 6).map(function (a) { var i = appInfo(a); return i.name + ' (' + i.bundleId + ')'; }).join(', ') + '. Use a bundle id or pid:N.');
  }
  fail('app_not_found', 'No running app matches "' + sel.query + '". Call computer_list_apps.');
}

function rejectBlocked(app) {
  var i = appInfo(app);
  var hay = (i.name + ' ' + (i.bundleId || '')).toLowerCase();
  for (var b = 0; b < BLOCKED_APPS.length; b++) if (hay.indexOf(BLOCKED_APPS[b]) >= 0) fail('app_blocked', i.name + ' is a password manager and is off limits to computer use.');
}
function requireTrusted() {
  if (!$.AXIsProcessTrusted()) {
    fail('permission_denied', 'Accessibility permission is not granted. Open System Settings > Privacy & Security > Accessibility and enable Tabs, then retry.');
  }
}

var exactWindow;
var exactId;
var nativeRequest;

function cgWindows(onScreen) {
  var option = onScreen ? $.kCGWindowListOptionOnScreenOnly : $.kCGWindowListOptionAll;
  return ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(option, 0))) || [];
}
function cgFrame(row) {
  var b = row.kCGWindowBounds;
  return { x: b.X, y: b.Y, width: b.Width, height: b.Height };
}
function sameFrame(a, b) {
  return a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
function contains(f, p) {
  return f && p.x >= f.x && p.y >= f.y && p.x < f.x + f.width && p.y < f.y + f.height;
}
function windowId(app, row) {
  var launchedAt = Number(app.launchDate.timeIntervalSince1970);
  return isFinite(launchedAt) && launchedAt > 0 ? [row.kCGWindowOwnerPID, launchedAt, row.kCGWindowNumber].join(':') : null;
}
// A unique frame is sufficient. For stacked windows require a unique
// non-empty title in each ambiguous direction, irrespective of list order.
function addWindowChoice(group, title, item) {
  if (!group.titles) {
    group.titles = new Map();
    group.single = item;
  } else group.single = null;
  if (title) group.titles.set(title, group.titles.has(title) ? null : item);
}
function windowChoice(group, title) {
  return group.single || (title && group.titles && group.titles.get(title));
}
function frameKey(frame) {
  return JSON.stringify([frame.x, frame.y, frame.width, frame.height]);
}
// Limit the index to this listing. AX reads cross process boundaries, so
// read each candidate once even when every window has the same geometry.
function windowPairs(rows, appEl) {
  var frames = new Map();
  rows.forEach(function (row) {
    var frame = cgFrame(row), key = frameKey(frame);
    if (!frames.has(key)) frames.set(key, { frame: frame, cg: {}, ax: {} });
    addWindowChoice(frames.get(key).cg, row.kCGWindowName, row);
  });
  var status = {};
  windowsOf(appEl, status).forEach(function (win) {
    if (status.unreadable || axBool(win, 'AXMinimized', status) === true) return;
    var frame = axFrame(win, status);
    var group = frame && frames.get(frameKey(frame));
    if (!group || !sameFrame(group.frame, frame)) return;
    // A failed title read could be a second match for any name on this frame.
    var title = axStr(win, 'AXTitle', group);
    addWindowChoice(group.ax, title, { win: win, title: title });
  });
  if (status.unreadable) return [];
  var pairs = [];
  rows.forEach(function (row) {
    var group = frames.get(frameKey(cgFrame(row)));
    var candidate = windowChoice(group.ax, row.kCGWindowName);
    if (!group.unreadable && candidate && windowChoice(group.cg, candidate.title) === row)
      pairs.push({ row: row, win: candidate.win, title: candidate.title });
  });
  return pairs;
}
function matchCG(win, rows, title) {
  var frame = axFrame(win);
  var matches = rows.filter(function (row) { return sameFrame(cgFrame(row), frame); });
  if (matches.length > 1) {
    matches = matches.filter(function (row) { return row.kCGWindowName && row.kCGWindowName === title; });
  }
  return matches.length === 1 ? matches[0] : null;
}
function windowRows(pid) {
  return cgWindows().filter(function (w) { return w.kCGWindowOwnerPID === pid && w.kCGWindowLayer === 0; });
}
function chooseWindows() {
  if (!$.AXIsProcessTrusted()) return [];
  var out = [];
  var byPid = new Map();
  cgWindows().forEach(function (row) {
    if (row.kCGWindowLayer !== 0) return;
    var pid = row.kCGWindowOwnerPID;
    if (!byPid.has(pid)) byPid.set(pid, []);
    byPid.get(pid).push(row);
  });
  runningApps().filter(function (app) { return Number(app.activationPolicy) === 0 && !app.hidden; }).forEach(function (app) {
    try { rejectBlocked(app); } catch (_) { return; }
    var info = appInfo(app);
    if (info.bundleId === "com.tabs.app" || /^Tabs( IDE)?$/i.test(info.name)) return;
    var rows = byPid.get(info.pid);
    if (!rows) return;
    var appEl = $.AXUIElementCreateApplication(info.pid);
    windowPairs(rows, appEl).forEach(function (pair) {
      var id = windowId(app, pair.row);
      if (!id) return;
      out.push({ id: id, app: info.name, title: pair.title, pid: info.pid, frame: cgFrame(pair.row) });
    });
  });
  return out;
}
function checkControl() {
  if (nativeRequest && nativeRequest.controlFile && !$.NSFileManager.defaultManager.fileExistsAtPath($(nativeRequest.controlFile))) {
    fail('user_turn', 'The user has taken control.');
  }
}
function resolveExact(req) {
  requireTrusted();
  var pid = Number(req.app.id.split(':')[0]);
  var app = resolveApp({ kind: 'pid', pid: pid });
  rejectBlocked(app);
  var info = appInfo(app);
  if (info.bundleId === 'com.tabs.app' || /^Tabs( IDE)?$/i.test(info.name)) fail('app_blocked', 'Tabs cannot operate its own desktop controls.');
  if (app.hidden) fail('window_stale', 'The selected app is hidden. Show it and observe again.');
  var appEl = $.AXUIElementCreateApplication(pid);
  var rows = windowRows(pid);
  var row = rows.filter(function (candidate) { return windowId(app, candidate) === req.app.id; })[0];
  var pair = row && windowPairs([row], appEl)[0];
  if (!pair || matchCG(pair.win, rows, pair.title) !== row) fail('window_stale', 'The selected window closed, is hidden or cannot be identified uniquely.');
  exactWindow = pair.win;
  exactId = row.kCGWindowNumber;
  nativeRequest = req;
  var layout = readWindowLayout(app);
  if (pair.title !== layout.title || !sameFrame(cgFrame(row), layout.frame))
    fail('window_stale', 'The selected window changed while it was being identified.');
  return app;
}
function displayInfo(frame) {
  var screens = $.NSScreen.screens;
  // CoreGraphics uses a top-left origin in desktop points.
  for (var i = 0; i < screens.count; i++) {
    var screen = screens.objectAtIndex(i);
    var display = Number(ObjC.unwrap(screen.deviceDescription.objectForKey($('NSScreenNumber'))));
    var bounds = $.CGDisplayBounds(display);
    var rect = { x: bounds.origin.x, y: bounds.origin.y, width: bounds.size.width, height: bounds.size.height };
    if (contains(rect, { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 })) {
      return { display: String(display), scale: Number(screen.backingScaleFactor) };
    }
  }
  return {};
}
function readWindowLayout(app, reobserve) {
  checkControl();
  var frame = axFrame(exactWindow);
  var rows = windowRows(Number(app.processIdentifier));
  var status = {};
  var title = axStr(exactWindow, 'AXTitle', status);
  var row = matchCG(exactWindow, rows, title);
  if (status.unreadable || !row || row.kCGWindowNumber !== exactId || !sameFrame(frame, cgFrame(row)))
    fail('window_stale', 'The selected window is no longer available.');
  var expected = nativeRequest.native || {};
  var display = displayInfo(frame);
  if (!reobserve && expected.title !== undefined && expected.title !== title)
    fail('stale_observation', 'The selected window title changed. Check the current document before continuing.');
  if (!reobserve && ((expected.frame && !sameFrame(frame, expected.frame)) ||
      (expected.display !== undefined && expected.display !== display.display) ||
      (expected.scale !== undefined && expected.scale !== display.scale))) {
    fail('stale_observation', 'The window moved, resized or changed display scale.');
  }
  return { frame: frame, display: display.display, scale: display.scale, title: title };
}
function checkLayout(app, reobserve) {
  return readWindowLayout(app, reobserve).frame;
}
function nodeLabel(node) {
  if (node.sensitive) return '';
  return node.title || node.desc || node.placeholder || (node.role === 'AXStaticText' ? node.text : '') || '';
}
// Compare the whole observed value, including edits beyond the clipped preview.
// Keep raw field contents out of the control reference and never read secure fields.
function editDigest(text) {
  if (typeof $.CC_SHA256 !== 'function')
    ObjC.bindFunction('CC_SHA256', ['void *', ['void *', 'uint32', 'void *']]);
  var bytes = $(text).dataUsingEncoding($.NSUTF8StringEncoding);
  var digest = $.NSMutableData.dataWithLength(32);
  $.CC_SHA256(bytes.bytes, bytes.length, digest.mutableBytes);
  return ObjC.unwrap(digest.base64EncodedStringWithOptions(0));
}
// Keep references bounded without collapsing controls that differ after the visible prefix.
function identityPart(text) {
  return text.length <= 160 ? text : [editDigest(text)];
}
function readControlFlags(node) {
  node.enabled = axBool(node.el, 'AXEnabled', node);
  node.selected = axBool(node.el, 'AXSelected', node) === true;
  return node;
}
// A reused button can retain its identifier and frame when a group changes
// documents. Share a bounded digest among siblings. Re-read just the path
// to the target before use, without depending on unrelated live regions.
function containerDigest(parent, live) {
  if (!parent) return null;
  if (!live && parent.digest) return parent.digest;
  var outer = containerDigest(parent.parent, live);
  // Selection discovery skips value-backed labels and toggle states.
  // Resolve those only on the selected control's ancestor path.
  var node = live || reviewingSelection() ? readControlFlags(describe(parent.el, false)) : parent;
  if (node.unreadable) fail('stale_observation', 'The containing control could not be checked.');
  if (node.sensitive) fail('sensitive_field', 'The containing control is protected.');
  var digest = editDigest(JSON.stringify([outer, node.role, node.subrole, axStr(node.el, 'AXIdentifier'),
    nodeLabel(node), node.state, node.enabled === false, node.selected]));
  if (!live) parent.digest = digest;
  return digest;
}
function nodeToken(node) {
  return controlToken(node, containerDigest(node.parent, false));
}
function controlToken(node, container) {
  var frame = axFrame(node.el);
  var id = node.sensitive ? '' : (node.identifier !== undefined ? node.identifier : axStr(node.el, 'AXIdentifier'));
  if (!frame && !id) return null;
  var parts = [identityPart(id), node.role, node.subrole, identityPart(nodeLabel(node)), node.state, frame];
  if (!node.sensitive && EDITABLE_ROLES[node.role])
    parts.push(node.text === undefined ? null : editDigest(node.text), node.selection);
  parts.push(node.enabled === false, !!node.selected, container);
  var token = JSON.stringify(parts);
  return reviewingSelection() ? editDigest(token) : token;
}
function checkNode(node, expected) {
  // The application may have replaced or repurposed this control while we
  // traversed the rest of the window. Re-read its live identity before use.
  var container = containerDigest(node.parent, true);
  var current = readControlFlags(describe(node.el, true));
  if (current.unreadable) fail('stale_observation', 'The target could not be checked.');
  if (!node.sensitive && current.sensitive) fail('sensitive_field', 'The target became a protected control.');
  if (nativeRequest && (nativeRequest.op === 'type' || nativeRequest.op === 'setValue') &&
      !current.sensitive && EDITABLE_ROLES[current.role] && current.text === undefined)
    fail('value_not_settable', 'The current field contents could not be checked safely. Ask the user to edit it.');
  if (!expected || controlToken(current, container) !== expected) fail('stale_observation', 'The accessibility element or its containing group changed.');
  checkControl();
  return current;
}
function checkPhysicalInput(dragging) {
  // The JXA bridge can return CGEventFlags as decimal strings. Ignore
  // Caps Lock and allow the left button only after our own mouse-down.
  var flags = Number($.CGEventSourceFlagsState(0));
  if (!Number.isSafeInteger(flags) || flags < 0)
    fail('unsupported_capability', 'Could not read the current modifier state.');
  var modifiers = $.kCGEventFlagMaskCommand | $.kCGEventFlagMaskControl |
    $.kCGEventFlagMaskAlternate | $.kCGEventFlagMaskShift;
  if (flags & modifiers) fail('input_busy', 'A modifier key is held down.');
  for (var button = dragging ? 1 : 0; button < 5; button++) {
    if ($.CGEventSourceButtonState(0, button)) fail('input_busy', 'A mouse button is held down.');
  }
}
function frontmostWindow(app) {
  if (!app.active) return false;
  var appEl = $.AXUIElementCreateApplication(Number(app.processIdentifier));
  var focused = axObject(axGet(appEl, 'AXFocusedWindow'));
  return focused === undefined ? null : !!$.CFEqual(focused, exactWindow);
}
function checkForeground(app, point, dragging) {
  if (!nativeRequest.native.foreground || !nativeRequest.foreground)
    fail('background_unavailable', 'This action requires physical input.');
  if (!canPostEvents()) fail('permission_denied', 'macOS does not allow Tabs to post input events.');
  var frame = checkLayout(app);
  if (!frontmostWindow(app))
    fail('focus_changed', 'Bring the selected window to the front before sending physical input.');
  checkPhysicalInput(dragging);
  if (!point) return;
  if (!contains(frame, point)) fail('element_not_clickable', 'The point is outside the selected window.');
  var top = cgWindows(true).filter(function (row) {
    return row.kCGWindowAlpha !== 0 && row.kCGWindowLayer >= 0 && contains(cgFrame(row), point);
  })[0];
  if (!top || top.kCGWindowNumber !== exactId) fail('target_occluded', 'Another window or overlay covers this point.');
}
function checkClickHit(app, point, target) {
  var appEl = $.AXUIElementCreateApplication(Number(app.processIdentifier));
  var ref = Ref();
  var hit = $.AXUIElementCopyElementAtPosition(appEl, point.x, point.y, ref) === 0
    ? axObject(ref[0]) : undefined;
  var path = [];
  while (hit !== undefined && !$.CFEqual(hit, exactWindow) && path.length < MAX_DEPTH) {
    path.push(hit);
    hit = axObject(axGet(hit, 'AXParent'));
  }
  if (hit === undefined || !$.CFEqual(hit, exactWindow)) {
    fail('target_occluded', 'macOS could not verify that the point is in the selected window.');
  }
  if (target && !$.CFEqual(target.el, exactWindow) && !path.some(function (el) { return $.CFEqual(el, target.el); })) {
    fail('target_occluded', 'Another control covers the selected control.');
  }
  if (path.some(function (el) { return describe(el).sensitive; })) {
    fail('sensitive_field', 'Ask the user to handle this protected control.');
  }
}
function preflightPermission(name) {
  try {
    // The JXA bridge can omit these public symbols from its imported metadata.
    if (typeof $[name] !== 'function') ObjC.bindFunction(name, ['bool', []]);
    return !!$[name]();
  } catch (_) { return false; }
}
function canPostEvents() { return preflightPermission('CGPreflightPostEventAccess'); }
function canCapture() { return preflightPermission('CGPreflightScreenCaptureAccess'); }
function screenshotAxAttribute(el, name) {
  var status = {};
  var value = axGet(el, name, status);
  if (status.unreadable)
    fail('screenshot_failed', 'macOS could not check the entire window for protected fields.');
  return value;
}
function screenshotAxText(el, name) {
  var value = screenshotAxAttribute(el, name);
  if (value === undefined) return '';
  var text = ObjC.unwrap(axObject(value));
  if (typeof text !== 'string')
    fail('screenshot_failed', 'macOS could not check the entire window for protected fields.');
  return text;
}
function checkScreenshotContent() {
  // Privacy scans count every raw element, including unlabelled containers.
  var remaining = ${MAX_MAX_NODES};
  function visit(el, depth) {
    if (depth > MAX_DEPTH || remaining === 0)
      fail('screenshot_failed', 'This window exposes too many controls to check for protected fields.');
    if (--remaining % 16 === 0) checkControl();
    var node = { role: screenshotAxText(el, 'AXRole'), subrole: screenshotAxText(el, 'AXSubrole') };
    if (!validRoles(node))
      fail('screenshot_failed', 'macOS could not check the entire window for protected fields.');
    if (EDITABLE_ROLES[node.role] && node.subrole !== SENSITIVE_SUBROLE) {
      node.title = screenshotAxText(el, 'AXTitle');
      node.desc = screenshotAxText(el, 'AXDescription');
      node.placeholder = screenshotAxText(el, 'AXPlaceholderValue');
      node.identifier = screenshotAxText(el, 'AXIdentifier');
    }
    if (isSensitive(node))
      fail('sensitive_field', 'Ask the user to finish the protected step before capturing this window.');
    var children = axObject(screenshotAxAttribute(el, 'AXChildren'));
    var count = children === undefined ? 0 : Number(children.count);
    if (!isFinite(count) || count < 0 || count !== Math.floor(count) || (depth === 0 && count === 0))
      fail('screenshot_failed', 'macOS could not check the entire window for protected fields.');
    if (count > remaining)
      fail('screenshot_failed', 'This window exposes too many controls to check for protected fields.');
    for (var i = 0; i < count; i++) visit(children.objectAtIndex(i), depth + 1);
  }
  visit(exactWindow, 0);
}
function screenshotControlFrame(app, req) {
  var node = nodeAt(app, req.elementIndex, req.maxNodes).node;
  if (node.sensitive) fail('sensitive_field', 'Ask the user to finish the protected step.');
  var frame = axFrame(node.el);
  if (!frame || !(frame.width > 0 && frame.height > 0))
    fail('stale_observation', 'The selected control has no visible bounds.');
  return frame;
}
function exactScreenshot(app, req) {
  if (!canCapture()) fail('permission_denied', 'Grant Screen Recording permission to capture a native window.');
  checkLayout(app);
  var controlFrame = req.elementIndex === undefined ? undefined : screenshotControlFrame(app, req);
  checkScreenshotContent();
  checkLayout(app);
  var files = $.NSFileManager.defaultManager;
  var staged = req.path + '.capture.png';
  var task = $.NSTask.alloc.init;
  task.launchPath = '/usr/sbin/screencapture';
  task.arguments = ['-x', '-o', '-t', 'png', '-l', String(exactId), staged];
  try {
    task.launch;
    task.waitUntilExit;
    if (task.terminationStatus !== 0) fail('screenshot_failed', 'macOS could not capture the selected window.');
    checkLayout(app);
    if (controlFrame && !sameFrame(controlFrame, screenshotControlFrame(app, req)))
      fail('stale_observation', 'The selected control moved during capture.');
    checkScreenshotContent();
    if (!canCapture()) fail('permission_denied', 'Screen Recording permission changed during capture.');
    checkLayout(app);
    if (!files.moveItemAtPathToPathError($(staged), $(req.path), null)) {
      fail('screenshot_failed', 'macOS could not save the verified window capture.');
    }
  } finally {
    if (files.fileExistsAtPath($(staged))) files.removeItemAtPathError($(staged), null);
  }
  return { path: 'synthetic', delivery: 'background', detail: 'captured the selected window', controlFrame: controlFrame };
}

function windowsOf(appEl, status) {
  var windows = axArray(appEl, 'AXWindows', status);
  // AppKit and some toolkits omit a window outside the active Space from AXWindows.
  ['AXMainWindow', 'AXFocusedWindow'].forEach(function (attribute) {
    var window = axObject(axGet(appEl, attribute, status));
    if (window !== undefined && axStr(window, 'AXRole', status) === 'AXWindow' &&
        !windows.some(function (known) { return $.CFEqual(known, window); })) windows.push(window);
  });
  return windows;
}
function pickWindow(appEl) {
  if (exactWindow) return exactWindow;
  var w = axObject(axGet(appEl, 'AXFocusedWindow'));
  if (w === undefined) w = axObject(axGet(appEl, 'AXMainWindow'));
  if (w !== undefined) return w;
  var all = windowsOf(appEl);
  if (all.length) return all[0];
  fail('window_not_found', 'The app has no accessible window. Ask the user to open or show one.');
}

function isSensitive(node) {
  if (node.subrole === SENSITIVE_SUBROLE) return true;
  if (!EDITABLE_ROLES[node.role]) return false;
  var labels = [node.title, node.desc, node.placeholder, node.identifier];
  for (var i = 0; i < labels.length; i++) if (labels[i] && SENSITIVE_RE.test(labels[i])) return true;
  return false;
}
function readSelectionRange(node) {
  var selection = axGet(node.el, 'AXSelectedTextRange', node);
  node.selection = axPair(selection, 'location', 'length');
  node.invalidSelection = selection !== undefined && !node.selection;
}
function describe(el, includeValue, identityOnly) {
  var node = { el: el };
  node.role = axStr(el, 'AXRole', node);
  node.subrole = axStr(el, 'AXSubrole', node);
  if (!validRoles(node)) node.unreadable = true;
  node.title = axStr(el, 'AXTitle', node);
  node.desc = axStr(el, 'AXDescription', node);
  node.placeholder = axStr(el, 'AXPlaceholderValue', node);
  if (EDITABLE_ROLES[node.role]) node.identifier = axStr(el, 'AXIdentifier', node);
  // Treat an unreadable identity as protected for hit testing and readback.
  node.sensitive = node.unreadable || isSensitive(node);
  if (node.sensitive) return node;
  var toggle = /^(AXCheckBox|AXRadioButton|AXSwitch)$/.test(node.role);
  if (!identityOnly && includeValue && EDITABLE_ROLES[node.role]) {
    var value = axGet(el, 'AXValue', node);
    if (value !== undefined) node.text = axText(value);
    readSelectionRange(node);
  } else if (!identityOnly && (toggle || node.role === 'AXStaticText' || (includeValue && VALUE_ROLES[node.role]))) node.text = axStr(el, 'AXValue', node);
  if (toggle) {
    if (node.text === '1' || node.text === 'true') node.state = 'checked';
    if (node.text === '0' || node.text === 'false') node.state = 'unchecked';
    if (node.text === '2') node.state = 'mixed';
  } else if (/^(AXDisclosureTriangle|AXRow|AXComboBox|AXPopUpButton)$/.test(node.role)) {
    var expanded = axBool(el, 'AXExpanded', node);
    if (expanded !== undefined) node.state = expanded ? 'expanded' : 'collapsed';
  }
  return node;
}

// Walks the window depth-first. Index N is nodes[N - 1], the same order a snapshot prints.
function walk(win, maxNodes) {
  var nodes = [];
  var review = reviewingSelection();
  var state = { truncated: false };
  // Transparent groups consume work and stack space even when they do not
  // appear in the semantic tree. Stop the entire traversal at the first cap.
  var remaining = Math.max(600, maxNodes * 4);
  function visit(el, depth, nesting, parent) {
    if (nodes.length >= maxNodes || remaining <= 0) { state.truncated = true; return false; }
    if (--remaining % 16 === 0) checkControl();
    if (el == null || nesting > MAX_DEPTH) { state.truncated = true; return true; }
    var node = describe(el, true, review);
    if (node.unreadable) { state.truncated = true; return true; }
    var label = nodeLabel(node);
    var transparent = TRANSPARENT_ROLES[node.role] && !label && !node.sensitive;
    var childDepth = depth;
    if (!transparent) {
      node.depth = depth;
      readControlFlags(node);
      node.focused = axBool(el, 'AXFocused', node) === true;
      if (node.unreadable) { state.truncated = true; return true; }
      node.parent = parent;
      nodes.push(node);
      childDepth = depth + 1;
      // The exact window already has a separate title and layout guard.
      if (nativeRequest && nesting > 0) parent = node;
    }
    // Some toolkits mirror secure edits into ordinary static-text children.
    if (node.sensitive) return true;
    var kids = axChildren(el, state);
    var count = kids === undefined ? 0 : Number(kids.count);
    if (!Number.isSafeInteger(count) || count < 0) { state.truncated = true; return true; }
    for (var i = 0; i < count; i++)
      if (!visit(kids.objectAtIndex(i), childDepth, nesting + 1, parent)) return false;
    return true;
  }
  visit(win, 0, 0);
  var walked = { nodes: nodes, truncated: state.truncated || !!state.unreadable };
  if (review) {
    var index = reviewIndex(walked, win);
    if (index) {
      var field = nodes[index - 1];
      field.text = readBack(field);
      if (field.text === undefined) index = null;
    }
    walked.selectionElementIndex = index;
  }
  return walked;
}

function renderNode(node, index, baseDepth) {
  var role = node.role.replace(/^AX/, '') || 'Unknown';
  if (node.subrole) role += '/' + node.subrole.replace(/^AX/, '');
  var parts = [new Array(node.depth - baseDepth + 1).join('\t') + index, role];
  if (reviewingSelection()) return parts.join(' ') + (node.focused ? ' (focused)' : '');
  var label = nodeLabel(node);
  if (label) parts.push(JSON.stringify(clip(label, node.role === 'AXStaticText' ? 160 : 100)));
  if (node.sensitive) parts.push('(secure)');
  else {
    if (node.state) parts.push('(' + node.state + ')');
    if (node.text && VALUE_ROLES[node.role] && !/^(checked|unchecked|mixed)$/.test(node.state))
      parts.push('value=' + JSON.stringify(clip(node.text, 100)));
    if (node.selection && node.selection[1] > 0) parts.push('(text selected)');
  }
  if (node.enabled === false) parts.push('(disabled)');
  if (node.focused) parts.push('(focused)');
  if (node.selected) parts.push('(selected)');
  return parts.join(' ');
}

// Switching to the picker can leave a highlighted range without a first
// responder. In that case a local preview needs exactly one selected field.
function reviewingSelection() {
  return !!(nativeRequest && nativeRequest.native &&
    (nativeRequest.native.selectionScope === 'review' || nativeRequest.native.selectionScope === 'focused') &&
    (nativeRequest.op === 'snapshot' || (nativeRequest.op === 'readText' && nativeRequest.selectionOnly === true)));
}
function reviewIndex(walked, win) {
  if (walked.truncated) return null;
  var index = null;
  for (var i = 0; i < walked.nodes.length; i++) {
    var node = walked.nodes[i];
    if (nativeRequest.native.selectionScope === 'focused' && !node.focused) continue;
    if (!node.sensitive && EDITABLE_ROLES[node.role]) {
      checkControl();
      readSelectionRange(node);
      if (node.unreadable || node.invalidSelection) return null;
    }
    if (!node.sensitive && EDITABLE_ROLES[node.role] && node.selection && node.selection[1] > 0) {
      if (index !== null) return null;
      index = i + 1;
    } else if (node.focused && !(node.el === win && node.role === 'AXWindow')) return null;
  }
  return index;
}

function snapshot(app, maxNodes, rootIndex, afterAction) {
  var pid = Number(app.processIdentifier);
  var appEl = $.AXUIElementCreateApplication(pid);
  // Chromium and Electron only build their accessibility tree when asked.
  $.AXUIElementSetAttributeValue(appEl, $('AXManualAccessibility'), $.kCFBooleanTrue);
  var win = pickWindow(appEl);
  var layout = nativeRequest ? readWindowLayout(app, afterAction) : null;
  var frame = (layout ? layout.frame : axFrame(win)) || { x: 0, y: 0, width: 0, height: 0 };
  var walked = walk(win, maxNodes);
  var nodes = walked.nodes;
  var from = 0;
  var to = nodes.length;
  if (rootIndex !== undefined) {
    if (rootIndex < 1 || rootIndex > nodes.length) fail('element_not_found', 'Element ' + rootIndex + ' is not in the current window. Take a fresh snapshot.');
    from = rootIndex - 1;
    to = from + 1;
    while (to < nodes.length && nodes[to].depth > nodes[from].depth) to++;
  }
  if (nativeRequest && rootIndex !== undefined) checkNode(nodes[rootIndex - 1], (nativeRequest.native.elements || {})[rootIndex]);
  var lines = [];
  var focused = null;
  for (var i = from; i < to; i++) {
    lines.push(renderNode(nodes[i], i + 1, nodes[from].depth));
    if (nodes[i].focused) focused = i + 1;
  }
  var info = appInfo(app);
  var title = layout ? layout.title : axStr(win, 'AXTitle');
  var windows = exactWindow ? [] : windowsOf(appEl);
  var windowIndex = 0;
  for (var w = 0; w < windows.length; w++) if (axStr(windows[w], 'AXTitle') === title && axFrame(windows[w]) && axFrame(windows[w]).x === frame.x) { windowIndex = w; break; }
  var header = [
    'App: ' + clip(info.name, 120) + ' (' + clip(info.bundleId || 'no bundle id', 120) + ', pid ' + info.pid + ')',
    'Window: ' + JSON.stringify(clip(title, 120)) + ' at (' + Math.round(frame.x) + ', ' + Math.round(frame.y) + ') size ' + Math.round(frame.width) + 'x' + Math.round(frame.height) + ' points; click coordinates are window-local.'
  ];
  var footer = [(to - from) + ' elements' + (walked.truncated ? ' (snapshot incomplete. Retry for unreadable controls or raise maxNodes for a larger tree)' : '') + '.'];
  var elements = layout ? nodes.map(function (node, index) {
    return walked.selectionElementIndex === undefined || walked.selectionElementIndex === index + 1 ? nodeToken(node) : null;
  }) : undefined;
  if (layout) {
    var after = readWindowLayout(app, afterAction);
    if (!sameFrame(layout.frame, after.frame) || layout.display !== after.display || layout.scale !== after.scale || layout.title !== after.title)
      fail('stale_observation', 'The window changed while it was being read.');
  }
  return {
    display: layout ? layout.display : undefined, scale: layout ? layout.scale : undefined,
    elements: elements,
    id: pid + ':' + Date.now(),
    app: info,
    window: { title: title, key: exactWindow ? nativeRequest.app.id : 'index:' + windowIndex, frame: frame },
    treeText: header.join('\n') + '\n\n' + lines.join('\n') + '\n\n' + footer.join('\n'),
    elementCount: to - from,
    focusedElementIndex: focused,
    selectionElementIndex: walked.selectionElementIndex,
    truncated: walked.truncated
  };
}

function nodeAt(app, index, maxNodes) {
  var appEl = $.AXUIElementCreateApplication(Number(app.processIdentifier));
  // A read uses the tree enabled by the preceding snapshot without setting any attributes.
  if (!nativeRequest || nativeRequest.op !== 'readText')
    $.AXUIElementSetAttributeValue(appEl, $('AXManualAccessibility'), $.kCFBooleanTrue);
  var win = pickWindow(appEl);
  var walked = walk(win, Math.max(maxNodes, index));
  if (index < 1 || index > walked.nodes.length) fail('element_not_found', 'Element ' + index + ' is not in the current window. Take a fresh snapshot.');
  var node = walked.nodes[index - 1];
  if (nativeRequest) {
    if (reviewingSelection() && walked.selectionElementIndex !== index)
      fail('stale_observation', 'The selected field could not be identified uniquely.');
    // Focus discovery and readback are separate calls. Only the discovered
    // field needs a complete, unambiguous focus check on the second walk.
    // AppKit can mark the root AXWindow and its first responder together.
    if (nativeRequest.op === 'readText' && nativeRequest.native.focused &&
        (walked.truncated || !node.focused || walked.nodes.some(function (candidate) {
          return candidate !== node && candidate.focused &&
            !(candidate.el === win && candidate.role === 'AXWindow');
        })))
      fail('focus_changed', 'The selected field could not be identified uniquely. No text was returned.');
    var expected = (nativeRequest.native.elements || {})[index];
    if (walked.nodes.some(function (candidate) {
      return candidate !== node && candidate.role === node.role && candidate.subrole === node.subrole &&
        nodeToken(candidate) === expected;
    }))
      fail('stale_observation', 'The accessibility reference is ambiguous.');
    checkLayout(app);
    checkNode(node, expected);
  }
  return { node: node, win: win, appEl: appEl };
}

function focusedNode(appEl) {
  var el = axObject(axGet(appEl, 'AXFocusedUIElement'));
  if (el === undefined) return null;
  if (exactWindow) {
    var parent = axGet(el, 'AXWindow');
    if (parent === undefined || !$.CFEqual(axObject(parent), exactWindow)) return null;
    // Match the same scoped reference as an indexed action. AXParent may
    // include groups that the app omits from its AXChildren hierarchy.
    var matches = walk(exactWindow, nativeRequest.maxNodes || 400).nodes.filter(function (node) {
      return node.focused && $.CFEqual(node.el, el);
    });
    if (matches.length !== 1 || axBool(el, 'AXFocused') !== true)
      fail('focus_changed', 'The focused control changed. Observe the window again.');
    return matches[0];
  }
  return describe(el);
}

function activate(app) {
  if (app.hidden) app.unhide();
  app.activateWithOptions(2);
  sleep(0.2);
}
// Background delivery: events go straight to the target process, so the app is not raised and the
// real pointer does not move. Foreground delivery posts to the HID tap after raising the app.
function post(app, ev, foreground) {
  if (foreground) $.CGEventPost($.kCGHIDEventTap, ev);
  else $.CGEventPostToPid(Number(app.processIdentifier), ev);
}
function mouseEvent(app, kind, point, button, clickState, foreground) {
  var ev = $.CGEventCreateMouseEvent(null, kind, point, button);
  $.CGEventSetIntegerValueField(ev, $.kCGMouseEventClickState, clickState);
  post(app, ev, foreground);
}
function postClick(app, point, count, right, foreground, target) {
  var down = right ? $.kCGEventRightMouseDown : $.kCGEventLeftMouseDown;
  var up = right ? $.kCGEventRightMouseUp : $.kCGEventLeftMouseUp;
  var button = right ? $.kCGMouseButtonRight : $.kCGMouseButtonLeft;
  for (var i = 1; i <= count; i++) {
    if (nativeRequest) {
      try {
        checkClickHit(app, point, target);
        checkForeground(app, point);
        checkControl();
      } catch (error) {
        if (i === 1) throw error;
        fail('input_unverified', 'The double-click stopped after the first click.');
      }
    }
    mouseEvent(app, down, point, button, i, foreground);
    mouseEvent(app, up, point, button, i, foreground);
    sleep(0.05);
  }
}
function targetPoint(app, target, req) {
  var appEl = $.AXUIElementCreateApplication(Number(app.processIdentifier));
  var win = pickWindow(appEl);
  if (target.kind === 'point') {
    var wf = axFrame(win);
    if (!wf) fail('window_not_found', 'Could not read the window frame.');
    var index = nativeRequest && nativeRequest.native.imageElementIndex;
    var control = index ? nodeAt(app, index, req.maxNodes).node : null;
    return { point: $.CGPointMake(wf.x + target.x, wf.y + target.y), node: control };
  }
  var found = nodeAt(app, target.index, req.maxNodes);
  var f = axFrame(found.node.el);
  if (!f || f.width <= 0 || f.height <= 0) fail('element_not_clickable', 'Element ' + target.index + ' has no on-screen frame.');
  return { point: $.CGPointMake(f.x + f.width / 2, f.y + f.height / 2), node: found.node };
}
function actionNames(el) {
  var ref = Ref();
  if ($.AXUIElementCopyActionNames(el, ref) !== 0) return [];
  var list = axObject(ref[0]);
  var out = [];
  for (var i = 0; i < list.count; i++) out.push(ObjC.unwrap(list.objectAtIndex(i)));
  return out;
}
function describeFor(node, index) { return renderNode(node, index, node.depth); }

function doClick(app, req) {
  requireTrusted();
  var right = req.button === 'right';
  if (req.target.kind === 'element') {
    var found = nodeAt(app, req.target.index, req.maxNodes);
    var node = found.node;
    if (nativeRequest && node.sensitive) fail('sensitive_field', 'Ask the user to handle this protected control.');
    if (node.enabled === false) fail('element_not_enabled', 'Element ' + req.target.index + ' is disabled. Nothing was sent.');
    if (!req.foreground) {
      if (right && !nativeRequest) {
        if ($.AXUIElementPerformAction(node.el, $('AXShowMenu')) === 0) {
          return { path: 'accessibility', delivery: 'background', detail: 'opened the context menu of ' + describeFor(node, req.target.index) };
        }
      } else if (!right && !nativeRequest && EDITABLE_ROLES[node.role] && req.clickCount === 1) {
        $.AXUIElementSetAttributeValue(node.el, $('AXFocused'), $.kCFBooleanTrue);
        return { path: 'accessibility', delivery: 'background', detail: 'focused ' + describeFor(node, req.target.index) };
      } else if (!right && (!nativeRequest || (!EDITABLE_ROLES[node.role] && !node.sensitive)) && req.clickCount === 1) {
        checkControl();
        var status = $.AXUIElementPerformAction(node.el, $('AXPress'));
        if (status === -25204) fail('input_unverified', 'The app did not acknowledge the press.');
        if (status === 0)
          return { path: 'accessibility', delivery: 'background', detail: 'pressed ' + describeFor(node, req.target.index) };
      }
    }
  }
  var t = targetPoint(app, req.target, req);
  if (nativeRequest) checkForeground(app, t.point);
  else if (req.foreground) activate(app);
  postClick(app, t.point, req.clickCount, right, req.foreground, t.node);
  return {
    path: 'synthetic',
    delivery: req.foreground ? 'foreground' : 'background',
    detail: (right ? 'right-clicked' : 'clicked') + ' with a synthetic mouse event' + (req.foreground ? ' in the frontmost window' : ' sent to the app without raising it'),
    fallbackReason: req.target.kind === 'element' ? 'element has no matching accessibility action' : undefined
  };
}

function readBack(node) {
  if (nativeRequest) {
    checkControl();
    var current = describe(node.el);
    if (current.sensitive || current.role !== node.role || current.subrole !== node.subrole ||
        current.identifier !== node.identifier || nodeLabel(current) !== nodeLabel(node)) return undefined;
  }
  var value = axGet(node.el, 'AXValue');
  if (value === undefined) return undefined;
  var text = ObjC.unwrap(axObject(value));
  return typeof text === 'string' ? text : undefined;
}
function validTextRange(value, range) {
  if (!range || !Number.isSafeInteger(range[0]) || !Number.isSafeInteger(range[1])) return false;
  var start = range[0], end = start + range[1];
  return start >= 0 && range[1] >= 0 && end <= value.length &&
    !(value.codePointAt(start - 1) > 0xffff || value.codePointAt(end - 1) > 0xffff);
}
// Some editors expose the envelope of several disjoint selections through
// AXSelectedTextRange. Never return or overwrite the text between them.
function checkSingleSelection(node, value, range) {
  var status = {};
  var ranges = axObject(axGet(node.el, 'AXSelectedTextRanges', status));
  if (ranges !== undefined) {
    if (Number(ranges.count) !== 1 || !range)
      fail('unsupported_capability', 'The app did not confirm a single text selection.');
    var only = axObjectPair(ranges.objectAtIndex(0), 'location', 'length');
    if (!only || only[0] !== range[0] || only[1] !== range[1])
      fail('stale_observation', 'The selected range changed.');
  }
  if (range && range[1] > 0) {
    var selected = axObject(axGet(node.el, 'AXSelectedText', status));
    if (selected !== undefined && ObjC.unwrap(selected) !== value.slice(range[0], range[0] + range[1]))
      fail('stale_observation', 'The selected text changed.');
  }
  if (status.unreadable) fail('stale_observation', 'The selection could not be checked.');
}
function readFieldText(app, req) {
  var index = req.elementIndex, guard = req.native;
  if (req.selectionOnly !== undefined && typeof req.selectionOnly !== 'boolean')
    fail('invalid_argument', 'The selectionOnly flag must be a boolean.');
  if (!app || !exactWindow || !guard || !guard.frame || typeof guard.title !== 'string' ||
      !guard.elements || !guard.elements[index] || !Number.isSafeInteger(index) || index < 1)
    fail('stale_observation', 'Read a field from the latest snapshot of the attached window.');
  var node = nodeAt(app, index, req.maxNodes).node;
  if (node.sensitive) fail('sensitive_field', 'Ask the user to handle this protected field.');
  if (!Object.prototype.hasOwnProperty.call(EDITABLE_ROLES, node.role))
    fail('unsupported_capability', 'Choose an ordinary text field or editor.');
  // AXValue on a combo box may be a number or object. Only an actual
  // string can supply exact text. Bind it to the same live selection.
  var value = readBack(node);
  var limit = req.selectionOnly ? ${MAX_SELECTION_FIELD_LENGTH} : ${MAX_TYPE_LENGTH};
  if (value === undefined || value.length > limit || /[\x00\ud800-\udfff]/u.test(value))
    fail('unsupported_capability', 'This field must expose complete text of up to ' + limit + ' UTF-16 units.');
  if (req.selectionOnly) {
    if (node.text !== value)
      fail('stale_observation', 'The selected field changed during the read.');
    if (node.selection && node.selection[1] > ${MAX_TYPE_LENGTH})
      fail('selection_too_long', 'Select a shorter passage.');
    if (!validTextRange(value, node.selection) || node.selection[1] === 0)
      fail('unsupported_capability', 'The field has no single readable selection.');
    // An editor may expose a clipped AXValue. If it supplies a length,
    // require that length to agree before trusting the selected offsets.
    var countStatus = {};
    var count = axObject(axGet(node.el, 'AXNumberOfCharacters', countStatus));
    if (countStatus.unreadable || (count !== undefined && ObjC.unwrap(count) !== value.length))
      fail('stale_observation', 'The complete field length could not be confirmed.');
    checkSingleSelection(node, value, node.selection);
  }
  var current = checkNode(node, guard.elements[index]);
  if (current.text !== value) fail('stale_observation', 'The field changed during the read.');
  if (guard.focused || reviewingSelection()) {
    var status = {};
    var owner = axObject(axGet(node.el, 'AXWindow', status));
    if (status.unreadable || (owner !== undefined && !$.CFEqual(owner, exactWindow)))
      fail('focus_changed', 'The selected field changed windows. No text was returned.');
    if (guard.focused || guard.selectionScope === 'focused') {
      var focused = axObject(axGet($.AXUIElementCreateApplication(Number(app.processIdentifier)), 'AXFocusedUIElement', status));
      if (status.unreadable || guard.focused !== guard.elements[index] ||
          (focused !== undefined && !$.CFEqual(focused, node.el)) || axBool(node.el, 'AXFocused') !== true)
        fail('focus_changed', 'The selected field lost focus. No text was returned.');
    }
  }
  checkLayout(app);
  checkControl();
  var range = current.selection;
  if (req.selectionOnly) {
    if (!range || range[0] !== node.selection[0] || range[1] !== node.selection[1])
      fail('stale_observation', 'The selected range changed during the read.');
    // Keep surrounding text inside the native reader, even for short fields.
    var start = range[0], end = start + range[1];
    return { selectedText: value.slice(start, end), selection: { start: start, end: end }, fieldLength: value.length };
  }
  var result = { value: value };
  if (validTextRange(value, range) && range[1] > 0)
    result.selection = { start: range[0], end: range[0] + range[1] };
  return result;
}
function checkEditTarget(app, req, node) {
  if (!nativeRequest) return;
  checkLayout(app);
  if (axBool(node.el, 'AXEnabled') === false) fail('element_not_enabled', 'That field is disabled.');
  if (req.elementIndex === undefined && axBool(node.el, 'AXFocused') !== true)
    fail('focus_changed', 'The text field no longer has focus. Observe the window again.');
  var current = checkNode(node, req.elementIndex === undefined ? nativeRequest.native.focused : nativeRequest.native.elements[req.elementIndex]);
  if (req.op === 'type' && current.invalidSelection)
    fail('value_not_settable', 'The current text selection could not be checked safely.');
  if (req.op === 'type' && current.selection && validTextRange(current.text, current.selection)) {
    checkSingleSelection(node, current.text, current.selection);
    current = checkNode(node, req.elementIndex === undefined ? nativeRequest.native.focused : nativeRequest.native.elements[req.elementIndex]);
  }
  return current;
}
function insertText(app, req, node) {
  // An attached window must not steal focus from the user editing another app.
  if (!nativeRequest) $.AXUIElementSetAttributeValue(node.el, $('AXFocused'), $.kCFBooleanTrue);
  var text = req.text;
  // Use the same value and selection that matched the observation. An extra
  // AX read can time out and incorrectly turn a replacement into an append.
  var current = checkEditTarget(app, req, node);
  var before = nativeRequest ? current.text : readBack(node);
  var range = nativeRequest ? current.selection : axPair(axGet(node.el, 'AXSelectedTextRange'), 'location', 'length');
  var expected;
  if (before !== undefined && validTextRange(before, range)) {
    expected = before.slice(0, range[0]) + text + before.slice(range[0] + range[1]);
  } else if (nativeRequest && range) {
    fail('value_not_settable', 'The current text selection is outside the field.');
  } else if (before === '') expected = text;
  checkControl();
  var status = $.AXUIElementSetAttributeValue(node.el, $('AXSelectedText'), $(text));
  // A successful or timed-out AX request can become visible asynchronously.
  // Never append a second copy merely because readback has not caught up.
  if (status === 0 || status === -25204) {
    return { how: 'selection', verified: expected !== undefined && readBack(node) === expected };
  }
  if ((status === -25205 || status === -25208) && before !== undefined && readBack(node) === before) {
    // AXSelectedText is explicitly unsupported. A whole-value fallback is
    // safe only when the complete original text is still available.
    var replacement = expected === undefined ? before + text : expected;
    checkEditTarget(app, req, node);
    var result = $.AXUIElementSetAttributeValue(node.el, $('AXValue'), $(replacement));
    if (result === 0 || result === -25204)
      return { how: expected === undefined ? 'append' : 'value', verified: readBack(node) === replacement };
  }
  return null;
}
function verification(verified) {
  return verified ? { state: 'verified', detail: 'the field now holds the text' } : { state: 'unverified', detail: 'the field did not provide exact readback. Inspect the result before editing again' };
}
function doType(app, req) {
  requireTrusted();
  var appEl = $.AXUIElementCreateApplication(Number(app.processIdentifier));
  var node;
  if (req.elementIndex !== undefined) node = nodeAt(app, req.elementIndex, req.maxNodes).node;
  else node = focusedNode(appEl);
  if (node && nativeRequest && req.elementIndex === undefined) { checkNode(node, nativeRequest.native.focused); checkLayout(app); }
  if (!node) fail('element_not_found', 'No text field has focus in that app. Click a field first, or pass elementIndex.');
  if (node.sensitive) fail('sensitive_field', 'Refusing to type into a password or other secret field. Ask the user to enter it themselves.');
  if (node.enabled === false) fail('element_not_enabled', 'That field is disabled.');
  var done = insertText(app, req, node);
  if (done) return { path: 'accessibility', delivery: 'background', detail: (done.verified ? 'inserted' : 'requested') + ' text via ' + done.how, verification: verification(done.verified) };
  if (req.elementIndex !== undefined) fail('value_not_settable', 'That element does not accept text through accessibility. Click it, then call computer_type without elementIndex.');
  if (nativeRequest) fail('background_unavailable', 'This field needs direct keyboard input. Ask the user to type it.');
  activate(app);
  // Re-check right before sending keys: focus may have moved while the app came forward.
  var again = focusedNode(appEl);
  if (!again || again.sensitive) fail('sensitive_field', 'Refusing to type into a password or other secret field. Ask the user to enter it themselves.');
  Application('System Events').keystroke(req.text);
  return { path: 'synthetic', delivery: 'foreground', detail: 'typed with the keyboard; the app was raised', verification: { state: 'unverified', detail: 'keystrokes are not read back' } };
}

function doSetValue(app, req) {
  requireTrusted();
  var node = nodeAt(app, req.elementIndex, req.maxNodes).node;
  if (node.sensitive) fail('sensitive_field', 'Refusing to write a password or other secret field. Ask the user to enter it themselves.');
  if (node.enabled === false) fail('element_not_enabled', 'Element ' + req.elementIndex + ' is disabled.');
  checkEditTarget(app, req, node);
  var status = $.AXUIElementSetAttributeValue(node.el, $('AXValue'), $(req.value));
  if (status !== 0 && status !== -25204) fail('value_not_settable', 'Element ' + req.elementIndex + ' does not accept a value.');
  var actual = readBack(node);
  var ok = actual === req.value;
  return {
    path: 'accessibility',
    delivery: 'background',
    detail: (ok ? 'set' : 'requested a change to') + ' the value of element ' + req.elementIndex,
    verification: ok ? { state: 'verified', detail: 'the element reads back the new value' } : { state: 'unverified', detail: 'the field did not provide exact readback of the requested value' }
  };
}

function doSecondary(app, req) {
  requireTrusted();
  var node = nodeAt(app, req.elementIndex, req.maxNodes).node;
  if (nativeRequest && node.sensitive) fail('sensitive_field', 'Ask the user to handle this protected control.');
  if (node.enabled === false) fail('element_not_enabled', 'Element ' + req.elementIndex + ' is disabled.');
  var names = actionNames(node.el);
  var allowed = /^(AXPress|AXConfirm|AXIncrement|AXDecrement|AXPick|AXCancel)$/i;
  var wanted = /^AX/i.test(req.action) ? req.action : 'AX' + req.action;
  var match = names.filter(function (n) { return n.toLowerCase() === wanted.toLowerCase(); })[0];
  if (!match) {
    var available = nativeRequest ? names.filter(function(n) { return allowed.test(n); }) : names;
    fail('action_not_supported', 'Element ' + req.elementIndex + ' supports these actions: ' + (available.join(', ') || 'none') + '.');
  }
  if (nativeRequest && !allowed.test(match))
    fail('background_unavailable', 'This accessibility action can change focus. Ask the user to take control.');
  if (nativeRequest) {
    checkLayout(app);
    checkNode(node, nativeRequest.native.elements[req.elementIndex]);
  }
  var status = $.AXUIElementPerformAction(node.el, $(match));
  if (status === -25204) fail('input_unverified', 'The app did not acknowledge the action.');
  if (status !== 0) fail('action_not_supported', 'The app refused ' + match + '.');
  return { path: 'accessibility', delivery: 'background', detail: 'performed ' + match + ' on ' + describeFor(node, req.elementIndex) };
}

function doKey(app, req) {
  requireTrusted();
  var appEl = $.AXUIElementCreateApplication(Number(app.processIdentifier));
  if (!nativeRequest && req.key.insertsText) {
    var focus = focusedNode(appEl);
    if (focus && focus.sensitive) fail('sensitive_field', 'Refusing to send text-producing keys to a password or other secret field. Ask the user to enter it themselves.');
  }
  var using = req.key.modifiers.map(function (m) { return m + ' down'; });
  if (nativeRequest) {
    var current = focusedNode(appEl);
    if (!current || current.sensitive) fail('sensitive_field', 'The focused control is unavailable or protected.');
    checkForeground(app);
    checkNode(current, nativeRequest.native.focused);
    if (axBool(current.el, 'AXFocused') !== true) fail('focus_changed', 'The focused control changed before keyboard input.');
  } else if (req.foreground) {
    activate(app);
    var se = Application('System Events');
    if (using.length) se.keyCode(req.key.keyCode, { using: using });
    else se.keyCode(req.key.keyCode);
    return { path: 'synthetic', delivery: 'foreground', detail: 'sent ' + req.key.label + ' after raising the app' };
  }
  var flags = 0;
  req.key.modifiers.forEach(function (m) {
    flags |= m === 'command' ? $.kCGEventFlagMaskCommand : m === 'control' ? $.kCGEventFlagMaskControl : m === 'option' ? $.kCGEventFlagMaskAlternate : $.kCGEventFlagMaskShift;
  });
  [true, false].forEach(function (isDown) {
    var ev = $.CGEventCreateKeyboardEvent(null, req.key.keyCode, isDown);
    $.CGEventSetFlags(ev, flags);
    if (isDown && nativeRequest) {
      checkPhysicalInput(false);
      checkControl();
    }
    $.CGEventPostToPid(Number(app.processIdentifier), ev);
  });
  return { path: 'synthetic', delivery: nativeRequest ? 'foreground' : 'background', detail: 'sent ' + req.key.label + ' to the selected application' };
}

function doScroll(app, req) {
  requireTrusted();
  var t = targetPoint(app, req.target, req);
  if (nativeRequest) {
    checkForeground(app, t.point);
    checkClickHit(app, t.point, t.node);
    checkForeground(app, t.point);
  } else if (req.foreground) $.CGWarpMouseCursorPosition(t.point);
  var ev = $.CGEventCreateScrollWheelEvent2(null, $.kCGScrollEventUnitLine, 2, req.dy, req.dx, 0);
  $.CGEventSetLocation(ev, t.point);
  checkControl();
  post(app, ev, req.foreground);
  return { path: 'synthetic', delivery: req.foreground ? 'foreground' : 'background', detail: 'scrolled' + (req.foreground ? ' with the real pointer' : ' without moving the pointer') };
}

function doDrag(app, req) {
  requireTrusted();
  var source = targetPoint(app, req.from, req);
  var destination = targetPoint(app, req.to, req);
  var from = source.point;
  var to = destination.point;
  if (nativeRequest) {
    checkForeground(app, to);
    checkClickHit(app, to, destination.node);
    checkClickHit(app, from, source.node);
    checkForeground(app, from);
  } else if (req.foreground) activate(app);
  var steps = 8;
  var last = from;
  checkControl();
  mouseEvent(app, $.kCGEventLeftMouseDown, from, $.kCGMouseButtonLeft, 1, req.foreground);
  try {
    for (var i = 1; i <= steps; i++) {
      var p = $.CGPointMake(from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps);
      if (nativeRequest) {
        if (i === steps) checkClickHit(app, p, destination.node);
        checkForeground(app, p, true);
        checkControl();
      }
      mouseEvent(app, $.kCGEventLeftMouseDragged, p, $.kCGMouseButtonLeft, 1, req.foreground);
      last = p;
      sleep(0.02);
    }
  } catch (error) {
    fail('input_unverified', 'The drag stopped after mouse-down.');
  } finally {
    mouseEvent(app, $.kCGEventLeftMouseUp, last, $.kCGMouseButtonLeft, 1, req.foreground);
  }
  return { path: 'synthetic', delivery: req.foreground ? 'foreground' : 'background', detail: 'dragged with synthetic mouse events' };
}

function permissions() {
  var trusted = !!$.AXIsProcessTrusted();
  var screen = canCapture();
  var input = trusted && canPostEvents();
  return {
    accessibility: trusted,
    screenRecording: screen ? 'granted' : 'denied',
    capabilities: {
      session: 'macos', windowSelection: trusted, accessibilityActions: trusted,
      windowCapture: trusted && screen, foregroundInput: input,
      details: !trusted ? 'Grant Accessibility in macOS Privacy & Security.' :
        'Accessibility is available. Screen Recording ' + (screen ? 'is granted.' : 'is required to capture windows.') +
        (input ? ' Physical input requires the selected window in front.' : ' macOS has blocked synthetic input.')
    }
  };
}

function run(argv) {
  try {
    var req = JSON.parse(ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey($('COMPUTER_USE_REQUEST'))));
    var selected = req.app && req.app.kind === 'window' ? resolveExact(req) : null;
    var result = { ok: true };
    switch (req.op) {
      case 'permissions':
        result.permissions = permissions();
        break;
      case 'listWindows':
        result.permissions = permissions();
        result.windows = chooseWindows();
        break;
      case 'listApps':
        result.apps = runningApps().filter(function (a) { return Number(a.activationPolicy) === 0; }).map(function (a) {
          var i = appInfo(a);
          i.active = !!a.active;
          i.hidden = !!a.hidden;
          return i;
        });
        break;
      case 'focusApp':
        var target = selected || resolveApp(req.app);
        rejectBlocked(target);
        if (selected && $.AXUIElementPerformAction(exactWindow, $('AXRaise')) !== 0)
          fail('focus_changed', 'This app declined to raise the selected window.');
        activate(target);
        if (selected) {
          checkLayout(target);
          if (!frontmostWindow(target))
            fail('focus_changed', 'Use the window switcher to show the selected window.');
        }
        result.app = appInfo(target);
        break;
      case 'windowFrame':
        requireTrusted();
        var fa = selected || resolveApp(req.app);
        rejectBlocked(fa);
        var wf = axFrame(pickWindow($.AXUIElementCreateApplication(Number(fa.processIdentifier))));
        if (!wf) fail('window_not_found', 'Could not read the window frame.');
        result.app = appInfo(fa);
        result.frame = wf;
        if (selected) result.frontmost = frontmostWindow(fa);
        break;
      case 'snapshot':
        requireTrusted();
        var sa = selected || resolveApp(req.app);
        rejectBlocked(sa);
        result.snapshot = snapshot(sa, req.maxNodes, req.rootElementIndex);
        break;
      case 'readText':
        result.fieldText = readFieldText(selected, req);
        break;
      default:
        var app = selected || resolveApp(req.app);
        rejectBlocked(app);
        if (req.op === 'screenshot' && selected) {
          result.action = exactScreenshot(app, req);
          break;
        }
        if (req.op === 'click') result.action = doClick(app, req);
        else if (req.op === 'type') result.action = doType(app, req);
        else if (req.op === 'key') result.action = doKey(app, req);
        else if (req.op === 'scroll') result.action = doScroll(app, req);
        else if (req.op === 'drag') result.action = doDrag(app, req);
        else if (req.op === 'setValue') result.action = doSetValue(app, req);
        else if (req.op === 'secondaryAction') result.action = doSecondary(app, req);
        else fail('invalid_argument', 'Unknown operation ' + req.op);
        if (!selected) sleep(0.35);
        try { result.snapshot = snapshot(app, req.maxNodes, undefined, !!selected); } catch (error) {
          if (!selected) throw error;
          // The action already ran and may have closed the window. Preserve its outcome.
        }
    }
    return JSON.stringify(result);
  } catch (e) {
    if (e && e.fail) return JSON.stringify({ ok: false, code: e.code, message: e.message });
    if (req && req.op === 'readText')
      return JSON.stringify({ ok: false, code: 'accessibility_error', message: 'macOS could not read the selected field.' });
    return JSON.stringify({ ok: false, code: 'accessibility_error', message: String(e && e.message ? e.message : e) });
  }
}
`;
