param(
  [Parameter(Mandatory = $true)]
  [string]$VpsHost,      # e.g. ubuntu@203.0.113.10
  [string]$KeyPath = "", # Optional path to .pem / SSH private key
  [int]$Port = 22,
  [string]$TargetRepo = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$EngineDir = Join-Path $RepoRoot "engine"
$BootstrapScript = Join-Path $EngineDir "deploy\vps\bootstrap-ubuntu.sh"

if (-not (Test-Path $BootstrapScript)) {
  throw "Missing bootstrap script: $BootstrapScript"
}

$SshArgs = @("-p", "$Port", "-o", "StrictHostKeyChecking=accept-new")
$ScpArgs = @("-P", "$Port", "-o", "StrictHostKeyChecking=accept-new")
if ($KeyPath -ne "") {
  if (-not (Test-Path $KeyPath)) { throw "SSH key file not found: $KeyPath" }
  $SshArgs += @("-i", $KeyPath)
  $ScpArgs += @("-i", $KeyPath)
}

$TmpTar = Join-Path $env:TEMP "vigilante-engine.tar.gz"
Write-Host "[1/3] Packaging engine/ bundle (excluding node_modules and coverage)..."
tar --exclude="node_modules" --exclude=".omega" --exclude="coverage" --exclude=".env" -czf $TmpTar -C $EngineDir .

try {
  Write-Host "[2/3] Uploading bundle and Ubuntu bootstrap script to $VpsHost..."
  & scp @ScpArgs $TmpTar "${VpsHost}:/tmp/vigilante-engine.tar.gz"
  if ($LASTEXITCODE -ne 0) { throw "scp upload of engine bundle failed." }

  & scp @ScpArgs $BootstrapScript "${VpsHost}:/tmp/bootstrap-ubuntu.sh"
  if ($LASTEXITCODE -ne 0) { throw "scp upload of bootstrap script failed." }

  Write-Host "[3/3] Running Option A bootstrap remotely on $VpsHost..."
  $RemoteCmd = "sed -i 's/\r$//' /tmp/bootstrap-ubuntu.sh && chmod +x /tmp/bootstrap-ubuntu.sh && TARGET_REPO='$TargetRepo' sudo -E bash /tmp/bootstrap-ubuntu.sh"
  & ssh @SshArgs $VpsHost $RemoteCmd
  if ($LASTEXITCODE -ne 0) { throw "Remote bootstrap failed." }
} finally {
  Remove-Item -Force -ErrorAction SilentlyContinue $TmpTar
}

$KeyHint = if ($KeyPath) { " -KeyPath '$KeyPath'" } else { "" }
Write-Host ""
Write-Host "Deployment finished. Next, open the Option A tunnel from another terminal:"
Write-Host "  .\scripts\tunnel-vps.ps1 -VpsHost $VpsHost$KeyHint"
