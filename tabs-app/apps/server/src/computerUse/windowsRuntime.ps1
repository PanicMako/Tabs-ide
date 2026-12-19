
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
public static class CuNative {
  [StructLayout(LayoutKind.Sequential)] private struct GUITHREADINFO {
    public int size, flags;
    public IntPtr active, focus, capture, menuOwner, moveSize, caret;
    public int left, top, right, bottom;
  }
  [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint code, uint mode);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
  [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern bool GetUserObjectInformation(IntPtr desktop, int index, StringBuilder data, uint size, out uint needed);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
  [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll")] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] private static extern bool GetTokenInformation(IntPtr token, int info, IntPtr buffer, int size, out int needed);
  [DllImport("advapi32.dll")] private static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32.dll")] private static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
  private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr param);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc visit, IntPtr param);

  public static bool EligibleWindow(IntPtr hwnd) {
    int cloaked;
    return IsWindowVisible(hwnd) && !IsIconic(hwnd) &&
      DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked == 0;
  }
  public static IntPtr[] VisibleWindows() {
    var found = new List<IntPtr>();
    EnumWindows((hwnd, param) => {
      if (EligibleWindow(hwnd)) found.Add(hwnd);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  public static bool PointerAt(int x, int y) {
    POINT point;
    return GetCursorPos(out point) && point.X == x && point.Y == y;
  }
  public static string PostWindowKey(IntPtr window, uint key) {
    int pid;
    var thread = GetWindowThreadProcessId(window, out pid);
    var info = new GUITHREADINFO { size = Marshal.SizeOf(typeof(GUITHREADINFO)) };
    if (thread == 0 || !GetGUIThreadInfo(thread, ref info) || info.focus == IntPtr.Zero ||
        GetAncestor(info.focus, 2) != window || GetForegroundWindow() != window)
      return "focus_changed";
    // Enqueue to the actual focused HWND. A subsequent focus change cannot redirect it.
    uint scan = MapVirtualKey(key, 4);
    int flags = 1 | (int)((scan & 0xff) << 16);
    if ((scan & 0xff00) != 0) flags |= 1 << 24;
    var wParam = new IntPtr(key);
    if (!PostMessage(info.focus, 0x100, wParam, new IntPtr(flags))) return "focus_changed";
    return PostMessage(info.focus, 0x101, wParam, new IntPtr(unchecked(flags | (int)0xc0000000)))
      ? "" : "input_unverified";
  }
  public static bool ProtectedCapture(IntPtr hwnd) {
    uint affinity;
    return GetWindowDisplayAffinity(hwnd, out affinity) && affinity != 0;
  }
  public static IntPtr HitRoot(int x, int y) {
    return GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2);
  }
  public static bool InteractiveDesktop() {
    var desktop = OpenInputDesktop(0, false, 1);
    if (desktop == IntPtr.Zero) return false;
    try {
      uint length;
      var name = new StringBuilder(256);
      return GetUserObjectInformation(desktop, 2, name, 512, out length) &&
        String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
    } finally { CloseDesktop(desktop); }
  }
  public static int Integrity(int pid) {
    var process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return -1;
    IntPtr token = IntPtr.Zero;
    IntPtr buffer = IntPtr.Zero;
    try {
      if (!OpenProcessToken(process, 8, out token)) return -1;
      int size;
      GetTokenInformation(token, 25, IntPtr.Zero, 0, out size);
      if (size <= 0) return -1;
      buffer = Marshal.AllocHGlobal(size);
      if (!GetTokenInformation(token, 25, buffer, size, out size)) return -1;
      var sid = Marshal.ReadIntPtr(buffer);
      var count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
      return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
    } finally {
      if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
      if (token != IntPtr.Zero) CloseHandle(token);
      CloseHandle(process);
    }
  }

}
'@

$SensitivePattern = $env:TABS_COMPUTER_USE_SENSITIVE_PATTERN
$BlockedApps = @($env:TABS_COMPUTER_USE_BLOCKED_APPS | ConvertFrom-Json)
$Editable = @('Edit', 'Document', 'ComboBox')
$Transparent = @('Pane', 'Group', 'Custom', 'Window')
$ValueTypes = @('Edit', 'Document', 'ComboBox', 'CheckBox', 'RadioButton', 'Slider', 'Spinner', 'ProgressBar')
$MaxDepth = 40
$MaxControls = 1500

function Fail($code, $message) {
  throw ('CU|' + $code + '|' + $message)
}
function Clip($text, $limit) {
  $flat = [regex]::Replace([string]$text, '[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+', ' ')
  if ($flat.Length -gt $limit -and [char]::IsSurrogatePair($flat, $limit - 1)) { $limit++ }
  if ($flat.Length -gt $limit) { return $flat.Substring(0, $limit) + '...' }
  return $flat
}
function TypeName($el) {
  return $el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
}
function Pattern($el, $pattern) {
  $out = $null
  if ($el.TryGetCurrentPattern($pattern, [ref]$out)) { return $out }
  return $null
}
function ValueOf($el) {
  $vp = Pattern $el ([System.Windows.Automation.ValuePattern]::Pattern)
  if ($vp -ne $null) { return $vp.Current.Value }
  return $null
}
function ValidFieldText($value, $limit = 10000) {
  return ($value -is [string] -and $value.Length -le $limit -and
          -not [regex]::IsMatch($value, '\x00|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]'))
}
function ReviewingSelection {
  $req = $script:NativeRequest
  return ($req.native.selectionScope -is [string] -and $req.native.selectionScope -cin @('review', 'focused') -and
          ($req.op -eq 'snapshot' -or ($req.op -eq 'readText' -and $req.selectionOnly -is [bool] -and $req.selectionOnly)))
}
function ReviewIndex($nodes) {
  # After switching to Tabs, UIA may retain a range but clear keyboard focus.
  # Check endpoints before asking a single Edit for the complete value.
  $selected = $null
  $focus = $null
  for ($i = 0; $i -lt $nodes.Count; $i++) {
    $node = $nodes[$i]
    if ($node.focused) {
      if ($null -ne $focus) { return $null }
      $focus = $i
    }
    if ($script:NativeRequest.native.selectionScope -ceq 'focused' -and -not $node.focused) { continue }
    if ($node.type -ne 'Edit' -or $node.secure) { continue }
    CheckControl
    if (IsSecure $node.el $true) { return $null }
    $pattern = Pattern $node.el ([System.Windows.Automation.TextPattern]::Pattern)
    if ($null -eq $pattern) { continue }
    $ranges = $pattern.GetSelection()
    if ($null -eq $ranges -or $ranges.Length -gt 1) { return $null }
    if ($ranges.Length -eq 0) { continue }
    $range = $ranges[0]
    $distance = $range.CompareEndpoints([System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start,
                                        $range, [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End)
    if ($distance -eq 0) { continue }
    if ($distance -gt 0 -or $null -ne $selected) { return $null }
    $selected = $i
  }
  if ($null -eq $selected -or ($null -ne $focus -and $focus -ne $selected)) { return $null }
  $field = $nodes[$selected]
  if (IsSecure $field.el $true) { return $null }
  if ($script:NativeRequest.native.selectionScope -ceq 'focused' -and -not $field.el.Current.HasKeyboardFocus) { return $null }
  $field.text = ValueOf $field.el
  return $selected + 1
}
function FieldSelection($node) {
  # Only a single Edit with a complete ValuePattern value is eligible. Never
  # query a document's TextPattern to discover what might be editable inside it.
  if ($script:NativeRequest.app.kind -ne 'window' -or $node.type -ne 'Edit' -or
      $node.secure -or -not $node.text) { return $null }
  CheckControl
  try {
    $el = $node.el
    # Only local review can use the unique selected Edit without focus.
    if (($node.text.Length -gt 10000 -and -not $el.Current.HasKeyboardFocus -and
         -not ((ReviewingSelection) -and $script:NativeRequest.native.selectionScope -ceq 'review')) -or
        -not (ValidFieldText $node.text 250000)) { return $null }
    $pattern = Pattern $el ([System.Windows.Automation.TextPattern]::Pattern)
    if ($null -eq $pattern -or (IsSecure $el $true)) { return $null }
    $ranges = $pattern.GetSelection()
    if ($ranges.Length -ne 1) { return $null }
    $range = $ranges[0]
    $start = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start
    $end = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End
    if ($range.CompareEndpoints($start, $range, $end) -ge 0) { return $null }

    # Measuring both sides of the live range gives UTF-16 offsets even when
    # the selected text occurs more than once or contains surrogate pairs.
    $doc = $pattern.DocumentRange
    $limit = $node.text.Length + 1
    if ($doc.CompareEndpoints($start, $range, $start) -gt 0 -or
        $doc.CompareEndpoints($end, $range, $end) -lt 0 -or
        -not [string]::Equals($doc.GetText($limit), $node.text, [StringComparison]::Ordinal)) { return $null }
    $before = $doc.Clone()
    $after = $doc.Clone()
    $before.MoveEndpointByRange($end, $range, $start)
    $after.MoveEndpointByRange($start, $range, $end)
    $prefix = $before.GetText($limit)
    $suffix = $after.GetText($limit)
    $selected = $range.GetText([Math]::Min($limit, 10001))
    if ($selected.Length -gt 10000) {
      $node.selectionTooLong = $true
      return $null
    }
    if ($null -eq $prefix -or $null -eq $suffix -or -not $selected -or -not (ValidFieldText $selected) -or
        -not [string]::Equals(($prefix + $selected + $suffix), $node.text, [StringComparison]::Ordinal)) { return $null }

    # Recheck the provider's actual endpoints after the potentially blocking
    # text reads. Moving to an identical substring is still a different range.
    if ($script:NativeRequest.selectionOnly -and ((IsSecure $el $true) -or
        -not [string]::Equals((ValueOf $el), $node.text, [StringComparison]::Ordinal))) { return $null }
    $live = $pattern.GetSelection()
    if ($live.Length -ne 1 -or $range.CompareEndpoints($start, $live[0], $start) -ne 0 -or
        $range.CompareEndpoints($end, $live[0], $end) -ne 0 -or
        $before.CompareEndpoints($end, $live[0], $start) -ne 0 -or
        $after.CompareEndpoints($start, $live[0], $end) -ne 0) { return $null }
    return @{ start = $prefix.Length; end = $prefix.Length + $selected.Length }
  } catch {
    # Incomplete or unavailable TextPattern support must not break ordinary
    # ValuePattern fields. A selection-only request fails closed below.
    return $null
  }
}
function ValueMatches($node, $expected) {
  # An inaccessible field is not an empty value. PowerShell's default string
  # comparison also treats two differently cased strings as equal.
  try {
    $el = $node.el
    if ($null -ne $script:NativeRequest) {
      CheckControl
      # The app can reuse a field for a different or protected step as
      # soon as the write completes. Check again before reading its value.
      if ((IsSecure $el) -or (TypeName $el) -cne $node.type -or
          -not [string]::Equals([string]$el.Current.Name, $node.label, [StringComparison]::Ordinal)) {
        return $false
      }
    }
    $actual = ValueOf $el
    return $null -ne $actual -and [string]::Equals($actual, $expected, [StringComparison]::Ordinal)
  } catch {
    # The application can destroy the field after accepting the write.
    return $false
  }
}
function IsSecure($el, $requireEdit = $false) {
  $password = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty, $true)
  if ($password -is [bool] -and $password) { return $true }
  $type = TypeName $el
  if ($requireEdit -and ($type -ne 'Edit' -or $password -isnot [bool])) { return $true }
  if ($Editable -contains $type) {
    # Browser document containers can omit IsPassword. Keep traversing their
    # controls, but never assume an editable value is safe without this flag.
    if ($password -isnot [bool] -and ($type -ne 'Document' -or
        $null -ne (Pattern $el ([System.Windows.Automation.ValuePattern]::Pattern)))) { return $true }
    $label = $el.Current.Name + ' ' + $el.Current.AutomationId + ' ' + $el.Current.HelpText
    return [regex]::IsMatch($label, $SensitivePattern, 'IgnoreCase')
  }
  return $false
}
function ControlState($el, $type) {
  if ($type -in @('CheckBox', 'RadioButton', 'MenuItem', 'Button')) {
    $state = $el.GetCurrentPropertyValue([System.Windows.Automation.TogglePattern]::ToggleStateProperty, $true)
    if ($state -is [System.Windows.Automation.ToggleState]) {
      switch ([string]$state) {
        'On' { return 'checked' }
        'Off' { return 'unchecked' }
        'Indeterminate' { return 'mixed' }
      }
    }
  }
  if ($type -in @('ComboBox', 'TreeItem', 'MenuItem')) {
    $state = $el.GetCurrentPropertyValue([System.Windows.Automation.ExpandCollapsePattern]::ExpandCollapseStateProperty, $true)
    if ($state -is [System.Windows.Automation.ExpandCollapseState]) {
      switch ([string]$state) {
        'Expanded' { return 'expanded' }
        'Collapsed' { return 'collapsed' }
        'PartiallyExpanded' { return 'partially expanded' }
      }
    }
  }
  return $null
}
function IsSelected($el, $type) {
  # A tree item can be both selected and collapsed.
  if ($type -in @('RadioButton', 'ListItem', 'TabItem', 'TreeItem', 'DataItem')) {
    $selected = $el.GetCurrentPropertyValue([System.Windows.Automation.SelectionItemPattern]::IsSelectedProperty, $true)
    return ($selected -is [bool] -and $selected)
  }
  return $false
}
function Rect($el) {
  $r = $el.Current.BoundingRectangle
  if ([double]::IsInfinity($r.X) -or $r.Width -le 0) { return $null }
  return @{ x = [int]$r.X; y = [int]$r.Y; width = [int]$r.Width; height = [int]$r.Height }
}
function AppInfo($proc) {
  return @{ name = $proc.ProcessName; bundleId = $null; pid = $proc.Id }
}
function ListProcs() {
  return @(Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
}
function ResolveApp($sel) {
  $procs = ListProcs
  if ($sel.kind -eq 'pid') {
    $hit = @($procs | Where-Object { $_.Id -eq $sel.pid })
    if ($hit.Count -ge 1) { return $hit[0] }
    Fail 'app_not_found' ('No running app has pid ' + $sel.pid + '. Call computer_list_apps.')
  }
  $q = $sel.query.ToLower()
  $exact = @($procs | Where-Object { $_.ProcessName.ToLower() -eq $q })
  if ($exact.Count -eq 0) { $exact = @($procs | Where-Object { $_.ProcessName.ToLower().Contains($q) -or $_.MainWindowTitle.ToLower().Contains($q) }) }
  if ($exact.Count -eq 1) { return $exact[0] }
  if ($exact.Count -gt 1) { Fail 'app_not_found' ('App "' + $sel.query + '" is ambiguous: ' + (($exact | Select-Object -First 6 | ForEach-Object { $_.ProcessName + ' (pid ' + $_.Id + ')' }) -join ', ') + '. Use pid:N.') }
  Fail 'app_not_found' ('No running app matches "' + $sel.query + '". Call computer_list_apps.')
}
function RejectBlocked($proc) {
  $hay = ($proc.ProcessName + ' ' + $proc.MainWindowTitle).ToLower()
  foreach ($b in $BlockedApps) { if ($hay.Contains($b)) { Fail 'app_blocked' ($proc.ProcessName + ' is a password manager and is off limits to computer use.') } }
}

$script:NativeRequest = $null
$script:NativeHandle = [IntPtr]::Zero
$script:DpiContext = [CuNative]::SetThreadDpiAwarenessContext([IntPtr](-4))

function TargetId($proc, [IntPtr]$handle, $el) {
  return ([string]$proc.Id + ':' + $proc.StartTime.ToUniversalTime().Ticks + ':' + $handle.ToInt64() + ':' + ($el.GetRuntimeId() -join '.'))
}
function AccessibleWindows {
  if (-not [CuNative]::InteractiveDesktop()) { return }
  foreach ($handle in [CuNative]::VisibleWindows()) {
    try {
      $owner = 0
      [void][CuNative]::GetWindowThreadProcessId($handle, [ref]$owner)
      $p = Get-Process -Id $owner
      RejectBlocked $p
      if ($p.ProcessName -match "^Tabs( IDE)?$") { continue }
      $el = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
      if ($null -eq $el -or $el.Current.ProcessId -ne $owner) { continue }
      $title = [string]$el.Current.Name
      $frame = Rect $el
      $integrity = [CuNative]::Integrity($owner)
      if (-not $title -or -not $frame -or $integrity -lt 0 -or $integrity -ge 0x3000 -or $integrity -gt [CuNative]::Integrity($PID)) { continue }
      @{ id = (TargetId $p $handle $el); app = $p.ProcessName; title = $title; pid = $owner; frame = $frame }
    } catch {
      # A window can close during enumeration or be protected from this process.
      continue
    }
  }
}
function CheckControl {
  if ($null -ne $script:NativeRequest -and $script:NativeRequest.controlFile -and
      -not [System.IO.File]::Exists($script:NativeRequest.controlFile)) { Fail 'user_turn' 'The user has taken control.' }
}
function SameFrame($first, $second) {
  return ($first.x -eq $second.x -and $first.y -eq $second.y -and $first.width -eq $second.width -and $first.height -eq $second.height)
}
function ReadWindowLayout($proc, $reobserve) {
  CheckControl
  if (-not [CuNative]::InteractiveDesktop()) { Fail 'permission_denied' 'The Windows input desktop is inaccessible.' }
  $h = $script:NativeHandle
  $owner = 0
  [void][CuNative]::GetWindowThreadProcessId($h, [ref]$owner)
  $integrity = [CuNative]::Integrity($owner)
  if ($owner -ne $proc.Id -or $integrity -lt 0 -or $integrity -ge 0x3000 -or $integrity -gt [CuNative]::Integrity($PID) -or
      -not [CuNative]::EligibleWindow($h)) { Fail 'window_stale' 'The selected window closed, is hidden or is protected.' }
  $root = RootOf $proc
  if ($null -eq $root -or $root.Current.ProcessId -ne $owner -or (TargetId $proc $h $root) -ne $script:NativeRequest.app.id) { Fail 'window_stale' 'The window identity changed.' }
  $frame = Rect $root
  $expected = $script:NativeRequest.native
  if (-not $frame) { Fail 'window_stale' 'The window has no usable frame.' }
  $title = [string]$root.Current.Name
  if (-not $reobserve -and $null -ne $expected.title -and
      -not [string]::Equals([string]$expected.title, $title, [StringComparison]::Ordinal)) {
    Fail 'stale_observation' 'The selected window title changed. Check the current document before continuing.'
  }
  $display = [string][CuNative]::MonitorFromWindow($h, 2).ToInt64()
  $scale = [CuNative]::GetDpiForWindow($h) / 96
  if (-not $reobserve -and (($expected.frame -and -not (SameFrame $frame $expected.frame)) -or
      ($null -ne $expected.scale -and $scale -ne $expected.scale) -or
      ($expected.display -and $display -ne $expected.display))) {
    Fail 'stale_observation' 'The window moved, resized or changed display scale.'
  }
  return @{ frame = $frame; display = $display; scale = $scale; title = $title }
}
function CheckLayout($proc, $reobserve) {
  return (ReadWindowLayout $proc $reobserve).frame
}
function ResolveExact($req) {
  $idParts = $req.app.id.Split(':')
  $p = Get-Process -Id ([int]$idParts[0]) -ErrorAction SilentlyContinue
  if (-not $p) { Fail 'window_stale' 'The selected app has closed.' }
  RejectBlocked $p
  if ($p.ProcessName -match '^Tabs( IDE)?$') { Fail 'app_blocked' 'Tabs cannot operate its own desktop controls.' }
  $script:NativeRequest = $req
  $script:NativeHandle = [IntPtr]([long]$idParts[2])
  $null = CheckLayout $p
  return $p
}
function TokenDigest($text) {
  $hash = [System.Security.Cryptography.SHA256]::Create()
  try {
    return [Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$text)))
  } finally { $hash.Dispose() }
}
function ContainerDigest($parent, $live) {
  # Hash each containing group once per observation. Only re-read the
  # ancestors of the requested control when validating a live reference.
  if ($null -eq $parent) { return $null }
  if (-not $live -and $parent.digest) { return $parent.digest }
  $outer = ContainerDigest $parent.parent $live
  $el = $parent.el
  if ($live) {
    if (IsSecure $el) { Fail 'sensitive_field' 'The containing control is protected.' }
    $type = TypeName $el
    $parent = @{ type = $type; label = [string]$el.Current.Name; state = (ControlState $el $type)
                 enabled = [bool]$el.Current.IsEnabled; selected = (IsSelected $el $type) }
  }
  $identity = @($outer, ($el.GetRuntimeId() -join '.'), $parent.type, $parent.label, $parent.state,
                $parent.enabled, $parent.selected)
  $digest = TokenDigest (ConvertTo-Json -InputObject $identity -Compress)
  if (-not $live) { $parent.digest = $digest }
  return $digest
}
function NodeToken($node) {
  $f = Rect $node.el
  $label = $node.label
  if ($label.Length -gt 120) { $label = @{ digest = TokenDigest $label } }
  $parts = @(($node.el.GetRuntimeId() -join '.'), $node.type, $label, $node.state, $f.x, $f.y, $f.width, $f.height)
  if (-not $parts[0]) { return $null }
  if (-not $node.secure -and $Editable -contains $node.type -and $null -ne $node.text) {
    $parts += TokenDigest $node.text
    # Reuse this exact range for readText after the reference matches.
    $node.selection = FieldSelection $node
    if ($node.selectionTooLong -and ((ReviewingSelection) -or $script:NativeRequest.selectionOnly)) {
      Fail 'selection_too_long' 'Select a shorter passage.'
    }
    if ($node.selection) { $parts += @($node.selection.start, $node.selection.end) }
  }
  $container = $node.container
  if ($null -ne $node.parent) { $container = ContainerDigest $node.parent $false }
  $parts += @($node.enabled, [bool]$node.selected, $container)
  $token = ConvertTo-Json -InputObject $parts -Compress
  if (ReviewingSelection) { return TokenDigest $token }
  return $token
}
function CheckNode($node, $expected, $fieldText = $null) {
  $container = ContainerDigest $node.parent $true
  $secure = IsSecure $node.el
  if ($null -ne $fieldText -and ($secure -or $node.secure)) {
    Fail 'sensitive_field' 'Protected fields cannot be read.'
  }
  if ($secure -and -not $node.secure) { Fail 'sensitive_field' 'The target became a protected control.' }
  $current = @{ el = $node.el; type = (TypeName $node.el); label = ''; secure = $secure
                enabled = [bool]$node.el.Current.IsEnabled; container = $container }
  if (-not $secure) {
    $current.label = [string]$node.el.Current.Name
    $current.state = ControlState $node.el $current.type
    $current.selected = IsSelected $node.el $current.type
    if ($Editable -contains $current.type) {
      $current.text = ValueOf $node.el
      # Typing appends to the rediscovered value. A transient replacement
      # must not supply the draft, even if the live token matches again.
      if (($script:NativeRequest.op -eq 'type' -or ($null -ne $fieldText -and $script:NativeRequest.selectionOnly)) -and
          -not [string]::Equals($node.text, $current.text, [StringComparison]::Ordinal)) {
        Fail 'stale_observation' 'The selected field changed while checking its contents.'
      }
      if ($null -eq $current.text -and $script:NativeRequest.op -in @('type', 'setValue')) {
        Fail 'value_not_settable' 'The current field contents could not be checked safely. Ask the user to edit it.'
      }
    }
  }
  if (-not $expected -or (NodeToken $current) -cne $expected) { Fail 'stale_observation' 'The accessibility element or its containing group changed.' }
  if ($null -ne $fieldText) {
    # UIA calls may block. Recheck protection and context before sharing
    # only the value whose digest matched the observation.
    if (IsSecure $node.el) { Fail 'sensitive_field' 'The field became protected.' }
    if ((TypeName $node.el) -cne $current.type -or
        -not [string]::Equals([string]$node.el.Current.Name, $current.label, [StringComparison]::Ordinal) -or
        [bool]$node.el.Current.IsEnabled -ne $current.enabled -or
        (ControlState $node.el $current.type) -cne $current.state -or
        (ContainerDigest $node.parent $true) -cne $container) {
      Fail 'stale_observation' 'The field or its containing group changed during the read.'
    }
    if ($Editable -notcontains $current.type -or $current.text -isnot [string]) {
      Fail 'unsupported_capability' 'This control does not expose an editable text value.'
    }
    if ($script:NativeRequest.selectionOnly) {
      if (-not $current.selection) { Fail 'unsupported_capability' 'Windows could not verify one nonempty text selection.' }
      # Slice only the value already checked against both live UIA patterns.
      # Surrounding text must stay in this process.
      $fieldText.selection = $current.selection
      $fieldText.fieldLength = $current.text.Length
      $fieldText.selectedText = $current.text.Substring($current.selection.start, $current.selection.end - $current.selection.start)
    } else {
      if (-not (ValidFieldText $current.text)) {
        Fail 'unsupported_capability' 'This field must expose complete text of up to 10,000 UTF-16 units.'
      }
      $fieldText.value = $current.text
    }
  }
  CheckControl
}
function CheckForeground($proc, $point, $dragging = $false) {
  if (-not $script:NativeRequest.native.foreground -or -not $script:NativeRequest.foreground) {
    Fail 'background_unavailable' 'This action requires physical input.'
  }
  if ($script:DpiContext -eq [IntPtr]::Zero) { Fail 'unsupported_capability' 'Per-monitor DPI mapping is unavailable.' }
  $f = CheckLayout $proc
  if ([CuNative]::GetForegroundWindow() -ne $script:NativeHandle) {
    Fail 'focus_changed' 'Bring the selected window to the front before sending physical input.'
  }
  # Only the high bit reports a currently held key. Check mouse buttons,
  # Shift, Control, Alt and both Windows keys. Exclude our own drag.
  foreach ($key in 1, 2, 4, 5, 6, 0x10, 0x11, 0x12, 0x5B, 0x5C) {
    if ($dragging -and $key -eq 1) { continue }
    if ([CuNative]::GetAsyncKeyState($key) -lt 0) { Fail 'input_busy' 'A modifier key or mouse button is held down.' }
  }
  if ($null -ne $point) {
    if ($point.x -lt $f.x -or $point.y -lt $f.y -or $point.x -ge ($f.x + $f.width) -or $point.y -ge ($f.y + $f.height)) {
      Fail 'element_not_clickable' 'The point is outside the selected window.'
    }
    if ([CuNative]::HitRoot($point.x, $point.y) -ne $script:NativeHandle) { Fail 'target_occluded' 'Another window or overlay covers this point.' }
  }
}
function Permissions {
  $desktop = [CuNative]::InteractiveDesktop()
  $uia = $false
  if ($desktop) {
    try { $uia = $null -ne [System.Windows.Automation.AutomationElement]::RootElement } catch {}
  }
  $input = $uia -and $script:DpiContext -ne [IntPtr]::Zero
  $details = 'Windows UI Automation is available on the interactive desktop. Elevated, minimized and protected windows are excluded.'
  if (-not $uia) { $details = 'The Windows input desktop or UI Automation is unavailable.' }
  elseif (-not $input) { $details += ' Per-monitor DPI mapping is unavailable, so physical input and capture are disabled.' }
  else { $details += ' Keyboard input supports unmodified keys in the selected foreground window.' }
  return @{ accessibility = $uia; screenRecording = 'unknown'; capabilities = @{
    session = 'windows'; windowSelection = $uia; accessibilityActions = $uia; windowCapture = $input;
    foregroundInput = $input; details = $details
  } }
}
function RootOf($proc) {
  if ($null -ne $script:NativeRequest) { return [System.Windows.Automation.AutomationElement]::FromHandle($script:NativeHandle) }
  return [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
}

function Walk($root, $maxNodes) {
  $nodes = New-Object System.Collections.ArrayList
  $review = ReviewingSelection
  # Transparent groups still consume work and stack space. Stop visiting
  # siblings as soon as we hit either limit.
  $state = @{ truncated = $false; exhausted = $false; remaining = [Math]::Max(600, [int]$maxNodes * 4) }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  function Visit($el, $depth, $nesting, $parent) {
    if ($nodes.Count -ge $maxNodes -or $state.remaining -le 0) {
      $state.truncated = $true; $state.exhausted = $true; return
    }
    $state.remaining--
    if ($state.remaining % 16 -eq 0) { CheckControl }
    if ($nesting -gt $MaxDepth) { $state.truncated = $true; return }
    $type = TypeName $el
    $secure = IsSecure $el
    $label = ''
    $controlState = $null
    if (-not $secure) {
      $label = [string]$el.Current.Name
      $controlState = ControlState $el $type
    }
    $text = ''
    if (-not $review -and -not $secure -and ($ValueTypes -contains $type)) { $text = ValueOf $el }
    $shown = $label
    if ($type -eq 'Text' -and -not $label) { $shown = $text }
    $childDepth = $depth
    $focused = [bool]$el.Current.HasKeyboardFocus
    if (-not (($Transparent -contains $type) -and -not $shown -and -not $secure -and -not $focused)) {
      $node = @{ el = $el; type = $type; label = $label; state = $controlState; text = $text; secure = $secure
                 depth = $depth; enabled = [bool]$el.Current.IsEnabled; focused = $focused
                 selected = (-not $secure -and (IsSelected $el $type)); parent = $parent }
      [void]$nodes.Add($node)
      if ($null -ne $script:NativeRequest -and ($nesting -gt 0 -or $type -ne 'Window')) { $parent = $node }
      $childDepth = $depth + 1
    }
    if ($secure) { return }
    $kid = $walker.GetFirstChild($el)
    while ($kid -ne $null) {
      Visit $kid $childDepth ($nesting + 1) $parent
      if ($state.exhausted) { return }
      $kid = $walker.GetNextSibling($kid)
    }
  }
  Visit $root 0 0
  $walked = @{ nodes = $nodes; truncated = $state.truncated }
  if ($review -and -not $state.truncated) { $walked.selectionElementIndex = ReviewIndex $nodes }
  return $walked
}

function Render($node, $index, $base, $review = $false) {
  $parts = New-Object System.Collections.ArrayList
  [void]$parts.Add(([string][char]9 * ($node.depth - $base)) + [string]$index)
  [void]$parts.Add($node.type)
  if ($review) {
    if ($node.focused) { [void]$parts.Add('(focused)') }
    return ($parts -join ' ')
  }
  if ($node.label) { [void]$parts.Add((ConvertTo-Json (Clip $node.label 100) -Compress)) }
  if ($node.secure) { [void]$parts.Add('(secure)') }
  else {
    if ($node.state) { [void]$parts.Add('(' + $node.state + ')') }
    if ($node.text -and $node.state -notin @('checked', 'unchecked', 'mixed')) {
      [void]$parts.Add('value=' + (ConvertTo-Json (Clip $node.text 100) -Compress))
    }
  }
  if (-not $node.enabled) { [void]$parts.Add('(disabled)') }
  if ($node.focused) { [void]$parts.Add('(focused)') }
  if ($node.selected) { [void]$parts.Add('(selected)') }
  return ($parts -join ' ')
}

function Snapshot($proc, $maxNodes, $rootIndex, $afterAction) {
  $layout = $null
  if ($null -ne $script:NativeRequest) { $layout = ReadWindowLayout $proc $afterAction }
  $root = RootOf $proc
  if ($null -ne $layout) { $frame = $layout.frame } else { $frame = Rect $root }
  if ($frame -eq $null) { $frame = @{ x = 0; y = 0; width = 0; height = 0 } }
  $walked = Walk $root $maxNodes
  $nodes = $walked.nodes
  $start = 0
  $end = $nodes.Count
  if ($rootIndex -ne $null) {
    if ($rootIndex -lt 1 -or $rootIndex -gt $nodes.Count) { Fail 'element_not_found' ('Element ' + $rootIndex + ' is not in the current window. Take a fresh snapshot.') }
    $start = $rootIndex - 1
    $end = $start + 1
    while ($end -lt $nodes.Count -and $nodes[$end].depth -gt $nodes[$start].depth) { $end++ }
  }
  if ($null -ne $script:NativeRequest -and $null -ne $rootIndex) { CheckNode $nodes[$rootIndex - 1] $script:NativeRequest.native.elements.([string]$rootIndex) }
  $lines = New-Object System.Collections.ArrayList
  $focused = $null
  $review = ReviewingSelection
  for ($i = $start; $i -lt $end; $i++) {
    [void]$lines.Add((Render $nodes[$i] ($i + 1) $nodes[$start].depth $review))
    if ($nodes[$i].focused) { $focused = $i + 1 }
  }
  $title = [string]$root.Current.Name
  $header = 'App: ' + (Clip $proc.ProcessName 120) + ' (pid ' + $proc.Id + ')' + [char]10 + 'Window: ' + (ConvertTo-Json (Clip $title 120) -Compress) + ' at (' + $frame.x + ', ' + $frame.y + ') size ' + $frame.width + 'x' + $frame.height + ' points; click coordinates are window-local.'
  $note = ''
  if ($walked.truncated) { $note = ' (snapshot limit reached: pass rootElementIndex to read a subtree, or raise maxNodes)' }
  $footer = [string]($end - $start) + ' elements' + $note + '.'
  $result = @{
    id = ([string]$proc.Id + ':' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    app = (AppInfo $proc)
    window = @{ title = $title; key = 'window'; frame = $frame }
    treeText = ($header + [char]10 + [char]10 + ($lines -join [string][char]10) + [char]10 + [char]10 + $footer)
    elementCount = ($end - $start)
    focusedElementIndex = $focused
    truncated = $walked.truncated
  }
  if ($null -ne $layout) {
    $tokens = New-Object object[] $nodes.Count
    $selected = $walked.selectionElementIndex
    for ($i = 0; $i -lt $nodes.Count; $i++) {
      if (-not $review -or $selected -eq ($i + 1)) { $tokens[$i] = NodeToken $nodes[$i] }
    }
    if ($null -ne $selected -and $nodes[$selected - 1].selection) { $result.selectionElementIndex = $selected }
    $after = ReadWindowLayout $proc $afterAction
    if (-not (SameFrame $layout.frame $after.frame) -or $layout.display -ne $after.display -or $layout.scale -ne $after.scale -or
        $layout.title -cne $title -or $title -cne $after.title) {
      Fail 'stale_observation' 'The window changed while it was being read.'
    }
    $result.window.key = $script:NativeRequest.app.id
    $result.elements = $tokens
    $result.display = $layout.display
    $result.scale = $layout.scale
  }
  return $result
}

function NodeAt($proc, $index, $maxNodes, $fieldText = $null) {
  $walked = Walk (RootOf $proc) ([Math]::Max($maxNodes, $index))
  if ($index -lt 1 -or $index -gt $walked.nodes.Count) { Fail 'element_not_found' ('Element ' + $index + ' is not in the current window. Take a fresh snapshot.') }
  $node = $walked.nodes[$index - 1]
  if ($null -ne $script:NativeRequest) {
    $review = $null -ne $fieldText -and (ReviewingSelection)
    if ($review -and ($walked.truncated -or $walked.selectionElementIndex -ne $index)) {
      Fail 'stale_observation' 'Windows could not verify one selected text field.'
    }
    $focusedRead = $null -ne $fieldText -and ($null -ne $script:NativeRequest.native.focused -or
        (-not $review -and $script:NativeRequest.selectionOnly -and $node.text.Length -gt 10000))
    if ($focusedRead -and ($walked.truncated -or -not $node.focused -or
        @($walked.nodes | Where-Object { $_.focused }).Count -ne 1)) {
      Fail 'focus_changed' 'Windows could not verify one focused text field.'
    }
    CheckNode $node $script:NativeRequest.native.elements.([string]$index) $fieldText
    $null = CheckLayout $proc
    if ($focusedRead -and -not $node.el.Current.HasKeyboardFocus) {
      Fail 'focus_changed' 'The selected field lost keyboard focus.'
    }
  }
  return $node
}
function ReadFieldText($req) {
  if ($req.app.kind -ne 'window' -or -not $req.app.id) { Fail 'window_grant_required' 'Attach the window before reading a field.' }
  if ($null -ne $req.selectionOnly -and $req.selectionOnly -isnot [bool]) {
    Fail 'invalid_argument' 'Use a boolean for selectionOnly.'
  }
  $guard = $req.native
  $index = $req.elementIndex
  if (-not $guard.frame -or $null -eq $guard.title -or -not $guard.display -or -not $guard.scale -or
      $index -lt 1 -or $index -gt $req.maxNodes -or -not $guard.elements.([string]$index)) {
    Fail 'stale_observation' 'Use a field from the current window snapshot.'
  }
  if (($null -ne $guard.focused -or $guard.selectionScope -ceq 'focused') -and
      -not [string]::Equals($guard.focused, $guard.elements.([string]$index), [StringComparison]::Ordinal)) {
    Fail 'focus_changed' 'The focused field no longer matches the selection.'
  }
  try {
    $proc = ResolveExact $req
    $fieldText = @{}
    $null = NodeAt $proc $index $req.maxNodes $fieldText
    CheckControl
    return $fieldText
  } catch {
    if ($_.Exception.Message.StartsWith('CU|')) { throw }
    Fail 'accessibility_error' 'Windows could not verify the field contents.'
  }
}
function Raise($proc) {
  [void][CuNative]::ShowWindow($proc.MainWindowHandle, 9)
  [void][CuNative]::SetForegroundWindow($proc.MainWindowHandle)
  Start-Sleep -Milliseconds 200
}
function PointFor($proc, $target, $maxNodes) {
  if ($target.kind -eq 'point') {
    $f = Rect (RootOf $proc)
    if ($f -eq $null) { Fail 'window_not_found' 'Could not read the window frame.' }
    $point = @{ x = [int]($f.x + $target.x); y = [int]($f.y + $target.y) }
    $index = $script:NativeRequest.native.imageElementIndex
    if ($null -ne $index) { $point.element = (NodeAt $proc $index $maxNodes).el }
    return $point
  }
  $node = NodeAt $proc $target.index $maxNodes
  $r = Rect $node.el
  if ($r -eq $null) { Fail 'element_not_clickable' ('Element ' + $target.index + ' has no on-screen frame.') }
  return @{ x = [int]($r.x + $r.width / 2); y = [int]($r.y + $r.height / 2); element = $node.el }
}
function CheckClickHit($proc, $point) {
  $verified = $false
  $secure = $false
  try {
    $root = RootOf $proc
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $hit = [System.Windows.Automation.AutomationElement]::FromPoint(
      [System.Windows.Point]::new($point.x, $point.y))
    $matchesTarget = $null -eq $point.element
    for ($depth = 0; $null -ne $hit -and $depth -le $MaxDepth; $depth++) {
      if (!$matchesTarget -and [System.Windows.Automation.Automation]::Compare($hit, $point.element)) {
        $matchesTarget = $true
      }
      if ([System.Windows.Automation.Automation]::Compare($hit, $root)) {
        $verified = $matchesTarget
        break
      }
      if ($hit.Current.ProcessId -ne $proc.Id) { break }
      if (IsSecure $hit) { $secure = $true }
      $hit = $walker.GetParent($hit)
    }
  } catch {
    # UI Automation can lose the element while reading its ancestry.
    $verified = $false
  }
  if (!$verified) { Fail 'target_occluded' 'Windows could not verify the click target at this point.' }
  if ($secure) { Fail 'sensitive_field' 'Ask the user to handle this protected control.' }
}
function MouseAt($proc, $p, $right, $count) {
  if ($null -ne $script:NativeRequest) {
    CheckClickHit $proc $p
    CheckForeground $proc $p
  }
  if (-not [CuNative]::SetCursorPos($p.x, $p.y)) { Fail 'focus_changed' 'Windows rejected the pointer move.' }
  $down = 2; $up = 4
  if ($right) { $down = 8; $up = 16 }
  for ($i = 0; $i -lt $count; $i++) {
    if ($null -ne $script:NativeRequest) {
      try {
        CheckClickHit $proc $p
        CheckForeground $proc $p
        if (-not [CuNative]::PointerAt($p.x, $p.y)) { Fail 'focus_changed' 'The pointer moved before input.' }
        CheckControl
      } catch {
        if ($i -eq 0) { throw }
        Fail 'input_unverified' 'The double-click stopped after the first click.'
      }
    }
    [CuNative]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
    [CuNative]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 50
  }
}
function Done($path, $delivery, $detail) {
  return @{ path = $path; delivery = $delivery; detail = $detail }
}

function DoClick($proc, $req) {
  $right = ($req.button -eq 'right')
  if ($req.target.kind -eq 'element') {
    $node = NodeAt $proc $req.target.index $req.maxNodes
    if ($null -ne $script:NativeRequest -and $node.secure) { Fail 'sensitive_field' 'Ask the user to handle this protected control.' }
    if (-not $node.enabled) { Fail 'element_not_enabled' ('Element ' + $req.target.index + ' is disabled. Nothing was sent.') }
    if (-not $req.foreground -and -not $right -and $req.clickCount -eq 1) {
      $el = $node.el
      $p = Pattern $el ([System.Windows.Automation.InvokePattern]::Pattern)
      if ($p -ne $null) { CheckActionTarget $proc $node $req.target.index; $p.Invoke(); return Done 'accessibility' 'background' ('invoked ' + (Render $node $req.target.index $node.depth)) }
      $p = Pattern $el ([System.Windows.Automation.TogglePattern]::Pattern)
      if ($p -ne $null) { CheckActionTarget $proc $node $req.target.index; $p.Toggle(); return Done 'accessibility' 'background' ('toggled ' + (Render $node $req.target.index $node.depth)) }
      $p = Pattern $el ([System.Windows.Automation.SelectionItemPattern]::Pattern)
      if ($p -ne $null) { CheckActionTarget $proc $node $req.target.index; $p.Select(); return Done 'accessibility' 'background' ('selected ' + (Render $node $req.target.index $node.depth)) }
      $p = Pattern $el ([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
      if ($p -ne $null) { CheckActionTarget $proc $node $req.target.index; $p.Expand(); return Done 'accessibility' 'background' ('expanded ' + (Render $node $req.target.index $node.depth)) }
      if ($null -eq $script:NativeRequest -and $Editable -contains $node.type) { $el.SetFocus(); return Done 'accessibility' 'background' ('focused ' + (Render $node $req.target.index $node.depth)) }
    }
  }
  $pt = PointFor $proc $req.target $req.maxNodes
  if ($null -ne $script:NativeRequest) { CheckForeground $proc $pt } else { Raise $proc }
  MouseAt $proc $pt $right $req.clickCount
  return Done 'synthetic' 'foreground' 'clicked with the real pointer'
}

function CheckActionTarget($proc, $node, $index) {
  if ($null -eq $script:NativeRequest) { return }
  # Pattern discovery may block while the user switches documents or edits a
  # field. Recheck after resolving the pattern, immediately before dispatch.
  $null = CheckLayout $proc
  if ($null -eq $index) {
    CheckNode $node $script:NativeRequest.native.focused
    if (-not $node.el.Current.HasKeyboardFocus) { Fail 'focus_changed' 'The text field no longer has focus.' }
  } else {
    CheckNode $node $script:NativeRequest.native.elements.([string]$index)
  }
  CheckControl
}

function KeyboardFocus($proc) {
  # A partial view cannot rule out another focus claim beyond the page.
  $walked = Walk (RootOf $proc) $MaxControls
  $candidates = @($walked.nodes | Where-Object { $_.focused })
  if ($walked.truncated -or $candidates.Count -ne 1) {
    Fail 'focus_unconfirmed' 'Could not confirm one focused control in the window. No input was sent.'
  }
  return $candidates[0]
}

function DoType($proc, $req) {
  if ($req.elementIndex -ne $null) { $node = NodeAt $proc $req.elementIndex $req.maxNodes }
  elseif ($null -ne $script:NativeRequest) {
    $node = KeyboardFocus $proc
    CheckNode $node $script:NativeRequest.native.focused
    $null = CheckLayout $proc
  }
  else {
    $walked = Walk (RootOf $proc) $req.maxNodes
    $candidates = @($walked.nodes | Where-Object { $_.focused })
    $node = $candidates[0]
    if ($node -eq $null) { Fail 'element_not_found' 'No text field has focus in that app. Click a field first, or pass elementIndex.' }
  }
  if ($node.secure) { Fail 'sensitive_field' 'Refusing to type into a password or other secret field. Ask the user to enter it themselves.' }
  if (-not $node.enabled) { Fail 'element_not_enabled' 'That field is disabled.' }
  $vp = Pattern $node.el ([System.Windows.Automation.ValuePattern]::Pattern)
  if ($vp -ne $null -and -not $vp.Current.IsReadOnly) {
    # CheckActionTarget revalidates the complete observed value before the
    # write. Never append to an intermediate value from pattern discovery.
    $before = if ($null -ne $script:NativeRequest) { $node.text } else { $vp.Current.Value }
    if ($null -eq $before) { Fail 'value_not_settable' 'The existing text could not be read safely.' }
    CheckActionTarget $proc $node $req.elementIndex
    $vp.SetValue($before + $req.text)
    $ok = ValueMatches $node ($before + $req.text)
    $state = 'unverified'; $why = 'the write succeeded but the field did not read back the expected text; check the tree'
    if ($ok) { $state = 'verified'; $why = 'the field now holds the text' }
    $r = Done 'accessibility' 'background' 'appended text through the value pattern'
    $r.verification = @{ state = $state; detail = $why }
    return $r
  }
  if ($req.elementIndex -ne $null) { Fail 'value_not_settable' 'That element does not accept text through accessibility. Click it, then call computer_type without elementIndex.' }
  if ($null -ne $script:NativeRequest) { Fail 'background_unavailable' 'This field needs direct keyboard input. Ask the user to type it.' }
  Raise $proc
  $again = (Walk (RootOf $proc) $req.maxNodes).nodes | Where-Object { $_.focused } | Select-Object -First 1
  if ($again -eq $null -or $again.secure) { Fail 'sensitive_field' 'Refusing to type into a password or other secret field. Ask the user to enter it themselves.' }
  $escaped = [regex]::Replace($req.text, '([+^%~(){}\[\]])', '{$1}')
  [System.Windows.Forms.SendKeys]::SendWait($escaped)
  $r = Done 'synthetic' 'foreground' 'typed with the keyboard; the window was raised'
  $r.verification = @{ state = 'unverified'; detail = 'keystrokes are not read back' }
  return $r
}

function DoSetValue($proc, $req) {
  $node = NodeAt $proc $req.elementIndex $req.maxNodes
  if ($node.secure) { Fail 'sensitive_field' 'Refusing to write a password or other secret field. Ask the user to enter it themselves.' }
  if (-not $node.enabled) { Fail 'element_not_enabled' ('Element ' + $req.elementIndex + ' is disabled.') }
  $vp = Pattern $node.el ([System.Windows.Automation.ValuePattern]::Pattern)
  if ($vp -eq $null -or $vp.Current.IsReadOnly) { Fail 'value_not_settable' ('Element ' + $req.elementIndex + ' does not accept a value. Use computer_type or another action.') }
  CheckActionTarget $proc $node $req.elementIndex
  $vp.SetValue([string]$req.value)
  $ok = ValueMatches $node ([string]$req.value)
  $state = 'unverified'; $why = 'the field did not provide exact readback of the requested value'
  if ($ok) { $state = 'verified'; $why = 'the element reads back the new value' }
  $r = Done 'accessibility' 'background' ('set the value of element ' + $req.elementIndex)
  $r.verification = @{ state = $state; detail = $why }
  return $r
}

function DoSecondary($proc, $req) {
  $node = NodeAt $proc $req.elementIndex $req.maxNodes
  if (-not $node.enabled) { Fail 'element_not_enabled' ('Element ' + $req.elementIndex + ' is disabled.') }
  if ($null -ne $script:NativeRequest -and $node.secure) { Fail 'sensitive_field' 'Ask the user to handle this protected control.' }
  $el = $node.el
  $name = $req.action.ToLowerInvariant()
  if ($null -ne $script:NativeRequest -and $name -eq 'focus') { Fail 'background_unavailable' 'Ask the user to focus the control.' }
  $expand = Pattern $el ([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
  $patterns = [ordered]@{
    invoke = (Pattern $el ([System.Windows.Automation.InvokePattern]::Pattern))
    toggle = (Pattern $el ([System.Windows.Automation.TogglePattern]::Pattern))
    expand = $expand
    collapse = $expand
    select = (Pattern $el ([System.Windows.Automation.SelectionItemPattern]::Pattern))
    scrollintoview = (Pattern $el ([System.Windows.Automation.ScrollItemPattern]::Pattern))
  }
  if ($null -eq $script:NativeRequest) { $patterns['focus'] = $el }
  $pattern = $patterns[$name]
  if ($null -eq $pattern) {
    $names = @($patterns.Keys | Where-Object { $null -ne $patterns[$_] })
    $listed = if ($names.Count) { $names -join ', ' } else { 'none' }
    Fail 'action_not_supported' ('Element ' + $req.elementIndex + ' supports these actions: ' + $listed + '.')
  }
  CheckActionTarget $proc $node $req.elementIndex
  switch ($name) {
    'invoke' { $pattern.Invoke() }
    'toggle' { $pattern.Toggle() }
    'expand' { $pattern.Expand() }
    'collapse' { $pattern.Collapse() }
    'select' { $pattern.Select() }
    'scrollintoview' { $pattern.ScrollIntoView() }
    'focus' { $el.SetFocus() }
  }
  return Done 'accessibility' 'background' ('performed ' + $name + ' on ' + (Render $node $req.elementIndex $node.depth))
}

$SendKeysNames = @{ return = '{ENTER}'; tab = '{TAB}'; space = ' '; escape = '{ESC}'; backspace = '{BACKSPACE}'; forwarddelete = '{DELETE}'; left = '{LEFT}'; right = '{RIGHT}'; up = '{UP}'; down = '{DOWN}'; home = '{HOME}'; end = '{END}'; pageup = '{PGUP}'; pagedown = '{PGDN}' }
$WindowKeyCodes = @{ return = 0x0d; tab = 0x09; space = 0x20; escape = 0x1b; backspace = 0x08; forwarddelete = 0x2e; left = 0x25; up = 0x26; right = 0x27; down = 0x28; home = 0x24; end = 0x23; pageup = 0x21; pagedown = 0x22 }
function PostNativeKey($proc, $req) {
  $key = $req.key
  $code = $WindowKeyCodes[$key.name]
  if (-not $code -and $key.name -match '^f([1-9]|1[0-2])$') { $code = 0x6f + [int]$key.name.Substring(1) }
  if (-not $code -and $key.name -match '^[a-z0-9]$') { $code = [int][char]$key.name.ToUpperInvariant() }
  if (-not $code -or $key.modifiers.Count -gt 0) {
    Fail 'unsupported_capability' 'Window-scoped Windows input supports unmodified navigation, letter, number and function keys. Ask the user to send this shortcut.'
  }
  $focus = KeyboardFocus $proc
  if ($focus.secure) { Fail 'sensitive_field' 'The focused control is protected.' }
  CheckNode $focus $script:NativeRequest.native.focused
  CheckForeground $proc $null
  if (-not $focus.el.Current.HasKeyboardFocus) { Fail 'focus_changed' 'The focused control changed before keyboard input.' }
  CheckControl
  $status = [CuNative]::PostWindowKey($script:NativeHandle, $code)
  if ($status -eq 'focus_changed') { Fail 'focus_changed' 'Windows declined input to the focused control.' }
  if ($status -ne '') { Fail 'input_unverified' 'Windows did not confirm key release.' }
  $result = Done 'synthetic' 'foreground' ('queued '+ $key.label + ' to the selected window')
  $result.verification = @{ state = 'unverified'; detail = 'the target application may ignore window-scoped keyboard events' }
  return $result
}
function DoKey($proc, $req) {
  if ($null -ne $script:NativeRequest) { return PostNativeKey $proc $req }
  $key = $req.key
  if ($key.insertsText) {
    $focus = (Walk (RootOf $proc) $req.maxNodes).nodes | Where-Object { $_.focused } | Select-Object -First 1
    if ($focus -ne $null -and $focus.secure) { Fail 'sensitive_field' 'Refusing to send text-producing keys to a password or other secret field. Ask the user to enter it themselves.' }
  }
  if ($key.modifiers -contains 'super') { Fail 'unsupported_capability' 'Windows-key chords cannot be sent with SendKeys.' }
  $prefix = ''
  if ($key.modifiers -contains 'control') { $prefix += '^' }
  if ($key.modifiers -contains 'option') { $prefix += '%' }
  if ($key.modifiers -contains 'shift') { $prefix += '+' }
  $body = $key.name
  if ($SendKeysNames.ContainsKey($key.name)) { $body = $SendKeysNames[$key.name] }
  elseif ($key.name -match '^f[0-9]+$') { $body = '{' + $key.name.ToUpper() + '}' }
  elseif ($key.name.Length -eq 1 -and '+^%~(){}[]'.Contains($key.name)) { $body = '{' + $key.name + '}' }
  Raise $proc
  [System.Windows.Forms.SendKeys]::SendWait($prefix + $body)
  return Done 'synthetic' 'foreground' ('sent ' + $key.label + ' to the foreground window')
}

function DoScroll($proc, $req) {
  if ($req.target.kind -eq 'element' -and -not $req.foreground) {
    $node = NodeAt $proc $req.target.index $req.maxNodes
    if ($null -ne $script:NativeRequest -and $node.secure) { Fail 'sensitive_field' 'Ask the user to handle this protected control.' }
    if (-not $node.enabled) { Fail 'element_not_enabled' 'That control is disabled.' }
    $sp = Pattern $node.el ([System.Windows.Automation.ScrollPattern]::Pattern)
    if ($sp -ne $null) {
      $v = [System.Windows.Automation.ScrollAmount]::NoAmount; $h = [System.Windows.Automation.ScrollAmount]::NoAmount
      if ($req.dy -gt 0) { $v = [System.Windows.Automation.ScrollAmount]::SmallDecrement } elseif ($req.dy -lt 0) { $v = [System.Windows.Automation.ScrollAmount]::SmallIncrement }
      if ($req.dx -gt 0) { $h = [System.Windows.Automation.ScrollAmount]::SmallDecrement } elseif ($req.dx -lt 0) { $h = [System.Windows.Automation.ScrollAmount]::SmallIncrement }
      $horizontal = [Math]::Abs($req.dx)
      $vertical = [Math]::Abs($req.dy)
      $count = [Math]::Max($horizontal, $vertical)
      try {
        for ($i = 0; $i -lt $count; $i++) {
          if ($i -eq $horizontal) { $h = [System.Windows.Automation.ScrollAmount]::NoAmount }
          if ($i -eq $vertical) { $v = [System.Windows.Automation.ScrollAmount]::NoAmount }
          CheckActionTarget $proc $node $req.target.index
          $sp.Scroll($h, $v)
        }
      } catch {
        if ($i -eq 0) { throw }
        Fail 'input_unverified' 'Scrolling stopped after input began.'
      }
      return Done 'accessibility' 'background' 'scrolled through the scroll pattern'
    }
  }
  $pt = PointFor $proc $req.target $req.maxNodes
  if ($null -ne $script:NativeRequest) {
    CheckForeground $proc $pt
    CheckClickHit $proc $pt
    CheckForeground $proc $pt
  } else { Raise $proc }
  if (-not [CuNative]::SetCursorPos($pt.x, $pt.y)) { Fail 'focus_changed' 'Windows rejected the pointer move.' }
  $sent = $false
  try {
    foreach ($axis in 'dy', 'dx') {
      if ($req.$axis -eq 0) { continue }
      if ($null -ne $script:NativeRequest) {
        CheckClickHit $proc $pt
        CheckForeground $proc $pt
        if (-not [CuNative]::PointerAt($pt.x, $pt.y)) { Fail 'focus_changed' 'The pointer moved before input.' }
      }
      CheckControl
      if ($axis -eq 'dy') { [CuNative]::mouse_event(0x0800, 0, 0, [int]($req.dy * 120), [UIntPtr]::Zero) }
      else { [CuNative]::mouse_event(0x1000, 0, 0, [int](-$req.dx * 120), [UIntPtr]::Zero) }
      $sent = $true
    }
  } catch {
    if (-not $sent) { throw }
    Fail 'input_unverified' 'Scrolling stopped after input began.'
  }
  return Done 'synthetic' 'foreground' 'scrolled with the real pointer'
}

function DoDrag($proc, $req) {
  $from = PointFor $proc $req.from $req.maxNodes
  $to = PointFor $proc $req.to $req.maxNodes
  if ($null -ne $script:NativeRequest) {
    CheckForeground $proc $to
    CheckClickHit $proc $to
    CheckClickHit $proc $from
    CheckForeground $proc $from
  } else { Raise $proc }
  if (-not [CuNative]::SetCursorPos($from.x, $from.y)) { Fail 'focus_changed' 'Windows rejected the pointer move.' }
  if ($null -ne $script:NativeRequest) {
    CheckClickHit $proc $from
    CheckForeground $proc $from
    if (-not [CuNative]::PointerAt($from.x, $from.y)) { Fail 'focus_changed' 'The pointer moved before input.' }
  }
  $last = $from
  CheckControl
  [CuNative]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  try {
    for ($i = 1; $i -le 8; $i++) {
      $point = @{ x = [int]($from.x + ($to.x - $from.x) * $i / 8); y = [int]($from.y + ($to.y - $from.y) * $i / 8) }
      if ($null -ne $script:NativeRequest) {
        if ($i -eq 8) { CheckClickHit $proc $to }
        CheckForeground $proc $point $true
        if (-not [CuNative]::PointerAt($last.x, $last.y)) { Fail 'focus_changed' 'The pointer moved during the drag.' }
        CheckControl
      }
      if (-not [CuNative]::SetCursorPos($point.x, $point.y)) { Fail 'focus_changed' 'Windows rejected the pointer move.' }
      $last = $point
      Start-Sleep -Milliseconds 20
    }
  } catch {
    Fail 'input_unverified' 'The drag stopped after mouse-down.'
  } finally {
    [CuNative]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  }
  return Done 'synthetic' 'foreground' 'dragged with the real pointer'
}

function CheckScreenshotProtection($proc) {
  $incomplete = 'Windows UI Automation could not check the entire window for protected fields.'
  # Match MAX_MAX_NODES, counting every raw element including omitted containers.
  $state = @{ remaining = $MaxControls }
  function VisitCaptureElement($el, $depth) {
    if ($null -eq $el -or $depth -gt $MaxDepth -or $state.remaining -eq 0) { Fail 'screenshot_failed' $incomplete }
    $state.remaining--
    if ($state.remaining % 16 -eq 0) { CheckControl }
    $password = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsPasswordProperty, $true)
    if ($password -is [bool] -and $password) { return $true }
    $type = $el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $true)
    if ($type -isnot [System.Windows.Automation.ControlType]) { Fail 'screenshot_failed' $incomplete }
    $editableControl = $Editable -contains ($type.ProgrammaticName -replace '^ControlType\.', '')
    if ($password -isnot [bool] -and ($editableControl -or
        -not [object]::ReferenceEquals($password, [System.Windows.Automation.AutomationElement]::NotSupported))) {
      Fail 'screenshot_failed' $incomplete
    }
    if ($editableControl) {
      $current = $el.Current
      # UIA permits absent labels. Their default is an empty string.
      $name, $id, $help = $current.Name, $current.AutomationId, $current.HelpText
      if ($null -eq $name -or $null -eq $id -or $null -eq $help) { Fail 'screenshot_failed' $incomplete }
      if ([regex]::IsMatch("$name $id $help", $SensitivePattern, 'IgnoreCase')) { return $true }
    }
    $child = $walker.GetFirstChild($el)
    # An HWND can expose a UIA root without exposing its contents.
    if ($depth -eq 0 -and $null -eq $child) { Fail 'screenshot_failed' $incomplete }
    while ($null -ne $child) {
      if (VisitCaptureElement $child ($depth + 1)) { return $true }
      $child = $walker.GetNextSibling($child)
    }
    return $false
  }
  try {
    # Inspect raw descendants, including controls omitted from the semantic tree.
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $sensitive = VisitCaptureElement (RootOf $proc) 0
  } catch {
    if ($_.Exception.Message.StartsWith('CU|user_turn|')) { throw }
    Fail 'screenshot_failed' $incomplete
  }
  if ($sensitive) { Fail 'sensitive_field' 'Ask the user to finish the protected step before capturing this window.' }
}

function CheckScreenshotScope($proc) {
  $null = CheckLayout $proc
  CheckScreenshotProtection $proc
  $frame = CheckLayout $proc
  if ([CuNative]::ProtectedCapture($script:NativeHandle)) { Fail 'permission_denied' 'The selected window is protected against screen capture.' }
  return $frame
}

function ScreenshotControlFrame($proc, $req) {
  $node = NodeAt $proc $req.elementIndex $req.maxNodes
  if ($node.secure) { Fail 'sensitive_field' 'Ask the user to finish the protected step.' }
  $frame = Rect $node.el
  if (-not $frame -or $frame.width -le 0 -or $frame.height -le 0) {
    Fail 'stale_observation' 'The selected control has no visible bounds.'
  }
  return $frame
}

function DoScreenshot($proc, $req) {
  $exact = $null -ne $script:NativeRequest
  $controlFrame = $null
  if ($exact) {
    if ($script:DpiContext -eq [IntPtr]::Zero) { Fail 'unsupported_capability' 'Per-monitor DPI mapping is unavailable.' }
    if ($null -ne $req.elementIndex) { $controlFrame = ScreenshotControlFrame $proc $req }
    $f = CheckScreenshotScope $proc
  } else {
    $f = Rect (RootOf $proc)
  }
  if ($f -eq $null) { Fail 'window_not_found' 'The app has no window to capture.' }
  $bmp = New-Object System.Drawing.Bitmap $f.width, $f.height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    if ($exact) {
      $null = CheckLayout $proc
      $context = $g.GetHdc()
      try { $captured = [CuNative]::PrintWindow($script:NativeHandle, $context, 2) }
      finally { $g.ReleaseHdc($context) }
      if (-not $captured) { Fail 'screenshot_failed' 'Windows or the application declined window capture.' }
      if ($controlFrame -and -not (SameFrame $controlFrame (ScreenshotControlFrame $proc $req))) {
        Fail 'stale_observation' 'The selected control moved during capture.'
      }
      $null = CheckScreenshotScope $proc
    } else {
      $g.CopyFromScreen($f.x, $f.y, 0, 0, $bmp.Size)
    }
    $bmp.Save([string]$req.path, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally { $g.Dispose(); $bmp.Dispose() }
  $action = Done 'synthetic' 'background' 'captured the window'
  if ($controlFrame) { $action.controlFrame = $controlFrame }
  return $action
}

function RunRequest($req) {
  $result = @{ ok = $true }
  switch ($req.op) {
    'permissions' { $result.permissions = Permissions }
    'listWindows' { $result.permissions = Permissions; $result.windows = @(AccessibleWindows) }
    'listApps' { $result.apps = @(ListProcs | ForEach-Object { @{ name = $_.ProcessName; bundleId = $null; pid = $_.Id; active = $false; hidden = $false } }) }
    'focusApp' {
      if ($req.app.kind -eq 'window') {
        $p = ResolveExact $req
        [void][CuNative]::SetForegroundWindow($script:NativeHandle)
        $null = CheckLayout $p
        if ([CuNative]::GetForegroundWindow() -ne $script:NativeHandle) {
          Fail 'focus_changed' 'Use the window switcher to show the selected window.'
        }
      } else { $p = ResolveApp $req.app; RejectBlocked $p; Raise $p }
      $result.app = AppInfo $p
    }
    'windowFrame' {
      if ($req.app.kind -eq 'window') {
        $p = ResolveExact $req
        $active = [CuNative]::GetForegroundWindow()
        $result.frontmost = if ($active -ne [IntPtr]::Zero) { $active -eq $script:NativeHandle } else { $null }
      } else { $p = ResolveApp $req.app; RejectBlocked $p }
      $result.app = AppInfo $p
      $result.frame = Rect (RootOf $p)
    }
    'snapshot' { if ($req.app.kind -eq 'window') { $p = ResolveExact $req } else { $p = ResolveApp $req.app; RejectBlocked $p }; $result.snapshot = Snapshot $p $req.maxNodes $req.rootElementIndex }
    'readText' { $result.fieldText = ReadFieldText $req }
    default {
      if ($req.app.kind -eq 'window') { $p = ResolveExact $req } else { $p = ResolveApp $req.app; RejectBlocked $p }
      switch ($req.op) {
        'click' { $result.action = DoClick $p $req }
        'type' { $result.action = DoType $p $req }
        'key' { $result.action = DoKey $p $req }
        'scroll' { $result.action = DoScroll $p $req }
        'drag' { $result.action = DoDrag $p $req }
        'setValue' { $result.action = DoSetValue $p $req }
        'secondaryAction' { $result.action = DoSecondary $p $req }
        'screenshot' { $result.action = DoScreenshot $p $req; return $result }
        default { Fail 'invalid_argument' ('Unknown operation ' + $req.op) }
      }
      if ($null -eq $script:NativeRequest) {
        Start-Sleep -Milliseconds 350
        $result.snapshot = Snapshot $p $req.maxNodes $null
      } else {
        try { $result.snapshot = Snapshot $p $req.maxNodes $null $true } catch {
          # Preserve the action outcome if the target closed or became inaccessible.
        }
      }
    }
  }
  return $result
}

function InvokeComputerRequest {
  try {
    $request = $env:COMPUTER_USE_REQUEST | ConvertFrom-Json
    Write-Output (ConvertTo-Json (RunRequest $request) -Depth 12 -Compress)
  } catch {
    $text = $_.Exception.Message
    if ($text.StartsWith('CU|')) {
      $bits = $text.Split('|', 3)
      Write-Output (ConvertTo-Json @{ ok = $false; code = $bits[1]; message = $bits[2] } -Compress)
    } else {
      Write-Output (ConvertTo-Json @{ ok = $false; code = 'accessibility_error'; message = $text } -Compress)
    }
  }
}

# -Command - needs an empty line after a multiline statement before EOF.
InvokeComputerRequest
