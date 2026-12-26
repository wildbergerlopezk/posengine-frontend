function Quote-WindowsArgument([string]$Value) {
  if ($Value.Length -gt 0 -and $Value -notmatch '[\s"]') { return $Value }
  $builder = New-Object System.Text.StringBuilder
  [void]$builder.Append('"')
  $slashes = 0
  foreach ($character in $Value.ToCharArray()) {
    if ($character -eq '\') { $slashes++; continue }
    if ($character -eq '"') {
      [void]$builder.Append(('\' * (2 * $slashes + 1)))
      [void]$builder.Append('"')
      $slashes = 0
      continue
    }
    if ($slashes -gt 0) { [void]$builder.Append(('\' * $slashes)); $slashes = 0 }
    [void]$builder.Append($character)
  }
  if ($slashes -gt 0) { [void]$builder.Append(('\' * (2 * $slashes))) }
  [void]$builder.Append('"')
  return $builder.ToString()
}

function Invoke-PosEngineNative {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string[]]$Arguments,
    [hashtable]$Environment = @{},
    [int]$TimeoutSeconds = 120,
    [bool]$CaptureOutput = $true,
    [bool]$IncludeErrorOutput = $false
  )

  if ($TimeoutSeconds -lt 1) { throw 'Native process timeout must be positive.' }
  $processInfo = New-Object System.Diagnostics.ProcessStartInfo
  $processInfo.FileName = $Executable
  $processInfo.Arguments = (($Arguments | ForEach-Object { Quote-WindowsArgument $_ }) -join ' ')
  $processInfo.WorkingDirectory = (Split-Path -Parent $Executable)
  $processInfo.UseShellExecute = $false
  $processInfo.CreateNoWindow = $true
  $processInfo.RedirectStandardOutput = [bool]$CaptureOutput
  $processInfo.RedirectStandardError = [bool]$CaptureOutput
  foreach ($key in $Environment.Keys) {
    if ($null -eq $Environment[$key]) {
      [void]$processInfo.EnvironmentVariables.Remove([string]$key)
    } else {
      $processInfo.EnvironmentVariables[[string]$key] = [string]$Environment[$key]
    }
  }

  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $processInfo
  $toolName = Split-Path -Leaf $Executable
  $timer = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    if (-not $process.Start()) { throw "Unable to start PostgreSQL tool: $toolName" }
    $stdoutTask = $null
    $stderrTask = $null
    if ($CaptureOutput) {
      $stdoutTask = $process.StandardOutput.ReadToEndAsync()
      $stderrTask = $process.StandardError.ReadToEndAsync()
    }
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
      try { $process.Kill() } catch { }
      $null = $process.WaitForExit(5000)
      throw "PostgreSQL tool $toolName exceeded its $TimeoutSeconds second timeout."
    }
    $stdout = ''
    $stderr = ''
    if ($CaptureOutput) {
      if (-not [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($stdoutTask, $stderrTask), $TimeoutSeconds * 1000)) {
        throw "PostgreSQL tool $toolName did not close its output streams before the $TimeoutSeconds second timeout."
      }
      $stdout = $stdoutTask.GetAwaiter().GetResult()
      $stderr = $stderrTask.GetAwaiter().GetResult()
    }
    if ($process.ExitCode -ne 0) {
      $detail = ''
      if ($IncludeErrorOutput -and $stderr) {
        $detail = [System.Text.RegularExpressions.Regex]::Replace($stderr, '[\r\n\t]+', ' ').Trim()
        if ($detail.Length -gt 1200) { $detail = $detail.Substring(0, 1200) }
        $detail = " Diagnostic output: $detail"
      }
      throw "PostgreSQL tool $toolName failed with exit code $($process.ExitCode).$detail"
    }
    return $stdout
  } finally {
    $timer.Stop()
    $process.Dispose()
  }
}

function Test-PosEngineRobocopyExitCode([int]$ExitCode) {
  return $ExitCode -ge 0 -and $ExitCode -lt 8
}

function Get-PosEngineEnglishLocaleEnvironment {
  return @{
    LANG = 'en'
    LANGUAGE = $null
    LC_ALL = $null
    LC_MESSAGES = 'C'
    LC_COLLATE = $null
    LC_CTYPE = $null
    LC_MONETARY = $null
    LC_NUMERIC = $null
    LC_TIME = $null
  }
}

function ConvertFrom-PosEngineClusterIdentifierOutput([AllowEmptyString()][string]$Output) {
  $identifiers = @()
  foreach ($line in ($Output -split "`r?`n")) {
    if ($line -match '^Database system identifier:\s*([0-9]+)\s*$') {
      $identifiers += $Matches[1]
    } elseif ($line -match '^Database system identifier:') {
      throw 'pg_controldata returned a malformed database system identifier.'
    }
  }
  if ($identifiers.Count -ne 1) {
    throw 'pg_controldata must return exactly one English database system identifier.'
  }
  [uint64]$identifier = 0
  $valid = [uint64]::TryParse(
    $identifiers[0],
    [System.Globalization.NumberStyles]::None,
    [System.Globalization.CultureInfo]::InvariantCulture,
    [ref]$identifier
  )
  if (-not $valid -or $identifier -eq 0) {
    throw 'pg_controldata returned an invalid database system identifier.'
  }
  return $identifier.ToString([System.Globalization.CultureInfo]::InvariantCulture)
}

function Get-PosEngineClusterIdentifier {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$PgControlDataExecutable,
    [Parameter(Mandatory)][string]$DataDirectory,
    [ValidateRange(1, 3600)][int]$TimeoutSeconds = 120
  )
  $output = Invoke-PosEngineNative -Executable $PgControlDataExecutable -Arguments @('-D', $DataDirectory) `
    -Environment (Get-PosEngineEnglishLocaleEnvironment) -TimeoutSeconds $TimeoutSeconds
  return ConvertFrom-PosEngineClusterIdentifierOutput $output
}

function Assert-PosEngineDatabaseIdentityOutput {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][AllowEmptyString()][string]$Output,
    [Parameter(Mandatory)][string]$ExpectedDatabase,
    [Parameter(Mandatory)][string]$ExpectedUser,
    [Parameter(Mandatory)][ValidateRange(1, 65535)][int]$ExpectedPort
  )

  if ($Output -notmatch '\A(?<row>[^\r\n]+)(?:\r\n|\n)?\z') {
    throw 'psql identity output must contain exactly one non-empty row and no extra stdout messages.'
  }
  $fields = $Matches.row.Split([char]'|')
  if ($fields.Count -ne 4) { throw 'psql identity output must contain exactly four fields.' }
  if (-not [string]::Equals($fields[0], $ExpectedDatabase, [System.StringComparison]::Ordinal)) {
    throw 'PostgreSQL returned an unexpected current_database field.'
  }
  if (-not [string]::Equals($fields[1], $ExpectedUser, [System.StringComparison]::Ordinal)) {
    throw 'PostgreSQL returned an unexpected current_user field.'
  }
  if ($fields[2] -cne 'true') {
    throw 'PostgreSQL is not bound to the exact IPv4 loopback address 127.0.0.1/32.'
  }

  [uint16]$actualPort = 0
  $validPort = [uint16]::TryParse(
    $fields[3],
    [System.Globalization.NumberStyles]::None,
    [System.Globalization.CultureInfo]::InvariantCulture,
    [ref]$actualPort
  )
  if (-not $validPort -or $actualPort -ne $ExpectedPort) {
    throw 'PostgreSQL returned an unexpected inet_server_port field.'
  }
  return $true
}

function Get-PosEngineRuntimeInventory([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
    throw "PostgreSQL runtime directory is missing: $Path"
  }
  $normalizedRoot = [System.IO.Path]::GetFullPath($Path)
  $basePath = $normalizedRoot.TrimEnd('\') + '\'
  $fileSizes = @{}
  $byteCount = [long]0
  foreach ($filePath in [System.IO.Directory]::EnumerateFiles($normalizedRoot, '*', [System.IO.SearchOption]::AllDirectories)) {
    $normalizedFilePath = [System.IO.Path]::GetFullPath($filePath)
    if (-not $normalizedFilePath.StartsWith($basePath, [System.StringComparison]::OrdinalIgnoreCase)) {
      throw "PostgreSQL runtime file resolved outside its inventory root: $filePath"
    }
    $relativePath = $normalizedFilePath.Substring($basePath.Length)
    $file = [System.IO.FileInfo]::new($normalizedFilePath)
    $fileSizes[$relativePath] = [long]$file.Length
    $byteCount += $file.Length
  }
  $directories = @{}
  foreach ($directoryPath in [System.IO.Directory]::EnumerateDirectories($normalizedRoot, '*', [System.IO.SearchOption]::AllDirectories)) {
    $normalizedDirectoryPath = [System.IO.Path]::GetFullPath($directoryPath)
    if (-not $normalizedDirectoryPath.StartsWith($basePath, [System.StringComparison]::OrdinalIgnoreCase)) {
      throw "PostgreSQL runtime directory resolved outside its inventory root: $directoryPath"
    }
    $relativePath = $normalizedDirectoryPath.Substring($basePath.Length)
    $directories[$relativePath] = $true
  }
  return [pscustomobject]@{
    FileSizes = $fileSizes
    FileCount = $fileSizes.Count
    ByteCount = $byteCount
    Directories = $directories
    DirectoryCount = $directories.Count
  }
}

function Compare-PosEngineRuntimeInventory($SourceInventory, $DestinationInventory) {
  $missingFiles = @($SourceInventory.FileSizes.Keys | Where-Object { -not $DestinationInventory.FileSizes.ContainsKey($_) })
  $extraFiles = @($DestinationInventory.FileSizes.Keys | Where-Object { -not $SourceInventory.FileSizes.ContainsKey($_) })
  $wrongLengths = @($SourceInventory.FileSizes.Keys | Where-Object {
    $DestinationInventory.FileSizes.ContainsKey($_) -and $SourceInventory.FileSizes[$_] -ne $DestinationInventory.FileSizes[$_]
  })
  $missingDirectories = @($SourceInventory.Directories.Keys | Where-Object { -not $DestinationInventory.Directories.ContainsKey($_) })
  $extraDirectories = @($DestinationInventory.Directories.Keys | Where-Object { -not $SourceInventory.Directories.ContainsKey($_) })
  return [pscustomobject]@{
    Identical = -not ($missingFiles.Count -or $extraFiles.Count -or $wrongLengths.Count -or $missingDirectories.Count -or $extraDirectories.Count -or
      $SourceInventory.FileCount -ne $DestinationInventory.FileCount -or $SourceInventory.ByteCount -ne $DestinationInventory.ByteCount)
    MissingFiles = $missingFiles.Count
    ExtraFiles = $extraFiles.Count
    WrongLengths = $wrongLengths.Count
    MissingDirectories = $missingDirectories.Count
    ExtraDirectories = $extraDirectories.Count
    SourceFiles = $SourceInventory.FileCount
    DestinationFiles = $DestinationInventory.FileCount
    SourceBytes = $SourceInventory.ByteCount
    DestinationBytes = $DestinationInventory.ByteCount
    SourceDirectories = $SourceInventory.DirectoryCount
    DestinationDirectories = $DestinationInventory.DirectoryCount
  }
}

function Copy-PosEngineRuntime {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$LogPath,
    [ValidateRange(1, 3600)][int]$TimeoutSeconds = 900
  )

  if (-not (Test-Path -LiteralPath $Source -PathType Container)) {
    throw "Bundled PostgreSQL runtime is missing: $Source"
  }
  if (Test-Path -LiteralPath $Destination) {
    throw "PostgreSQL runtime destination already exists and was not overwritten: $Destination"
  }
  $logDirectory = Split-Path -Parent $LogPath
  if (-not (Test-Path -LiteralPath $logDirectory -PathType Container)) {
    throw "PostgreSQL runtime copy log directory is missing: $logDirectory"
  }

  $sourceInventory = Get-PosEngineRuntimeInventory $Source
  if ($sourceInventory.FileCount -eq 0) { throw 'Bundled PostgreSQL runtime contains no files.' }

  $robocopyPath = if ([System.Environment]::Is64BitOperatingSystem -and -not [System.Environment]::Is64BitProcess) {
    Join-Path $env:WINDIR 'Sysnative\robocopy.exe'
  } else {
    Join-Path $env:WINDIR 'System32\robocopy.exe'
  }
  if (-not (Test-Path -LiteralPath $robocopyPath -PathType Leaf)) {
    throw 'Windows robocopy.exe could not be located for the current process architecture.'
  }

  $arguments = '"{0}" "{1}" /E /COPY:DAT /DCOPY:DAT /R:2 /W:2 /XJ /NP /LOG:"{2}"' -f `
    [System.IO.Path]::GetFullPath($Source), [System.IO.Path]::GetFullPath($Destination), [System.IO.Path]::GetFullPath($LogPath)
  $processInfo = New-Object System.Diagnostics.ProcessStartInfo
  $processInfo.FileName = $robocopyPath
  $processInfo.Arguments = $arguments
  $processInfo.WorkingDirectory = [System.IO.Path]::GetFullPath($Source)
  $processInfo.UseShellExecute = $false
  $processInfo.CreateNoWindow = $true
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $processInfo
  $timer = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    if (-not $process.Start()) { throw 'Unable to start robocopy for the PostgreSQL runtime.' }
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
      try { $process.Kill() } catch { }
      $null = $process.WaitForExit(5000)
      throw "Robocopy exceeded its $TimeoutSeconds second timeout after $($timer.Elapsed.TotalSeconds.ToString('N2'))s. Copy log: $LogPath"
    }
    $exitCode = $process.ExitCode
  } finally {
    $timer.Stop()
    $process.Dispose()
  }

  if (-not (Test-PosEngineRobocopyExitCode $exitCode)) {
    $details = ''
    if (Test-Path -LiteralPath $LogPath -PathType Leaf) {
      $details = ((Get-Content -LiteralPath $LogPath -Tail 12) -join ' ')
      if ($details.Length -gt 1200) { $details = $details.Substring(0, 1200) }
    }
    throw ("Robocopy failed with exit code {0} after {1:N2}s. Copy log: {2}. {3}" -f $exitCode, $timer.Elapsed.TotalSeconds, $LogPath, $details)
  }

  $verificationTimer = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $destinationInventory = Get-PosEngineRuntimeInventory $Destination
    $comparison = Compare-PosEngineRuntimeInventory $sourceInventory $destinationInventory
    if (-not $comparison.Identical) {
      throw ('PostgreSQL runtime verification failed after {0:N2}s: missingFiles={1}, extraFiles={2}, wrongLengths={3}, missingDirectories={4}, extraDirectories={5}, sourceFiles={6}, destinationFiles={7}, sourceBytes={8}, destinationBytes={9}. Copy log: {10}' -f `
        $verificationTimer.Elapsed.TotalSeconds, $comparison.MissingFiles, $comparison.ExtraFiles, $comparison.WrongLengths,
        $comparison.MissingDirectories, $comparison.ExtraDirectories, $comparison.SourceFiles, $comparison.DestinationFiles,
        $comparison.SourceBytes, $comparison.DestinationBytes, $LogPath)
    }
  } finally {
    $verificationTimer.Stop()
  }

  return [pscustomobject]@{
    Method = 'robocopy'
    ExitCode = $exitCode
    CopySeconds = [math]::Round($timer.Elapsed.TotalSeconds, 2)
    VerificationSeconds = [math]::Round($verificationTimer.Elapsed.TotalSeconds, 2)
    SourceFiles = $sourceInventory.FileCount
    DestinationFiles = $destinationInventory.FileCount
    SourceBytes = $sourceInventory.ByteCount
    DestinationBytes = $destinationInventory.ByteCount
    SourceDirectories = $sourceInventory.DirectoryCount
    DestinationDirectories = $destinationInventory.DirectoryCount
    LogPath = $LogPath
  }
}

Export-ModuleMember -Function Invoke-PosEngineNative, Copy-PosEngineRuntime, Test-PosEngineRobocopyExitCode, `
  Get-PosEngineEnglishLocaleEnvironment, ConvertFrom-PosEngineClusterIdentifierOutput, Get-PosEngineClusterIdentifier, `
  Assert-PosEngineDatabaseIdentityOutput
