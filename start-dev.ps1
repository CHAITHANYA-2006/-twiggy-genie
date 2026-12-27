# Twiggy Genie — Start isolated PostgreSQL (5433), Backend (3000), and Frontend (5173)
$ErrorActionPreference = "Stop"

$pgBin = "C:\Program Files\PostgreSQL\16\bin"
$pgData = Join-Path $PSScriptRoot ".pgdata"
$pgLog = Join-Path $pgData "postgres.log"

if (-not (Test-Path $pgData)) {
    throw "Isolated PostgreSQL cluster not found at $pgData. See README.md for initialization."
}

& "$pgBin\pg_isready.exe" -h 127.0.0.1 -p 5433 -q
if ($LASTEXITCODE -ne 0) {
    Write-Host "Starting isolated PostgreSQL 16 cluster on 127.0.0.1:5433..."
    & "$pgBin\pg_ctl.exe" -D $pgData -l $pgLog -w start
} else {
    Write-Host "PostgreSQL 16 already running on 127.0.0.1:5433."
}

Write-Host "Starting backend (http://localhost:3000) and frontend (http://localhost:5173)..."
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$PSScriptRoot'; npm.cmd run dev:backend"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$PSScriptRoot'; npm.cmd run dev:frontend"
Write-Host "Twiggy Genie is launching. Open http://localhost:5173 in your browser."
