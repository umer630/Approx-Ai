# Approx voice worker for Windows (Plan A — Voice Rooms). Run in PowerShell from this folder:
#   powershell -ExecutionPolicy Bypass -File .\start-voice-worker.ps1
# It asks for the worker key once (hidden input, kept only for this window), checks the connection, then runs.
# Leave this window open while voice rooms are in use; close it (or press Ctrl+C) to stop the worker.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Node.js is not installed. Install it with:  winget install OpenJS.NodeJS.LTS   then open a new PowerShell window.'; exit 1 }
$major = [int]((node -v).TrimStart('v').Split('.')[0])
if ($major -lt 20) { Write-Host "Node.js $((node -v)) is too old; version 20 or newer is needed (winget upgrade OpenJS.NodeJS.LTS)."; exit 1 }
if (-not $env:APPROX_API_URL) { $env:APPROX_API_URL = 'https://approx-ai.vercel.app' }
if (-not $env:VOICE_WORKER_KEY) {
  $sec = Read-Host 'Paste the VOICE_WORKER_KEY (the same value saved on Vercel; input is hidden)' -AsSecureString
  $env:VOICE_WORKER_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}
if (-not (Test-Path node_modules)) { Write-Host 'Installing the worker (first run only)...'; npm ci --no-audit --no-fund }
Write-Host "Checking $env:APPROX_API_URL ..."
node index.mjs --check
if ($LASTEXITCODE -ne 0) { Write-Host 'Fix the problem above, then run this script again.'; exit 1 }
Write-Host 'Starting the voice worker. Keep this window open.'
node index.mjs
