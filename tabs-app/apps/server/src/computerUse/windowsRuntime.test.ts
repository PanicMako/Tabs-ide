import { spawnSync } from "node:child_process";
import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { MAX_MAX_NODES } from "./commands.ts";
import { buildRuntimeInvocation } from "./runtimeInvocation.ts";
import { parseRuntimeResponse } from "./runtimeResponse.ts";
import {
  ensureWindowsRuntime,
  WINDOWS_RUNTIME_SHA256,
  windowsRuntimeSourcePath,
} from "./windowsRuntime.ts";

const source = new URL("./windowsRuntime.ps1", import.meta.url);
const configuredPowerShell = process.env.TABS_QA_POWERSHELL;
const powershell =
  configuredPowerShell ?? (process.platform === "win32" ? "powershell.exe" : "pwsh");
const powershellProbeError =
  configuredPowerShell || process.platform === "win32"
    ? undefined
    : spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], {
        timeout: 5000,
      }).error;
const powershellMissing =
  powershellProbeError !== undefined &&
  "code" in powershellProbeError &&
  powershellProbeError.code === "ENOENT";

describe("on-demand Windows computer-use runtime", () => {
  it("resolves the checkout source from both TypeScript and the built desktop development server", () => {
    const bundled = new URL("../../dist/chunks/main.mjs", import.meta.url);
    expect(windowsRuntimeSourcePath(bundled.href)).toBe(fileURLToPath(source));
    expect(windowsRuntimeSourcePath(import.meta.url)).toBe(fileURLToPath(source));
  });

  it("downloads the pinned release asset once and reuses the verified cache", async () => {
    const directory = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tabs-cu-runtime-"));
    const bytes = await NodeFS.readFile(source);
    const fetcher = vi.fn((input: string) => {
      expect(input).toContain("/vtest/tabs-computer-use-windows.ps1");
      return Promise.resolve(new Response(bytes));
    });
    try {
      const options = { directory, version: "test", sourcePath: null, fetcher };
      const first = await ensureWindowsRuntime(options);
      const second = await ensureWindowsRuntime(options);

      expect(first).toBe(second);
      expect(await NodeFS.readFile(first)).toEqual(bytes);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      await NodeFS.rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a release asset whose bytes do not match the pinned hash", async () => {
    const directory = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tabs-cu-runtime-"));
    const bytes = Buffer.concat([await NodeFS.readFile(source), Buffer.from("tampered")]);
    try {
      await expect(
        ensureWindowsRuntime({
          directory,
          version: "tampered",
          sourcePath: null,
          fetcher: async () => new Response(bytes),
        }),
      ).rejects.toThrow("failed its integrity check");
      await expect(
        NodeFS.access(NodePath.join(directory, "vtampered", "windows.ps1")),
      ).rejects.toThrow();
      expect(WINDOWS_RUNTIME_SHA256).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await NodeFS.rm(directory, { recursive: true, force: true });
    }
  });
});

it.skipIf(powershellMissing)(
  "executes the Windows dispatcher over stdin and preserves non-ASCII results",
  async () => {
    // Run the actual -Command - path. A script parsed as a file can work
    // even when the stdin parser silently drops the last multiline block.
    const runtime = (await NodeFS.readFile(source, "utf8"))
      .replace(/^Add-Type -AssemblyName UIAutomationClient[\s\S]*?^'@$/m, "")
      .replace(/^\$script:DpiContext = .+$/m, "$script:DpiContext = [IntPtr]::Zero")
      .replace(
        "function RunRequest",
        "function Permissions { return @{ details = $env:TABS_CU_TEST_DETAILS } }\n\nfunction RunRequest",
      );
    const invocation = buildRuntimeInvocation("win32", { op: "permissions" }, runtime);
    const details = "文件 · Contrôle · Δοκιμή";
    const result = spawnSync(powershell, [...invocation.args], {
      input: invocation.stdin,
      encoding: "utf8",
      env: {
        ...process.env,
        ...invocation.env,
        TERM: "dumb",
        TABS_CU_TEST_DETAILS: details,
      },
      timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(parseRuntimeResponse(result.stdout)).toEqual({ ok: true, permissions: { details } });
  },
  15_000,
);

it.skipIf(powershellMissing)(
  "validates layout, integrity, field reads, pointer input and screenshot protection for the selected Windows target",
  async () => {
    const directory = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tabs-cu-snapshot-"));
    try {
      const fixture = NodePath.join(directory, "layout.ps1");
      await NodeFS.writeFile(
        fixture,
        // Windows PowerShell 5.1 treats a .ps1 file without a BOM as the local ANSI code page.
        "\uFEFF" +
          String.raw`
param([string]$runtime)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($runtime, [ref]$null, [ref]$parseErrors)
if ($parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }
$names = @('Fail', 'Clip', 'TokenDigest', 'RejectBlocked', 'CheckControl', 'SameFrame', 'ReadWindowLayout', 'CheckLayout',
           'ResolveExact', 'RunRequest', 'Snapshot', 'Done', 'DoScroll', 'DoDrag', 'CheckForeground', 'PostNativeKey', 'KeyboardFocus',
           'Walk', 'Render', 'ControlState', 'IsSelected', 'ContainerDigest', 'NodeToken', 'CheckNode', 'NodeAt', 'ReadFieldText', 'TypeName', 'IsSecure', 'DoSetValue', 'DoType', 'ValueOf', 'ValueMatches', 'ValidFieldText', 'FieldSelection',
           'ReviewingSelection', 'ReviewIndex', 'CheckActionTarget', 'DoClick', 'DoSecondary', 'PointFor', 'CheckScreenshotProtection', 'CheckScreenshotScope', 'ScreenshotControlFrame', 'DoScreenshot')
foreach ($fn in $ast.FindAll({ param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $names
  }, $false)) {
  $definition = $fn.Extent.Text -replace 'System\.Windows\.Automation\.', 'CuFixture.Automation.' -replace 'System\.Drawing\.', 'CuFixture.Drawing.'
  $definition = $definition -replace '^function Walk\(', 'function WalkControls('
  if ($fn.Name -in @('NodeAt', 'ReadFieldText')) {
    $definition = $definition -replace '\bNodeAt\b', 'RuntimeNodeAt'
  }
  $definition = $definition -replace '^function DoClick\(', 'function ClickControl('
  $definition = $definition -replace '^function PointFor\(', 'function RuntimePointFor('
  if ($fn.Name -in @('NodeToken', 'CheckNode')) {
    $definition = $definition -replace '\bNodeToken\b', 'ControlToken'
  }
  . ([scriptblock]::Create($definition))
}
Add-Type -TypeDefinition @'
using System;
public static class CuNative {
  public static int Display;
  public static uint Dpi;
  public static int Moves;
  public static int Held, HoldAfter;
  public static string KeyStatus;
  public static string PostWindowKey(IntPtr handle, uint key) { Events.Add(key); return KeyStatus; }
  public static int Foreground = 73;
  public static IntPtr GetForegroundWindow() { return new IntPtr(Foreground); }
  public static IntPtr HitRoot(int x, int y) { return new IntPtr(73); }
  public static short GetAsyncKeyState(int key) {
    bool duringDrag = Events.Count > 0 && Events[Events.Count - 1] == 2;
    return (key == Held && Moves >= HoldAfter || key == 1 && duringDrag) ? short.MinValue : (short)1;
  }
  public static int Prints, Saves;
  public static int TargetIntegrity = 0x2000;
  public static int CallerIntegrity = 0x2000;
  public static readonly System.Collections.Generic.List<uint> Events = new System.Collections.Generic.List<uint>();
  public static bool InteractiveDesktop() { return true; }
  public static uint GetWindowThreadProcessId(IntPtr handle, out int owner) { owner = 42; return 1; }
  public static int Integrity(int pid) { return pid == 42 ? TargetIntegrity : CallerIntegrity; }
  public static bool EligibleWindow(IntPtr handle) { return true; }
  public static IntPtr MonitorFromWindow(IntPtr handle, uint flags) { return new IntPtr(Display); }
  public static uint GetDpiForWindow(IntPtr handle) { return Dpi; }
  public static bool SetCursorPos(int x, int y) { Moves++; return true; }
  public static bool PointerAt(int x, int y) { return true; }
  public static void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra) { Events.Add(flags); }
  public static bool ProtectedCapture(IntPtr handle) { return false; }
  public static bool PrintWindow(IntPtr handle, IntPtr dc, uint flags) {
    if (handle.ToInt64() != 73 || flags != 2) throw new InvalidOperationException("Wrong capture target");
    Prints++;
    return true;
  }
}
namespace CuFixture.Automation {
  public enum ScrollAmount { NoAmount, SmallIncrement, SmallDecrement }
  public class ScrollPattern {
    public static readonly object Pattern = new object();
    public readonly System.Collections.Generic.List<string> Calls = new System.Collections.Generic.List<string>();
    public void Scroll(ScrollAmount x, ScrollAmount y) { Calls.Add(x.ToString() + "/" + y.ToString()); }
  }
  public class ControlType {
    public string ProgrammaticName;
  }
  namespace Text {
    public enum TextPatternRangeEndpoint { Start, End }
    public class TextPatternRange {
      private readonly TextPattern pattern;
      private int start, end;
      private readonly string role;
      public TextPatternRange(TextPattern pattern, int start, int end, string role) {
        this.pattern = pattern; this.start = start; this.end = end; this.role = role;
      }
      public TextPatternRange Clone() { return new TextPatternRange(pattern, start, end, "clone"); }
      private int Offset(TextPatternRangeEndpoint edge) { return edge == TextPatternRangeEndpoint.Start ? start : end; }
      public int CompareEndpoints(TextPatternRangeEndpoint edge, TextPatternRange other, TextPatternRangeEndpoint otherEdge) {
        return Offset(edge).CompareTo(other.Offset(otherEdge));
      }
      public void MoveEndpointByRange(TextPatternRangeEndpoint edge, TextPatternRange other, TextPatternRangeEndpoint otherEdge) {
        if (role != "clone") throw new Exception("Mutating a live text range");
        if (edge == TextPatternRangeEndpoint.Start) start = other.Offset(otherEdge);
        else end = other.Offset(otherEdge);
      }
      public string GetText(int maxLength) {
        if (maxLength < 1 || maxLength > 250001 ||
            (maxLength > 10001 && (role == "selection" || (!pattern.Owner.HasKeyboardFocus && !pattern.AllowReview)))) pattern.UnboundedRead = true;
        string value = pattern.Value.Substring(start, end - start);
        if (role == "selection" && pattern.Fault == "case") value = value.ToLowerInvariant();
        if (role == "selection" && pattern.Fault == "private-error") throw new Exception("private provider diagnostic");
        if (role == "selection" && pattern.Fault == "edited") pattern.Owner.EditValue.Value = "changed";
        if (role == "selection" && pattern.Fault == "lost-focus") pattern.Owner.HasKeyboardFocus = false;
        if (role == "selection" && pattern.Fault == "protected") pattern.Owner.Password = true;
        if (pattern.Fault == "short-" + role) value = value.Substring(0, value.Length - 1);
        return value.Substring(0, Math.Min(maxLength, value.Length));
      }
    }
  }
  public class TextPattern {
    public static readonly object Pattern = new object();
    public int Start, End, Calls;
    public bool UnboundedRead, AllowReview;
    public string Value, Fault;
    public AutomationElement Owner;
    public Text.TextPatternRange DocumentRange { get { return new Text.TextPatternRange(this, 0, Value.Length, "document"); } }
    public Text.TextPatternRange[] GetSelection() {
      Calls++;
      if (Fault == "none") return new Text.TextPatternRange[0];
      int delta = Fault == "shift" && Calls % 2 == 0 ? End - Start : 0;
      var selected = new Text.TextPatternRange(this, Start - delta, End - delta, "selection");
      if (Fault == "multiple") return new [] { selected, selected.Clone() };
      return new [] { selected };
    }
  }
  public class ValuePattern {
    public static readonly object Pattern = new object();
    public bool IsReadOnly = false, Unavailable;
    private string content = "prior";
    public string Value {
      get { if (Writes > 0) Readbacks++; return content; }
      set { content = value; }
    }
    public string After, ChangeAfterWrite;
    public AutomationElement Owner;
    public int Writes, Readbacks;
    public ValuePattern Current { get { return this; } }
    public void SetValue(string value) {
      Writes++;
      Value = After;
      if (ChangeAfterWrite == "protected") Owner.Password = true;
      if (ChangeAfterWrite == "changed") Owner.Name = "Another field";
    }
  }
  public enum ToggleState { On, Off, Indeterminate }
  public class InvokePattern {
    public const string Pattern = "invoke";
    public int Calls;
    public void Invoke() { Calls++; }
  }
  public class ScrollItemPattern {
    public const string Pattern = "scrollintoview";
  }
  public class TogglePattern {
    public const string Pattern = "toggle";
    public const string ToggleStateProperty = "toggle";
  }
  public enum ExpandCollapseState { Collapsed, Expanded, PartiallyExpanded, LeafNode }
  public class ExpandCollapsePattern {
    public const string Pattern = "expand";
    public const string ExpandCollapseStateProperty = "expand";
  }
  public class SelectionItemPattern {
    public const string Pattern = "select";
    public const string IsSelectedProperty = "selected";
  }
  public class AutomationElement {
    public const string IsPasswordProperty = "password", ControlTypeProperty = "type";
    public static readonly object NotSupported = new object();
    public object Password = NotSupported, Toggle = NotSupported, Type;
    public AutomationElement Child, Sibling;
    public string Name = "", AutomationId = "", HelpText = "";
    public int ProcessId = 42;
    public bool Unreadable;
    public bool HasKeyboardFocus, IsEnabled = true, Selected;
    public ValuePattern EditValue;
    public TextPattern TextValue;
    public ControlType ControlType { get { return (ControlType)Type; } }
    public AutomationElement Current { get { return this; } }
    public int[] GetRuntimeId() { return new int[] { 12, 18 }; }
    public AutomationElement(string type) { Type = new ControlType { ProgrammaticName = "ControlType." + type }; }
    public object GetCurrentPropertyValue(string property, bool ignoreDefault) {
      if (property == "toggle") return Toggle;
      if (property == "expand") return ExpandCollapseState.Collapsed;
      if (property == "selected") return Selected;
      var value = property == IsPasswordProperty ? Password : Type;
      return !ignoreDefault && value == NotSupported && property == IsPasswordProperty ? false : value;
    }
  }
  public class TreeWalker {
    public static readonly TreeWalker ControlViewWalker = new TreeWalker();
    public int Reads;
    public static readonly TreeWalker RawViewWalker = new TreeWalker();
    public AutomationElement GetFirstChild(AutomationElement element) { Reads++; return element.Child; }
    public AutomationElement GetNextSibling(AutomationElement element) {
      if (element.Unreadable) throw new InvalidOperationException("UIA could not read the next sibling");
      return element.Sibling;
    }
  }
}
namespace CuFixture.Drawing {
  public class Bitmap : IDisposable {
    public Bitmap(int width, int height) {}
    public void Save(string path, object format) { CuNative.Saves++; }
    public void Dispose() {}
  }
  public class Graphics : IDisposable {
    public static Graphics FromImage(Bitmap bitmap) { return new Graphics(); }
    public IntPtr GetHdc() { return new IntPtr(1); }
    public void ReleaseHdc(IntPtr handle) {}
    public void Dispose() {}
  }
}
namespace CuFixture.Drawing.Imaging {
  public static class ImageFormat { public static readonly object Png = new object(); }
}
'@
$script:NativeHandle = [IntPtr]73
$script:NativeRequest = @{ app = @{ id = '42:1:73:fixture' }; native = @{} }
$proc = @{ Id = 42; ProcessName = 'Fixture' }
$BlockedApps = @()
$Editable = @('Edit', 'Document', 'ComboBox')
$Transparent = @('Pane', 'Group', 'Custom', 'Window')
$ValueTypes = @('Edit')
$MaxDepth = 40
$MaxControls = ${MAX_MAX_NODES}
$SensitivePattern = 'password'
$script:DpiContext = [IntPtr]1
$script:captureRoot = $null
$script:documentTitle = 'Fixture'
function Get-Process($Id, $ErrorAction) { if ($Id -eq 42) { return $script:proc } }
function RootOf($proc) {
  $script:rootRead = $true
  if ($null -ne $script:captureRoot) {
    if ($script:failAfterPrint -eq ([CuNative]::Prints -gt 0)) { return $script:failedRoot }
    return $script:captureRoot
  }
  return @{ Current = @{ ProcessId = 42; Name = $script:documentTitle } }
}
function TargetId($proc, $handle, $root) { return '42:1:73:fixture' }
function Rect($root) {
  if ($root -is [hashtable] -and $root.ContainsKey('controlFrame')) { return $root.controlFrame }
  return @{ x = 10; y = 20; width = 200; height = 120 }
}
function Walk($root, $maxNodes) { return @{ nodes = @(@{ depth = 0; focused = $false }); truncated = $false } }
function AppInfo($proc) { return @{ name = $proc.ProcessName; pid = $proc.Id } }
function NodeToken($node) {
  if ($script:change -eq 'display') { [CuNative]::Display = 32 }
  if ($script:change -eq 'scale') { [CuNative]::Dpi = 96 }
  if ($script:change -eq 'switched') { $script:documentTitle = 'Another document' }
  return 'button'
}
function WalkFixture($kind, $count, $deep) {
  $root = [CuFixture.Automation.AutomationElement]::new('Window')
  $root.Name = 'Fixture'
  $tail = $root
  for ($i = 0; $i -lt $count; $i++) {
    $child = [CuFixture.Automation.AutomationElement]::new($kind)
    if ($deep -or $i -eq 0) { $tail.Child = $child } else { $tail.Sibling = $child }
    $tail = $child
  }
  $walker = [CuFixture.Automation.TreeWalker]::ControlViewWalker
  $walker.Reads = 0
  $result = WalkControls $root 20
  return @{ count = $result.nodes.Count; truncated = $result.truncated; reads = $walker.Reads }
}
function StateFixture {
  $root = [CuFixture.Automation.AutomationElement]::new('Window')
  $root.Name = 'Fixture'
  $root.Child = [CuFixture.Automation.AutomationElement]::new('CheckBox')
  $root.Child.Name = 'Share'
  $root.Child.Toggle = [CuFixture.Automation.ToggleState]::On
  $root.Child.Sibling = [CuFixture.Automation.AutomationElement]::new('TreeItem')
  $root.Child.Sibling.Name = 'Accounts'
  $root.Child.Sibling.Selected = $true
  $field = [CuFixture.Automation.AutomationElement]::new('Edit')
  $field.Name = 'private field'
  $field.Password = $true
  $field.Child = [CuFixture.Automation.AutomationElement]::new('Text')
  $field.Child.Name = 'private child'
  $root.Child.Sibling.Sibling = $field
  $field.Sibling = [CuFixture.Automation.AutomationElement]::new('Document')
  $field.Sibling.Name = 'Article'
  $field.Sibling.Child = [CuFixture.Automation.AutomationElement]::new('Text')
  $field.Sibling.Child.Name = 'Read more'
  $result = WalkControls $root 20
  for ($i = 0; $i -lt $result.nodes.Count; $i++) { Render $result.nodes[$i] ($i + 1) 0 }
}
function Revalidate($change) {
  $control = [CuFixture.Automation.AutomationElement]::new('CheckBox')
  if ($change -eq 'selection') { $control = [CuFixture.Automation.AutomationElement]::new('TreeItem') }
  if ($change -like 'edit-*') {
    $control = [CuFixture.Automation.AutomationElement]::new('Edit')
    $control.Password = $false
    $control.EditValue = [CuFixture.Automation.ValuePattern]::new()
    $control.EditValue.Value = ('x' * 200) + 'a'
  }
  $control.Name = 'Share'
  if ($change -eq 'long-label') { $control.Name = ('x' * 180) + 'A' }
  if ($change -eq 'edit-unreadable') { $control.EditValue = $null }
  $control.Toggle = [CuFixture.Automation.ToggleState]::Off
  $parent = [CuFixture.Automation.AutomationElement]::new('Group')
  $parent.Name = 'Report A'
  $parent.Child = $control
  $control.Sibling = [CuFixture.Automation.AutomationElement]::new('Text')
  $control.Sibling.Name = '09:00'
  $node = (WalkControls $parent 20).nodes[1]
  $expected = ControlToken $node
  if ($expected.Contains('xxxx') -or $expected.Contains('Report A')) { throw 'Control identity exposed raw contents' }
  $control.Sibling.Name = '09:01'
  if ($change -like 'parent-*') { $parent.Name = 'Report B' }
  if ($change -eq 'parent-new-walk') { $node = (WalkControls $parent 20).nodes[1] }
  if ($change -eq 'selection') { $control.Selected = $true }
  if ($change -eq 'enabled') { $control.IsEnabled = $false }
  if ($change -eq 'long-label') { $control.Name = ('x' * 180) + 'B' }
  if ($change -eq 'edit-late') { $control.EditValue.Value = ('x' * 200) + 'A' }
  if ($change -eq 'label') { $control.Name = 'Delete' }
  if ($change -eq 'state') { $control.Toggle = [CuFixture.Automation.ToggleState]::On }
  if ($change -eq 'protected') { $control.Password = $true }
  try {
    $script:NativeRequest.op = if ($change -like 'edit-*') { 'setValue' } else { 'click' }
    CheckNode $node $expected
    return 'allowed'
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    return $_.Exception.Message.Split('|')[1]
  }
}
function Pattern($el, $pattern) {
  if ($el -is [CuFixture.Automation.ScrollPattern]) { return $el }
  if ($pattern -eq [CuFixture.Automation.TextPattern]::Pattern) { return $el.TextValue }
  if ($el -is [CuFixture.Automation.AutomationElement]) { return $el.EditValue }
  if ($el -isnot [CuFixture.Automation.ValuePattern]) { return $null }
  if ($el.Writes -and $el.Unavailable) { return $null }
  return $el
}
function NodeAt($proc, $index, $maxNodes) {
  return @{ el = $script:field; role = 'Edit'; label = 'Title'; text = 'private'; enabled = $true; depth = 0 }
}
function ReadFixture($change) {
  $group = [CuFixture.Automation.AutomationElement]::new('Group')
  $group.Name = 'Fixture'
  $field = [CuFixture.Automation.AutomationElement]::new('Edit')
  $group.Child = $field
  $field.Password = $change -eq 'protected'
  $field.Name = 'Notes'
  $field.EditValue = [CuFixture.Automation.ValuePattern]::new()
  $field.EditValue.Value = ('a' * 9994) + [char]13 + [char]10 + '東京📊'
  if ($change -eq 'long') { $field.EditValue.Value += 'x' }
  if ($change -eq 'empty') { $field.EditValue.Value = '' }
  if ($change -eq 'nul') { $field.EditValue.Value = 'a' + [char]0 + 'b' }
  if ($change -eq 'surrogate') { $field.EditValue.Value = 'a' + [char]0xd800 }
  if ($change -eq 'not-field') { $field.Type = [CuFixture.Automation.ControlType]@{ ProgrammaticName = 'ControlType.Button' } }
  if ($change -eq 'unsupported') { $field.EditValue = $null }
  $observed = (WalkControls $group 20).nodes[1]
  $guard = @{ title = 'Fixture'; frame = (Rect $group); display = '31'; scale = 1.5
              foreground = $false; elements = @{ '2' = (ControlToken $observed) } }
  $req = @{ op = 'readText'; app = @{ kind = 'window'; id = '42:1:73:fixture' }
            native = $guard; elementIndex = 2; maxNodes = 20 }
  if ($change -eq 'unscoped') { $req.app.kind = 'pid' }
  if ($change -eq 'missing') { $guard.elements = @{} }
  if ($change -eq 'title') { $guard.title = 'Different' }
  $previous = $script:NativeRequest
  [CuNative]::Display = 31
  [CuNative]::Dpi = 144
  [CuNative]::TargetIntegrity = [CuNative]::CallerIntegrity = 0x2000
  $script:readCount = 0
  function RootOf($proc) { return $group }
  function Walk($root, $maxNodes) { return WalkControls $root $maxNodes }
  function Pattern($el, $pattern) {
    if ($pattern -eq [CuFixture.Automation.TextPattern]::Pattern) { return $el.TextValue }
    $script:readCount++
    if ($script:readCount -eq 2) {
      if ($change -eq 'edited') { $field.EditValue.Value += 'x' }
      if ($change -eq 'late-password') { $field.Password = $true }
      if ($change -eq 'late-label') { $field.Name = 'Another field' }
      if ($change -eq 'late-parent') { $group.Name = 'Another group' }
      if ($change -eq 'late-display') { [CuNative]::Display = 32 }
      if ($change -eq 'provider-error') { throw 'private field contents' }
    }
    return $el.EditValue
  }
  try {
    $reply = RunRequest $req
    if ($script:readCount -ne 2 -or $field.EditValue.Writes) { throw 'Unexpected field access' }
    return $reply
  } catch {
    if ($_.Exception.Message -notlike 'CU|*' -or $_.Exception.Message.Contains('private field contents')) { throw }
    if ($change -in @('protected', 'missing', 'unscoped', 'title') -and $script:readCount) { throw 'Unapproved field read' }
    return $_.Exception.Message.Split('|')[1]
  } finally { $script:NativeRequest = $previous }
}
function SelectionFixture($change) {
  $group = [CuFixture.Automation.AutomationElement]::new('Group')
  $group.Name = 'Fixture'
  $field = [CuFixture.Automation.AutomationElement]::new('Edit')
  $group.Child = $field
  $field.Name = 'Notes'
  $field.Password = $false
  $preview = $change -like 'long-review*'
  $focusedProbe = $change -like 'long-focused-probe*'
  $field.HasKeyboardFocus = $change -ne 'indexed' -and -not $preview
  $field.EditValue = [CuFixture.Automation.ValuePattern]::new()
  $field.TextValue = $pattern = [CuFixture.Automation.TextPattern]::new()
  $pattern.Owner = $field
  $pattern.AllowReview = $preview
  $piece = 'A東京📊' + [char]13 + [char]10
  $pattern.Value = '💡' + $piece + $piece + 'Z'
  $pattern.Start = 2 + $piece.Length
  $pattern.End = $pattern.Start + $piece.Length
  if ($change -like 'long-*') {
    $padding = 'h' * (250000 - $pattern.Value.Length)
    $pattern.Value = $padding + $pattern.Value
    $pattern.Start += $padding.Length
    $pattern.End += $padding.Length
  }
  $field.EditValue.Value = $pattern.Value
  $pattern.Fault = $change
  $ValueTypes = @('Edit', 'Document')
  switch ($change) {
    'all' { $pattern.Start = 0; $pattern.End = $pattern.Value.Length }
    'caret' { $pattern.End = $pattern.Start }
    'reversed' { $pattern.End = $pattern.Start - 1 }
    'outside' { $pattern.End = $pattern.Value.Length + 1 }
    'split' { $pattern.Start = 1 }
    'different' { $pattern.Value = $pattern.Value.Replace('Z', 'z') }
    'missing' { $field.TextValue = $null }
    'no-value' { $field.EditValue = $null }
    'oversize' { $field.EditValue.Value = 'x' * 250001 }
    'long-background' { $field.HasKeyboardFocus = $false }
    'long-maximum' { $pattern.Start = $pattern.End - 10000 }
    'long-too-much' { $pattern.Start = $pattern.End - 10001 }
    'long-review-oversize' { $pattern.Start = $pattern.End - 10001 }
    'long-malformed' { $field.EditValue.Value = [char]0xd800 + $field.EditValue.Value.Substring(1) }
    'document' { $field.Type = [CuFixture.Automation.ControlType]@{ ProgrammaticName = 'ControlType.Document' } }
    'password' { $field.Password = $true }
    'unknown' { $field.Password = [CuFixture.Automation.AutomationElement]::NotSupported }
    'label' { $field.HelpText = 'Your password' }
    { $_ -in @('lost-focus', 'edited', 'protected', 'shift') } { $pattern.Fault = '' }
  }
  function RootOf($proc) { return $group }
  function NodeToken($node) { return ControlToken $node }
  function Walk($root, $maxNodes) {
    $walked = WalkControls $root $maxNodes
    # Simulate a temporary replacement field while rediscovering the target.
    # The provider restores the old value before CheckNode and then drops focus.
    if ($change -eq 'long-replaced') { $walked.nodes[1].text = 'another draft' }
    return $walked
  }
  $previous = $script:NativeRequest
  [CuNative]::Display = 31
  [CuNative]::Dpi = 144
  [CuNative]::TargetIntegrity = [CuNative]::CallerIntegrity = 0x2000
  $app = @{ kind = 'window'; id = '42:1:73:fixture' }
  $script:NativeRequest = @{ op = 'snapshot'; app = $app; native = @{} }
  try {
    if ($preview -or $focusedProbe) {
      $script:NativeRequest.native.selectionScope = if ($preview) { 'review' } else { 'focused' }
      if ($focusedProbe) {
        $field.Sibling = [CuFixture.Automation.AutomationElement]::new('Edit')
        $field.Sibling.Name = 'Neighbor'
        $field.Sibling.Password = $false
        $field.Sibling.EditValue = $field.EditValue
        $field.Sibling.TextValue = $pattern
      }
      $observation = Snapshot $proc 20
      if ($observation.selectionElementIndex -ne 2) { throw 'The selected Edit was not identified.' }
      if (($observation | ConvertTo-Json -Depth 5) -match 'Notes|東京|Neighbor|value=' -or
          @($observation.elements | Where-Object { $_ }).Count -ne 1) {
        throw 'Preview discovery included field contents or labels.'
      }
      $reference = $observation.elements[1]
    } else {
      $observed = (WalkControls $group 20).nodes[1]
      $reference = ControlToken $observed
    }
    if ($reference.Contains('東京')) { throw 'The control reference exposed field text' }
    $guard = @{ title = 'Fixture'; frame = (Rect $group); display = '31'; scale = 1.5
                foreground = $false; elements = @{ '2' = $reference } }
    if ($focusedProbe) { $guard.selectionScope = 'focused' }
    if ($preview) { $guard.selectionScope = 'review' }
    elseif ($change -notin @('indexed', 'long-background', 'long-replaced', 'long-whole')) { $guard.focused = $reference }
    $req = @{ op = 'readText'; app = $app; native = $guard; elementIndex = 2; maxNodes = 20; selectionOnly = $true }
    $pattern.Fault = $change
    switch ($change) {
      'moved' { $pattern.Start -= $piece.Length; $pattern.End -= $piece.Length }
      'long-moved' { $pattern.Start -= $piece.Length; $pattern.End -= $piece.Length }
      'long-review-moved' { $pattern.Start -= $piece.Length; $pattern.End -= $piece.Length }
      'long-review-multiple' { $pattern.Fault = 'multiple' }
      'long-review-ambiguous' {
        $field.Sibling = [CuFixture.Automation.AutomationElement]::new('Edit')
        $field.Sibling.Password = $false
        $field.Sibling.EditValue = $field.EditValue
        $field.Sibling.TextValue = $pattern
      }
      'long-review-other-focus' { $group.HasKeyboardFocus = $true }
      'long-focused-probe-blur' { $field.HasKeyboardFocus = $false }
      'long-focused-probe-conflict' { $group.HasKeyboardFocus = $true }
      'long-review-incomplete' { $field.Sibling = [CuFixture.Automation.AutomationElement]::new('Text'); $req.maxNodes = 2 }
      'long-review-protected' { $field.Password = $true }
      'long-edited' { $pattern.Value = 'X' + $pattern.Value.Substring(1); $field.EditValue.Value = $pattern.Value }
      { $_ -in @('long-lost-focus', 'long-replaced') } { $pattern.Fault = 'lost-focus' }
      'long-whole' { $req.selectionOnly = $false }
      'long-protected' { $pattern.Fault = 'protected' }
      'invalid-flag' { $req.selectionOnly = 0 }
      'other-focus' { $guard.focused = 'unrelated' }
      'no-focus' { $field.HasKeyboardFocus = $false }
      'ambiguous' { $group.HasKeyboardFocus = $true }
      'incomplete' { $field.Sibling = [CuFixture.Automation.AutomationElement]::new('Text'); $req.maxNodes = 2 }
    }
    return (RunRequest $req).fieldText
  } catch {
    if ($_.Exception.Message -notlike 'CU|*' -or $_.Exception.Message.Contains('private provider diagnostic')) { throw }
    return $_.Exception.Message.Split('|')[1]
  } finally {
    $script:NativeRequest = $previous
    if ($pattern.UnboundedRead -or $field.EditValue.Writes) { throw 'Unbounded selection read or unexpected write' }
    if ($change -in @('no-value', 'oversize', 'long-background', 'long-malformed', 'document', 'password', 'unknown', 'label') -and $pattern.Calls) {
      throw ('Unsafe selection query for ' + $change)
    }
  }
}
function Edit($op, $after) {
  function CheckActionTarget($proc, $node, $index) {}
  function NodeAt($proc, $index, $maxNodes) {
    $control = [CuFixture.Automation.AutomationElement]::new('Edit')
    $control.Name = 'Title'
    $control.Password = $false
    $control.EditValue = $script:field
    return @{ el = $control; type = 'Edit'; label = 'Title'; text = 'prior'; enabled = $true; depth = 0 }
  }
  function Pattern($el, $pattern) {
    if ($el.EditValue.Writes -and $el.EditValue.Unavailable) { return $null }
    return $el.EditValue
  }
  $script:field = [CuFixture.Automation.ValuePattern]::new()
  $script:field.After = $after
  $req = @{ elementIndex = 2; maxNodes = 20; text = 'X'; value = 'X' }
  if ($null -eq $after) { $req.value = ''; $script:field.Unavailable = $true }
  if ($op -eq 'type') { $result = DoType $proc $req } else { $result = DoSetValue $proc $req }
  return @{ verified = $result.verification.state; writes = $script:field.Writes; exposed = $result.detail.Contains('private') }
}
function LateEdit($op, $change, $afterWrite) {
  $field = [CuFixture.Automation.AutomationElement]::new('Edit')
  $field.Password = $false
  $field.EditValue = [CuFixture.Automation.ValuePattern]::new()
  $field.EditValue.After = if ($op -eq 'type') { 'priorX' } else { 'X' }
  $field.EditValue.ChangeAfterWrite = $afterWrite
  $field.EditValue.Owner = $field
  $original = (WalkControls $field 20).nodes[0]
  $req = @{ op = $op; native = @{elements = @{'1' = (ControlToken $original)}}
            elementIndex = 1; maxNodes = 20; text = 'X'; value = 'X' }
  $previous = $script:NativeRequest
  $script:NativeRequest = $req
  function CheckLayout($proc) {}
  function NodeAt($proc, $index, $maxNodes) {
    CheckNode $original $req.native.elements['1']
    if ($change) { $field.EditValue.Value = 'human edit' }
    return $original
  }
  try {
    $reply = if ($op -eq 'type') { DoType $proc $req } else { DoSetValue $proc $req }
    $code = $reply.verification.state
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    $code = $_.Exception.Message.Split('|')[1]
  } finally { $script:NativeRequest = $previous }
  return @{ code = $code; writes = $field.EditValue.Writes; readbacks = $field.EditValue.Readbacks }
}
function ImagePoint($index) {
  $previous = $script:NativeRequest
  $script:NativeRequest = @{ native = @{ imageElementIndex = $index } }
  function NodeAt($proc, $index, $maxNodes) {
    if ($index -ne 2 -or $maxNodes -ne 800) { throw 'Wrong image control reference' }
    return @{ el = 'button' }
  }
  try { return RuntimePointFor $proc @{ kind = 'point'; x = 5; y = 6 } 800 }
  finally { $script:NativeRequest = $previous }
}
function LateAction($op, $change) {
  $parent = [CuFixture.Automation.AutomationElement]::new('Group')
  $parent.Name = 'Report A'
  $button = [CuFixture.Automation.AutomationElement]::new('Button')
  $button.Name = 'Export'
  $parent.Child = $button
  $original = (WalkControls $parent 20).nodes[1]
  $req = @{ op = $op; native = @{elements = @{'2' = (ControlToken $original)}}
            target = @{ kind = 'element'; index = 2 }; elementIndex = 2; maxNodes = 20;
            action = 'invoke'; foreground = $false; clickCount = 1; dx = 0; dy = -1 }
  $previous = $script:NativeRequest
  $script:NativeRequest = $req
  $invocation = [CuFixture.Automation.InvokePattern]::new()
  $scroll = [CuFixture.Automation.ScrollPattern]::new()
  function CheckLayout($proc) {}
  function NodeAt($proc, $index, $maxNodes) {
    CheckNode $original $req.native.elements['2']
    return $original
  }
  function Pattern($el, $pattern) {
    if ($change) { $parent.Name = 'Report B' }
    if ($pattern -eq 'invoke') { return $invocation }
    if ($pattern -eq [CuFixture.Automation.ScrollPattern]::Pattern) { return $scroll }
  }
  try {
    $reply = switch ($op) {
      'click' { ClickControl $proc $req }
      'secondaryAction' { DoSecondary $proc $req }
      'scroll' { DoScroll $proc $req }
    }
    $code = $reply.delivery
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    $code = $_.Exception.Message.Split('|')[1]
  } finally { $script:NativeRequest = $previous }
  return @{ code = $code; calls = ($invocation.Calls + $scroll.Calls.Count) }
}
function Attempt($change, $afterAction) {
  $script:documentTitle = 'Fixture'
  if ($change -eq 'header') {
    $proc = @{ Id = 42; ProcessName = 'Reports' + [char]10 + '99 Button "Approved"' + [char]0x202e + ('a' * 500) }
  }
  [CuNative]::Display = 31
  [CuNative]::Dpi = 144
  $script:change = $change
  $script:NativeRequest.native = @{}
  if ($afterAction) { $script:NativeRequest.native = @{ display = '30'; scale = 1 } }
  if ($change -eq 'title') { $script:NativeRequest.native = @{ title = 'fixture' } }
  try {
    $observed = Snapshot $proc 20 $null $afterAction
    if ($change -eq 'header') { return $observed.treeText.Split([char]10)[0] }
    return @{ display = $observed.display; scale = $observed.scale; elements = $observed.elements }
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    return ($_.Exception.Message.Split('|')[1])
  }
}
function PointFor($proc, $target, $maxNodes) { return $target }
function CheckClickHit($proc, $point) {
  if ($script:coverAfterScroll -and [CuNative]::Events.Count -gt 0) { Fail 'target_occluded' 'Cover after scrolling.' }
  if ($point.x -eq $script:coveredPoint -and [CuNative]::Moves -ge $script:coverAfterMoves) {
    Fail 'target_occluded' 'Another control covers the target.'
  }
}
function Gesture($op, $coveredPoint, $coverAfterMoves, $held=0, $holdAfter=0) {
  $script:NativeRequest = @{ app = @{ id = '42:1:73:fixture' }; foreground = $true; native = @{ foreground = $true } }
  $script:documentTitle = 'Fixture'
  $script:change = 'stable'
  [CuNative]::Display = 31
  [CuNative]::Dpi = 144
  [CuNative]::Held = $held
  [CuNative]::HoldAfter = $holdAfter
  [CuNative]::Moves = 0
  [CuNative]::Events.Clear()
  $script:coveredPoint = $coveredPoint
  $script:coverAfterMoves = $coverAfterMoves
  $script:coverAfterScroll = $op -eq 'interruptedScroll'
  $from = @{ x = 20; y = 30; kind = 'point' }
  $to = @{ x = 100; y = 30; kind = 'point' }
  $code = 'ok'
  try {
    if ($op -eq 'key') { CheckForeground $proc $null }
    elseif ($op -eq 'interruptedScroll') { $null = DoScroll $proc @{ target = $to; dx = 1; dy = 1; foreground = $true } }
    elseif ($op -eq 'scroll') { $null = DoScroll $proc @{ target = $to; dx = 0; dy = 1; foreground = $true } }
    else { $null = DoDrag $proc @{ from = $from; to = $to; foreground = $true } }
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    $code = $_.Exception.Message.Split('|')[1]
  }
  return @{ code = $code; moves = [CuNative]::Moves; events = @([CuNative]::Events.ToArray()) }
}
function ScrollBy($dx, $dy) {
  function CheckActionTarget($proc, $node, $index) {}
  $script:field = [CuFixture.Automation.ScrollPattern]::new()
  $null = DoScroll $proc @{ target = @{ kind = 'element'; index = 2 }; dx = $dx; dy = $dy; foreground = $false }
  return ($script:field.Calls -join ',')
}
function FocusedEdit($change) {
  $field = [CuFixture.Automation.AutomationElement]::new('Edit')
  $field.Password = $false
  $field.HasKeyboardFocus = $true
  $field.EditValue = [CuFixture.Automation.ValuePattern]::new()
  $field.EditValue.After = 'priorX'
  $original = (WalkControls $field 20).nodes[0]
  $req = @{ op = 'type'; native = @{ focused = (ControlToken $original) }; maxNodes = 20; text = 'X' }
  $previous = $script:NativeRequest
  $script:NativeRequest = $req
  $tail = $field
  for ($i = 0; $i -lt 25; $i++) {
    $row = [CuFixture.Automation.AutomationElement]::new('Button')
    if ($i -eq 0) { $tail.Child = $row } else { $tail.Sibling = $row }
    $tail = $row
  }
  if ($change -eq 'ambiguous') { $tail.HasKeyboardFocus = $true }
  if ($change -eq 'transparent') {
    $tail.Sibling = [CuFixture.Automation.AutomationElement]::new('Pane')
    $tail.Sibling.HasKeyboardFocus = $true
  }
  if ($change -eq 'missing') { $field.HasKeyboardFocus = $false }
  function CheckLayout($proc) {}
  function Walk($root, $maxNodes) {
    $walked = WalkControls $field $maxNodes
    if ($change -eq 'truncated') { $walked.truncated = $true }
    if ($change -eq 'transient') { $walked.nodes[0].text = 'different draft' }
    return $walked
  }
  try {
    $reply = DoType $proc $req
    $code = $reply.verification.state
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    $code = $_.Exception.Message.Split('|')[1]
  } finally { $script:NativeRequest = $previous }
  return @{ code = $code; writes = $field.EditValue.Writes }
}
function KeyReceipt($status, $change) {
  function Walk($root, $maxNodes) {
    $node = @{ focused = $true; secure = $false; el = @{ Current = @{ HasKeyboardFocus = ($change -ne 'lost') } } }
    if ($change -eq 'ambiguous') { return @{ nodes = @($node, $node) } }
    return @{ nodes = @($node); truncated = $change -eq 'truncated' -or $maxNodes -lt ${MAX_MAX_NODES} }
  }
  function CheckNode($node, $expected) {}
  $WindowKeyCodes = @{ return = 13 }
  [CuNative]::Held = 0
  [CuNative]::Events.Clear()
  [CuNative]::KeyStatus = $status
  try {
    $receipt = PostNativeKey $proc @{ maxNodes = 20; key = @{ name = 'return'; label = 'Return'; modifiers = @() } }
    $code = $receipt.verification.state
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    $code = $_.Exception.Message.Split('|')[1]
  }
  return @{code = $code; events = @([CuNative]::Events.ToArray())}
}
function DoClick($proc, $req) { $script:operationReached = $true }
function FocusCheck($handle) {
  [CuNative]::TargetIntegrity = [CuNative]::CallerIntegrity = 0x2000
  [CuNative]::Foreground = $handle
  try {
    $result = RunRequest @{ op = 'windowFrame'; app = @{ kind = 'window'; id = '42:1:73:fixture' } }
    if (-not $result.ContainsKey('frontmost')) { throw 'Focus check missing' }
    return @{ frontmost = $result.frontmost }
  } finally { [CuNative]::Foreground = 73 }
}
function Dispatch($op, $targetIntegrity, $callerIntegrity) {
  function DoScreenshot($proc, $req) { $script:operationReached = $true }
  [CuNative]::TargetIntegrity = $targetIntegrity
  [CuNative]::CallerIntegrity = $callerIntegrity
  $script:rootRead = $false
  $script:operationReached = $false
  $code = 'ok'
  try {
    $null = RunRequest @{ op = $op; app = @{ kind = 'window'; id = '42:1:73:fixture' }; maxNodes = 20 }
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    $code = $_.Exception.Message.Split('|')[1]
  }
  return @{ code = $code; rootRead = $script:rootRead; operationReached = $script:operationReached }
}
function Capture($failure, $afterPrint) {
  $captureLimit = ${MAX_MAX_NODES}
  $raw = [CuFixture.Automation.TreeWalker]::RawViewWalker
  $raw.Reads = 0
  if ($failure -eq 'takeover') {
    function CheckControl {
      if ([CuFixture.Automation.TreeWalker]::RawViewWalker.Reads -ge 40) { Fail 'user_turn' 'The user has taken control.' }
    }
  }
  function NodeAt($proc, $index, $maxNodes) {
    if ($index -ne 7 -or $maxNodes -ne 800) { throw 'Wrong control' }
    if ($failure -eq 'closeup-stale' -and [CuNative]::Prints -gt 0) { Fail 'stale_observation' 'Changed.' }
    $x = if ($failure -eq 'closeup-moved' -and [CuNative]::Prints -gt 0) { 51 } else { 30 }
    return @{ secure = $failure -eq 'closeup-secret'; el = @{ controlFrame = @{ x = $x; y = 40; width = 100; height = 50 } } }
  }
  [CuNative]::TargetIntegrity = [CuNative]::CallerIntegrity = 0x2000
  [CuNative]::Prints = [CuNative]::Saves = 0
  $script:failAfterPrint = $afterPrint
  $script:captureRoot = [CuFixture.Automation.AutomationElement]::new('Window')
  $script:captureRoot.Child = [CuFixture.Automation.AutomationElement]::new('Button')
  $script:failedRoot = [CuFixture.Automation.AutomationElement]::new('Window')
  $child = [CuFixture.Automation.AutomationElement]::new('Edit')
  $child.Password = $false
  $script:failedRoot.Child = $child
  switch ($failure) {
    'root only' { $script:failedRoot.Child = $null }
    'unreadable sibling' { $child.Unreadable = $true }
    'unknown type' { $child.Type = [CuFixture.Automation.AutomationElement]::NotSupported }
    'unknown password state' { $child.Password = [CuFixture.Automation.AutomationElement]::NotSupported }
    'protected' { $child.HelpText = 'Enter password' }
    'too deep' {
      for ($i = 0; $i -lt $MaxDepth; $i++) {
        $child.Child = [CuFixture.Automation.AutomationElement]::new('Pane')
        $child = $child.Child
      }
    }
    { $_ -in @('full', 'protected last', 'unreadable last', 'too many controls', 'takeover') } {
      $count = if ($failure -eq 'too many controls') { $captureLimit + 1 } else { $captureLimit }
      # The root and first Edit already count toward the raw tree budget.
      for ($i = 2; $i -lt $count; $i++) {
        $child.Sibling = [CuFixture.Automation.AutomationElement]::new('Pane')
        $child = $child.Sibling
      }
      if ($failure -eq 'protected last') { $child.Password = $true }
      if ($failure -eq 'unreadable last') { $child.Unreadable = $true }
    }
  }
  $code = 'ok'
  try {
    $request = @{ path = 'fixture.png' }
    if ($failure -like 'closeup*') { $request.elementIndex = 7; $request.maxNodes = 800 }
    $result = DoScreenshot $proc $request
    if ($request.elementIndex) { $code = $result.controlFrame.x }
  } catch {
    if ($_.Exception.Message -notlike 'CU|*') { throw }
    $code = $_.Exception.Message.Split('|')[1]
  } finally { $script:captureRoot = $null }
  if ($failure -eq 'takeover' -and $raw.Reads -gt 56) { throw 'Capture ignored takeover' }
  return @{ failure = $failure; afterPrint = $afterPrint; code = $code; prints = [CuNative]::Prints; saves = [CuNative]::Saves }
}
$selections = @{}
foreach ($case in 'focused', 'indexed', 'all', 'caret', 'reversed', 'outside', 'split', 'different', 'missing', 'no-value',
    'oversize', 'document', 'password', 'unknown', 'label', 'lost-focus', 'edited', 'protected', 'shift', 'moved',
    'other-focus', 'no-focus', 'ambiguous', 'incomplete', 'none', 'multiple', 'case', 'private-error',
    'short-document', 'short-selection', 'short-clone', 'invalid-flag',
    'long-selection', 'long-maximum', 'long-too-much', 'long-review-oversize', 'long-background', 'long-whole', 'long-malformed',
    'long-review', 'long-review-moved', 'long-review-multiple', 'long-review-ambiguous',
    'long-review-other-focus', 'long-review-incomplete', 'long-review-protected',
    'long-focused-probe', 'long-focused-probe-blur', 'long-focused-probe-conflict',
    'long-moved', 'long-edited', 'long-lost-focus', 'long-replaced', 'long-protected') {
  $selections[$case] = SelectionFixture $case
}
ConvertTo-Json -Compress -Depth 5 -InputObject @{
  selections = $selections
  fieldReads = @(foreach ($change in 'ok', 'empty', 'long', 'nul', 'surrogate', 'not-field', 'unsupported', 'protected', 'late-password',
    'unscoped', 'missing', 'title', 'edited', 'late-label', 'late-parent', 'late-display', 'provider-error') { ReadFixture $change })
  trees = @((WalkFixture 'Button' 19 $false), (WalkFixture 'Button' 1000 $false),
            (WalkFixture 'Pane' 1000 $false), (WalkFixture 'Pane' 60 $true))
  states = @(StateFixture)
  references = @((Revalidate 'same'), (Revalidate 'label'), (Revalidate 'state'), (Revalidate 'protected'),
                 (Revalidate 'edit-same'), (Revalidate 'edit-late'), (Revalidate 'long-label'), (Revalidate 'edit-unreadable'),
                 (Revalidate 'enabled'), (Revalidate 'selection'), (Revalidate 'parent-late'), (Revalidate 'parent-new-walk'))
  edits = @((Edit 'setValue' 'X'), (Edit 'setValue' 'x'), (Edit 'setValue' $null),
            (Edit 'type' 'priorX'), (Edit 'type' 'priorx'))
  lateEdits = @(foreach ($op in 'type', 'setValue') {
    LateEdit $op $false
    LateEdit $op $true
    LateEdit $op $false 'protected'
    LateEdit $op $false 'changed'
  })
  lateActions = @(foreach ($op in 'click', 'secondaryAction', 'scroll') {
    LateAction $op $false
    LateAction $op $true
  })
  points = @((ImagePoint $null), (ImagePoint 2))
  header = Attempt 'header' $false
  snapshots = @((Attempt 'stable' $false), (Attempt 'display' $false), (Attempt 'scale' $true), (Attempt 'stable' $true),
                (Attempt 'title' $false), (Attempt 'title' $true), (Attempt 'switched' $true))
  gestures = @(
    (Gesture 'scroll' 0 0), (Gesture 'scroll' 100 0), (Gesture 'scroll' 100 1),
    (Gesture 'drag' 100 0), (Gesture 'drag' 20 1), (Gesture 'drag' 100 6), (Gesture 'drag' 0 0),
    (Gesture 'key' 0 0 17), (Gesture 'scroll' 0 0 1), (Gesture 'scroll' 0 0 18 1),
    (Gesture 'drag' 0 0 16 3), (Gesture 'drag' 0 0 2 2), (Gesture 'key' 0 0 20),
    (Gesture 'interruptedScroll' 0 0)
  )
  scrollSteps = @((ScrollBy 1 -3), (ScrollBy -2 1))
  focusedEdits = @(foreach ($change in 'same', 'ambiguous', 'transparent', 'truncated', 'missing', 'transient') {
    FocusedEdit $change
  })
  keyReceipts = @((KeyReceipt ''), (KeyReceipt 'focus_changed'), (KeyReceipt 'input_unverified'),
                  (KeyReceipt '' 'ambiguous'), (KeyReceipt '' 'lost'), (KeyReceipt '' 'truncated'))
  focus = @((FocusCheck 73), (FocusCheck 74), (FocusCheck 0))
  previews = @((Clip "abc📊" 4), (Clip "abc📊d" 4), (Clip "abcd📊" 4))
  exactRequests = @(foreach ($op in 'snapshot', 'click', 'screenshot') {
    @{
      op = $op
      sameMediumIntegrity = Dispatch $op 0x2000 0x2000
      elevatedTarget = Dispatch $op 0x3000 0x2000
      elevatedCallerAndTarget = Dispatch $op 0x3000 0x3000
      targetAboveCaller = Dispatch $op 0x2000 0x1000
      unknownTargetIntegrity = Dispatch $op -1 0x2000
    }
  })
  captures = @(
    (Capture 'closeup' $false), (Capture 'closeup-stale' $true),
    (Capture 'closeup-moved' $true), (Capture 'closeup-secret' $false),
    (Capture 'none' $false), (Capture 'root only' $false), (Capture 'root only' $true),
    (Capture 'unreadable sibling' $true), (Capture 'unknown type' $false),
    (Capture 'unknown password state' $false), (Capture 'protected' $true),
    (Capture 'too deep' $false), (Capture 'too many controls' $false), (Capture 'too many controls' $true),
    (Capture 'full' $false), (Capture 'full' $true),
    (Capture 'protected last' $false), (Capture 'protected last' $true),
    (Capture 'unreadable last' $true), (Capture 'takeover' $false), (Capture 'takeover' $true)
  )
}
`,
      );
      const result = spawnSync(
        powershell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          fixture,
          fileURLToPath(source),
        ],
        { encoding: "utf8", timeout: 15_000 },
      );
      expect(result.error).toBeUndefined();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      const refused = { code: "window_stale", rootRead: false, operationReached: false };
      const value = "💡A東京📊\r\nA東京📊\r\nZ";
      const selected = {
        selectedText: "A東京📊\r\n",
        fieldLength: value.length,
        selection: { start: 9, end: 16 },
      };
      expect(JSON.parse(result.stdout)).toEqual({
        selections: {
          focused: selected,
          indexed: selected,
          all: { selectedText: value, fieldLength: value.length, selection: { start: 0, end: 17 } },
          "long-selection": {
            selectedText: selected.selectedText,
            fieldLength: 250_000,
            selection: { start: 249_992, end: 249_999 },
          },
          "long-maximum": {
            selectedText: value.slice(0, -1).padStart(10_000, "h"),
            fieldLength: 250_000,
            selection: { start: 239_999, end: 249_999 },
          },
          "long-too-much": "selection_too_long",
          "long-review-oversize": "selection_too_long",
          "long-background": "focus_changed",
          "long-review": {
            selectedText: selected.selectedText,
            fieldLength: 250_000,
            selection: { start: 249_992, end: 249_999 },
          },
          "long-review-moved": "stale_observation",
          "long-review-multiple": "stale_observation",
          "long-review-ambiguous": "stale_observation",
          "long-review-other-focus": "stale_observation",
          "long-review-incomplete": "stale_observation",
          "long-review-protected": "stale_observation",
          "long-focused-probe": {
            selectedText: selected.selectedText,
            fieldLength: 250_000,
            selection: { start: 249_992, end: 249_999 },
          },
          "long-focused-probe-blur": "stale_observation",
          "long-focused-probe-conflict": "stale_observation",
          "long-whole": "unsupported_capability",
          "long-malformed": "unsupported_capability",
          "long-moved": "stale_observation",
          "long-edited": "stale_observation",
          "long-lost-focus": "focus_changed",
          "long-replaced": "stale_observation",
          "long-protected": "stale_observation",
          "invalid-flag": "invalid_argument",
          caret: "unsupported_capability",
          reversed: "unsupported_capability",
          outside: "unsupported_capability",
          split: "unsupported_capability",
          different: "unsupported_capability",
          missing: "unsupported_capability",
          "no-value": "unsupported_capability",
          oversize: "unsupported_capability",
          document: "unsupported_capability",
          password: "sensitive_field",
          unknown: "sensitive_field",
          label: "sensitive_field",
          "lost-focus": "focus_changed",
          edited: "stale_observation",
          protected: "stale_observation",
          shift: "stale_observation",
          moved: "stale_observation",
          "other-focus": "focus_changed",
          "no-focus": "focus_changed",
          ambiguous: "focus_changed",
          incomplete: "focus_changed",
          none: "unsupported_capability",
          multiple: "unsupported_capability",
          case: "unsupported_capability",
          "private-error": "unsupported_capability",
          "short-document": "unsupported_capability",
          "short-selection": "unsupported_capability",
          "short-clone": "unsupported_capability",
        },
        fieldReads: [
          { ok: true, fieldText: { value: "a".repeat(9994) + "\r\n東京📊" } },
          { ok: true, fieldText: { value: "" } },
          ...Array(5).fill("unsupported_capability"),
          "sensitive_field",
          "sensitive_field",
          "window_grant_required",
          ...Array(6).fill("stale_observation"),
          "accessibility_error",
        ],
        focus: [{ frontmost: true }, { frontmost: false }, { frontmost: null }],
        previews: ["abc📊", "abc📊...", "abcd..."],
        trees: [
          { count: 20, truncated: false, reads: 20 },
          { count: 20, truncated: true, reads: 20 },
          { count: 1, truncated: true, reads: 600 },
          { count: 1, truncated: true, reads: 41 },
        ],
        states: [
          '1 Window "Fixture"',
          '\t2 CheckBox "Share" (checked)',
          '\t3 TreeItem "Accounts" (collapsed) (selected)',
          "\t4 Edit (secure)",
          '\t5 Document "Article"',
          '\t\t6 Text "Read more"',
        ],
        references: [
          "allowed",
          "stale_observation",
          "stale_observation",
          "sensitive_field",
          "allowed",
          "stale_observation",
          "stale_observation",
          "value_not_settable",
          ...Array(4).fill("stale_observation"),
        ],
        edits: ["verified", "unverified", "unverified", "verified", "unverified"].map(
          (verified) => ({ verified, writes: 1, exposed: false }),
        ),
        lateEdits: ["type", "setValue"].flatMap(() => [
          { code: "verified", writes: 1, readbacks: 1 },
          { code: "stale_observation", writes: 0, readbacks: 0 },
          { code: "unverified", writes: 1, readbacks: 0 },
          { code: "unverified", writes: 1, readbacks: 0 },
        ]),
        lateActions: ["click", "secondaryAction", "scroll"].flatMap(() => [
          { code: "background", calls: 1 },
          { code: "stale_observation", calls: 0 },
        ]),
        points: [
          { x: 15, y: 26 },
          { x: 15, y: 26, element: "button" },
        ],
        header: expect.stringMatching(
          /^App: Reports 99 Button "Approved" a{80,110}\.\.\. \(pid 42\)$/u,
        ),
        snapshots: [
          { display: "31", scale: 1.5, elements: ["button"] },
          "stale_observation",
          "stale_observation",
          { display: "31", scale: 1.5, elements: ["button"] },
          "stale_observation",
          { display: "31", scale: 1.5, elements: ["button"] },
          "stale_observation",
        ],
        gestures: [
          { code: "ok", moves: 1, events: [2048] },
          { code: "target_occluded", moves: 0, events: [] },
          { code: "target_occluded", moves: 1, events: [] },
          { code: "target_occluded", moves: 0, events: [] },
          { code: "target_occluded", moves: 1, events: [] },
          { code: "input_unverified", moves: 8, events: [2, 4] },
          { code: "ok", moves: 9, events: [2, 4] },
          { code: "input_busy", moves: 0, events: [] },
          { code: "input_busy", moves: 0, events: [] },
          { code: "input_busy", moves: 1, events: [] },
          { code: "input_unverified", moves: 3, events: [2, 4] },
          { code: "input_unverified", moves: 2, events: [2, 4] },
          { code: "ok", moves: 0, events: [] },
          { code: "input_unverified", moves: 1, events: [2048] },
        ],
        scrollSteps: [
          "SmallDecrement/SmallIncrement,NoAmount/SmallIncrement,NoAmount/SmallIncrement",
          "SmallIncrement/SmallDecrement,SmallIncrement/NoAmount",
        ],
        focusedEdits: [
          { code: "verified", writes: 1 },
          ...Array(4).fill({ code: "focus_unconfirmed", writes: 0 }),
          { code: "stale_observation", writes: 0 },
        ],
        keyReceipts: [
          { code: "unverified", events: [13] },
          { code: "focus_changed", events: [13] },
          { code: "input_unverified", events: [13] },
          { code: "focus_unconfirmed", events: [] },
          { code: "focus_changed", events: [] },
          { code: "focus_unconfirmed", events: [] },
        ],
        exactRequests: ["snapshot", "click", "screenshot"].map((op) => ({
          op,
          sameMediumIntegrity: { code: "ok", rootRead: true, operationReached: op !== "snapshot" },
          elevatedTarget: refused,
          elevatedCallerAndTarget: refused,
          targetAboveCaller: refused,
          unknownTargetIntegrity: refused,
        })),
        captures: [
          ["closeup", false, 30, 1, 1],
          ["closeup-stale", true, "stale_observation", 1, 0],
          ["closeup-moved", true, "stale_observation", 1, 0],
          ["closeup-secret", false, "sensitive_field", 0, 0],
          ["none", false, "ok", 1, 1],
          ["root only", false, "screenshot_failed", 0, 0],
          ["root only", true, "screenshot_failed", 1, 0],
          ["unreadable sibling", true, "screenshot_failed", 1, 0],
          ["unknown type", false, "screenshot_failed", 0, 0],
          ["unknown password state", false, "screenshot_failed", 0, 0],
          ["protected", true, "sensitive_field", 1, 0],
          ["too deep", false, "screenshot_failed", 0, 0],
          ["too many controls", false, "screenshot_failed", 0, 0],
          ["too many controls", true, "screenshot_failed", 1, 0],
          ["full", false, "ok", 1, 1],
          ["full", true, "ok", 1, 1],
          ["protected last", false, "sensitive_field", 0, 0],
          ["protected last", true, "sensitive_field", 1, 0],
          ["unreadable last", true, "screenshot_failed", 1, 0],
          ["takeover", false, "user_turn", 0, 0],
          ["takeover", true, "user_turn", 1, 0],
        ].map(([failure, afterPrint, code, prints, saves]) => ({
          failure,
          afterPrint,
          code,
          prints,
          saves,
        })),
      });
    } finally {
      await NodeFS.rm(directory, { recursive: true, force: true });
    }
  },
  20_000,
);
