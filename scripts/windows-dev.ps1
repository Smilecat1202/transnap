<#
.SYNOPSIS
  Pull the latest code and run Transnap on Windows while capturing a log.

.DESCRIPTION
  One command to: git pull, install frontend dependencies, then run
  `pnpm tauri dev`. Every line is teed to a timestamped log file so a failure
  can be copied and shared. Use -Release to build the installer bundle instead.

.PARAMETER Release
  Build the release bundle rather than running the development server.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows-dev.ps1
#>
[CmdletBinding()]
param(
  [switch]$Release
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$LogDir = Join-Path $Root 'logs'
if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Path $LogDir | Out-Null
}
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Log = Join-Path $LogDir "windows-$Stamp.log"

function Write-Step($Message) {
  Write-Host "==> $Message" -ForegroundColor Cyan
}

Write-Step 'git pull'
git pull

Write-Step 'pnpm install'
pnpm install

# pnpm/tauri write their banner and progress to stderr. Under the strict
# ErrorActionPreference='Stop' above, PowerShell wraps those stderr lines into
# terminating RemoteException records and kills the run before compilation.
# Relax the preference and stringify every record so the merged stream is plain
# text (still tee-ed to the log) instead of error records.
$ErrorActionPreference = 'Continue'
if ($Release) {
  Write-Step "tauri build (log: $Log)"
  pnpm tauri build 2>&1 | ForEach-Object { $_.ToString() } | Tee-Object -FilePath $Log
} else {
  Write-Step "tauri dev (log: $Log)"
  pnpm tauri dev 2>&1 | ForEach-Object { $_.ToString() } | Tee-Object -FilePath $Log
}

Write-Host "Log saved to: $Log" -ForegroundColor Green
