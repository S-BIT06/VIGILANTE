param(
  [Parameter(Mandatory = $true)]
  [string]$VpsHost,      # e.g. ubuntu@203.0.113.10
  [string]$KeyPath = "", # Optional path to .pem / SSH private key
  [int]$SshPort = 22,
  [int]$LocalPgPort = 5432
)

$ErrorActionPreference = "Stop"

$SshArgs = @(
  "-N",
  "-L", "${LocalPgPort}:127.0.0.1:5432",
  "-p", "$SshPort",
  "-o", "ServerAliveInterval=20",
  "-o", "ServerAliveCountMax=3",
  "-o", "ExitOnForwardFailure=yes",
  "-o", "StrictHostKeyChecking=accept-new"
)

if ($KeyPath -ne "") {
  if (-not (Test-Path $KeyPath)) { throw "SSH key file not found: $KeyPath" }
  $SshArgs += @("-i", $KeyPath)
}

Write-Host "Opening Option A SSH tunnel: localhost:${LocalPgPort} -> ${VpsHost} -> 127.0.0.1:5432"
Write-Host "Auto-reconnect is active. Keep this window open while using Vigilante Dashboard locally (Ctrl+C to close)."

while ($true) {
  & ssh @SshArgs $VpsHost
  Write-Host "Tunnel disconnected (exit $LASTEXITCODE); reconnecting in 3s..."
  Start-Sleep -Seconds 3
}
