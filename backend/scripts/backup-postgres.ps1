<#
.SYNOPSIS
  PosEngine PostgreSQL Backup & Restore Verification Script for Windows.

.DESCRIPTION
  Creates a custom-format PostgreSQL dump via pg_dump.exe, verifies the archive
  catalog via pg_restore.exe --list, writes a SHA-256 checksum sidecar file,
  optionally performs a full restore check into an isolated scratch database,
  and prunes expired dumps while keeping at least -MinKeep newest backups.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$DatabaseUrl,

  [string]$BackupDir = ".\backups",

  [string]$PgBinDir = "",

  [int]$RetentionDays = 14,

  [int]$MinKeep = 5,

  [string]$VerifyRestoreUrl = ""
)

$ErrorActionPreference = "Stop"

function Resolve-PgTool([string]$ToolName) {
  if ($PgBinDir -and $PgBinDir.Trim() -ne "") {
    $candidate = Join-Path $PgBinDir $ToolName
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      return $candidate
    }
    throw "Required tool '$ToolName' not found in PgBinDir '$PgBinDir'."
  }
  $cmd = Get-Command $ToolName -ErrorAction SilentlyContinue
  if ($null -eq $cmd) {
    throw "Required tool '$ToolName' not found in PATH. Specify -PgBinDir."
  }
  return $cmd.Source
}

$pgDump = Resolve-PgTool "pg_dump.exe"
$pgRestore = Resolve-PgTool "pg_restore.exe"

if (-not (Test-Path -LiteralPath $BackupDir -PathType Container)) {
  New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$targetFile = Join-Path $BackupDir "posengine_$timestamp.dump"
$tmpFile = "$targetFile.tmp"

try {
  Write-Host "[backup] Dumping database to $targetFile..."
  & $pgDump --format=custom --compress=6 --no-owner --no-privileges --file="$tmpFile" "$DatabaseUrl"
  if ($LASTEXITCODE -ne 0) {
    throw "pg_dump.exe failed with exit code $LASTEXITCODE."
  }

  Write-Host "[backup] Verifying archive catalog with pg_restore.exe --list..."
  $catalog = & $pgRestore --list "$tmpFile"
  if ($LASTEXITCODE -ne 0) {
    throw "pg_restore.exe --list failed with exit code $LASTEXITCODE."
  }
  $entryCount = ($catalog | Where-Object { $_ -and -not $_.StartsWith(";") }).Count
  if ($entryCount -lt 1) {
    throw "Backup verification failed: archive catalog is empty."
  }

  Move-Item -LiteralPath $tmpFile -Destination $targetFile -Force

  $hash = (Get-FileHash -LiteralPath $targetFile -Algorithm SHA256).Hash.ToLowerInvariant()
  $sidecarPath = "$targetFile.sha256"
  "$hash  $(Split-Path -Leaf $targetFile)" | Set-Content -LiteralPath $sidecarPath -Encoding Ascii

  Write-Host "[backup] Archive verified ($entryCount catalog entries, sha256=$hash)."

  if ($VerifyRestoreUrl -and $VerifyRestoreUrl.Trim() -ne "") {
    Write-Host "[backup] Running full restore verification into scratch target..."
    & $pgRestore --clean --if-exists --no-owner --no-privileges --dbname="$VerifyRestoreUrl" "$targetFile"
    if ($LASTEXITCODE -ne 0) {
      throw "Full restore verification failed with exit code $LASTEXITCODE."
    }
    Write-Host "[backup] Full restore verification succeeded."
  }

  $allDumps = Get-ChildItem -LiteralPath $BackupDir -Filter "posengine_*.dump" -File |
    Sort-Object LastWriteTimeUtc -Descending
  if ($allDumps.Count -gt $MinKeep) {
    $cutoff = (Get-Date).ToUniversalTime().AddDays(-$RetentionDays)
    for ($i = $MinKeep; $i -lt $allDumps.Count; $i++) {
      $candidate = $allDumps[$i]
      if ($candidate.LastWriteTimeUtc -lt $cutoff) {
        Write-Host "[backup] Pruning expired backup: $($candidate.FullName)"
        Remove-Item -LiteralPath $candidate.FullName -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath "$($candidate.FullName).sha256" -Force -ErrorAction SilentlyContinue
      }
    }
  }

  Write-Host "[backup] Completed successfully: $targetFile"
} finally {
  if (Test-Path -LiteralPath $tmpFile -PathType Leaf) {
    Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
  }
}
