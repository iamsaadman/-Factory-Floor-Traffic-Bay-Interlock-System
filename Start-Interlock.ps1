$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js 20 or newer is required. Install Node.js, then double-click Start-Interlock.bat again.'
}
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw 'npm was not found. Reinstall Node.js with npm, then try again.'
}

$nodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($nodeMajor -lt 20) {
  throw 'Node.js 20 or newer is required.'
}

$port = 3001
if ($env:PORT) {
  $port = [int]$env:PORT
}
$url = "http://localhost:$port"
$portIsOpen = Test-NetConnection -ComputerName '127.0.0.1' -Port $port -InformationLevel Quiet -WarningAction SilentlyContinue
if ($portIsOpen) {
  $health = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 3
  if ($health.status -ne 'ok') {
    throw "Port $port is already in use by a different service."
  }
  Start-Process $url
  exit 0
}

if (-not (Test-Path (Join-Path $PSScriptRoot 'node_modules'))) {
  & npm.cmd ci
  if ($LASTEXITCODE -ne 0) {
    throw 'Dependency installation failed.'
  }
}

& npm.cmd run build
if ($LASTEXITCODE -ne 0) {
  throw 'The production build failed.'
}

$serverCommand = 'cd /d "' + $PSScriptRoot + '" && npm start'
Start-Process -FilePath $env:ComSpec -ArgumentList @('/k', $serverCommand) -PassThru | Out-Null

$ready = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
  if (Test-NetConnection -ComputerName '127.0.0.1' -Port $port -InformationLevel Quiet -WarningAction SilentlyContinue) {
    $health = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 3
    if ($health.status -eq 'ok') {
      $ready = $true
      break
    }
  }
  Start-Sleep -Seconds 1
}

if (-not $ready) {
  throw "The server did not become ready. Check the Factory Floor Interlock server window."
}

Start-Process $url
