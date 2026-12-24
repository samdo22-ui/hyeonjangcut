# Starts the app and a temporary public Cloudflare address. Ctrl+C stops both.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$env:NODE_ENV = 'production'
$env:HOST = '127.0.0.1'
$env:PORT = '4100'
$env:IP_HEADER = 'cf-connecting-ip'
if (Get-NetTCPConnection -LocalPort 4100 -State Listen -ErrorAction SilentlyContinue) { throw 'Port 4100 is already in use. Stop the other server first.' }
$app = Start-Process node -ArgumentList 'server.js' -NoNewWindow -PassThru
try { cloudflared tunnel --url http://127.0.0.1:4100 }
finally { Stop-Process -Id $app.Id -ErrorAction SilentlyContinue }
