# Starts Kestrel Terminal if its server is not already running, then makes sure the
# Cloudflare tunnel for remote / phone access is up. Used by a Windows scheduled task.
$log = Join-Path $PSScriptRoot 'start-if-down.log'
if (Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue) {
    "$(Get-Date -Format s) already running, nothing to do" | Out-File $log -Append -Encoding utf8
} else {
    "$(Get-Date -Format s) not running, starting it" | Out-File $log -Append -Encoding utf8
    Start-Process cmd.exe -ArgumentList '/c', 'npm run dev' -WorkingDirectory (Split-Path $PSScriptRoot -Parent) -WindowStyle Minimized
    for ($i = 0; $i -lt 60 -and -not (Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Seconds 2 }
}
"$(Get-Date -Format s) $(& (Join-Path $PSScriptRoot 'start-tunnel.ps1'))" | Out-File $log -Append -Encoding utf8
