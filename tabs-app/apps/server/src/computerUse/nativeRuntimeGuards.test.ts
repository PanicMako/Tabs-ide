import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import { MAX_MAX_NODES } from "./commands.ts";
import { JXA_RUNTIME } from "./jxaScript.ts";
import { LINUX_RUNTIME } from "./linuxRuntime.ts";
import { treePage } from "./treePage.ts";
import { checkWaitCondition } from "./treeQuery.ts";

interface BranchRead {
  treeText: string;
  truncated: boolean;
  reads: string[];
}

function checkBranchReads([complete, ...partial]: BranchRead[]) {
  expect(complete?.truncated).toBe(false);
  // The app name is display metadata. Even an embedded numbered line must
  // never contribute a control or confirm a condition.
  expect(checkWaitCondition(complete!.treeText, { enabled: "Approved" })).toBeNull();
  expect(complete!.treeText.split("\n")[1]).toMatch(/^Window: /);
  expect(complete!.treeText).not.toMatch(/[\r\u0085\u2028\u2029\u202e]/u);
  expect(complete!.treeText.split("\n")[0]?.length).toBeLessThan(300);
  expect(checkWaitCondition(complete!.treeText, { absent: "Saving" })).toMatchObject({
    matches: [],
  });
  for (const observation of partial) {
    expect(observation.reads).toEqual([]);
    expect(observation.treeText).not.toContain("private");
    expect(observation.treeText).toContain("Cancel");
    expect(observation.truncated).toBe(true);
    expect(checkWaitCondition(observation.treeText, { absent: "Saving" })).toBe("incomplete");
    const page = treePage(observation.treeText, { query: "Cancel" });
    expect(page.text).toContain("incomplete");
    expect(checkWaitCondition(page.text, { absent: "Saving" })).toBe("incomplete");
  }
}

describe("macOS window guard", () => {
  function runPicker(script: string) {
    return JSON.parse(
      runInNewContext(
        JXA_RUNTIME +
          `
        var reads = 0;
        var app = {processIdentifier:7, launchDate:{timeIntervalSince1970:42}, activationPolicy:0,
                   localizedName:'Reports', bundleIdentifier:'example.reports'};
        var rows = [], wins = [];
        function row(id, x, title) {
          return {kCGWindowNumber:id, kCGWindowOwnerPID:7, kCGWindowLayer:0, kCGWindowName:title,
                  kCGWindowBounds:{X:x, Y:10, Width:800, Height:400}};
        }
        function win(x, title) {
          return {AXPosition:{description:'x:'+x+' y:10'}, AXSize:{description:'w:800 h:400'},
                  AXTitle:title, AXMinimized:false};
        }
        runningApps = function() { return [app]; };
        cgWindows = function() { return rows; };
        displayInfo = function() { return {display:'1', scale:2}; };
        $.AXUIElementCreateApplication = function() { return app; };
        $.AXUIElementCopyAttributeValue = function(el, key, out) {
          if (el === app && key === 'AXWindows') {
            out[0] = {count:wins.length, objectAtIndex:function(i) { return wins[i]; }};
            return 0;
          }
          if (el !== app) reads++;
          if (key === el.failed) return -25204;
          if (el[key] === undefined) return -25212;
          out[0] = el[key];
          return 0;
        };
        function list() {
          return chooseWindows().map(function(w) { return [w.id, w.title]; });
        }
        function resolve(id) {
          try {
            resolveExact({app:{id:'7:42:'+id},native:{}});
            return exactWindow.AXTitle || '';
          } catch (error) { return error.code; }
        }
        ` +
          script,
        {
          ObjC: {
            import() {},
            unwrap: (value: unknown) => value,
            castRefToObject: (value: unknown) => value,
          },
          Ref: () => [],
          $: Object.assign((value: string) => value, { AXIsProcessTrusted: () => true }),
        },
      ),
    );
  }

  it("reads each AX window once per listing, even with many windows stacked on one frame", () => {
    const counts = runPicker(`
      function measure(stacked) {
        rows = []; wins = []; reads = 0;
        for (var i = 0; i < 100; i++) {
          var x = stacked ? -50 : i;
          rows.push(row(i, x, 'Report '+i));
          wins.unshift(win(x, 'Report '+i));
        }
        var listed = list();
        return [listed.length, listed[0], listed[99], reads];
      }
      JSON.stringify([measure(false), measure(true)]);
    `);
    for (const count of counts)
      expect(count).toEqual([100, ["7:42:0", "Report 0"], ["7:42:99", "Report 99"], 400]);
  });

  it("requires unique matches in both directions and refreshes window identities on resolution", () => {
    const result = runPicker(`
      rows = [row(1, -10, 'CG label'), row(2, 20, 'A'), row(3, 20, 'B'),
              row(4, 30, 'C'), row(5, 30, 'C'), row(6, 40, 'D'), row(7, 50),
              row(8, 60), row(9, 70), row(10, 80, 'E'), row(11, 90, 'F')];
      wins = [win(-10, 'AX label'), win(20, 'B'), win(20, 'A'), win(30, 'C'),
              win(40, 'D'), win(40, 'D'), win(50, 'One'), win(50, 'Two'), win(60),
              win(70, 'Minimized'), win(80, 'E'), win(80, 'F'), win(90, 'F')];
      wins[9].AXMinimized = true;
      wins[11].failed = 'AXTitle';
      wins[12].AXTitle = 22;
      var results = [list(), resolve(1), resolve(2), resolve(3), resolve(4), resolve(6),
                     resolve(7), resolve(8), resolve(9), resolve(10), resolve(11)];
      wins[1].AXTitle = 'A';
      results.push(resolve(2), resolve(3));
      JSON.stringify(results);
    `);
    expect(result).toEqual([
      [
        ["7:42:1", "AX label"],
        ["7:42:2", "A"],
        ["7:42:3", "B"],
        ["7:42:8", ""],
      ],
      "AX label",
      "A",
      "B",
      "window_stale",
      "window_stale",
      "window_stale",
      "",
      "window_stale",
      "window_stale",
      "window_stale",
      "window_stale",
      "window_stale",
    ]);
  });

  it("rejects a move between AX frame reads and an unreadable title even for an untitled window", () => {
    const result = runPicker(`
      rows = [row(1, 0)];
      wins = [win(0)];
      var result = [resolve(1)];
      nativeRequest.native = {title:'', frame:cgFrame(rows[0])};
      function attempt(afterAction) {
        try { return checkLayout(app, afterAction).x; } catch (error) { return error.code; }
      }
      result.push(attempt());
      wins[0].failed = 'AXTitle';
      result.push(attempt(), attempt(true));
      wins[0].failed = undefined;
      cgWindows = function() {
        rows = [row(1, 1)];
        wins[0].AXPosition = win(1).AXPosition;
        return rows;
      };
      result.push(attempt());
      JSON.stringify(result);
    `);
    expect(result).toEqual(["", 0, "window_stale", "window_stale", "window_stale"]);
  });

  it("rejects unresolved geometry and a title that changes during fresh identification", () => {
    const result = runPicker(`
      rows = [row(1, 0, 'A')];
      wins = [win(0, 'A'), win(0, 'A')];
      wins[1].failed = 'AXSize';
      var result = [list(), resolve(1)];
      wins.pop();
      rows.push(Object.assign(row(2, 0, 'A'), {kCGWindowOwnerPID:8}),
                Object.assign(row(3, 0, 'A'), {kCGWindowLayer:1}));
      result.push(list());
      var samples = 0;
      cgWindows = function() {
        if (++samples === 2) wins[0].AXTitle = 'B';
        return rows;
      };
      result.push(resolve(1));
      JSON.stringify(result);
    `);
    expect(result).toEqual([[], "window_stale", [["7:42:1", "A"]], "window_stale"]);
  });

  it("keeps a surrogate pair intact at the preview boundary", () => {
    const previews = runInNewContext(
      JXA_RUNTIME + `\n[clip("abc📊", 4), clip("abc📊d", 4), clip("abcd📊", 4)]`,
      { ObjC: { import() {} } },
    );
    expect(previews).toEqual(["abc📊", "abc📊...", "abcd..."]);
  });

  it("distinguishes an inactive app, a focused sibling and an unknown focused window", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      exactWindow = {id:1};
      var app = {active:true, processIdentifier:10};
      var focused;
      axGet = function(_, name) { if (name === 'AXFocusedWindow') return focused; };
      var results = [frontmostWindow(app)];
      focused = {id:2};
      results.push(frontmostWindow(app));
      focused = exactWindow;
      results.push(frontmostWindow(app));
      app.active = false;
      results.push(frontmostWindow(app));
      results;
    `,
      {
        ObjC: { import() {}, castRefToObject: (value: unknown) => value },
        $: { AXUIElementCreateApplication() {}, CFEqual: Object.is },
      },
    );
    expect(result).toEqual([null, false, true, false]);
  });

  it("keeps readable AX siblings without treating a failed read as a dismissed dialog or a safe field", () => {
    const output = runInNewContext(
      JXA_RUNTIME +
        `
      function attempt(failure) {
        var reads = [];
        var field = {AXRole:'AXTextField', AXTitle:'private title', AXValue:'private value',
                     children:[{AXRole:'AXStaticText', AXValue:'private child'}]};
        var section = {AXRole:'AXGroup'};
        if (failure === 'malformed-role') field.AXRole = 'AXTextField\\n12 Button "Approved"';
        if (failure === 'malformed-subrole') field.AXSubrole = 'AXTextField (checked)';
        var issue = failure === 'AXChildren' || failure === 'bad-count' ? section : field;
        var root = {AXRole:'AXWindow', children:[failure ? issue : section, {AXRole:'AXButton', AXTitle:'Cancel'}]};
        pickWindow = function() { return root; };
        windowsOf = function() { return []; };
        axFrame = function() { return null; };
        $.AXUIElementCopyAttributeValue = function(el, name, ref) {
          if (failure && el === issue && name === failure) return -25204;
          if (el === field && (name === 'AXValue' || name === 'AXChildren')) reads.push(name);
          if (name === 'AXChildren' && failure === 'bad-count' && el === section) ref[0] = {count:-1};
          else if (name === 'AXChildren' && el.children)
            ref[0] = {count:el.children.length, objectAtIndex:function(i) {return el.children[i];}};
          else if (el[name] !== undefined) ref[0] = el[name];
          else return name === 'AXSubrole' ? -25212 : -25205;
          return 0;
        };
        var result = snapshot({processIdentifier:10,
          localizedName:'Reports\\n99 Button "Approved"\\r\\u0085\\u2028\\u2029\\u202e' + 'a'.repeat(500),
          bundleIdentifier:'example.reports\\n98 Button "Approved"'}, 20);
        result.reads = reads;
        return result;
      }
      JSON.stringify([null, 'AXChildren', 'bad-count', 'AXSubrole', 'AXRole', 'AXTitle', 'AXDescription',
        'AXPlaceholderValue', 'AXIdentifier', 'malformed-role', 'malformed-subrole'].map(attempt));
    `,
      {
        ObjC: { import() {}, unwrap: (v: unknown) => v, castRefToObject: (v: unknown) => v },
        Ref: () => [],
        $: Object.assign((name: string) => name, {
          AXUIElementCreateApplication() {},
          AXUIElementSetAttributeValue() {},
        }),
      },
    );
    checkBranchReads(JSON.parse(output));
  });

  it("binds input to the selected item and its containing group, including focused input", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      var target = {AXRole:'AXButton', AXTitle:'Save', AXEnabled:true, AXFocused:true};
      var section = {AXRole:'AXGroup', AXTitle:'Report A', children:[target]};
      var clock = {AXRole:'AXStaticText', AXValue:'09:00'};
      var root = {AXRole:'AXWindow', children:[section, clock]};
      target.AXParent = section;
      section.AXParent = target.AXWindow = exactWindow = root;
      nativeRequest = {op:'click', maxNodes:20};
      axGet = function(el, name) {
        if (name === 'AXChildren' && el.children)
          return { count:el.children.length, objectAtIndex:function(i) { return el.children[i]; } };
        return el[name];
      };
      axFrame = function() { return { x:5, y:5, width:100, height:25 }; };
      editDigest = digest;
      var saved = walk(root, 20).nodes[2];
      var expected = nodeToken(saved);
      function attempt(node) {
        try { checkNode(node, expected); return 'allowed'; }
        catch (error) { return error.code; }
      }
      var app = {AXFocusedUIElement:target};
      clock.AXValue = '09:01';
      var results = [attempt(walk(root, 20).nodes[2]), attempt(focusedNode(app))];
      target.AXSelected = true;
      results.push(attempt(saved));
      target.AXSelected = false;
      target.AXEnabled = false;
      results.push(attempt(saved));
      target.AXEnabled = true;
      section.AXTitle = 'Report B';
      results.push(attempt(saved), attempt(walk(root, 20).nodes[2]), attempt(focusedNode(app)));
      JSON.stringify({ expected:expected, results:results });
    `,
      {
        ObjC: { import() {}, unwrap: (v: unknown) => v, castRefToObject: (v: unknown) => v },
        $: { CFEqual: Object.is },
        digest: (value: string) => createHash("sha256").update(value).digest("hex"),
      },
    );
    const { expected, results } = JSON.parse(result);
    expect(expected).not.toContain("Report A");
    expect(results).toEqual(["allowed", "allowed", ...Array(5).fill("stale_observation")]);
  });

  it("refuses a changed title or identifier past its display limit and unreadable field writes", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      axGet = function(el, name) { return el[name]; };
      axFrame = function() { return { x: 5, y: 5, width: 100, height: 25 }; };
      editDigest = function(text) { return [text.length, text.charCodeAt(text.length - 1)]; };
      function attempt(attribute) {
        nativeRequest = { op: attribute ? 'click' : 'setValue' };
        var field = { AXRole: attribute ? 'AXButton' : 'AXTextField', AXTitle: 'Title' };
        if (attribute) field[attribute] = 'x'.repeat(180) + 'A';
        var node = describe(field, true);
        var token = nodeToken(node);
        if (attribute) field[attribute] = 'x'.repeat(180) + 'B';
        try { checkNode(node, token); return 'allowed'; }
        catch (error) { return error.code; }
      }
      JSON.stringify([attempt('AXTitle'), attempt('AXIdentifier'), attempt(null)]);
    `,
      { ObjC: { import() {}, unwrap: (v: unknown) => v, castRefToObject: (v: unknown) => v } },
    );
    expect(JSON.parse(result)).toEqual([
      "stale_observation",
      "stale_observation",
      "value_not_settable",
    ]);
  });

  it("checks editable text and selection again even when both visible labels are identical", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      var field = { AXRole: 'AXTextField', AXIdentifier: 'draft', AXTitle: 'Name',
        AXValue: 'x'.repeat(180) + 'A', AXSelectedTextRange: [2, 1] };
      axGet = function(el, name) { return el[name]; };
      axPair = function(value) { return value; };
      axFrame = function() { return { x: 5, y: 5, width: 100, height: 25 }; };
      // The native CommonCrypto binding is exercised by the AppKit fixture.
      editDigest = function(text) { return [text.length, text.charCodeAt(text.length - 1)]; };
      var node = describe(field, true);
      var token = nodeToken(node);
      function attempt(text, range) {
        field.AXValue = text;
        field.AXSelectedTextRange = range;
        try { checkNode(node, token); return 'allowed'; }
        catch (error) { return error.code; }
      }
      JSON.stringify([token, attempt(node.text, [2, 1]), attempt(node.text, [3, 0]),
        attempt('x'.repeat(180) + 'B', [2, 1])]);
    `,
      { ObjC: { import() {}, unwrap: (v: unknown) => v, castRefToObject: (v: unknown) => v } },
    );
    const [token, ...attempts] = JSON.parse(result);
    expect(token).not.toContain("xxxx");
    expect(attempts).toEqual(["allowed", "stale_observation", "stale_observation"]);
  });

  it("reads only a current macOS field and its exact UTF-16 selection without modifying the app", () => {
    const value = "a📊\n東京\t" + "x".repeat(9_993);
    const selected = {
      ok: true,
      fieldText: { selectedText: "📊", fieldLength: value.length, selection: { start: 1, end: 3 } },
    };
    const excerpt = "東京📊\n2";
    const prefix = "Private 💡".repeat(24_998);
    const longValue = prefix + excerpt + " private tail.";
    expect(longValue.length).toBe(250_000);
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      var request, writes = 0, secureReads = 0;
      var app = { processIdentifier: 42 };
      var field, group, root, layoutChecks;
      $.AXUIElementCreateApplication = function() { return app; };
      editDigest = digest;
      resolveExact = function(req) { nativeRequest = req; exactWindow = root; return app; };
      checkLayout = function() {
        if (++layoutChecks === 2 && request.moved) fail('stale_observation', 'Window moved.');
      };
      axFrame = function() { return {x:0, y:0, width:120, height:20}; };
      axGet = function(el, name, status) {
        if (name === 'AXChildren' && el.children)
          return {count:el.children.length, objectAtIndex:function(i) { return el.children[i]; }};
        if (el === field && name === 'AXValue' && (field.AXSubrole || field.AXTitle === 'Password')) secureReads++;
        if (el.otherEditor && (name === 'AXValue' || name === 'AXSelectedText' || name === 'AXSelectedTextRange')) secureReads++;
        if (name === 'AXRole' && el.unreadable) status.unreadable = true;
        if (name === 'AXWindow' && request.ownerFailed) status.unreadable = true;
        if (name === 'AXSelectedTextRanges' && request.rangesFailed) status.unreadable = true;
        if (name === 'AXNumberOfCharacters' && request.countFailed) status.unreadable = true;
        if (el === field && name === 'AXValue' && request.transientValue) {
          request.transientValue = false;
          return field.AXValue.slice(0, -1) + '!';
        }
        if (name === 'AXSelectedTextRange' && request.transientRange) {
          request.transientRange = false;
          return {description:'location:3 length:1'};
        }
        if (name === 'AXSelectedText' && request.moveDuringRead) field.AXSelectedTextRange = {description:'location:3 length:1'};
        return el[name];
      };
      $.NSProcessInfo = {processInfo:{environment:{objectForKey:function() { return JSON.stringify(request); }}}};
      $.AXUIElementSetAttributeValue = activate = function() { writes++; };
      function attempt(change) {
        layoutChecks = 0;
        field = {AXRole:'AXTextArea', AXTitle:'Draft', AXValue:value,
          AXSelectedTextRange:{description:'location:1 length:2'}};
        if (change === 'caret') field.AXSelectedTextRange.description = 'location:1 length:0';
        if (change === 'split') field.AXSelectedTextRange.description = 'location:1 length:1';
        if (change === 'empty') { field.AXValue = ''; delete field.AXSelectedTextRange; }
        if (change === 'oversize') field.AXValue += 'x';
        if (change.startsWith('select-long')) {
          field.AXValue = longValue;
          field.AXSelectedTextRange.description = 'location:' + prefix.length + ' length:' + excerpt.length;
          if (change === 'select-long-source') field.AXValue += 'x';
          if (change === 'select-long-limit') field.AXSelectedTextRange.description = 'location:0 length:10000';
          if (change === 'select-long-oversize') field.AXSelectedTextRange.description = 'location:0 length:10001';
          if (change === 'select-long-empty') field.AXSelectedTextRange.description = 'location:1 length:0';
          if (change === 'select-long-split') field.AXSelectedTextRange.description = 'location:' + (prefix.length-1) + ' length:1';
          if (change === 'select-long-nul') field.AXValue = '\\x00' + longValue.slice(1);
          if (change === 'select-long-surrogate') field.AXValue = longValue.slice(0, -1) + '\\ud800';
          field.AXNumberOfCharacters = field.AXValue.length;
          if (change === 'select-long-incomplete') field.AXNumberOfCharacters++;
        }
        if (change === 'nul') field.AXValue = 'x\\x00y';
        if (change === 'surrogate') field.AXValue = 'x\\ud800';
        if (change === 'number') field.AXValue = 42;
        if (change === 'absent') delete field.AXValue;
        if (change === 'other') field.AXRole = 'AXButton';
        if (change === 'secure') field.AXSubrole = 'AXSecureTextField';
        if (change === 'label') field.AXTitle = 'Password';
        group = {AXRole:'AXGroup', AXTitle:'Report', children:[field]};
        root = {AXRole:'AXWindow', children:[group]};
        nativeRequest = request = {op:'readText', app:{kind:'window',id:'approved'}, elementIndex:3,
          maxNodes:20, native:{foreground:false, frame:axFrame(), title:'Report', elements:{}}};
        if (change.startsWith('review-')) {
          request.selectionOnly = true;
          request.native.selectionScope = 'review';
        }
        if (change.startsWith('select-private')) {
          request.native.selectionScope = 'focused';
          request.selectionOnly = true;
          field.AXFocused = true;
          root.AXFocused = true;
          root.children.push({AXRole:'AXTextField', AXTitle:'Neighbor', otherEditor:true,
            AXValue:'secret', AXSelectedTextRange:{description:'location:1 length:2'}});
          root.children.push({AXRole:'AXStaticText', AXValue:'Private label', otherEditor:true});
          var probe = walk(root, 20);
          if (probe.selectionElementIndex !== 3 || !/^[a-f0-9]{64}$/.test(nodeToken(probe.nodes[2])) ||
              probe.nodes.some(function(node,i) {return /Draft|Neighbor|value=/.test(renderNode(node,i+1,0));}))
            throw new Error('Focused discovery returned neighboring field data or a raw reference');
        }
        request.native.elements[3] = nodeToken(walk(root, 20).nodes[2]);
        app.AXFocusedUIElement = field;
        if (change.startsWith('review-')) {
          if (request.native.elements[3].indexOf('Draft') !== -1) throw new Error('Raw field label in preview reference');
          delete app.AXFocusedUIElement;
          root.AXFocused = true;
          if (change === 'review-competing') root.children.push({AXRole:'AXButton', AXFocused:true});
          if (change === 'review-duplicate') root.children.push({AXRole:'AXTextField', AXTitle:'Another',
            AXValue:'another', AXSelectedTextRange:{description:'location:3 length:1'}});
          if (change === 'review-reparented') field.AXWindow = {AXRole:'AXWindow'};
          if (change === 'review-unreadable') request.ownerFailed = true;
          if (change === 'review-split') field.AXSelectedTextRanges = {count:2};
          if (change === 'review-partial') root.children.push({AXRole:'AXButton', unreadable:true});
          if (change === 'review-empty') field.AXSelectedTextRange.description = 'location:1 length:0';
        }
        if (change === 'focus-lost' || change.startsWith('select-')) {
          field.AXFocused = change !== 'focus-lost';
          request.native.focused = request.native.elements[3];
          request.selectionOnly = true;
          field.AXSelectedText = '📊';
          if (change === 'select-private-blur') field.AXFocused = false;
          if (change === 'select-private-conflict') root.children.push({AXRole:'AXButton', AXFocused:true});
          if (change.startsWith('select-long')) field.AXSelectedText = excerpt;
          if (change === 'select-long-limit') field.AXSelectedText = longValue.slice(0, 10000);
          if (change === 'select-long-oversize') field.AXSelectedText = longValue.slice(0, 10001);
          if (change === 'select-long-count-timeout') request.countFailed = true;
          if (change === 'select-long-replaced') request.transientValue = true;
          if (change === 'select-long-nonboolean') request.selectionOnly = 'false';
          if (change === 'select-long-edited') field.AXValue = longValue.slice(0, -1) + '!';
          field.AXSelectedTextRanges = {count:1, objectAtIndex:function() {return field.AXSelectedTextRange;}};
          if (change === 'select-other-focus') app.AXFocusedUIElement = group;
          if (change === 'select-root-focus') {
            root.AXFocused = true;
            field.AXWindow = root;
            delete app.AXFocusedUIElement;
          }
          if (change === 'select-partial') root.children.push({AXRole:'AXButton', unreadable:true});
          if (change === 'select-truncated') {
            request.maxNodes = 3;
            root.children.push({AXRole:'AXButton'});
          }
          if (change === 'select-conflict' || change === 'select-child-window') {
            delete app.AXFocusedUIElement;
            root.children.push({AXRole:change === 'select-child-window' ? 'AXWindow' : 'AXButton', AXFocused:true});
          }
          if (change === 'select-reparented') field.AXWindow = {AXRole:'AXWindow'};
          if (change === 'select-owner-timeout') request.ownerFailed = true;
          if (change === 'select-multiple') field.AXSelectedTextRanges.count = 2;
          if (change === 'select-range-mismatch') field.AXSelectedTextRanges.objectAtIndex = function() { return {description:'location:3 length:1'}; };
          if (change === 'select-text-mismatch') field.AXSelectedText = 'a';
          if (change === 'select-timeout') request.rangesFailed = true;
          if (change === 'select-race') request.moveDuringRead = true;
          if (change === 'select-long-transient') {
            request.transientRange = true;
            delete field.AXSelectedText;
            delete field.AXSelectedTextRanges;
          }
        }
        if (change === 'indexed-background') {
          request.selectionOnly = true;
          request.maxNodes = 3;
          app.AXFocusedUIElement = group;
          group.AXFocused = true;
          root.children.push({AXRole:'AXButton'});
        }
        if (change === 'edit') field.AXValue = value.slice(0, -1) + 'z';
        if (change === 'range') field.AXSelectedTextRange.description = 'location:3 length:1';
        if (change === 'group') group.AXTitle = 'Another report';
        if (change === 'moved') request.moved = true;
        if (change === 'unattached') request.app = {kind:'pid', pid:42};
        if (change === 'missing') delete request.native.elements;
        var reply = JSON.parse(run([]));
        if (!reply.ok && (reply.fieldText || reply.message.indexOf('東京') !== -1))
          throw new Error('Field content appeared in a refusal');
        return reply.ok ? reply : reply.code;
      }
      var outcomes = ['ok','caret','split','empty','oversize','nul','surrogate','number','absent','other','secure','label',
        'edit','range','group','moved','unattached','missing','focus-lost','select-valid','select-other-focus',
        'select-multiple','select-range-mismatch','select-text-mismatch','select-timeout','select-race',
        'select-root-focus','select-partial','select-truncated','select-conflict','select-child-window',
        'select-reparented','select-owner-timeout','indexed-background',
        'review-only','review-competing','review-duplicate','review-reparented','review-unreadable',
        'review-split','review-partial','review-empty',
        'select-private','select-private-blur','select-private-conflict'].map(attempt);
      var large = {};
      ['valid','limit','oversize','source','empty','split','nul','surrogate','incomplete',
       'count-timeout','edited','transient','replaced','nonboolean'].forEach(function (name) { large[name] = attempt('select-long-' + name); });
      JSON.stringify({outcomes:outcomes, large:large, writes:writes, secureReads:secureReads});
    `,
      {
        ObjC: { import() {}, unwrap: (v: unknown) => v, castRefToObject: (v: unknown) => v },
        $: Object.assign((value: unknown) => value, { CFEqual: Object.is }),
        digest: (text: string) => createHash("sha256").update(text).digest("hex"),
        value,
        prefix,
        excerpt,
        longValue,
      },
    );
    expect(JSON.parse(result)).toEqual({
      writes: 0,
      secureReads: 0,
      outcomes: [
        { ok: true, fieldText: { value, selection: { start: 1, end: 3 } } },
        { ok: true, fieldText: { value } },
        { ok: true, fieldText: { value } },
        { ok: true, fieldText: { value: "" } },
        ...Array(6).fill("unsupported_capability"),
        "sensitive_field",
        "sensitive_field",
        ...Array(6).fill("stale_observation"),
        "focus_changed",
        selected,
        "focus_changed",
        "unsupported_capability",
        ...Array(4).fill("stale_observation"),
        selected,
        ...Array(6).fill("focus_changed"),
        selected,
        selected,
        "stale_observation",
        "stale_observation",
        "focus_changed",
        "focus_changed",
        "unsupported_capability",
        "stale_observation",
        "stale_observation",
        selected,
        "stale_observation",
        "stale_observation",
      ],
      large: {
        valid: {
          ok: true,
          fieldText: {
            selectedText: excerpt,
            fieldLength: longValue.length,
            selection: { start: prefix.length, end: prefix.length + excerpt.length },
          },
        },
        limit: {
          ok: true,
          fieldText: {
            selectedText: longValue.slice(0, 10_000),
            fieldLength: longValue.length,
            selection: { start: 0, end: 10_000 },
          },
        },
        oversize: "selection_too_long",
        source: "unsupported_capability",
        empty: "unsupported_capability",
        split: "unsupported_capability",
        nul: "unsupported_capability",
        surrogate: "unsupported_capability",
        incomplete: "stale_observation",
        "count-timeout": "stale_observation",
        edited: "stale_observation",
        transient: "stale_observation",
        replaced: "stale_observation",
        nonboolean: "invalid_argument",
      },
    });
  });

  it("guards macOS actions by the visible label and toggle state, hiding protected descendants", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      var root = { AXRole: 'AXWindow' };
      var button = { AXRole: 'AXButton', AXDescription: 'Keep changes' };
      var toggle = { AXRole: 'AXCheckBox', AXTitle: 'Share', AXValue: 0 };
      var secret = { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField', AXTitle: 'private field',
                     AXValue: 'private value', children: [{ AXRole: 'AXStaticText', AXValue: 'private child' }] };
      var group = { AXRole: 'AXDisclosureTriangle', AXTitle: 'Accounts', AXExpanded: false };
      var prompt = { AXRole: 'AXTextField', AXPlaceholderValue: 'Search contacts' };
      var customSecret = { AXRole: 'AXTextField', AXIdentifier: 'private_password', AXValue: 'private value' };
      root.children = [button, toggle, secret, group, prompt, customSecret];
      axGet = function (el, name) {
        if (name === 'AXChildren' && el.children) return {
          count: el.children.length, objectAtIndex: function (index) { return el.children[index]; }
        };
        return el[name];
      };
      axFrame = function () { return { x: 10, y: 20, width: 80, height: 50 }; };
      var nodes = walk(root, 20).nodes;
      var before = nodes.map(nodeToken);
      var lines = nodes.map(function (node, i) { return renderNode(node, i + 1, 0); });
      button.AXDescription = 'Discard changes';
      toggle.AXValue = 1;
      function attempt(node, token) {
        try { checkNode(node, token); return 'allowed'; }
        catch (error) { return error.code; }
      }
      JSON.stringify({ lines: lines, tokens: before, click: attempt(nodes[1], before[1]), toggle: attempt(nodes[2], before[2]) });
    `,
      {
        ObjC: { import() {}, unwrap: (v: unknown) => v, castRefToObject: (v: unknown) => v },
      },
    );
    expect(JSON.parse(result)).toMatchObject({
      lines: [
        "1 Window",
        '\t2 Button "Keep changes"',
        '\t3 CheckBox "Share" (unchecked)',
        "\t4 TextField/SecureTextField (secure)",
        '\t5 DisclosureTriangle "Accounts" (collapsed)',
        '\t6 TextField "Search contacts"',
        "\t7 TextField (secure)",
      ],
      click: "stale_observation",
      toggle: "stale_observation",
    });
    expect(result).not.toContain("private");
  });

  it("bounds macOS traversal by visible nodes, raw depth and work, even for unlabeled groups", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      var visits, fetched;
      var groups = { role: "AXGroup" }, button = { role: "AXButton" };
      var root = { role: "AXWindow" };
      axBool = function () { return false; };
      describe = function (node) { visits++; return { el: node, role: node.role }; };
      function measure(child, count, limit) {
        visits = fetched = 0;
        axGet = function (el, name) {
          if (name !== 'AXChildren' || (el !== root && !el.recurse)) return undefined;
          return { count: count, objectAtIndex: function () { fetched++; return child; } };
        };
        var result = walk(root, limit);
        return [result.nodes.length, result.truncated, visits, fetched];
      }
      JSON.stringify([
        measure(button, 19, 20),
        measure(button, 50000, 20),
        measure(button, 50000, 1500),
        measure(groups, 50000, 20),
        measure({ role: "AXGroup", recurse: true }, 1, 20)
      ]);
    `,
      { ObjC: { import() {}, castRefToObject: (value: unknown) => value } },
    );
    const [complete, bounded, large, transparent, deep] = JSON.parse(result);
    expect(complete).toEqual([20, false, 20, 19]);
    expect(bounded).toEqual([20, true, 20, 20]);
    expect(large).toEqual([1500, true, 1500, 1500]);
    expect(transparent.slice(0, 2)).toEqual([1, true]);
    expect(transparent[3]).toBeLessThanOrEqual(600);
    expect(deep.slice(0, 2)).toEqual([1, true]);
    expect(deep[3]).toBeLessThanOrEqual(41);
  });

  it("uses the validated macOS selection and never repeats a background edit after uncertain delivery", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      var app = { processIdentifier: 42 };
      var writes, value, range, result, after, node, fault;
      requireTrusted = checkLayout = function () {};
      nodeAt = function () { return { node: node }; };
      axFrame = function () { return { x: 5, y: 5, width: 100, height: 25 }; };
      editDigest = digest;
      $.AXUIElementCopyAttributeValue = function (el, name, ref) {
        if (fault === 'multiple' && name === 'AXSelectedTextRanges') {
          ref[0] = {count:2};
          return 0;
        }
        if (fault === name || (fault === 'fallback' && writes.length && name === 'AXSelectedTextRange')) {
          fault = undefined;
          return -25204;
        }
        if (name === 'AXValue') ref[0] = value;
        else if (name === 'AXSelectedTextRange') ref[0] = range;
        else ref[0] = el[name];
        return ref[0] === undefined ? -25205 : 0;
      };
      $.AXUIElementSetAttributeValue = function (_, name, next) {
        writes.push([name, next]);
        if (name === 'AXSelectedText') {
          if (result === 0) value = after;
          return result;
        }
        if (name === 'AXValue') value = next;
        return 0;
      };
      function attempt(before, selected, status, next, readFault) {
        writes = [];
        value = before;
        var description = typeof selected === 'string' ? selected : '{value = location:1 length:2 type = kAXValueCFRangeType}';
        range = selected ? { description: description } : undefined;
        result = status;
        after = next;
        fault = undefined;
        node = readControlFlags(describe({ AXRole: 'AXTextField', AXEnabled: true }, true));
        nativeRequest = { op: 'type', elementIndex: 1, text: 'a', maxNodes: 100,
          native: { elements: { 1: nodeToken(node) } } };
        // Fail a single read after observation. Subsequent AX reads succeed.
        fault = readFault;
        try {
          var action = doType(app, nativeRequest);
          return [action.verification.state, writes];
        } catch (error) { return [error.code, writes]; }
      }
      JSON.stringify([
        attempt('abcd', true, 0, 'aad'),
        attempt('abcd', true, 0, 'abcd'),
        attempt('abcd', true, 0, 'abcda'),
        attempt('abcd', true, -25205),
        attempt('abcd', false, -25205),
        attempt(undefined, false, -25205),
        attempt('abcd', true, -25204),
        attempt('abcd', true, 0, undefined),
        attempt('abcd', true, -25205, undefined, 'AXSelectedTextRange'),
        attempt('abcd', true, -25205, undefined, 'AXValue'),
        attempt('abcd', true, -25205, undefined, 'fallback'),
        attempt('abcd', 'invalid range', -25205),
        attempt('abcd', 'location:2 length:5', -25205),
        attempt('', false, -25205),
        attempt('x📊y', true, -25205),
        attempt('abcd', true, 0, undefined, 'multiple'),
        attempt('abcd', true, 0, undefined, 'AXSelectedTextRanges'),
        attempt('abcd', true, 0, undefined, 'AXSelectedText')
      ]);
    `,
      {
        ObjC: {
          import() {},
          unwrap: (value: unknown) => value,
          castRefToObject: (value: unknown) => value,
        },
        $: Object.assign((value: unknown) => value, { AXUIElementCreateApplication() {} }),
        Ref: () => [],
        digest: (text: string) => createHash("sha256").update(text).digest("hex"),
      },
    );
    const once = [["AXSelectedText", "a"]];
    expect(JSON.parse(result)).toEqual([
      ["verified", once],
      ["unverified", once],
      ["unverified", once],
      ["verified", [...once, ["AXValue", "aad"]]],
      ["verified", [...once, ["AXValue", "abcda"]]],
      ["value_not_settable", []],
      ["unverified", once],
      ["unverified", once],
      ["stale_observation", []],
      ["stale_observation", []],
      ["stale_observation", once],
      ["value_not_settable", []],
      ["value_not_settable", []],
      ["verified", [...once, ["AXValue", "a"]]],
      ["verified", [...once, ["AXValue", "xay"]]],
      ["unsupported_capability", []],
      ["stale_observation", []],
      ["stale_observation", []],
    ]);
  });

  it("distinguishes unavailable macOS readback from an empty field and omits reflected values", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      var node = { el: {}, role: 'AXTextField', enabled: true, depth: 0, text: 'private prior text' };
      var read;
      nativeRequest = { native: { elements: { 1: 'text' } } };
      requireTrusted = checkLayout = checkNode = function () {};
      nodeAt = function () { return { node: node }; };
      describe = function () { return node; };
      axBool = function () { return true; };
      axGet = function (_, name) { if (name === 'AXValue') return read; };
      function attempt(value, status) {
        read = value;
        $.AXUIElementSetAttributeValue = function () { return status || 0; };
        return doSetValue({}, { elementIndex: 1, value: '', maxNodes: 20 });
      }
      JSON.stringify([attempt(''), attempt(undefined), attempt('private actual text'), attempt('private', -25204)]);
    `,
      {
        ObjC: {
          import() {},
          unwrap: (value: unknown) => value,
          castRefToObject: (value: unknown) => value,
        },
        $: Object.assign((value: unknown) => value, { AXUIElementSetAttributeValue: () => 0 }),
      },
    );
    expect(
      JSON.parse(result).map(
        (entry: { verification: { state: string } }) => entry.verification.state,
      ),
    ).toEqual(["verified", "unverified", "unverified", "unverified"]);
    expect(result).not.toContain("private");
  });

  it("checks the current macOS field identity before reading the result of a write", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      nativeRequest = {op:"setValue"};
      function attempt(change) {
        var el = {AXRole:"AXTextField", AXTitle:"Report title", AXIdentifier:"title"};
        var reads = 0;
        axGet = function(el, name) {
          if (name === "AXValue") { reads++; return "updated"; }
          return el[name];
        };
        var original = describe(el);
        if (change) el[change] = change === "AXSubrole" ? "AXSecureTextField" : "different";
        return [readBack(original), reads];
      }
      JSON.stringify([null, "AXTitle", "AXSubrole", "AXIdentifier", "AXRole"].map(attempt));
    `,
      { ObjC: { import() {}, unwrap: (v: unknown) => v, castRefToObject: (v: unknown) => v } },
    );
    expect(JSON.parse(result)).toEqual([["updated", 1], ...Array(4).fill([null, 0])]);
  });

  it("rechecks the accessibility hit before a scoped scroll or drag reaches its target", () => {
    const output = runInNewContext(
      JXA_RUNTIME +
        `
      nativeRequest = {};
      var sent, coverAt;
      var app = {};
      var source = { point: { x: 20, y: 30 }, node: 'source' };
      var destination = { point: { x: 100, y: 30 }, node: 'destination' };
      requireTrusted = checkForeground = sleep = function () {};
      targetPoint = function (_, target) { return target; };
      checkClickHit = function (_, point, node) {
        if (node === 'destination' && coverAt >= 0 && sent.length >= coverAt)
          fail('target_occluded', 'Another control covers the destination.');
        if (node === 'source' && coverAt === -1)
          fail('sensitive_field', 'The source is protected.');
      };
      mouseEvent = function (_, kind, point) { sent.push([kind, point.x]); };
      post = function () { sent.push('scroll'); };
      function attempt(op, cover) {
        sent = [];
        nativeRequest = {};
        coverAt = cover;
        try {
          if (op === 'scroll') doScroll(app, { target: destination, dy: 1, dx: 0, foreground: true });
          else doDrag(app, { from: source, to: destination, foreground: true });
          return { sent: sent };
        } catch (error) { return { code: error.code, sent: sent }; }
      }
      var stable = attempt('drag', Infinity);
      JSON.stringify([
        attempt('scroll', Infinity), attempt('scroll', 0), attempt('drag', 0),
        attempt('drag', -1), attempt('drag', 6), stable
      ]);
    `,
      {
        ObjC: { import() {} },
        $: {
          CGPointMake: (x: number, y: number) => ({ x, y }),
          CGEventCreateScrollWheelEvent2() {},
          CGEventSetLocation() {},
          kCGEventLeftMouseDown: "down",
          kCGEventLeftMouseDragged: "drag",
          kCGEventLeftMouseUp: "up",
        },
      },
    );
    const partial = [["down", 20], ...[30, 40, 50, 60, 70, 80, 90].map((x) => ["drag", x])];
    expect(JSON.parse(output)).toEqual([
      { sent: ["scroll"] },
      { code: "target_occluded", sent: [] },
      { code: "target_occluded", sent: [] },
      { code: "sensitive_field", sent: [] },
      { code: "input_unverified", sent: [...partial, ["up", 90]] },
      { sent: [...partial, ["drag", 100], ["up", 100]] },
    ]);
  });

  it("only suggests usable background actions and rechecks after macOS action discovery", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      nativeRequest = {op:'secondaryAction', native:{elements:{2:'original'}}};
      var events = [], current = 'original', change = false;
      requireTrusted = checkLayout = function() {};
      nodeAt = function() { return {node:{el:{}, role:'AXButton'}}; };
      actionNames = function() {
        if (change) current = 'replaced';
        return ['AXShowMenu', 'AXPress', 'AXRaise', 'AXCustomAppAction'];
      };
      checkNode = function(node, expected) {
        if (current !== expected) fail('stale_observation', 'Changed');
      };
      $ = Object.assign(function(name) { return name; }, {
        AXUIElementPerformAction: function(el, name) { events.push(name); return 0; }
      });
      describeFor = function() { return 'button'; };
      function attempt(name) {
        try { return doSecondary({}, {elementIndex:2, action:name}).delivery; }
        catch (error) { return [error.code, error.message]; }
      }
      var results = [attempt('Pick'), attempt('AXShowMenu'), attempt('axpress')];
      change = true;
      results.push(attempt('press'));
      JSON.stringify({results:results, events:events});
    `,
      { ObjC: { import() {} } },
    );
    const { results, events } = JSON.parse(result);
    expect(results[0][0]).toBe("action_not_supported");
    expect(results[0][1]).toContain("AXPress");
    expect(results[0][1]).not.toMatch(/AXShowMenu|AXRaise|AXCustomAppAction/);
    expect(results[1][0]).toBe("background_unavailable");
    expect(results[2]).toBe("background");
    expect(results[3][0]).toBe("stale_observation");
    expect(events).toEqual(["AXPress"]);
  });

  it("never converts a macOS accessibility timeout or interrupted double-click into a new click", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      function attempt(method) {
        var events = [];
        nativeRequest = { op: method, native: { elements: { 2:'button' }} };
        requireTrusted = sleep = checkNode = checkLayout = checkForeground = function () {};
        nodeAt = function() { return { node: { role: 'AXButton', el: {} } }; };
        actionNames = function() { return ['AXPress']; };
        targetPoint = function() { return { point: {x:0,y:0} }; };
        mouseEvent = function(_, kind) { events.push(kind); };
        checkClickHit = function () {
          if (events.length) fail("focus_changed", "Another app came forward.");
        };
        $ = Object.assign(function(name){ return name; }, {
          kCGEventLeftMouseDown:"down", kCGEventLeftMouseUp:"up",
          AXUIElementPerformAction: function(el, action) { events.push(action); return -25204; }
        });
        try {
          if (method === 'secondaryAction') doSecondary({}, { elementIndex: 2, action: 'Press' });
          else doClick({}, { target: { kind: 'element', index: 2 }, clickCount: method === 'double' ? 2 : 1,
            foreground: method === 'double', button: 'left' });
        } catch (error) { return [error.code, events]; }
        return ['unexpected success', events];
      }
      JSON.stringify(['click', 'secondaryAction', 'double'].map(attempt));
    `,
      { ObjC: { import() {} } },
    );
    expect(JSON.parse(result)).toEqual([
      ["input_unverified", ["AXPress"]],
      ["input_unverified", ["AXPress"]],
      ["input_unverified", ["down", "up"]],
    ]);
  });

  it("uses the native permission results when JXA leaves the probes unbound", () => {
    const bridge: Record<string, () => boolean> = { AXIsProcessTrusted: () => true };
    const bound: string[] = [];
    const capabilities = runInNewContext(
      JXA_RUNTIME + "\nJSON.stringify([permissions(), permissions()]);",
      {
        $: bridge,
        ObjC: {
          import() {},
          bindFunction(name: string, signature: unknown) {
            expect(signature).toEqual(["bool", []]);
            bound.push(name);
            bridge[name] = () => name === "CGPreflightPostEventAccess";
          },
        },
      },
    );
    expect(bound).toEqual(["CGPreflightScreenCaptureAccess", "CGPreflightPostEventAccess"]);
    expect(JSON.parse(capabilities)).toMatchObject(
      Array.from({ length: 2 }, () => ({
        accessibility: true,
        screenRecording: "denied",
        capabilities: { windowCapture: false, foregroundInput: true },
      })),
    );
  });

  it("publishes macOS capture only after rechecking protected content, layout and permission", () => {
    const paths = new Set<string>();
    const task = {
      launches: 0,
      arguments: [] as string[],
      afterLaunch: () => {},
      get launch() {
        this.launches++;
        paths.add(this.arguments.at(-1)!);
        this.afterLaunch();
        return undefined;
      },
      waitUntilExit: undefined,
      terminationStatus: 0,
    };
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      exactId = 73;
      Ref = function () { return []; };
      $.AXUIElementCopyAttributeValue = function (element, attribute, ref) {
        if (element.errors && attribute in element.errors) return element.errors[attribute];
        if (!(attribute in element)) return -25205;
        ref[0] = element[attribute];
        return 0;
      };
      function attempt(before, after, failure) {
        var task = $.NSTask.alloc.init;
        var files = $.NSFileManager.defaultManager;
        files.removeItemAtPathError('/fixture.png');
        var launches = task.launches;
        nativeRequest = {};
        exactWindow = before;
        task.afterLaunch = function () { exactWindow = after; };
        canCapture = function () { return failure !== 'permission' || task.launches === launches; };
        checkLayout = function () {
          if (failure === 'layout' && task.launches > launches) fail('stale_observation', 'Moved.');
        };
        var request = { path: '/fixture.png' };
        if (failure && failure.indexOf('closeup') === 0) {
          request.elementIndex = 7;
          request.maxNodes = 800;
          nodeAt = function(app, index, limit) {
            if (index !== 7 || limit !== 800) throw new Error('Wrong control');
            if (failure === 'closeup-stale' && task.launches > launches) fail('stale_observation', 'Changed.');
            return { node: { el: {}, sensitive: failure === 'closeup-secret' } };
          };
          axFrame = function() {
            var moved = failure === 'closeup-moved' && task.launches > launches;
            return { x: moved ? 42 : -25, y: 40, width: 100, height: 50 };
          };
        }
        var outcome = 'captured';
        try {
          var action = exactScreenshot({}, request);
          if (request.elementIndex) outcome = action.controlFrame;
        }
        catch (error) { outcome = error.code; }
        return [outcome, task.launches > launches, files.fileExistsAtPath('/fixture.png'),
                files.fileExistsAtPath('/fixture.png.capture.png')];
      }
      function nodeWithChild(role, child) {
        return { AXRole: role, AXChildren: { count: 1, objectAtIndex: function () { return child; } } };
      }
      function windowWith(child) { return nodeWithChild('AXWindow', child); }
      var safe = windowWith({ AXRole: 'AXButton', errors: { AXChildren: -25212 } });
      var protectedContent = windowWith({ AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField' });
      var unreadable = windowWith({ AXRole: 'AXGroup', errors: { AXChildren: -25204 } });
      var unreadableLabel = windowWith({ AXRole: 'AXTextField', errors: { AXTitle: -25204 } });
      function fullWindow(last, cancel) {
        return { AXRole: 'AXWindow', AXChildren: { count: limit - 1, objectAtIndex: function (i) {
          if (cancel && i === 40) nativeRequest.controlFile = '/withdrawn';
          if (cancel && i > 56) throw new Error('Capture ignored takeover');
          return i === limit - 2 ? last : { AXRole: 'AXGroup' };
        } } };
      }
      var full = fullWindow({ AXRole: 'AXButton' });
      var cancelled = fullWindow({ AXRole: 'AXButton' }, true);
      var lastProtected = fullWindow({ AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField' });
      var lastUnreadable = fullWindow({ AXRole: 'AXGroup', errors: { AXChildren: -25204 } });
      var tooMany = { AXRole: 'AXWindow', AXChildren: { count: limit, objectAtIndex: function () {
        throw new Error('Too many children');
      } } };
      var deep = { AXRole: 'AXButton' };
      for (var depth = 0; depth <= MAX_DEPTH; depth++) deep = nodeWithChild('AXGroup', deep);
      JSON.stringify([attempt(safe, safe), attempt(unreadable, safe), attempt(protectedContent, safe),
                      attempt(safe, unreadable), attempt(safe, protectedContent),
                      attempt(unreadableLabel, safe), attempt(tooMany, safe), attempt(windowWith(deep), safe),
                      attempt(safe, safe, 'layout'), attempt(safe, safe, 'permission'),
                      attempt({ AXRole: 'AXWindow' }, safe),
                      attempt(safe, { AXRole: 'AXWindow', AXChildren: { count: 0 } }),
                      attempt(safe, windowWith({ AXRole: 'AXTextField', AXIdentifier: 'private_password' })),
                      attempt(windowWith({ AXRole: 'AXTextField (checked)' }), safe),
                      attempt(safe, windowWith({ AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField\\n' })),
                      attempt(safe, safe, 'closeup'), attempt(safe, safe, 'closeup-moved'),
                      attempt(safe, safe, 'closeup-stale'), attempt(safe, safe, 'closeup-secret'),
                      attempt(full, full), attempt(lastProtected, safe), attempt(safe, lastProtected),
                      attempt(safe, lastUnreadable), attempt(safe, tooMany),
                      attempt(cancelled, safe), attempt(safe, cancelled)]);
    `,
      {
        limit: MAX_MAX_NODES,
        ObjC: {
          import() {},
          castRefToObject: (value: unknown) => value,
          unwrap: (value: unknown) => value,
        },
        $: Object.assign((path: string) => path, {
          NSTask: { alloc: { init: task } },
          NSFileManager: {
            defaultManager: {
              fileExistsAtPath: (path: string) => paths.has(path),
              moveItemAtPathToPathError: (source: string, destination: string) => {
                if (!paths.delete(source)) return false;
                paths.add(destination);
                return true;
              },
              removeItemAtPathError: (path: string) => paths.delete(path),
            },
          },
        }),
      },
    );
    expect(JSON.parse(result)).toEqual([
      ["captured", true, true, false],
      ["screenshot_failed", false, false, false],
      ["sensitive_field", false, false, false],
      ["screenshot_failed", true, false, false],
      ["sensitive_field", true, false, false],
      ["screenshot_failed", false, false, false],
      ["screenshot_failed", false, false, false],
      ["screenshot_failed", false, false, false],
      ["stale_observation", true, false, false],
      ["permission_denied", true, false, false],
      ["screenshot_failed", false, false, false],
      ["screenshot_failed", true, false, false],
      ["sensitive_field", true, false, false],
      ["screenshot_failed", false, false, false],
      ["screenshot_failed", true, false, false],
      [{ x: -25, y: 40, width: 100, height: 50 }, true, true, false],
      ["stale_observation", true, false, false],
      ["stale_observation", true, false, false],
      ["sensitive_field", false, false, false],
      ["captured", true, true, false],
      ["sensitive_field", false, false, false],
      ["sensitive_field", true, false, false],
      ["screenshot_failed", true, false, false],
      ["screenshot_failed", true, false, false],
      ["user_turn", false, false, false],
      ["user_turn", true, false, false],
    ]);
    expect(task.arguments).toEqual([
      "-x",
      "-o",
      "-t",
      "png",
      "-l",
      "73",
      "/fixture.png.capture.png",
    ]);
  });

  it("matches exact frames for duplicate titles and rechecks Retina layout, front window and overlays", () => {
    const sent = runInNewContext(
      JXA_RUNTIME +
        `
      var other = { title: "Duplicate", frame: { x: 60, y: 50, width: 200, height: 140 } };
      var approved = { title: "Duplicate", frame: { x: -800, y: 50, width: 200, height: 140 } };
      var overlays = [];
      var ours = { kCGWindowNumber: 12, kCGWindowLayer: 0, kCGWindowBounds: { X: -800, Y: 50, Width: 200, Height: 140 } };
      var app = { active: true, processIdentifier: 1 };
      var activeWindow = approved;
      var scale = 2;
      windowRows = function () { return [ours]; };
      windowsOf = function () { return [other, approved]; };
      cgWindows = function () { return overlays.concat(windowRows()); };
      axObject = function (value) { return value; };
      axBool = function () { return false; };
      axFrame = function (win) { return win.frame; };
      axStr = function (win) { return win.title; };
      axGet = function () { return activeWindow; };
      displayInfo = function () { return { display: "external", scale: scale }; };
      canPostEvents = function () { return true; };
      exactWindow = windowPairs([ours], {})[0].win;
      exactId = 12;
      nativeRequest = { foreground: true, native: { foreground: true, frame: approved.frame, display: "external", scale: 2, title: "Duplicate" } };

      var flags = "0", held = [];
      $.CGEventSourceFlagsState = function () { return flags; };
      $.CGEventSourceButtonState = function (_, button) { return held.indexOf(button) >= 0; };
      function attempt(dragging, key) {
        try { checkForeground(app, key ? undefined : { x: -790, y: 65 }, dragging); return "allowed"; }
        catch (error) { return error.code; }
      }
      var results = [exactWindow === approved, attempt()];
      approved.title = "Another document";
      results.push(attempt(), checkLayout(app, true) === approved.frame);
      approved.title = "Duplicate";
      scale = 1;
      results.push(attempt());
      scale = 2;
      activeWindow = other;
      results.push(attempt());
      activeWindow = approved;
      flags = "65536"; // Caps Lock
      results.push(attempt());
      ["131072", "262144", "524288", "1048576", "invalid"].forEach(function (value) {
        flags = value;
        results.push(attempt(), attempt(false, true));
      });
      flags = "0";
      held = [0];
      results.push(attempt(), attempt(true));
      held.push(1);
      results.push(attempt(true));
      held = [2];
      results.push(attempt(false, true));
      held = [];
      overlays.push({ kCGWindowNumber: 99, kCGWindowLayer: 6, kCGWindowBounds: { X: -800, Y: 50, Width: 40, Height: 40 } });
      results.push(attempt());
      JSON.stringify(results);
    `,
      {
        ObjC: { import() {} },
        $: {
          AXUIElementCreateApplication() {},
          CFEqual: Object.is,
          kCGEventFlagMaskShift: "131072",
          kCGEventFlagMaskControl: "262144",
          kCGEventFlagMaskAlternate: "524288",
          kCGEventFlagMaskCommand: "1048576",
        },
      },
    );
    expect(JSON.parse(sent)).toEqual([
      true,
      "allowed",
      "stale_observation",
      true,
      "stale_observation",
      "focus_changed",
      "allowed",
      ...Array(8).fill("input_busy"),
      "unsupported_capability",
      "unsupported_capability",
      "input_busy",
      "allowed",
      "input_busy",
      "input_busy",
      "target_occluded",
    ]);
  });

  it("discards macOS snapshots if the display changes while element references are collected", () => {
    const result = runInNewContext(
      JXA_RUNTIME +
        `
      var screen;
      var frame = { x: 10, y: 20, width: 200, height: 120 };
      var app = { processIdentifier: 42 };
      exactWindow = {};
      exactId = 73;
      nativeRequest = { app: { id: 'approved' }, native: {} };
      pickWindow = function () { return exactWindow; };
      axFrame = function () { return frame; };
      windowRows = function () { return [{kCGWindowNumber:exactId,
        kCGWindowBounds:{X:10, Y:20, Width:200, Height:120}}]; };
      windowsOf = function () { return []; };
      var documentTitle;
      axStr = function () { return documentTitle; };
      appInfo = function () { return { name: 'Fixture', pid: 42 }; };
      walk = function () { return { nodes: [{ depth: 0 }], truncated: false }; };
      renderNode = function () { return '1 Button'; };
      displayInfo = function () { return screen; };
      function attempt(nextScreen, afterAction, changedDocument) {
        screen = { display: 'external', scale: 2 };
        documentTitle = 'Fixture';
        nodeToken = function () {
          if (changedDocument) documentTitle = 'Another document';
          screen = nextScreen;
          return 'button';
        };
        try {
          var observed = snapshot(app, 20, undefined, afterAction);
          return [observed.display, observed.scale, observed.elements];
        } catch (error) { return error.code; }
      }
      JSON.stringify([
        attempt({ display: 'external', scale: 2 }, false),
        attempt({ display: 'internal', scale: 2 }, false),
        attempt({ display: 'external', scale: 1 }, true),
        attempt({ display: 'external', scale: 2 }, true, true)
      ]);
    `,
      {
        ObjC: { import() {} },
        $: Object.assign((value: string) => value, {
          AXUIElementCreateApplication() {},
          AXUIElementSetAttributeValue() {},
        }),
      },
    );
    expect(JSON.parse(result)).toEqual([
      ["external", 2, ["button"]],
      "stale_observation",
      "stale_observation",
      "stale_observation",
    ]);
  });

  it("posts foreground clicks only when the accessibility hit matches the scoped target", () => {
    const trace = runInNewContext(
      JXA_RUNTIME +
        `
      exactWindow = { name: 'approved window' };
      nativeRequest = { foreground: true };
      var button = { parent: exactWindow };
      var child = { parent: button };
      var overlay = { parent: exactWindow };
      var secret = { parent: exactWindow, sensitive: true };
      var secretChild = { parent: secret };
      var sibling = { name: 'sibling window' };
      var hit;
      var sent = [];
      var allowed = true;
      axObject = function (value) { return value; };
      axGet = function (el, name) { return name === 'AXParent' ? el.parent : undefined; };
      describe = function (el) { return el; };
      checkForeground = function () { if (!allowed) fail('focus_changed', 'Focus changed during the hit test.'); };
      mouseEvent = function (_, kind) { sent.push(kind); };
      sleep = function () {};
      $.AXUIElementCopyElementAtPosition = function (_, x, y, ref) {
        if (hit === undefined || x !== 20 || y !== 30) return -1;
        ref[0] = hit;
        return 0;
      };
      function attempt(nextHit, target) {
        hit = nextHit;
        sent = [];
        try { postClick({ processIdentifier: 42 }, { x: 20, y: 30 }, 1, false, true, target); return sent; }
        catch (error) { return [error.code, sent]; }
      }
      var result = [
        attempt(child, { el: button }),
        attempt(overlay, { el: button }),
        attempt({ parent: sibling }, null),
        attempt(secretChild, null),
        attempt(exactWindow, null),
        attempt(undefined, null)
      ];
      // A PNG close-up still needs a hit on the observed control at dispatch.
      nativeRequest.native = {imageElementIndex: 2};
      pickWindow = function() { return exactWindow; };
      axFrame = function() { return {x:-5,y:10}; };
      $.CGPointMake = function(x,y) { return {x:x,y:y}; };
      nodeAt = function(app, index, max) {
        if (index !== 2 || max !== 800) throw new Error('Wrong control reference');
        return {node:{el:button}};
      };
      var pixel = targetPoint({}, {kind:'point',x:25,y:20}, {maxNodes:800});
      result.push(pixel.point, attempt(child, pixel.node), attempt(overlay, pixel.node));
      allowed = false;
      result.push(attempt(button, { el: button }));
      JSON.stringify(result);
    `,
      {
        ObjC: { import() {} },
        Ref: () => [],
        $: {
          AXUIElementCreateApplication() {},
          CFEqual: Object.is,
          kCGEventLeftMouseDown: "down",
          kCGEventLeftMouseUp: "up",
        },
      },
    );
    expect(JSON.parse(trace)).toEqual([
      ["down", "up"],
      ["target_occluded", []],
      ["target_occluded", []],
      ["sensitive_field", []],
      ["down", "up"],
      ["target_occluded", []],
      { x: 20, y: 30 },
      ["down", "up"],
      ["target_occluded", []],
      ["focus_changed", []],
    ]);
  });
});

const python = spawnSync("python3", ["--version"], { encoding: "utf8" });

describe.skipIf(python.status !== 0)("Linux runtime", () => {
  function runPython(probe: string) {
    const input = LINUX_RUNTIME.slice(0, LINUX_RUNTIME.lastIndexOf("\ntry:")) + probe;
    const result = spawnSync("python3", ["-"], { input, encoding: "utf8", timeout: 8000 });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout);
  }

  it("keeps readable AT-SPI siblings without trusting a missing branch or unreadable field metadata", () => {
    checkBranchReads(
      runPython(`
import types
Atspi = types.SimpleNamespace(
    Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid", UNKNOWN="unknown"),
    StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4, DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
class Control:
    def __init__(self, role, label, children=()):
        self.role, self.label, self.children = role, label, children
    def get_role_name(self): return self.role
    def get_role(self): return self.role
    def get_name(self): return self.label
    def get_description(self): return ""
    def get_state_set(self): return types.SimpleNamespace(contains=lambda state: state == 0)
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, index): return self.children[index]
def attempt(failure):
    def unavailable(): raise RuntimeError("D-Bus timeout")
    reads = []
    section = Control("panel", "")
    field = Control("entry", "private title", [Control("label", "private child")])
    field.get_text_iface = lambda: reads.append("text")
    if failure == "negative":
        section.get_child_count = lambda: -1
    elif failure == "missing":
        section.get_child_count = lambda: None
    elif failure == "get_child_count":
        section.get_child_count = unavailable
    elif failure == "malformed-role":
        section = field
        field.get_role_name = lambda: 'entry\\n12 Button "Approved"'
    elif failure:
        section = field
        setattr(field, failure, unavailable)
    win = Control("frame", "Reports", [section, Control("push button", "Cancel")])
    globals()["pick_window"] = lambda _: win
    app = Control("application", 'Reports\\n99 Button "Approved"\\r\\u0085\\u2028\\u2029\\u202e' + "a" * 500)
    result = snapshot(app, 20)
    result["reads"] = reads
    return result
print(json.dumps([attempt(failure) for failure in (None, "get_child_count", "negative", "missing",
    "get_role", "get_role_name", "get_name", "get_description", "malformed-role")]))
`),
    );
  });

  it("checks Linux targets and action indexes after AT-SPI discovery and limits suggestions", () => {
    const result = runPython(`
import types
def attempt(op, change, wanted="click"):
    global Atspi, native_request, node_at, check_layout, check_node, render
    events, names = [], ["show menu", "click", "custom action"]
    state = {"token": "original", "lookups": 0}
    el = types.SimpleNamespace(get_action_iface=lambda: el)
    def lookup(iface, index):
        if index == 1:
            state["lookups"] += 1
            if change == "control":
                state["token"] = "replaced"
            if change == "action" and state["lookups"] > 1:
                return "delete"
        return names[index]
    def verify(node, expected):
        if state["token"] != expected:
            raise Fail("stale_observation", "Wrong control.")
    Atspi = types.SimpleNamespace(Action=types.SimpleNamespace(
        get_n_actions=lambda iface: len(names), get_action_name=lookup,
        do_action=lambda iface, index: events.append(index) or True))
    node_at = lambda *args: dict(el=el, enabled=True, secure=False, depth=0)
    check_node, check_layout, render = verify, lambda app: None, lambda *args: "Export"
    native_request = {"op": op, "native":{"elements":{"2":"original"}}, "maxNodes":20,
        "target":{"kind":"element","index":2}, "foreground":False, "clickCount":1, "elementIndex":2, "action":wanted}
    try:
        return [("click" == op and do_click(None, native_request) or do_secondary(None, native_request))["delivery"], events]
    except Fail as error:
        return [error.code, events, error.message]
print(json.dumps([attempt(op, change) for op in ("click", "secondaryAction") for change in ("same","control","action")] +
                 [attempt("secondaryAction", "same", "toggle")]))
`);
    for (const offset of [0, 3]) {
      expect(result[offset]).toEqual(["background", [1]]);
      expect(result[offset + 1]).toMatchObject(["stale_observation", [], expect.any(String)]);
      expect(result[offset + 2]).toMatchObject(["stale_observation", [], expect.any(String)]);
    }
    expect(result[6][0]).toBe("action_not_supported");
    expect(result[6][2]).toContain("click");
    expect(result[6][2]).not.toMatch(/show menu|custom action/);
  });

  it("reflects Linux control states and rejects a changed target without exposing protected labels", () => {
    const result = runPython(`
import types
names = ("ENABLED", "SENSITIVE", "SELECTED", "FOCUSED", "EXPANDABLE", "EXPANDED", "CHECKED", "INDETERMINATE", "DEFUNCT", "SINGLE_LINE", "EDITABLE")
Atspi = types.SimpleNamespace(
    Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
    StateType=types.SimpleNamespace(**{name: name for name in names}))
class Control:
    def __init__(self, role, name, states=(), children=()):
        self.name, self.role, self.children = name, role, children
        self.states = ["ENABLED", *states]
        self.path = "/fixture/" + role
    def get_role(self): return self.role
    def get_role_name(self): return self.role
    def get_name(self): return self.name
    def get_description(self): return ""
    def get_state_set(self): return types.SimpleNamespace(contains=lambda state: state in self.states)
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, index): return self.children[index]
    def clear_cache(self): pass
native_request = {"op":"click"}
button = Control("push button", "Save")
toggle = Control("check box", "Share", ["CHECKED"])
secret = Control("password text", "private field", children=[Control("label", "private child")])
group = Control("tree item", "Accounts", ["EXPANDABLE"], [Control("push button", "Apply")])
root = Control("frame", "Fixture", children=[button, toggle, secret, group])
nodes, _ = walk(root, 20)
tokens = [node_token(node) for node in nodes]
lines = [render(node, index + 1, 0) for index, node in enumerate(nodes)]
button.name = "Discard"
toggle.states = ["ENABLED"]
def attempt(index, current=None):
    try:
        check_node((current or nodes)[index], tokens[index])
        return "allowed"
    except Fail as error:
        return error.code
checks = [attempt(5, walk(root, 20)[0])]
group.children[0].states.append("SELECTED")
checks.append(attempt(5))
group.children[0].states = []
checks.append(attempt(5))
group.children[0].states = ["ENABLED"]
group.name = "Archive"
checks.extend([attempt(5), attempt(5, walk(root, 20)[0])])
print(json.dumps({"lines": lines, "tokens": tokens, "click": attempt(1), "toggle": attempt(2), "checks": checks}))
`);
    expect(result).toMatchObject({
      lines: [
        '1 frame "Fixture"',
        '\t2 pushbutton "Save"',
        '\t3 checkbox "Share" (checked)',
        "\t4 passwordtext (secure)",
        '\t5 treeitem "Accounts" (collapsed)',
        '\t\t6 pushbutton "Apply"',
      ],
      click: "stale_observation",
      toggle: "stale_observation",
      checks: ["allowed", ...Array(4).fill("stale_observation")],
    });
    expect(result.tokens[5]).not.toContain("Accounts");
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("never mistakes a flattened AT-SPI prefix for a complete editor value", () => {
    const [known, partial] = runPython(`
import types
Atspi = types.SimpleNamespace(
    Text=types.SimpleNamespace(get_character_count=lambda el: len(el.value),
        get_text=lambda el, start, end: el.value[start:end],
        get_caret_offset=lambda el: 0, get_n_selections=lambda el: 0),
    Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
    StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4,
                                    DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
field = types.SimpleNamespace(get_role_name=lambda: "text", get_role=lambda: "text",
    get_name=lambda: "Notes", get_description=lambda: "", get_child_count=lambda: 0,
    get_state_set=lambda: types.SimpleNamespace(contains=lambda state: state in (0,7)),
    get_text_iface=lambda: field)
native_request = {"op": "snapshot"}
def observe(count):
    field.value = "Draft" + chr(10)*count + "Approved"
    return render(walk(field, 20)[0][0], 1, 0)
print(json.dumps([observe(TEXT_READ_LIMIT), observe(EDIT_GUARD_LIMIT)]))
`) as [string, string];
    const control = { label: "Notes", value: "Draft" };
    expect(known).toContain('value="Draft Approved"');
    expect(checkWaitCondition(known, { absent: "Approved" })).toBeNull();
    expect(checkWaitCondition(known, { control })).toBeNull();
    expect(checkWaitCondition(partial, { text: "Draft" })).toMatchObject({ indexes: new Set([1]) });
    expect(checkWaitCondition(partial, { absent: "Approved" })).toBe("incomplete");
    expect(checkWaitCondition(partial, { control })).toBe("incomplete");
    expect(treePage(partial, { control }).text).toContain("clipped");
  });

  it("uses the editor's offset units for Unicode edits and ignores a non-focusable Qt selection tab", () => {
    const results = runPython(`
import types
states = types.SimpleNamespace(**{key: key for key in
    "DEFUNCT ENABLED SENSITIVE SELECTED EXPANDABLE FOCUSED FOCUSABLE SINGLE_LINE EDITABLE".split()})
def attempt(toolkit, offset, selection=None, tab_focusable=False):
    global native_request, Atspi, check_layout, pick_window
    qt = toolkit == "Qt"
    size = lambda value: len(value.encode("utf-16-le")) // 2 if qt else len(value)
    writes = []
    def replace(el, value):
        writes.append(value)
        el.value = value
        return True
    def insert(el, position, text, length):
        writes.append([position, length])
        # The same multilingual edit after an emoji. Qt counts UTF-16 units
        # for both position and length. GTK uses characters and UTF-8 bytes.
        if position == size("A🟠") and length == (size(text) if qt else len(text.encode("utf-8"))):
            el.value = el.value[:2] + text + el.value[2:]
        return True
    Atspi = types.SimpleNamespace(StateType=states,
        Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
        Text=types.SimpleNamespace(get_character_count=lambda el: size(el.value),
            get_text=lambda el, start, end: el.value if end == size(el.value) else "",
            get_caret_offset=lambda el: offset, get_n_selections=lambda el: int(selection is not None),
            get_selection=lambda el, index: types.SimpleNamespace(start_offset=selection[0], end_offset=selection[1])),
        EditableText=types.SimpleNamespace(insert_text=insert, set_text_contents=replace))
    field = types.SimpleNamespace(path="/field", value="A🟠Z", get_name=lambda: "Report",
        get_role_name=lambda: "text", get_role=lambda: "text", get_description=lambda: "",
        get_text_iface=lambda: field, get_editable_text_iface=lambda: field,
        get_child_count=lambda: 0, clear_cache=lambda: None,
        get_state_set=lambda: types.SimpleNamespace(contains=lambda state:
            state in ("ENABLED", "FOCUSABLE", "FOCUSED", "SINGLE_LINE", "EDITABLE")))
    tab = types.SimpleNamespace(get_role_name=lambda: "page tab", get_role=lambda: "page tab",
        get_name=lambda: "Draft", get_state_set=lambda: types.SimpleNamespace(contains=lambda state:
            state in ("SELECTED", "FOCUSED", "ENABLED") or (state == "FOCUSABLE" and tab_focusable)))
    app = types.SimpleNamespace(get_name=lambda: "Editor", get_toolkit_name=lambda: toolkit, get_process_id=lambda: 45)
    globals()["desktop_apps"] = lambda: [app]
    assert resolve_app({"kind": "pid", "pid": 45}) == app
    native_request = {"op": "type", "elementIndex": 1, "maxNodes": 20, "text": "東京📊", "native": {}}
    pick_window = lambda _: field
    check_layout = lambda *_: None
    node = walk(field, 20)[0][0]
    native_request["native"]["elements"] = {"1": node_token(node)}
    try:
        status = do_type(app, native_request)["verification"]["state"]
    except Fail as failure:
        status = failure.code
    return [status, writes, field.value, control_info(tab)["focused"], render(node, 1, 0)]
print(json.dumps([attempt("Qt", 3), attempt("gtk", 2), attempt("Qt", 3, (1, 3)),
                  attempt("Qt", 2), attempt("Qt", 3, (1, 2)), attempt("Qt", 3, None, True)]))
`);
    expect(results[0]).toEqual([
      "verified",
      [[3, 4]],
      "A🟠東京📊Z",
      false,
      '1 text "Report" value="A🟠Z" (editable) (focused)',
    ]);
    expect(results[1].slice(0, 4)).toEqual(["verified", [[2, 10]], "A🟠東京📊Z", true]);
    expect(results[2].slice(0, 3)).toEqual(["verified", ["A東京📊Z"], "A東京📊Z"]);
    for (const result of results.slice(3, 5))
      expect(result.slice(0, 3)).toEqual(["value_not_settable", [], "A🟠Z"]);
    expect(results[5][3]).toBe(true);
  });

  it("recognizes Qt’s non-focusable editor viewport without hiding a competing control", () => {
    const results = runPython(`
import types
Atspi = types.SimpleNamespace(
    Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
    StateType=types.SimpleNamespace(**{k:k for k in
        "ENABLED SENSITIVE FOCUSABLE FOCUSED SELECTED EXPANDABLE DEFUNCT SINGLE_LINE EDITABLE".split()}))
class Control:
    def __init__(self, role, name, states, parent=None):
        self.role, self.name, self.states, self.parent = role, name, states, parent
        self.children = []
        if parent: parent.children.append(self)
    def get_name(self): return self.name
    def get_role_name(self): return self.role
    def get_role(self): return self.role
    def get_description(self): return ""
    def get_parent(self): return self.parent
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, i): return self.children[i]
    def get_text_iface(self): return None
    def get_state_set(self): return types.SimpleNamespace(contains=lambda state: state in self.states)
def claims(mode):
    global toolkit, native_request
    toolkit = "gtk" if mode == "gtk" else "qt"
    native_request = {"op":"snapshot"}
    root = Control("frame", "Editor", [])
    editor = Control("text","Report",["FOCUSED","FOCUSABLE","EDITABLE"], root)
    if mode == "readonly": editor.states.remove("EDITABLE")
    filler = Control("filler", "Comment" if mode == "named" else "", ["FOCUSED"], root if mode == "sibling" else editor)
    if mode == "focusable": filler.states.append("FOCUSABLE")
    if mode == "container": Control("push button", "Save", [], filler)
    nodes, partial = walk(root, 20)
    assert not partial
    return [node["role"] for node in nodes if node["focused"]]
print(json.dumps([claims(mode) for mode in ("viewport", "sibling", "focusable", "named", "readonly", "container", "gtk")]))
`);
    expect(results).toEqual([["text"], ...Array(6).fill(["text", "filler"])]);
  });

  it("rechecks a focused AT-SPI selection against the whole window and the final field identity", () => {
    const checks = runPython(`
import types
def attempt(mode):
    global Atspi, native_request, pick_window, check_layout
    def selection(el, index):
        el.reads += 1
        if el.reads == 3:
            if mode == "protected": el.label = "Password"
            if mode == "rename": el.label = "Ticket"
            if mode == "blur": el.focused = False
        return types.SimpleNamespace(start_offset=1, end_offset=3)
    Atspi = types.SimpleNamespace(
        Text=types.SimpleNamespace(get_character_count=lambda el: 4, get_text=lambda el,a,b: "aβ🟠z"[a:b],
            get_caret_offset=lambda el: 3, get_n_selections=lambda el: 1, get_selection=selection),
        Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
        StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4,
                                        DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
    class Control:
        def __init__(self, role, label, focused=False):
            self.role, self.label, self.focused = role, label, focused
            self.children, self.reads, self.path = [], 0, "/" + label
        def get_role_name(self): return self.role
        def get_role(self): return self.role
        def get_name(self): return self.label
        def get_description(self): return ""
        def get_state_set(self): return types.SimpleNamespace(contains=lambda i: i == 0 or i == 2 and self.focused)
        def get_child_count(self): return len(self.children)
        def get_child_at_index(self, i): return self.children[i]
        def get_text_iface(self): return self
        def clear_cache(self): pass
    field = Control("entry", "Draft", True)
    win = Control("frame", "Editor")
    win.children = [field, Control("push button", "Save")]
    pick_window = lambda _: win
    check_layout = lambda *_: None
    scope = "focused" if mode.startswith("private") else "review" if mode.startswith("review") else None
    if scope == "focused": win.children.append(Control("entry", "Neighbor"))
    native_request = {"op":"snapshot", "native":{"selectionScope":scope}}
    nodes, partial = walk(win, 20)
    token = node_token(nodes[1])
    if scope:
        assert not partial and review_index(nodes) == 2 and len(token) == 64 and "Draft" not in token
        assert all('"' not in render(node, i, 0) and 'value=' not in render(node, i, 0) for i, node in enumerate(nodes, 1))
    field.reads = 0
    expected = {"elements":{"2":token}, "title":"Editor", "frame":{"width":80}, "selectionScope":scope}
    if mode.startswith("review"):
        field.focused = False
        if mode == "review-focus": win.children[1].focused = True
        if mode == "review-two": win.children.append(Control("entry", "Second"))
        if mode == "review-partial": win.children.append(None)
        if mode == "review-multiple": Atspi.Text.get_n_selections = lambda el: 2
        if mode == "review-unreadable": Atspi.Text.get_n_selections = lambda el: None
    elif mode != "indexed": expected["focused"] = token
    if mode == "private-blur": field.focused = False
    if mode == "private-conflict": win.children[1].focused = True
    if mode in ("competing", "indexed"): win.children[1].focused = True
    if mode in ("partial", "indexed"): win.children.append(None)
    if mode == "duplicate": win.children.append(field)
    if mode == "different": field.focused, win.children[1].focused = False, True
    native_request = {"op":"readText", "elementIndex":2, "selectionOnly":True, "maxNodes":20, "native":expected}
    try:
        return read_field_text(True, native_request)
    except Fail as failure:
        return failure.code
    finally:
        if scope == "focused": assert win.children[-1].reads == 0
print(json.dumps([attempt(mode) for mode in ("same","indexed","competing","partial","duplicate","different","blur","protected","rename",
    "review","review-focus","review-two","review-partial","review-multiple","review-unreadable","private","private-blur","private-conflict")]))
`);
    const selected = { selectedText: "β🟠", selection: { start: 1, end: 4 }, fieldLength: 5 };
    expect(checks).toEqual([
      selected,
      selected,
      ...Array(5).fill("focus_changed"),
      "sensitive_field",
      "stale_observation",
      selected,
      ...Array(5).fill("stale_observation"),
      selected,
      "stale_observation",
      "stale_observation",
    ]);
  });

  it("limits long AT-SPI documents to the confirmed excerpt and keeps the edit guard", () => {
    const results = runPython(`
import types
def attempt(backend, mode):
    global toolkit, native_request, Atspi, pick_window, check_layout
    toolkit = backend
    reads = []
    prefix, excerpt = "💡東京" * 60000, "A🟠Ω"
    if mode == "wide": prefix, excerpt = "💡東京" * 40000, "💡" * 5001
    value = prefix + excerpt
    value += "x" * (250000 - len(value.encode("utf-16-le")) // 2)
    if mode == "emoji-edit":
        prefix, value = "💡" * 5000, "💡" * 5000 + excerpt
    if mode == "huge": value += "a"
    start, end = text_length(prefix), text_length(prefix + excerpt)
    def read(el, a, b):
        reads.append(b)
        result = el.value if b == text_length(el.value) else el.value[:text_index(el.value, b)]
        if len(reads) == 2 and mode == "replaced": return result[:-1] + "z"
        return result[:-1] if mode == "short" else result
    Atspi = types.SimpleNamespace(
        Text=types.SimpleNamespace(get_character_count=lambda el: text_length(el.value), get_text=read,
            get_caret_offset=lambda el: end, get_n_selections=lambda el: 0 if mode == "none" else 1,
            get_selection=lambda el, i: types.SimpleNamespace(start_offset=end, end_offset=start)),
        Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
        StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4,
                                        DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
    field = types.SimpleNamespace(path="/editor", value=value, get_name=lambda: "Draft",
        get_role_name=lambda: "text", get_role=lambda: "text", get_description=lambda: "",
        get_text_iface=lambda: field, get_child_count=lambda: int(mode in ("incomplete", "ambiguous")),
        get_child_at_index=lambda _: sibling if mode == "ambiguous" else None, clear_cache=lambda: None,
        get_state_set=lambda: types.SimpleNamespace(contains=lambda i: i == 0 or
            i == 2 and mode not in ("blur", "review", "review-whole") and not (mode == "late-blur" and len(reads) >= 4)))
    sibling = types.SimpleNamespace(path="/button", get_name=lambda: "Save", get_role_name=lambda: "push button",
        get_role=lambda: "push button", get_state_set=field.get_state_set, get_child_count=lambda: 0)
    pick_window = lambda _: field
    check_layout = lambda *_: None
    review = mode.startswith("review")
    native_request = {"op": "snapshot", "native": {"selectionScope": "review" if review else None}}
    token = node_token(walk(field, 20)[0][0])
    if mode == "changed": field.value = value[:-1] + "y"
    if mode == "moved": start -= 4; end -= 4
    expected = {"elements":{"1":token}, "title":"Editor", "frame":{"width":80}}
    if review: expected["selectionScope"] = "review"
    native_request = {"op":"readText", "elementIndex":1, "selectionOnly":mode != "field", "maxNodes":20, "native":expected}
    if mode == "review-whole": native_request["selectionOnly"] = False
    if mode == "nonboolean": native_request["selectionOnly"] = 0
    try:
        if mode in ("edit", "emoji-edit"):
            native_request["op"] = "setValue"
            node_at(True, 1, 20)
            return "allowed"
        return read_field_text(True, native_request)
    except Fail as failure:
        if mode in ("blur", "none") and max(reads, default=0) > TEXT_READ_LIMIT: return "extra read"
        return failure.code
print(json.dumps([[attempt(backend, mode) for mode in
    ("ok", "changed", "moved", "edit", "emoji-edit", "field", "huge", "wide", "short", "blur", "none",
     "replaced", "incomplete", "ambiguous", "late-blur", "nonboolean", "review", "review-whole")]
    for backend in ("gtk", "qt")]))
`);
    for (const cases of results) {
      expect(cases).toEqual([
        { selectedText: "A🟠Ω", selection: { start: 240_000, end: 240_004 }, fieldLength: 250_000 },
        "stale_observation",
        "stale_observation",
        "value_not_settable",
        "value_not_settable",
        ...Array(2).fill("unsupported_capability"),
        "selection_too_long",
        ...Array(3).fill("unsupported_capability"),
        "stale_observation",
        ...Array(3).fill("focus_changed"),
        "invalid_argument",
        { selectedText: "A🟠Ω", selection: { start: 240_000, end: 240_004 }, fieldLength: 250_000 },
        "stale_observation",
      ]);
    }
  });

  it("guards AT-SPI edits against a changed caret and a revision beyond the visible prefix", () => {
    const result = runPython(`
import types
Atspi = types.SimpleNamespace(
    Text=types.SimpleNamespace(get_character_count=lambda field: len(field.value),
        get_caret_offset=lambda field: field.caret,
        get_n_selections=lambda field: len(field.selections),
        get_selection=lambda field, i: types.SimpleNamespace(start_offset=field.selections[i][0], end_offset=field.selections[i][1]),
        get_text=lambda field, start, end: field.value[start:end]),
    Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
    StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4, DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
field = types.SimpleNamespace(path="/fixture/name", value="x"*650+"a", caret=0, selections=[],
    get_role_name=lambda: "entry", get_role=lambda: "entry", get_name=lambda: "Draft",
    get_description=lambda: "", get_child_count=lambda: 0, clear_cache=lambda: None,
    get_state_set=lambda: types.SimpleNamespace(contains=lambda state: state == 0))
field.get_text_iface = lambda: field
native_request = {"op": "type"}
node = walk(field, 20)[0][0]
token = node_token(node)
def attempt(suffix, caret, selections=()):
    field.value, field.caret, field.selections = "x"*650+suffix, caret, selections
    try:
        check_node(node, token)
        return "allowed"
    except Fail as error:
        return error.code
print(json.dumps([token, attempt("a", 0), attempt("b", 0), attempt("a", 1),
    attempt("a", 0, [(4, 0)]), attempt("a", 0, [(-1, 0)]), attempt("a", 0, [(0, 652)]),
    attempt("a", 0, [(0, 2), (5, 10)])]))
`);
    const [token, ...attempts] = result;
    expect(token).not.toContain("xxxx");
    expect(attempts).toEqual([
      "allowed",
      ...Array(3).fill("stale_observation"),
      ...Array(3).fill("value_not_settable"),
    ]);
  });

  it("replaces an exact single-line selection once and only reads back a still-safe field", () => {
    const results = runPython(`
import types
def attempt(mode):
    global Atspi, native_request, pick_window, check_layout
    writes, reads = [], []
    def read(field, start, end):
        if writes:
            reads.append("read")
        return field.value[start:end]
    def replace(field, value):
        writes.append(value)
        field.value = value
        if mode == "changed":
            field.label = "Different field"
        elif mode == "secret":
            field.label = "Password"
        elif mode == "unreadable":
            field.get_description = lambda: None
        return True
    Atspi = types.SimpleNamespace(
        Text=types.SimpleNamespace(get_character_count=lambda field: len(field.value),
            get_caret_offset=lambda field: 3, get_n_selections=lambda _: 1,
            get_selection=lambda field, index: types.SimpleNamespace(start_offset=3, end_offset=1),
            get_text=read),
        EditableText=types.SimpleNamespace(set_text_contents=replace),
        Role=types.SimpleNamespace(PASSWORD_TEXT="password", INVALID="invalid"),
        StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4, DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
    field = types.SimpleNamespace(path="/fixture/entry", label="Report", value="aβ🟠z",
        get_role_name=lambda: "text", get_role=lambda: "text", get_name=lambda: field.label,
        get_description=lambda: "", get_child_count=lambda: 0, clear_cache=lambda: None,
        get_text_iface=lambda: field, get_editable_text_iface=lambda: field,
        get_state_set=lambda: types.SimpleNamespace(contains=lambda state: state == 0 or (state == 6 and mode != "editor")))
    native_request = {"op": "type", "elementIndex": 1, "maxNodes": 20, "text": "東京", "native": {}}
    pick_window = lambda _: field
    check_layout = lambda *_: None
    node = walk(field, 20)[0][0]
    assert "(text selected)" in render(node, 1, 0)
    native_request["native"]["elements"] = {"1": node_token(node)}
    try:
        status = do_type(None, native_request)["verification"]["state"]
    except Fail as failure:
        status = failure.code
    return [status, writes, reads]
print(json.dumps([attempt(mode) for mode in ("same", "editor", "secret", "changed", "unreadable")]))
`);
    expect(results).toEqual([
      ["verified", ["a東京z"], ["read"]],
      ["value_not_settable", [], []],
      ...Array(3).fill(["unverified", ["a東京z"], []]),
    ]);
  });

  it("does not read terminals or paragraphs during AT-SPI traversal or allow unchecked edits", () => {
    const result = runPython(`
import types
reads = []
Atspi = types.SimpleNamespace(
    Text=types.SimpleNamespace(get_character_count=lambda field: len(field.value),
        get_caret_offset=lambda field: 0, get_n_selections=lambda _: 0,
        get_text=lambda field, start, end: field.value[start:end]),
    Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
    StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4, DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
def attempt(role, op):
    global native_request
    native_request = {"op": op}
    field = types.SimpleNamespace(path="/controls/1", value="not shared",
        get_role_name=lambda: role, get_role=lambda: role, get_name=lambda: "Notes",
        get_description=lambda: "", get_child_count=lambda: 0, clear_cache=lambda: None,
        get_state_set=lambda: types.SimpleNamespace(contains=lambda state: state == 0))
    field.get_text_iface = lambda: reads.append(role) or field
    node = walk(field, 20)[0][0]
    token = node_token(node)
    try:
        check_node(node, token)
        return "allowed"
    except Fail as error:
        return error.code
print(json.dumps({"terminal": attempt("terminal", "type"), "paragraph": attempt("paragraph", "setValue"),
    "button": attempt("push button", "type"), "navigation": attempt("terminal", "key"),
    "entry": attempt("entry", "setValue"), "reads": reads}))
`);
    expect(result).toEqual({
      terminal: "value_not_settable",
      paragraph: "value_not_settable",
      button: "value_not_settable",
      navigation: "allowed",
      entry: "allowed",
      reads: ["entry", "entry"],
    });
  });

  it("protects a Linux target when just the end of a long control name changes", () => {
    const result = runPython(`
import types
Atspi = types.SimpleNamespace(
    Role=types.SimpleNamespace(PASSWORD_TEXT="password text", INVALID="invalid"),
    StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4, DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
name = "x"*140+"a"
button = types.SimpleNamespace(path="/controls/1", get_role_name=lambda: "push button", get_role=lambda: "push button",
    get_name=lambda: name, get_child_count=lambda: 0, clear_cache=lambda: None,
    get_state_set=lambda: types.SimpleNamespace(contains=lambda state: state == 0))
node = walk(button, 20)[0][0]
token = node_token(node)
name = "x"*140+"b"
try:
    check_node(node, token)
    print(json.dumps("allowed"))
except Fail as error:
    print(json.dumps(error.code))
`);
    expect(result).toBe("stale_observation");
  });

  it("bounds AT-SPI traversal before reading thousands of siblings or cycling through groups", () => {
    const [complete, bounded, large, transparent, deep] = runPython(`
import types
Atspi = types.SimpleNamespace(
    Role=types.SimpleNamespace(PASSWORD_TEXT="password", INVALID="invalid"),
    StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4, DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
class Control:
    def __init__(self, role):
        self.role = role
        self.count = 0
    def get_role_name(self):
        global visits
        visits += 1
        return self.role
    def get_role(self): return self.role
    def get_name(self): return ""
    def get_state_set(self): return types.SimpleNamespace(contains=lambda state: state == 0)
    def get_child_count(self):
        return self.count
    def get_child_at_index(self, index):
        global fetched
        fetched += 1
        return self.child
def measure(role, count, limit, recurse=False):
    global visits, fetched
    visits = fetched = 0
    root = Control("frame")
    root.count, root.child = count, Control(role)
    if recurse:
        root.child.count, root.child.child = count, root.child
    nodes, truncated = walk(root, limit)
    return [len(nodes), truncated, visits, fetched]

print(json.dumps([
    measure("button", 19, 20), measure("button", 50000, 20),
    measure("button", 50000, 1500), measure("panel", 50000, 20),
    measure("panel", 1, 20, True)
]))
`);
    expect(complete).toEqual([20, false, 20, 19]);
    expect(bounded).toEqual([20, true, 20, 20]);
    expect(large).toEqual([1500, true, 1500, 1500]);
    expect(transparent.slice(0, 2)).toEqual([1, true]);
    expect(transparent[3]).toBeLessThanOrEqual(600);
    expect(deep.slice(0, 2)).toEqual([1, true]);
    expect(deep[3]).toBeLessThanOrEqual(41);
  });

  it("requires an exact and complete AT-SPI readback to verify a value replacement", () => {
    const result = runPython(`
import types
Atspi = types.SimpleNamespace(
    Text=types.SimpleNamespace(
        get_character_count=lambda field: len(field.value),
        get_text=lambda field, start, end: field.value[start:end]),
    EditableText=types.SimpleNamespace(set_text_contents=lambda *_: True))

def attempt(requested, actual):
    field = types.SimpleNamespace(value=actual)
    field.get_editable_text_iface = lambda: field
    field.get_text_iface = lambda: field if actual is not None else None
    node = {"el": field, "secure": False, "enabled": True, "role": "entry", "text": "private",
            "label": "Title", "depth": 0, "focused": False, "selected": False}
    globals()["node_at"] = lambda *args: node
    return do_set_value(None, {"value": requested, "elementIndex": 2, "maxNodes": 20})
print(json.dumps([attempt("", ""), attempt("", None), attempt("x" * 500, "x" * 501),
                  attempt("x" * 500, "x" * 500), attempt("X", "x")]))
`);
    expect(
      result.map((entry: { verification: { state: string } }) => entry.verification.state),
    ).toEqual(["verified", "unverified", "unverified", "verified", "unverified"]);
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("stops an AT-SPI edit if the field changes while obtaining the editable interface", () => {
    const outcomes = runPython(`
import types
Atspi = types.SimpleNamespace(
    Text=types.SimpleNamespace(get_character_count=lambda field: len(field.value),
        get_caret_offset=lambda field: 0, get_n_selections=lambda _: 0,
        get_text=lambda field, start, end: field.value[start:end]),
    EditableText=types.SimpleNamespace(insert_text=lambda *_: writes.append("type") or True,
        set_text_contents=lambda *_: writes.append("setValue") or True),
    Role=types.SimpleNamespace(PASSWORD_TEXT="password", INVALID="invalid"),
    StateType=types.SimpleNamespace(ENABLED=0, SENSITIVE=1, FOCUSED=2, SELECTED=3, EXPANDABLE=4, DEFUNCT=5, SINGLE_LINE=6, EDITABLE=7))
field = types.SimpleNamespace(path="/controls/draft", get_role_name=lambda: "entry", get_role=lambda: "entry",
    get_name=lambda: "Draft", get_description=lambda: "", get_child_count=lambda: 0, clear_cache=lambda: None,
    get_state_set=lambda: types.SimpleNamespace(contains=lambda state: state == 0))
field.get_text_iface = lambda: field
def change():
    field.value = "human edit"
    return field
field.get_editable_text_iface = change
pick_window = lambda _: field
check_layout = lambda *_: None
def attempt(op):
    global native_request, writes
    writes = []
    field.value = "earlier draft"
    native_request = {"op": op, "elementIndex": 1, "maxNodes": 20, "value": "X", "text": "X", "native": {}}
    native_request["native"]["elements"] = {"1": node_token(walk(field, 20)[0][0])}
    try:
        (do_type if op == "type" else do_set_value)(None, native_request)
        return ["allowed", writes]
    except Fail as error:
        return [error.code, writes]
print(json.dumps([attempt("type"), attempt("setValue")]))
`);
    expect(outcomes).toEqual([
      ["stale_observation", []],
      ["stale_observation", []],
    ]);
  });

  it("checks X11 scroll and drag hits before input and releases an interrupted drag", () => {
    const result = runPython(`
native_request = {"native": {"foreground": True}}
source = (20, 30, "source")
destination = (100, 30, "destination")
center = lambda app, target, max_nodes: target
check_foreground = check_pointer = lambda *args: None

def attempt(op, cover_after, target="destination"):
    sent = []
    globals()["native_request"] = {"native": {"foreground": True}}
    def verify(x, y, node):
        if node == target and len(sent) >= cover_after:
            raise Fail("target_occluded", "Another control covers this point.")
    globals()["check_click_hit"] = verify
    globals()["xdotool"] = lambda *args: sent.append(args)
    try:
        if op == "scroll":
            do_scroll(None, {"target": destination, "maxNodes": 20, "dx": -1, "dy": 2})
        else:
            do_drag(None, {"from": source, "to": destination, "maxNodes": 20})
        return {"sent": sent}
    except Fail as error:
        return {"code": error.code, "sent": sent}

print(json.dumps([
    attempt("scroll", 100), attempt("scroll", 0), attempt("scroll", 2), attempt("scroll", 3),
    attempt("drag", 0), attempt("drag", 1, "source"), attempt("drag", 6), attempt("drag", 100)
]))
`);
    const partial = [
      ["mousemove", 20, 30],
      ["mousedown", 1],
      ...[30, 40, 50, 60, 70, 80, 90].map((x) => ["mousemove", x, 30]),
    ];
    expect(result).toEqual([
      {
        sent: [
          ["mousemove", 100, 30],
          ["click", "4"],
          ["click", "4"],
          ["click", "7"],
        ],
      },
      { code: "target_occluded", sent: [] },
      {
        code: "input_unverified",
        sent: [
          ["mousemove", 100, 30],
          ["click", "4"],
        ],
      },
      {
        code: "input_unverified",
        sent: [
          ["mousemove", 100, 30],
          ["click", "4"],
          ["click", "4"],
        ],
      },
      { code: "target_occluded", sent: [] },
      { code: "target_occluded", sent: [["mousemove", 20, 30]] },
      { code: "input_unverified", sent: [...partial, ["mouseup", 1]] },
      { sent: [...partial, ["mousemove", 100, 30], ["mouseup", 1]] },
    ]);
  });

  it.each([
    ["absent", "No ScreenCast or RemoteDesktop portal was detected"],
    ["cold", "Advertised portals: ScreenCast, RemoteDesktop"],
    ["owned", "Advertised portals: ScreenCast, RemoteDesktop"],
    ["similar interfaces", "Advertised portals: RemoteDesktop"],
    ["non-node root", "No ScreenCast or RemoteDesktop portal was detected"],
    ["timeout", "No ScreenCast or RemoteDesktop portal was detected"],
  ])("reports Wayland capabilities for portal state %s", (state, details) => {
    const result = runPython(`
import types
os.environ["DISPLAY"] = ":42"
os.environ["WAYLAND_DISPLAY"] = "wayland-fixture"
Atspi = types.SimpleNamespace(get_desktop=lambda index: types.SimpleNamespace(get_child_count=lambda: 2))
state = ${JSON.stringify(state)}
calls = []
shutil.which = lambda command: command

def run_dbus(args, **options):
    calls.append([args, options])
    if "org.freedesktop.DBus.NameHasOwner" in args:
        return subprocess.CompletedProcess(args, 0, "(true,)" if state == "owned" else "(false,)")
    if state == "timeout":
        raise subprocess.TimeoutExpired(args, options["timeout"])
    if state == "absent":
        if options.get("check"):
            raise subprocess.CalledProcessError(1, args)
        return subprocess.CompletedProcess(args, 1, "")
    if state == "similar interfaces":
        xml = '''<node>
            <interface name="org.freedesktop.portal.ScreenCastExtra"/>
            <node name="child"><interface name="org.freedesktop.portal.ScreenCast"/></node>
            <interface name="org.freedesktop.portal.RemoteDesktop"/>
        </node>'''
    elif state == "non-node root":
        xml = '<other><interface name="org.freedesktop.portal.ScreenCast"/></other>'
    else:
        xml = '''<node>
            <interface name="org.freedesktop.portal.ScreenCast"/>
            <interface name="org.freedesktop.portal.RemoteDesktop"/>
        </node>'''
    return subprocess.CompletedProcess(args, 0, xml)

subprocess.run = run_dbus
print(json.dumps({"permissions": permissions(), "calls": calls}))
`);
    expect(result.permissions).toMatchObject({
      screenRecording: "unknown",
      capabilities: {
        session: "wayland",
        accessibilityActions: true,
        windowCapture: false,
        foregroundInput: false,
        details: expect.stringContaining(`${details}.`),
      },
    });
    expect(result.calls).toEqual([
      [
        [
          "gdbus",
          "introspect",
          "--session",
          "--dest",
          "org.freedesktop.portal.Desktop",
          "--object-path",
          "/org/freedesktop/portal/desktop",
          "--xml",
        ],
        { capture_output: true, check: true, text: true, timeout: 1 },
      ],
    ]);
  });

  it("explains unavailable Wayland physical input before looking for an X11 target", () => {
    expect(
      runPython(`
os.environ["DISPLAY"] = ":42"
os.environ["WAYLAND_DISPLAY"] = "wayland-fixture"
native_request = {"native": {"foreground": True}, "foreground": True}
def get_x11():
    raise AssertionError("Physical input checked the X11 server in a Wayland session.")
try:
    check_foreground(None)
except Fail as failure:
    print(json.dumps({"code": failure.code, "message": str(failure)}))
`),
    ).toEqual({
      code: "unsupported_capability",
      message:
        "Physical input is unavailable in this Wayland session. Use accessibility actions on the selected window.",
    });
  });

  it("requires a fresh X11 observation when the monitor layout changes at fixed window geometry", () => {
    expect(
      runPython(`
import types
Atspi = types.SimpleNamespace(StateType=types.SimpleNamespace(DEFUNCT=1))
native_window = object()
window_identity = lambda *_: "target"
has_state = lambda *_: False
frame_of = lambda _: {"x": 20, "y": 30, "width": 200, "height": 100}
xid = 42
layout = [(11, 1, 0, 0, 1200, 800, 300, 200, [9])]
x11_window = lambda *_: xid
get_x11 = lambda: types.SimpleNamespace(monitor_layout=lambda: layout)
native_request = {"app": {"id": "target"}, "native": {"frame": frame_of(native_window)}}
native_request["native"]["display"] = x11_display_ref(None, native_window)
title = "Fixture"
name_of = lambda _: title
native_request["native"]["title"] = title

def attempt(reobserve=False):
    try:
        check_layout(None, reobserve)
        return "allowed"
    except Fail as failure:
        return failure.code

results = [attempt()]
title = "Another Document"
results += [attempt(), attempt(True)]
title = "Fixture"
layout[0] = (11, 1, 0, 0, 1200, 800, 600, 400, [9])
results += [attempt(), attempt(True)]
native_request["native"]["display"] = x11_display_ref(None, native_window)
results.append(attempt())
layout = []
results.append(attempt())
native_request["native"]["display"] = str(xid)
results.append(attempt())
xid = 43
results.append(attempt())
print(json.dumps(results))
`),
    ).toEqual([
      "allowed",
      "stale_observation",
      "allowed",
      "stale_observation",
      "allowed",
      "allowed",
      "stale_observation",
      "allowed",
      "stale_observation",
    ]);
  });

  it("discards X11 snapshots if the display changes while element references are collected", () => {
    expect(
      runPython(`
frame = {"x": 10, "y": 20, "width": 200, "height": 120}
native_xid = 42
native_request = {"app": {"id": "approved"}, "native": {}}
pick_window = lambda app: object()
app_info = lambda app: {"name": "Fixture", "pid": 73}
name_of = lambda win: title
walk = lambda win, max_nodes: ([{"depth": 0, "focused": False}], False)
render = lambda *_: "1 Button"
check_layout = lambda *_: frame

def attempt(next_display, after_action, changed_document=False):
    global title
    title = "Fixture"
    display = "original"
    def token(node):
        global title
        nonlocal display
        if changed_document:
            title = "Another document"
        display = next_display
        return "button"
    globals()["x11_display_ref"] = lambda *_: display
    globals()["node_token"] = token
    try:
        result = snapshot(None, 20, after_action=after_action)
        return [result["display"], result["elements"]]
    except Fail as failure:
        return failure.code

print(json.dumps([attempt("original", False), attempt("changed", False), attempt("changed", True),
                  attempt("original", True, True)]))
`),
    ).toEqual([
      ["original", ["button"]],
      "stale_observation",
      "stale_observation",
      "stale_observation",
    ]);
  });

  it("rejects X11 actions when the active window, overlay or pointer changes", () => {
    expect(
      runPython(`
import types
native_request = {"foreground": True, "native": {"foreground": True}}
native_window = object()
native_xid = 42
active, hit, pointer = [42], 21, True
Atspi = types.SimpleNamespace(StateType=types.SimpleNamespace(ACTIVE=True))
check_layout = lambda _: {"x": 10, "y": 20, "width": 200, "height": 100}
has_state = lambda node, state: True
shutil.which = lambda _: "/mock/xdotool"
get_x11 = lambda: types.SimpleNamespace(root=1, property32=lambda *args: active,
    translate=lambda *args: (25, 30, hit), window_anchor=lambda *args: 21,
    pointer_state=lambda: (25 if pointer else 26, 30, 0))

def attempt():
    try:
        check_foreground(None, 25, 30)
        check_pointer(25, 30)
        return "allowed"
    except Fail as failure:
        return failure.code

results = [attempt()]
active = [11]
results.append(attempt())
active, hit = [42], 36
results.append(attempt())
hit, pointer = 21, False
results.append(attempt())
print(json.dumps(results))
`),
    ).toEqual(["allowed", "focus_changed", "target_occluded", "focus_changed"]);
  });

  it("leaves a user's moving pointer alone during X11 target checks", () => {
    expect(
      runPython(`
import types
native_xid = 42
native_request = {"foreground": True, "native": {"foreground": True}}
session_type = lambda: "x11"
shutil.which = lambda _: "xdotool"
check_layout = lambda _: dict(x=10, y=20, width=200, height=100)
frontmost_window = lambda _: True
get_x11 = lambda: types.SimpleNamespace(root=1, translate=lambda *_: (25, 30, 21),
    window_anchor=lambda _: 21, pointer_state=lambda: (pointer, 80, 0))
def attempt(drag):
    global pointer
    pointer, sent = 45, []
    def verify(*_):
        global pointer
        pointer = 70
    globals()["check_click_hit"] = verify
    globals()["xdotool"] = lambda *args: sent.append(args)
    globals()["center"] = lambda app, point, count: point
    try:
        if drag:
            do_drag(None, {"from": (25, 30, None), "to": (40, 50, None), "maxNodes": 40})
        else:
            click_pointer(None, 25, 30, ["1"], None)
        return ["allowed", sent]
    except Fail as error:
        return [error.code, sent]
print(json.dumps([attempt(False), attempt(True)]))
`),
    ).toEqual([
      ["input_busy", []],
      ["input_busy", []],
    ]);
  });

  it("refuses competing X11 input, without treating lock keys or the agent's drag as a conflict", () => {
    expect(
      runPython(`
import types
get_x11 = lambda: types.SimpleNamespace(pointer_state=lambda: state)
def attempt(mask, dragging=False):
    global state
    state = (25, 30, mask) if mask is not None else None
    try:
        check_pointer(25, 30, dragging)
        return "allowed"
    except Fail as failure:
        return failure.code
print(json.dumps([attempt(0), attempt(2 | 16), attempt(256, True),
    *[attempt(mask) for mask in (1, 4, 8, 64, 128, 256, 512, 1024, 2048, 4096)],
    attempt(256 | 4, True), attempt(0, True), attempt(None)]))
`),
    ).toEqual([
      "allowed",
      "allowed",
      "allowed",
      ...Array(11).fill("input_busy"),
      "focus_changed",
      "focus_changed",
    ]);
  });

  it("attempts a release when X11 might have accepted mouse-down and never repeats a timed-out key", () => {
    expect(
      runPython(`
import types
native_request = {"native": {"foreground": True}}
session_type = lambda: "x11"
shutil.which = lambda _: "xdotool"
get_x11 = lambda: types.SimpleNamespace(pointer_state=lambda: (25,30,256 if "mousedown" in sent else 0))
def attempt(op, timeout):
    global sent
    sent = []
    def run(args, **options):
        sent.append(args[1])
        if args[1] == op and timeout:
            raise subprocess.TimeoutExpired(args, 3)
        return types.SimpleNamespace(returncode=int(args[1] == op))
    subprocess.run = run
    try:
        xdotool(op, 1)
    except Fail as failure:
        return [failure.code, sent]
    except subprocess.TimeoutExpired:
        return ["timed_out", sent]
print(json.dumps([attempt("mousedown", True), attempt("mousedown", False), attempt("key", True)]))
`),
    ).toEqual([
      ["input_unverified", ["mousedown", "mouseup"]],
      ["input_unverified", ["mousedown", "mouseup"]],
      ["input_unverified", ["key"]],
    ]);
  });

  it("resolves keyboard focus beyond the displayed page and never guesses from an incomplete AT-SPI tree", () => {
    const results = runPython(`
import types
Atspi = types.SimpleNamespace(StateType=types.SimpleNamespace(FOCUSED=1))
class Control:
    def __init__(self, name, focused=False, role="push button"):
        self.label, self.focused, self.role, self.path = name, focused, role, "/" + name
        self.children = []
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, i): return self.children[i]
    def clear_cache(self): pass
def control_info(el):
    return dict(el=el, label=el.label, role=el.role, focused=el.focused,
                secure=False, enabled=True, selected=False)
check_layout = check_foreground = lambda *_: None
check_node = lambda *_: None
has_state = lambda el, _: el.focused
get_x11 = lambda: types.SimpleNamespace(keyboard_target=lambda *_: 42)
app_info = lambda _: {"pid": 12}
pick_window = lambda _: window
xdotool = lambda *args: sent.append("key")
def insert_text(app, node, text):
    sent.append("type")
    return "verified"
def attempt(op, mode):
    global window, sent, native_request
    sent = []
    window = Control("Reports")
    field = Control("Title", mode != "missing")
    window.children = [field] + [Control(str(i)) for i in range(38)]
    if mode == "partial": window.children.append(None)
    if mode == "duplicate": window.children.append(Control("Save", True))
    if mode == "transparent": window.children.append(Control("", True, "panel"))
    if mode == "limit": window.children.extend([Control("row")] * (${MAX_MAX_NODES} - 39))
    native_request = {"op":op, "native":{"focused":"field"}, "maxNodes":20,
                      "key":{"name":"return","modifiers":[],"label":"Return"}, "text":"X"}
    if mode == "indexed":
        window.children.append(None)
        native_request["elementIndex"] = 2
    try:
        (do_key if op == "key" else do_type)(None, native_request)
        return sent
    except Fail as failure:
        assert not sent
        return failure.code
print(json.dumps([[attempt(op, mode) for mode in ("normal","partial","duplicate","transparent","limit","missing")]
                  for op in ("type", "key")] + [attempt("type", "indexed")]))
`);
    expect(results).toEqual([
      [["type"], ...Array(5).fill("focus_unconfirmed")],
      [["key"], ...Array(5).fill("focus_unconfirmed")],
      ["type"],
    ]);
  });

  it("sends X11 keys only to the live focus inside the exact selected client", () => {
    expect(
      runPython(`
import types
native_xid = 42
native_request = {"native": {"focused": "field", "foreground": True}}
server = object.__new__(X11)
server.root = 9
server.input_focus = lambda: next(foci)
# 42 and 43 share an owner and a window manager frame. Only 42 was approved.
server.parent_window = lambda xid: {42: 20, 43: 20, 20: 9, 65: 60, 60: 42, 77: 43, 80: 42, 99: 99}.get(xid)
server.property32 = lambda xid, _name: [999] if xid == 80 else [12] if xid in (42, 43) else []
get_x11 = lambda: server
app_info = lambda _: {"pid": 12}
Atspi = types.SimpleNamespace(StateType=types.SimpleNamespace(FOCUSED=1))
pick_window = lambda _: True
walk = lambda *_: ([{"el": object(), "focused": True, "secure": False}] * count, False)
check_node = lambda *_: None
check_foreground = lambda *_: None
has_state = lambda *_: still_focused
xdotool = lambda *args: sent.append(args)
def attempt(focus, current=None, field=True, key="return", mods=(), controls=1):
    global foci, still_focused, sent, count
    count = controls
    foci, still_focused, sent = iter([focus, focus if current is None else current]), field, []
    try:
        do_key(None, {"maxNodes": 40, "key": {"name": key, "label": key, "modifiers": mods}})
        return sent
    except Fail as error:
        assert not sent
        return error.code
print(json.dumps([attempt(42), attempt(65, key="k", mods=["control"]), attempt(60, key="f5"),
    attempt(65, key="=", mods=["shift"]), attempt(65, key=";"), attempt(65, 60), attempt(65, field=False),
    attempt(65, controls=2), *[attempt(focus) for focus in (0, 1, 9, 20, 43, 77, 80, 98, 99)]]))
`),
    ).toEqual([
      [["key", "--window", 42, "Return"]],
      [["key", "--window", 65, "ctrl+k"]],
      [["key", "--window", 60, "F5"]],
      [["key", "--window", 65, "shift+equal"]],
      [["key", "--window", 65, "semicolon"]],
      ...Array(2).fill("focus_changed"),
      "focus_unconfirmed",
      ...Array(9).fill("focus_changed"),
    ]);
  });

  it("checks for takeover just before X11 input and still releases a held button", () => {
    expect(
      runPython(`
import types
native_request = {"controlFile": "/withdrawn"}
os.path.exists = lambda path: False
session_type = lambda: "x11"
shutil.which = lambda _: "xdotool"
sent = []
def run(args, **options):
    sent.append(args)
    return types.SimpleNamespace(returncode=0)
subprocess.run = run
for command in ("mousemove", "mousedown", "click", "key", "mouseup"):
    try:
        xdotool(command, 1)
    except Fail as failure:
        assert failure.code == "user_turn"
print(json.dumps(sent))
`),
    ).toEqual([["xdotool", "mouseup", "1"]]);
  });

  it("bounds X11 overlap checks and catches takeover, late covers and reused controls during a scan", () => {
    const results = runPython(`
import types
class Control:
    def __init__(self, parent, name):
        self.parent, self.name, self.children = parent, name, []
        self.path = "/" + name
        if parent:
            parent.children.append(self)
    def get_parent(self): return self.parent
    def get_component_iface(self): return self
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, i):
        global reads, hit
        reads += 1
        if reads == 9 and scenario == "replace" or reads == 508 and scenario == "hover":
            button.name = "Delete"
        if reads == 9 and scenario == "cover":
            hit = cover
        return self.children[i]
    def get_state_set(self):
        return types.SimpleNamespace(contains=lambda state: state == 0)
    def get_action_iface(self): return self

Atspi = types.SimpleNamespace(
    Component=types.SimpleNamespace(get_accessible_at_point=lambda el, *_: hit if el == native_window else None),
    Action=types.SimpleNamespace(get_n_actions=lambda el: int(el in (button, cover))),
    CoordType=types.SimpleNamespace(SCREEN=0), StateType=types.SimpleNamespace(SHOWING=0, DEFUNCT=1))
live_control = lambda el: dict(el=el, role="push button", label=el.name, secure=False, enabled=True, selected=False)
is_secure = lambda el: el == cover and scenario == "protected"
frame_of = lambda el: dict(x=0 if el == button or el == cover and scenario in ("overlap", "protected") else 80,
                           y=0, width=50, height=50)
check_foreground = check_pointer = check_layout = lambda *_: None
def walk(*_):
    global walks
    walks += 1
    return [live_control(button)], False
xdotool = lambda op, *_: sent.append(op)
os.path.exists = lambda _: scenario != "take" or reads < 9

def attempt(total, mode="", nested=False):
    global native_window, native_request, scenario, button, cover, hit, reads, sent, walks
    scenario, reads, sent, walks = mode, 0, [], 0
    native_window = Control(None, "window")
    parent = Control(native_window, "panel") if nested else native_window
    button = hit = Control(parent, "Export")
    for i in range(total - 3 - int(nested)):
        Control(parent, "row" + str(i))
    cover = Control(parent, "other")
    native_request = {"controlFile":"active", "native":{"elements":{"1": node_token(live_control(button))}}}
    try:
        if mode == "cover":
            click_pointer(None, 25, 30, ["1"], None)
        else:
            do_click(None, dict(target=dict(kind="element", index=1), clickCount=1,
                                maxNodes=${MAX_MAX_NODES}, foreground=True))
        return ["allowed", sent, walks]
    except Fail as error:
        return [error.code, sent, reads] if mode == "take" else [error.code, sent]

limit = ${MAX_MAX_NODES}
print(json.dumps([attempt(limit), attempt(limit + 1), attempt(limit, "overlap"),
    attempt(limit, "protected"), attempt(500, "take"), attempt(500, "take", True),
    attempt(500, "cover"), attempt(500, "replace"), attempt(500, "hover")]))
`);
    expect(results).toEqual([
      ["allowed", ["mousemove", "click"], 1],
      ["target_occluded", []],
      ["target_occluded", []],
      ["sensitive_field", []],
      ["user_turn", [], 16],
      ["user_turn", [], 17],
      ["target_occluded", []],
      ["stale_observation", []],
      ["stale_observation", ["mousemove"]],
    ]);
  });

  it("requires an unambiguous live AT-SPI hit inside a scrolled GTK viewport", () => {
    expect(
      runPython(`
import types
class Control:
    def __init__(self, parent, role):
        self.role, self.parent, self.children = role, parent, []
        self.visible = self.showing = self.contains = True
        self.hit = None
        if parent:
            parent.children.append(self)
    def get_role_name(self): return self.role
    def get_parent(self): return self.parent
    def get_component_iface(self): return self
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, index): return self.children[index]
    def get_state_set(self):
        return types.SimpleNamespace(contains=lambda state: [self.showing, self.visible, False][state])
    def get_action_iface(self): return self
Atspi = types.SimpleNamespace(
    Component=types.SimpleNamespace(get_accessible_at_point=lambda el, *_: el.hit,
                                    contains=lambda el, *_: el.contains),
    Action=types.SimpleNamespace(get_n_actions=lambda el: int(el.role == "button")),
    CoordType=types.SimpleNamespace(SCREEN=0),
    StateType=types.SimpleNamespace(SHOWING=0, VISIBLE=1, DEFUNCT=2))
frame_of = lambda el: dict(x=0 if el.contains else -2147483648,
                           y=0 if el.contains else -2147483648, width=80, height=50)
check_foreground = check_pointer = check_node = lambda *_: None
xdotool = lambda op, *_: sent.append(op)
def attempt(mode):
    global toolkit, native_window, is_secure, sent
    sent = []
    toolkit = "qt" if mode == "qt" else "gtk"
    native_window = Control(None, "frame")
    native_window.hit = pane = Control(native_window, "scroll pane")
    view = Control(pane, "viewport")
    view.showing = view.contains = False
    bar = Control(pane, "scroll bar")
    bar.contains = mode == "scrollbar"
    view.hit = box = Control(view, "filler")
    box.hit = button = Control(box, "button")
    is_secure = lambda el: mode == "protected" and el == button
    if mode == "hidden": view.visible = False
    if mode == "unreadable": view.get_state_set = lambda: None
    if mode == "missing bar state": bar.get_state_set = lambda: None
    if mode == "hidden pane": pane.showing = False
    if mode == "hidden button": button.showing = False
    if mode == "missing": view.hit = None
    if mode == "detached": box.children = []
    if mode == "multiple": Control(pane, "viewport")
    if mode == "outside": pane.contains = False
    if mode == "overlap": Control(box, "button")
    if mode == "wrong": box.hit = Control(box, "button")
    if mode == "different pane": view.parent = Control(native_window, "scroll pane")
    if mode == "real hit": pane.hit = bar
    target = None if mode in ("protected", "missing") else {"el": button, "expected": "id"}
    try:
        click_pointer(None, 25, 30, ["1"], target)
        return ["allowed", sent]
    except Fail as error:
        return [error.code, sent]

print(json.dumps([attempt(mode) for mode in ["button", "protected", "missing", "qt", "hidden",
    "hidden button", "detached", "multiple", "scrollbar", "outside", "overlap", "wrong",
    "different pane", "real hit", "unreadable", "missing bar state", "hidden pane"]]))
`),
    ).toEqual([
      ["allowed", ["mousemove", "click"]],
      ["sensitive_field", []],
      ...Array(15).fill(["target_occluded", []]),
    ]);
  });

  it("blocks X11 clicks when the selected control is covered in the same window", () => {
    expect(
      runPython(`
import types

class Accessible:
    def __init__(self, parent=None, secure=False, actionable=False):
        self.parent = parent
        self.secure = secure
        self.actionable = actionable
        self.showing = True
        self.child_at_point = None
        self.children = []
        if parent is not None:
            parent.children.append(self)
    def get_parent(self):
        return self.parent
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, index): return self.children[index]
    def get_state_set(self):
        return types.SimpleNamespace(contains=lambda state: state == 0 and self.showing)
    def get_component_iface(self):
        return self
    def get_action_iface(self):
        return self

native_window = Accessible()
button = Accessible(native_window, actionable=True)
label = Accessible(button)
button.child_at_point = label
cover = Accessible(native_window, actionable=True)
other_window = Accessible()
other_button = Accessible(other_window)
protected_field = Accessible(native_window, secure=True)
protected_child = Accessible(protected_field)
protected_field.child_at_point = protected_child
Atspi = types.SimpleNamespace(
    Component=types.SimpleNamespace(get_accessible_at_point=lambda el, x, y, _: el.child_at_point),
    Action=types.SimpleNamespace(get_n_actions=lambda el: int(el.actionable)),
    CoordType=types.SimpleNamespace(SCREEN=0),
    StateType=types.SimpleNamespace(SHOWING=0, DEFUNCT=1),
)
frame_of = lambda el: {"x": 20, "y": 20, "width": 20, "height": 20}
is_secure = lambda el: el.secure
check_foreground = lambda *args: None
check_pointer = lambda *args: None
check_node = lambda node, expected: None
bound = {"el": button, "expected": "button"}

def attempt(hit, selectable, cover_visible=False, cover_after_move=False):
    sent = []
    globals()["native_request"] = {"native": {"foreground": True}}
    native_window.child_at_point = hit
    button.showing = hit is not None
    cover.showing = cover_visible
    protected_field.showing = hit is protected_field
    def send(*args):
        sent.append(args[0])
        if args[0] == "mousemove" and cover_after_move:
            cover.showing = True
            if cover_after_move == "replace":
                native_window.child_at_point = cover
                button.showing = False
    globals()["xdotool"] = send
    try:
        if selectable == "crop":
            globals()["native_request"] = {"native":{"imageElementIndex":2}}
            globals()["node_at"] = lambda app, index, limit: bound if (index,limit) == (2,800) else None
            x, y, node = center(None, {"kind":"point","x":5,"y":10}, 800)
            assert (x, y) == (25, 30)
        else:
            node = bound if selectable else None
        if selectable == "drag":
            origin = dict(kind="point", x=5, y=10)
            do_drag(None, {"from": origin, "to": origin, "maxNodes": 40})
        else:
            click_pointer(None, 25, 30, ["1"], node)
        return sent
    except Fail as failure:
        return [failure.code, sent]

def broken(el, attr, returns="timeout"):
    def fail(*args):
        if returns == "timeout":
            raise RuntimeError("D-Bus timeout")
        return returns
    original = getattr(el, attr)
    setattr(el, attr, fail)
    try:
        return attempt(button, False, cover_visible=el is cover and attr == "get_action_iface")
    finally:
        setattr(el, attr, original)

print(json.dumps([
    attempt(button, True),
    attempt(cover, True, cover_visible=True),
    attempt(button, True, cover_visible=True),
    attempt(other_button, False),
    attempt(protected_field, False),
    attempt(button, True, cover_after_move=True),
    attempt(button, False, cover_after_move="replace"),
    attempt(button, "drag", cover_after_move="replace"),
    attempt(None, True),
    attempt(None, False),
    attempt(button, "crop"),
    attempt(None, "crop"),
    broken(native_window, "get_child_count"),
    broken(native_window, "get_child_count", -1),
    broken(native_window, "get_child_count", 50000),
    broken(native_window, "get_child_at_index", None),
    broken(cover, "get_state_set"),
    broken(cover, "get_action_iface"),
    broken(Atspi.Component, "get_accessible_at_point"),
]))
`),
    ).toEqual([
      ["mousemove", "click"],
      ["target_occluded", []],
      ["target_occluded", []],
      ["target_occluded", []],
      ["sensitive_field", []],
      ["target_occluded", ["mousemove"]],
      ["target_occluded", ["mousemove"]],
      ["target_occluded", ["mousemove"]],
      ["target_occluded", []],
      ["mousemove", "click"],
      ["mousemove", "click"],
      ["target_occluded", []],
      ...Array(7).fill(["target_occluded", []]),
    ]);
  });

  it("reveals an exact X11 client and hands unsupported activation to the window switcher", () => {
    expect(
      runPython(`
import types
Atspi = object()
native_xid = 42
request = {"op": "focusApp", "app": {"kind": "window", "id": "alpha"}}
active, mapped, session = 42, 42, "x11"
sent = []
resolve_exact = lambda req: "selected"
reject_blocked = lambda app: None
check_layout = lambda app: None
app_info = lambda app: {"name": "fixture"}
session_type = lambda: session
x11_window = lambda *args: mapped
xdotool = lambda *args: sent.append(args)
get_x11 = lambda: types.SimpleNamespace(root=1, property32=lambda *args: [active])
ticks = []
def poll(delay):
    global active
    ticks.append(delay)
    if len(ticks) == 3:
        active = 42
time.sleep = poll
def attempt():
    try:
        return run(request)["ok"]
    except Fail as failure:
        return failure.code
results = [attempt()]
active = 43
results.append(attempt())
active = 43
results.append(attempt())
mapped = 43
results.append(attempt())
mapped, session = 42, "wayland"
results.append(attempt())
print(json.dumps([results, sent, len(ticks)]))
`),
    ).toEqual([
      [true, true, "focus_changed", "unsupported_capability", "unsupported_capability"],
      [
        ["windowactivate", 42],
        ["windowactivate", 42],
        ["windowactivate", 42],
      ],
      23,
    ]);
  });

  it("publishes an X11 capture only while the frame belongs to the exact client", () => {
    expect(
      runPython(`
import types
from pathlib import Path
from tempfile import TemporaryDirectory
native_request = {"app": {"kind": "window", "id": "fixture"}}
native_xid = 42
client = {"x": 81, "y": 150, "width": 320, "height": 160}
decorated = {"x": 80, "y": 130, "width": 322, "height": 185}
frame = client
clients = [42, 43]
anchors = {42: 21, 43: 22}
captured = []
share_during_capture = False

def capture(xid, bounds):
    captured.append([xid, bounds])
    if share_during_capture:
        anchors[43] = 21
    return b"scoped-png"

check_layout = lambda app: frame
check_capture_protections = lambda window, index: None
get_x11 = lambda: types.SimpleNamespace(root=1,
    frame=lambda xid: {42: client, 21: decorated}.get(xid),
    property32=lambda *args: clients, window_anchor=anchors.get,
    capture=capture)

def attempt():
    with TemporaryDirectory() as directory:
        path = Path(directory) / "fixture.png"
        try:
            outcome = do_screenshot(None, {"path": path})["delivery"]
        except Fail as failure:
            outcome = failure.code
        return [outcome, path.read_text() if path.exists() else None]

results = [attempt()]
frame = decorated
results.append(attempt())
anchors[43] = 21
results.append(attempt())
anchors[43] = 22
frame = dict(decorated, width=323)
results.append(attempt())
frame = decorated
share_during_capture = True
results.append(attempt())
print(json.dumps([results, captured]))
`),
    ).toEqual([
      [
        ["background", "scoped-png"],
        ["background", "scoped-png"],
        ["screenshot_failed", null],
        ["screenshot_failed", null],
        ["stale_observation", null],
      ],
      [
        [42, { x: 81, y: 150, width: 320, height: 160 }],
        [21, { x: 80, y: 130, width: 322, height: 185 }],
        [21, { x: 80, y: 130, width: 322, height: 185 }],
      ],
    ]);
  });

  it("withholds X11 capture when either protection scan cannot finish", () => {
    const result = runPython(`
import types
from pathlib import Path
from tempfile import TemporaryDirectory

Atspi = types.SimpleNamespace(
    Role=types.SimpleNamespace(INVALID="invalid", UNKNOWN="unknown", PASSWORD_TEXT="password text"),
    StateType=types.SimpleNamespace(DEFUNCT="defunct", ENABLED="enabled", SENSITIVE="sensitive",
        FOCUSED="focused", SELECTED="selected"))

class Accessible:
    def __init__(self, role="panel", children=(), broken=None, description=""):
        self.role = role
        self.children = children
        self.broken = broken
        self.description = description
        self.cache_clears = 0

    def clear_cache(self):
        self.cache_clears += 1
        self.cached_children = self.children

    def get_state_set(self):
        return types.SimpleNamespace(contains=lambda state: self.broken == state)

    def get_role(self):
        if self.broken == "role":
            raise RuntimeError("role lookup failed")
        return self.role

    def get_role_name(self):
        return self.role

    def get_name(self):
        return ""

    def get_text_iface(self):
        return None

    def get_description(self):
        if self.broken == "description":
            return None
        return self.description

    def get_child_count(self):
        if self.broken == "count":
            raise RuntimeError("child count failed")
        children = self.cached_children if self.cache_clears else self.children
        return -1 if self.broken == "negative count" else len(children)

    def get_child_at_index(self, index):
        if self.broken == "child":
            raise RuntimeError("child lookup failed")
        if self.broken == "takeover":
            global child_reads
            child_reads += 1
            if child_reads > 56:
                raise RuntimeError("Capture ignored takeover")
        return (self.cached_children if self.cache_clears else self.children)[index]

native_request = {"app": {"kind": "window", "id": "fixture"}}
native_xid = 42
frame = {"x": 80, "y": 130, "width": 320, "height": 160}
check_layout = lambda app: frame

def check_control():
    if child_reads >= 40:
        raise Fail("user_turn", "The user has taken control.")

def attempt(before, after):
    global native_window, get_x11, child_reads
    child_reads = 0
    native_window = Accessible("frame", (before,) if before else ())
    captured = []
    def capture(*args):
        captured.append(True)
        native_window.children = (after,) if after else ()
        return b"scoped-png"
    get_x11 = lambda: types.SimpleNamespace(frame=lambda xid: frame, capture=capture)
    with TemporaryDirectory() as directory:
        path = Path(directory) / "fixture.png"
        try:
            outcome = do_screenshot(None, {"path": path})["delivery"]
        except Fail as failure:
            outcome = failure.code
        return [outcome, path.exists(), len(captured), native_window.cache_clears]

clear = Accessible()
limit = ${MAX_MAX_NODES}
# The window and the container both count toward the scan.
full = Accessible(children=(clear,) * (limit - 2))
cancelled = Accessible(children=full.children, broken="takeover")
deep = clear
for _ in range(MAX_DEPTH + 1):
    deep = Accessible(children=(deep,))
uninspectable = [
    Accessible(broken="count"), Accessible(broken="negative count"),
    Accessible(children=(None,)), Accessible(children=(clear,), broken="child"),
    Accessible(broken="defunct"), Accessible(broken="role"), Accessible("unknown"),
    Accessible("entry", broken="description"), Accessible("entry (checked)"),
    Accessible(children=(clear,) * (limit - 1)), deep, None,
    Accessible(children=(clear,) * (limit - 3) + (Accessible(broken="role"),)),
]
protected = [Accessible("password text"), Accessible("entry", description="Password"),
             Accessible(children=(clear,) * (limit - 3) + (Accessible("password text"),))]
print(json.dumps([
    attempt(clear, clear),
    attempt(full, full),
    attempt(cancelled, clear), attempt(clear, cancelled),
    [[attempt(node, clear), attempt(clear, node)] for node in uninspectable],
    [[attempt(node, clear), attempt(clear, node)] for node in protected],
]))
`);
    expect(result).toEqual([
      ["background", true, 1, 2],
      ["background", true, 1, 2],
      ["user_turn", false, 0, 1],
      ["user_turn", false, 1, 2],
      Array.from({ length: 13 }, () => [
        ["screenshot_failed", false, 0, 1],
        ["screenshot_failed", false, 1, 2],
      ]),
      Array.from({ length: 3 }, () => [
        ["sensitive_field", false, 0, 1],
        ["sensitive_field", false, 1, 2],
      ]),
    ]);
  });

  it("locates an indexed button without scanning the suffix or reading unrelated editor values", () => {
    expect(
      runPython(`
import types
roles = types.SimpleNamespace(INVALID=0, PASSWORD_TEXT=9, EXTENDED=4, LAST_DEFINED=12)
names = "ENABLED SENSITIVE SELECTED FOCUSED EXPANDABLE DEFUNCT SINGLE_LINE EDITABLE".split()
Atspi = types.SimpleNamespace(
    Role=roles, role_get_name=lambda kind: {1:"frame",2:"entry",3:"button"}[kind],
    StateType=types.SimpleNamespace(**{name: name for name in names}))
class Control:
    def __init__(self, kind, label, children=()):
        self.kind, self.label, self.children = kind, label, children
        self.path = "/" + label
    def clear_cache(self): pass
    def get_role(self):
        roles_read.append(self.kind)
        return self.kind
    def get_role_name(self):
        extensions.append(self.kind)
        return "custom"
    def get_name(self): return self.label
    def get_description(self): return ""
    def get_state_set(self): return types.SimpleNamespace(contains=lambda state: state == "ENABLED")
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, index):
        fetched.append(index)
        return self.children[index]
    def get_text_iface(self): reads.append(self.label)
reads, fetched, roles_read, extensions = [], [], [], []
native_window = Control(1, "Reports", [Control(2,"Unrelated"), Control(4,"Custom"),
                                      Control(3,"Apply"), Control(2,"After")])
native_request = {"op":"snapshot"}
token = node_token(walk(native_window, 20)[0][3])
reads, fetched, roles_read, extensions = [], [], [], []
check_layout = lambda app: None
native_request = {"op":"click", "native":{"elements":{"4": token}}}
target = node_at(True, 4, 20)
print(json.dumps([target["label"], reads, fetched, roles_read, extensions]))
`),
    ).toEqual(["Apply", [], [0, 1, 2], [1, 2, 4, 3, 3], [4]]);
  });

  it("finds a control during both complete X11 protection scans without reading other field values", () => {
    const result = runPython(`
import types
from pathlib import Path
from tempfile import TemporaryDirectory
names = "ENABLED SENSITIVE SELECTED FOCUSED EXPANDABLE DEFUNCT SINGLE_LINE EDITABLE".split()
Atspi = types.SimpleNamespace(
    Role=types.SimpleNamespace(INVALID="invalid", UNKNOWN="unknown", PASSWORD_TEXT="password text"),
    StateType=types.SimpleNamespace(**{name: name for name in names}))
class Control:
    def __init__(self, role, label="", children=()):
        self.role, self.label, self.children = role, label, children
        self.path = "/" + role
    def clear_cache(self): pass
    def get_role(self): return self.role
    def get_role_name(self): return self.role
    def get_name(self): return self.label
    def get_description(self): return ""
    def get_state_set(self): return types.SimpleNamespace(contains=lambda state: state == "ENABLED")
    def get_child_count(self):
        if self.role == "frame": passes.append(True)
        return len(self.children)
    def get_child_at_index(self, index): return self.children[index]
    def get_text_iface(self): reads.append(self.label)
frame = {"x": 40, "y": 60, "width": 180, "height": 100}
frame_of = lambda el: frame
check_layout = lambda app: frame
x11_capture_target = lambda *args: 42
native_xid = 42
def attempt(change):
    global passes, reads, get_x11, native_request, native_window
    passes, reads, captures = [], [], []
    entry = Control("entry", "Customer")
    button = Control("button", "Apply")
    group = Control("panel", "Report", [entry, button])
    hidden = Control("panel", "", [group])
    footer = Control("entry", "Footer")
    native_window = Control("frame", "Reports", [hidden, footer])
    native_request = {"op": "screenshot", "app": {"kind":"window","id":"fixture"},
                      "elementIndex": 4, "maxNodes": 20}
    nodes, _ = walk(native_window, 20)
    assert nodes[3]["el"] is button
    native_request["native"] = {"elements": {"4": node_token(nodes[3])}}
    passes, reads = [], []
    def capture(*args):
        captures.append(True)
        if change == "protected footer": footer.role = "password text"
        if change == "moved": group.children.reverse()
        if change == "new section": group.label = "Payments"
        if change == "unknown": footer.role = "unknown"
        if change == "too many": footer.children = [entry] * CONTROL_SCAN_LIMIT
        return b"pixels"
    get_x11 = lambda: types.SimpleNamespace(capture=capture)
    with TemporaryDirectory() as directory:
        path = Path(directory) / "fixture.png"
        try:
            outcome = do_screenshot(None, dict(native_request, path=path))["delivery"]
        except Fail as failure:
            outcome = failure.code
        return [outcome, path.exists(), len(captures), len(passes), reads]
print(json.dumps([attempt(change) for change in ("ok", "protected footer", "moved", "new section", "unknown", "too many")]))
`);
    expect(result).toEqual([
      ["background", true, 1, 2, []],
      ["sensitive_field", false, 1, 2, []],
      ["stale_observation", false, 1, 2, []],
      ["stale_observation", false, 1, 2, []],
      ["screenshot_failed", false, 1, 2, []],
      ["screenshot_failed", false, 1, 2, []],
    ]);
  });

  it("confirms the same X11 control and rectangle before publishing a close-up", () => {
    const result = runPython(`
from pathlib import Path
from tempfile import TemporaryDirectory
import types
native_request = {"app": {"kind": "window", "id": "fixture"},
                  "native": {"elements": {"7": json.dumps(["/button","button"])}}}
native_xid = 42
check_layout = lambda app: {"x": -80, "y": 13, "width": 320, "height": 160}
x11_capture_target = lambda *args: 42

def attempt(mode):
    global check_capture_protections, check_node, frame_of, get_x11
    captures = []
    def lookup(win, index):
        assert index == 7
        return {"el": types.SimpleNamespace(path="/button"), "role":"button", "secure": mode == "secret"}
    def verify(node, expected):
        assert expected == native_request["native"]["elements"]["7"]
        if mode == "stale" and captures:
            raise Fail("stale_observation", "Changed.")
    check_capture_protections = lookup
    check_node = verify
    frame_of = lambda el: {"x": 5 if mode == "moved" and captures else -25, "y": 40, "width": 100, "height": 50}
    get_x11 = lambda: types.SimpleNamespace(capture=lambda *args: captures.append(True) or b"pixels")
    with TemporaryDirectory() as directory:
        path = Path(directory) / "fixture.png"
        try:
            result = do_screenshot(None, {"path": path, "elementIndex": 7, "maxNodes": 800})
            outcome = result.get("controlFrame")
        except Fail as failure:
            outcome = failure.code
        return [outcome, path.exists(), len(captures)]
print(json.dumps([attempt(mode) for mode in ("ok", "moved", "stale", "secret")]))
`);
    expect(result).toEqual([
      [{ x: -25, y: 40, width: 100, height: 50 }, true, 1],
      ["stale_observation", false, 1],
      ["stale_observation", false, 1],
      ["sensitive_field", false, 0],
    ]);
  });

  it("verifies a Linux insertion only by bounded, exact text readback at the caret", () => {
    expect(
      runPython(`
import types

class Field:
    def __init__(self, value, caret, effect, read_error):
        self.value = value
        self.caret = caret
        self.effect = effect
        self.read_error = read_error
        self.writes = []

    def get_text_iface(self):
        return self

    def get_editable_text_iface(self):
        return self

    def insert(self, offset, text, length):
        self.writes.append([offset, length])
        self.value = self.effect(self.value, offset, text)
        return True

def get_text(field, start, end):
    assert end <= 2 * EDIT_GUARD_LIMIT
    if field.read_error == ("after" if field.writes else "before"):
        raise RuntimeError("text read failed")
    value = field.value[start:end]
    if field.read_error == "changed during read" and field.writes:
        field.value += "!"
    return value

Atspi = types.SimpleNamespace(
    Text=types.SimpleNamespace(get_character_count=lambda field: len(field.value),
        get_caret_offset=lambda field: field.caret, get_text=get_text),
    EditableText=types.SimpleNamespace(insert_text=Field.insert))

def insert(value, offset, text):
    return value[:offset] + text + value[offset:]

def attempt(value, caret, text, effect=insert, read_error=None):
    field = Field(value, caret, effect, read_error)
    globals()["node_at"] = lambda *args: {"el": field, "secure": False, "enabled": True}
    reply = do_type(None, {"text": text, "elementIndex": 1, "maxNodes": 20})
    return [reply["verification"]["state"], field.writes]

print(json.dumps([
    attempt("aβc", 2, "é🙂"),
    attempt("aβc", -1, "!"),
    attempt("has text", 0, "text", lambda value, *_: value),
    attempt("has text", 0, "text", lambda value, *_: value + "!"),
    attempt("abc", 0, "!", lambda value, *_: value + "!"),
    attempt("abc", 1, "!", read_error="before"),
    attempt("abc", 1, "!", read_error="after"),
    attempt("abc", 1, "!", read_error="changed during read"),
    attempt("a" * 499, 499, "!"),
    attempt("a" * 500, 0, "!"),
    attempt("a" * 501, 0, "!"),
    attempt("a" * EDIT_GUARD_LIMIT, 0, "!"),
    attempt("a" * (EDIT_GUARD_LIMIT + 1), 0, "!"),
]))
`),
    ).toEqual([
      ["verified", [[2, 6]]],
      ["verified", [[3, 1]]],
      ["unverified", [[0, 4]]],
      ["unverified", [[0, 4]]],
      ["unverified", [[0, 1]]],
      ["unverified", [[1, 1]]],
      ["unverified", [[1, 1]]],
      ["unverified", [[1, 1]]],
      ["verified", [[499, 1]]],
      ["verified", [[0, 1]]],
      ["verified", [[0, 1]]],
      ["verified", [[0, 1]]],
      ["unverified", [[0, 1]]],
    ]);
  });
});
