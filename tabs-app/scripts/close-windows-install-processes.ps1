param(
  [Parameter(Mandatory)] [string]$InstallDir,
  [string]$TempDirectoryNameOutputPath,
  [string]$CleanupTempDirectoryName
)

$ErrorActionPreference = "Stop"
$root = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\') + '\'
$logPath = $env:TABS_INSTALLER_PROCESS_LOG
$tempScope = $null

function Remove-OwnedTempScope([string]$Path) {
  # Windows PowerShell's recursive removal can traverse directory junctions.
  # Unlink reparse points themselves; never walk into their targets.
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    if ($item.PSIsContainer) { [IO.Directory]::Delete($item.FullName) }
    else { [IO.File]::Delete($item.FullName) }
    return
  }
  if ($item.PSIsContainer) {
    foreach ($child in @(Get-ChildItem -LiteralPath $Path -Force)) {
      Remove-OwnedTempScope $child.FullName
    }
    [IO.Directory]::Delete($item.FullName)
  } else {
    $item.IsReadOnly = $false
    [IO.File]::Delete($item.FullName)
  }
}

function Write-ProcessLog([string]$Message) {
  Write-Output $Message
  if ($logPath) {
    Add-Content -LiteralPath $logPath -Value $Message
  }
}

try {
  if ($CleanupTempDirectoryName) {
    if ($CleanupTempDirectoryName -notmatch '^\.tabs-uninstall-[a-f0-9]{32}$' -or -not $TempDirectoryNameOutputPath) {
      throw 'Missing private temporary-directory ownership record.'
    }
    $record = [IO.File]::ReadAllText($TempDirectoryNameOutputPath, [Text.Encoding]::ASCII)
    if ($record -ne $CleanupTempDirectoryName) {
      throw 'Invalid private temporary-directory ownership record.'
    }
    $parent = [IO.Path]::GetDirectoryName($root.TrimEnd('\'))
    $scope = [IO.Path]::GetFullPath([IO.Path]::Combine($parent, $CleanupTempDirectoryName))
    if ([IO.Path]::GetDirectoryName($scope) -ne $parent) {
      throw 'Temporary cleanup path is outside the owned installation scope.'
    }
    $marker = Join-Path $scope '.tabs-uninstall-scope'
    if ((Get-Item -LiteralPath $scope -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw 'Temporary cleanup scope was replaced with a reparse point.'
    }
    if ([IO.File]::ReadAllText($marker) -ne $scope) {
      throw 'Temporary directory no longer belongs to this installation.'
    }
    Remove-OwnedTempScope $scope
    Write-ProcessLog "Removed same-volume temporary directory $CleanupTempDirectoryName"
    exit 0
  }

  Write-ProcessLog "Checking processes under $root"
  for ($attempt = 1; $attempt -le 10; $attempt++) {
    $running = @(Get-CimInstance Win32_Process | Where-Object {
      $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)
    })
    if ($running.Count -eq 0) {
      Write-ProcessLog "No processes remain under $root"
      if ($TempDirectoryNameOutputPath -and (Test-Path (Join-Path $root 'Uninstall Tabs.exe'))) {
        # The legacy NSIS uninstaller atomically renames old files into its
        # plugin directory. TEMP must therefore be on the installation volume,
        # even when the user's normal TEMP lives on another disk.
        $parent = [IO.Path]::GetDirectoryName($root.TrimEnd('\'))
        $tempScope = Join-Path $parent ".tabs-uninstall-$([guid]::NewGuid().ToString('N'))"
        New-Item -Path $tempScope -ItemType Directory -ErrorAction Stop | Out-Null
        $security = New-Object Security.AccessControl.DirectorySecurity
        $security.SetAccessRuleProtection($true, $false)
        $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
        foreach ($sid in @($owner, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'), [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
          $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
          $security.AddAccessRule($rule)
        }
        [IO.Directory]::SetAccessControl($tempScope, $security)
        [IO.File]::WriteAllText((Join-Path $tempScope '.tabs-uninstall-scope'), $tempScope)
        $name = [IO.Path]::GetFileName($tempScope)
        [IO.File]::WriteAllText($TempDirectoryNameOutputPath, $name, [Text.Encoding]::ASCII)
        Write-ProcessLog "Prepared a private same-volume temp directory for the old NSIS uninstaller"
      }
      exit 0
    }

    foreach ($item in $running) {
      Write-ProcessLog "Closing $($item.Name) (PID $($item.ProcessId)) from $root"
      & taskkill.exe /F /T /PID $item.ProcessId
    }
    Start-Sleep -Milliseconds 500
  }

  Write-Error "Processes remain inside $root after ten attempts."
  exit 1
} catch {
  if ($tempScope -and (Test-Path -LiteralPath $tempScope)) {
    try { Remove-OwnedTempScope $tempScope } catch { Write-ProcessLog "Temporary cleanup failed: $_" }
  }
  Write-ProcessLog "Process check failed: $_"
  exit 2
}
