# Starts Kestrel Terminal if its server is not already running. Used by a Windows scheduled task.
$log = Join-Path $PSScriptRoot 'start-if-down.log'
if (Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue) {
    "$(Get-Date -Format s) already running, nothing to do" | Out-File $log -Append -Encoding utf8
    return
}
"$(Get-Date -Format s) not running, starting it" | Out-File $log -Append -Encoding utf8
Start-Process cmd.exe -ArgumentList '/c', 'npm run dev' -WorkingDirectory (Split-Path $PSScriptRoot -Parent) -WindowStyle Minimized
