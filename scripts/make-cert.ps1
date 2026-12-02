param(
  [string]$Ip = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$certDir = Join-Path $root ".cert"
New-Item -ItemType Directory -Force -Path $certDir | Out-Null

if (-not (Get-Command mkcert -ErrorAction SilentlyContinue)) {
  Write-Error "mkcert is not installed. Install it first: https://github.com/FiloSottile/mkcert"
}

if (-not $Ip) {
  $Ip = (Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' } |
    Select-Object -First 1 -ExpandProperty IPAddress)
}

if (-not $Ip) { $Ip = "127.0.0.1" }

Write-Host "Creating a trusted dev certificate for localhost, 127.0.0.1, ::1, $Ip"
mkcert -install | Out-Null
mkcert -key-file (Join-Path $certDir "dev.key") -cert-file (Join-Path $certDir "dev.crt") localhost 127.0.0.1 ::1 $Ip

Write-Host ""
Write-Host "Certificate created:"
Write-Host "  $certDir\dev.crt"
Write-Host "  $certDir\dev.key"
Write-Host ""
Write-Host "Start TapUG with:"
Write-Host '  $env:TAPUG_TLS_CERT=".cert/dev.crt"'
Write-Host '  $env:TAPUG_TLS_KEY=".cert/dev.key"'
Write-Host '  $env:TAPUG_REQUIRE_HTTPS="1"'
Write-Host '  node server.js'
