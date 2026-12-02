!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Provisioning the private PosEngine PostgreSQL service..."
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\windows\provision-postgres.ps1" -InstallerDirectory "$EXEDIR"' $0
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "PostgreSQL provisioning failed. Existing data was preserved. Review the diagnostic log under %ProgramData%\PosEngine\provision-diagnostics before retrying."
    Abort "PosEngine PostgreSQL provisioning failed."
  ${EndIf}
!macroend
