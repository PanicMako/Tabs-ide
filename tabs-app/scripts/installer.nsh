# Close processes launched from this installation before NSIS replaces files.
!ifndef BUILD_UNINSTALLER
  !if /FileExists "${PROJECT_DIR}\build\windows-install-phases.nsh"
    !include "${PROJECT_DIR}\build\windows-install-phases.nsh"
  !endif
!endif

!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    !if /FileExists "${PROJECT_DIR}\build\windows-extract-override.nsh"
      !include "${PROJECT_DIR}\build\windows-extract-override.nsh"
    !endif
  !endif
  !ifmacrodef tabsInstallPhase
    !insertmacro tabsInstallPhase "process-close-start"
  !endif
  InitPluginsDir
  File /oname=$PLUGINSDIR\close-tabs-processes.ps1 "${PROJECT_DIR}\build\close-windows-install-processes.ps1"
  !ifdef BUILD_UNINSTALLER
    nsExec::ExecToLog /TIMEOUT=60000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File "$PLUGINSDIR\close-tabs-processes.ps1" "$INSTDIR"`
  !else
    nsExec::ExecToLog /TIMEOUT=60000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File "$PLUGINSDIR\close-tabs-processes.ps1" "$INSTDIR" -TempDirectoryNameOutputPath "$PLUGINSDIR\tabs-uninstall-temp-name.txt"`
  !endif
  Pop $0
  StrCmp $0 0 checkDone
  DetailPrint "Process close command returned $0"
  IfSilent cancelInstall 0
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY retryClose IDCANCEL cancelInstall
  retryClose:
    !ifdef BUILD_UNINSTALLER
    nsExec::ExecToLog /TIMEOUT=60000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File "$PLUGINSDIR\close-tabs-processes.ps1" "$INSTDIR"`
    !else
    nsExec::ExecToLog /TIMEOUT=60000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File "$PLUGINSDIR\close-tabs-processes.ps1" "$INSTDIR" -TempDirectoryNameOutputPath "$PLUGINSDIR\tabs-uninstall-temp-name.txt"`
    !endif
    Pop $0
    StrCmp $0 0 checkDone
  cancelInstall:
    SetErrorLevel 1
    Quit
  checkDone:
    !ifmacrodef tabsInstallPhase
      !insertmacro tabsInstallPhase "process-close-complete"
    !endif
    !ifndef BUILD_UNINSTALLER
      IfFileExists "$PLUGINSDIR\tabs-uninstall-temp-name.txt" 0 noTempDirectory
      FileOpen $1 "$PLUGINSDIR\tabs-uninstall-temp-name.txt" r
      FileRead $1 $2
      FileClose $1
      ClearErrors
      GetFullPathName $tabsUninstallTempDirectory "$INSTDIR\..\$2"
      IfErrors 0 +2
        StrCpy $tabsUninstallTempDirectory "$INSTDIR\..\$2"
      ReadEnvStr $tabsOriginalTmp "TMP"
      ReadEnvStr $tabsOriginalTemp "TEMP"
      System::Call 'kernel32::SetEnvironmentVariableW(w "TMP", w "$tabsUninstallTempDirectory")i.r1'
      StrCmp $1 0 cancelInstall
      System::Call 'kernel32::SetEnvironmentVariableW(w "TEMP", w "$tabsUninstallTempDirectory")i.r1'
      StrCmp $1 0 cancelInstall
      DetailPrint "Using a same-volume temporary directory for the previous uninstaller."
      noTempDirectory:
    !endif
!macroend

!ifndef BUILD_UNINSTALLER
Var tabsOriginalTmp
Var tabsOriginalTemp
Var tabsUninstallTempDirectory
# Upgrades can preserve a shortcut whose target no longer exists. Refresh both
# shell links after extraction, including missing links on a repair install.
# Use the builder macros to retain AppUserModelID and --no-desktop-shortcut.
!macro customInstall
  StrCpy $keepShortcuts "false"
  !insertmacro addStartMenuLink $keepShortcuts
  !insertmacro addDesktopLink $keepShortcuts
!macroend

Function cleanupOldUninstallTempDirectory
  IfFileExists "$PLUGINSDIR\tabs-uninstall-temp-name.txt" 0 cleanupDone
  FileOpen $1 "$PLUGINSDIR\tabs-uninstall-temp-name.txt" r
  FileRead $1 $2
  FileClose $1
  System::Call 'kernel32::SetEnvironmentVariableW(w "TMP", w "$tabsOriginalTmp")i.r1'
  System::Call 'kernel32::SetEnvironmentVariableW(w "TEMP", w "$tabsOriginalTemp")i.r1'
  nsExec::ExecToLog /TIMEOUT=60000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File "$PLUGINSDIR\close-tabs-processes.ps1" "$INSTDIR" -CleanupTempDirectoryName "$2" -TempDirectoryNameOutputPath "$PLUGINSDIR\tabs-uninstall-temp-name.txt"`
  Pop $1
  Delete "$PLUGINSDIR\tabs-uninstall-temp-name.txt"
  cleanupDone:
FunctionEnd

!macro customUnInstallCheck
  IfErrors uninstallLaunchFailed
  ${if} $R0 != 0
    !ifmacrodef tabsInstallPhase
      !insertmacro tabsInstallPhase "old-uninstall-exit-$R0"
    !endif
    DetailPrint "Previous Tabs uninstaller failed with exit code $R0."
    Call cleanupOldUninstallTempDirectory
    SetErrorLevel $R0
    Quit
  ${endif}
  Call cleanupOldUninstallTempDirectory
  Goto uninstallCheckDone
  uninstallLaunchFailed:
    !ifmacrodef tabsInstallPhase
      !insertmacro tabsInstallPhase "old-uninstall-launch-failed"
    !endif
    DetailPrint "Previous Tabs uninstaller could not be launched."
    Call cleanupOldUninstallTempDirectory
    SetErrorLevel 2
    Quit
  uninstallCheckDone:
    !ifmacrodef tabsInstallPhase
      !insertmacro tabsInstallPhase "old-uninstall-complete"
    !endif
!macroend
!endif
