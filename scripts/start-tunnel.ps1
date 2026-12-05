# Starts a Cloudflare quick tunnel to the Kestrel server (port 4000) if one is not running,
# and writes its public https address to scripts/tunnel-url.txt (the server picks it up,
# prints the phone link and sends it on Telegram if Telegram is set up).
$ErrorActionPreference = 'SilentlyContinue'
$urlFile = Join-Path $PSScriptRoot 'tunnel-url.txt'
$logFile = Join-Path $PSScriptRoot 'tunnel.log'
$exe = (Get-Command cloudflared).Source
if (-not $exe) { $exe = 'C:\Program Files (x86)\cloudflared\cloudflared.exe' }
if (-not (Test-Path $exe)) { "cloudflared is not installed (winget install Cloudflare.cloudflared)"; exit 1 }

$running = Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" | Where-Object { $_.CommandLine -like '*localhost:4000*' }
if ($running -and (Test-Path $urlFile)) {
    $url = (Get-Content $urlFile -Raw).Trim()
    try { Invoke-WebRequest "$url/api/health" -UseBasicParsing -TimeoutSec 10 | Out-Null; "tunnel already running: $url"; exit 0 } catch {}
}
$running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Remove-Item $urlFile, $logFile -Force
Start-Process $exe -ArgumentList 'tunnel', '--no-autoupdate', '--url', 'http://localhost:4000', '--logfile', "`"$logFile`"" -WindowStyle Hidden
for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 1
    $m = Select-String -Path $logFile -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
    if ($m) {
        $url = $m.Matches[0].Value
        Set-Content -Path $urlFile -Value $url -Encoding ascii
        "tunnel started: $url"
        exit 0
    }
}
"tunnel did not report an address; see $logFile"
exit 1
