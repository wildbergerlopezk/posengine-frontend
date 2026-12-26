param(
  [string]$InstallerDirectory = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$PostgresVersion = '18.6'
$ServiceName = 'PosEnginePostgres'
$ServiceAccount = 'NT AUTHORITY\NetworkService'
$DatabaseName = 'posengine'
$BootstrapRole = 'posengine_bootstrap'
$MigrationRole = 'posengine_migrator'
$RuntimeRole = 'posengine_runtime'
$Root = Join-Path $env:ProgramData 'PosEngine\postgres'
$DataDirectory = Join-Path $Root 'data'
$ManifestPath = Join-Path $Root 'installation.json'
$SecretsPath = Join-Path $Root 'secrets.dpapi'
$Entropy = [System.Text.Encoding]::UTF8.GetBytes('PosEngine/Desktop/Postgres/v1')
$InstallerSid = $null
$SystemSid = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$AdministratorsSid = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$NetworkServiceSid = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-20')
$BundledPgBin = Join-Path $PSScriptRoot '..\postgres\pgsql\bin'
$PgRuntimeDirectory = Join-Path $Root 'runtime\pgsql'
$PgBin = Join-Path $PgRuntimeDirectory 'bin'
$CommonDataDirectory = [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]::CommonApplicationData)
$ProvisionLogDirectory = Join-Path $CommonDataDirectory 'PosEngine\provision-diagnostics'
$ProvisionRunId = [guid]::NewGuid().ToString('N')
$ProvisionLogPath = Join-Path $ProvisionLogDirectory ("provision-postgres-{0}-{1}.log" -f [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'), $ProvisionRunId)
$FallbackProvisionLogPath = Join-Path ([System.IO.Path]::GetTempPath()) ("PosEngine-postgres-provisioning-{0}.log" -f $ProvisionRunId)
$script:ProvisionStage = 'PowerShell startup'
$script:ProvisionLogInitialized = $false

function Set-ProvisionStage([string]$Stage) {
  $script:ProvisionStage = $Stage
  Write-ProvisionLog "STAGE: $Stage"
}

function Get-SafeDiagnosticText([string]$Value) {
  $safe = [string]$Value
  foreach ($name in @('bootstrapPassword', 'migrationPassword', 'runtimePassword', 'secretObject')) {
    $variable = Get-Variable -Name $name -Scope Script -ErrorAction SilentlyContinue
    if ($variable -and $variable.Value) {
      $candidate = [string]$variable.Value
      if ($candidate.Length -ge 8) { $safe = $safe.Replace($candidate, '[REDACTED]') }
    }
  }
  $safe = [System.Text.RegularExpressions.Regex]::Replace(
    $safe, '(?i)\b(password|passwd|secret|token)\s*[:=]\s*[^\s;]+', '$1=[REDACTED]'
  )
  $safe = [System.Text.RegularExpressions.Regex]::Replace($safe, '[\r\n\t]+', ' ')
  if ($safe.Length -gt 1600) { $safe = $safe.Substring(0, 1600) }
  return $safe
}

function Initialize-ProvisionLog {
  if ($script:ProvisionLogInitialized) { return }
  try {
    [void](New-Item -ItemType Directory -Path $ProvisionLogDirectory -Force)
    $stream = [System.IO.File]::Open($ProvisionLogPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
    $stream.Dispose()
    $script:ProvisionLogInitialized = $true
  } catch {
    $script:ProvisionLogPath = $FallbackProvisionLogPath
    try {
      [System.IO.File]::WriteAllText($FallbackProvisionLogPath, "Persistent diagnostic log unavailable; fallback log selected.`r`n", [System.Text.UTF8Encoding]::new($false))
      $script:ProvisionLogInitialized = $true
    } catch { }
  }
}

function Write-ProvisionLog([string]$Message) {
  Initialize-ProvisionLog
  $line = '{0:u} run={1} stage="{2}" {3}{4}' -f [DateTime]::UtcNow, $ProvisionRunId, (Get-SafeDiagnosticText $script:ProvisionStage), (Get-SafeDiagnosticText $Message), [Environment]::NewLine
  try {
    [System.IO.File]::AppendAllText($ProvisionLogPath, $line, [System.Text.UTF8Encoding]::new($false))
  } catch {
    if ($ProvisionLogPath -ne $FallbackProvisionLogPath) {
      $script:ProvisionLogPath = $FallbackProvisionLogPath
      try { [System.IO.File]::AppendAllText($FallbackProvisionLogPath, $line, [System.Text.UTF8Encoding]::new($false)) } catch { }
    }
  }
}

function Write-ProvisionFailure([System.Management.Automation.ErrorRecord]$Record) {
  $source = 'unknown'
  $lineNumber = 0
  if ($Record.InvocationInfo) {
    if ($Record.InvocationInfo.ScriptName) { $source = [System.IO.Path]::GetFileName($Record.InvocationInfo.ScriptName) }
    $lineNumber = $Record.InvocationInfo.ScriptLineNumber
  }
  $frames = @()
  foreach ($frame in ($Record.ScriptStackTrace -split "`r?`n")) {
    if ($frame -match '^at (?<symbol>.+?), .*?[\\/](?<file>[^\\/]+): line (?<line>\d+)$') {
      $frames += ('{0}@{1}:{2}' -f $Matches.symbol, $Matches.file, $Matches.line)
    }
  }
  $message = Get-SafeDiagnosticText $Record.Exception.Message
  $exceptionType = $Record.Exception.GetType().FullName
  $frameText = if ($frames.Count) { $frames -join ' <- ' } else { 'unavailable' }
  $errorId = Get-SafeDiagnosticText $Record.FullyQualifiedErrorId
  Write-ProvisionLog ("FAILURE exceptionType={0} source={1} line={2} stack=`"{3}`" errorId=`"{4}`" message=`"{5}`"" -f $exceptionType, $source, $lineNumber, $frameText, $errorId, $message)
}

function Set-PrivateDirectoryAcl([string]$Path, [bool]$GrantNetworkServiceModify) {
  $acl = Get-Acl -LiteralPath $Path
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.Access)) { [void]$acl.RemoveAccessRuleAll($rule) }
  $inheritance = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
  $propagation = [System.Security.AccessControl.PropagationFlags]::None
  $allow = [System.Security.AccessControl.AccessControlType]::Allow
  foreach ($sid in @($SystemSid, $AdministratorsSid, $InstallerSid)) {
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
      $sid, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritance, $propagation, $allow
    ))
  }
  $rights = if ($GrantNetworkServiceModify) {
    [System.Security.AccessControl.FileSystemRights]::Modify
  } else {
    [System.Security.AccessControl.FileSystemRights]::ReadAndExecute
  }
  $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($NetworkServiceSid, $rights, $inheritance, $propagation, $allow))
  Set-Acl -LiteralPath $Path -AclObject $acl
}

function Set-PrivateFileAcl([string]$Path) {
  $acl = Get-Acl -LiteralPath $Path
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.Access)) { [void]$acl.RemoveAccessRuleAll($rule) }
  $allow = [System.Security.AccessControl.AccessControlType]::Allow
  $rights = [System.Security.AccessControl.FileSystemRights]::FullControl
  foreach ($sid in @($SystemSid, $AdministratorsSid, $InstallerSid)) {
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, $rights, $allow))
  }
  Set-Acl -LiteralPath $Path -AclObject $acl
}

function Write-DurableFile([string]$Path, [byte[]]$Bytes) {
  $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
  try {
    $stream.Write($Bytes, 0, $Bytes.Length)
    $stream.Flush($true)
  } finally {
    $stream.Dispose()
  }
}

function Assert-RestrictedAcl([string]$Path, [string[]]$AllowedSids, [string[]]$RequiredSids) {
  $acl = Get-Acl -LiteralPath $Path
  if (-not $acl.AreAccessRulesProtected) { throw "ACL inheritance is enabled for a private PosEngine path: $Path" }
  $allowed = @{}
  foreach ($sid in $AllowedSids) { $allowed[$sid] = $true }
  $present = @{}
  foreach ($rule in $acl.Access) {
    if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
    $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
    if (-not $allowed.ContainsKey($sid)) { throw "An unexpected Windows principal can access a private PosEngine path: $Path" }
    $present[$sid] = $true
  }
  foreach ($sid in $RequiredSids) {
    if (-not $present.ContainsKey($sid)) { throw "A required Windows principal is missing from the ACL: $Path" }
  }
}

function Invoke-Native([string]$Executable, [string[]]$Arguments, [hashtable]$Environment = @{}, [bool]$CaptureOutput = $true, [bool]$IncludeErrorOutput = $false, [int]$TimeoutSeconds = 120) {
  $timer = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $result = Invoke-PosEngineNative -Executable $Executable -Arguments $Arguments -Environment $Environment -TimeoutSeconds $TimeoutSeconds -CaptureOutput $CaptureOutput -IncludeErrorOutput $IncludeErrorOutput
    Write-ProvisionLog ("Process {0} completed in {1:N1}s." -f (Split-Path -Leaf $Executable), $timer.Elapsed.TotalSeconds)
    return $result
  } catch {
    Write-ProvisionLog ("Process {0} failed after {1:N1}s: {2}" -f (Split-Path -Leaf $Executable), $timer.Elapsed.TotalSeconds, $_.Exception.Message)
    throw
  } finally {
    $timer.Stop()
  }
}

function New-RandomSecret {
  $bytes = New-Object byte[] 48
  $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $generator.GetBytes($bytes) } finally { $generator.Dispose() }
  return [System.BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

function Get-FreeLoopbackPort {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  try { return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port } finally { $listener.Stop() }
}

function Assert-PosEngineDatabase([int]$Port, [string]$Password) {
  $passwordFile = Join-Path $Root 'identity-check.pgpass.tmp'
  try {
    [System.IO.File]::WriteAllText($passwordFile, "127.0.0.1:${Port}:${DatabaseName}:${RuntimeRole}:${Password}`n", [System.Text.UTF8Encoding]::new($false))
    Set-PrivateFileAcl $passwordFile
    $actual = Invoke-Native (Join-Path $PgBin 'psql.exe') @(
      '-X', '-w', '-A', '-t', '-F', '|', '-h', '127.0.0.1', '-p', [string]$Port,
      '-U', $RuntimeRole, '-d', $DatabaseName, '-c',
      "SELECT current_database(), current_user, (inet_server_addr() = inet '127.0.0.1/32')::text, inet_server_port()::text"
    ) @{ PGPASSFILE = $passwordFile }
    $null = Assert-PosEngineDatabaseIdentityOutput -Output $actual -ExpectedDatabase $DatabaseName -ExpectedUser $RuntimeRole -ExpectedPort $Port
  } finally {
    if (Test-Path -LiteralPath $passwordFile) { Remove-Item -LiteralPath $passwordFile -Force }
  }
}

function Read-ProtectedSecrets {
  Add-Type -AssemblyName System.Security
  $ciphertext = [System.IO.File]::ReadAllBytes($SecretsPath)
  $cleartext = [System.Security.Cryptography.ProtectedData]::Unprotect($ciphertext, $Entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  try { return ([System.Text.Encoding]::UTF8.GetString($cleartext) | ConvertFrom-Json) }
  finally { [Array]::Clear($cleartext, 0, $cleartext.Length) }
}

function Get-ClusterIdentifier([string]$PgData) {
  $timer = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $identifier = Get-PosEngineClusterIdentifier -PgControlDataExecutable (Join-Path $PgBin 'pg_controldata.exe') -DataDirectory $PgData
    Write-ProvisionLog ("pg_controldata returned a valid cluster identifier in {0:N2}s." -f $timer.Elapsed.TotalSeconds)
    return $identifier
  } catch {
    Write-ProvisionLog ("pg_controldata identity check failed after {0:N2}s: {1}" -f $timer.Elapsed.TotalSeconds, $_.Exception.Message)
    throw
  } finally {
    $timer.Stop()
  }
}

function Assert-ManagedInstallation {
  $manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
  if ($manifest.formatVersion -ne 1 -or $manifest.serviceName -ne $ServiceName -or
      $manifest.serviceAccount -ne $ServiceAccount -or $manifest.databaseName -ne $DatabaseName -or
      $manifest.postgresVersion -ne $PostgresVersion -or $manifest.dataDirectory -ne $DataDirectory -or
      $manifest.port -lt 1024 -or $manifest.port -gt 65535 -or
      $manifest.runtimeRole -ne $RuntimeRole -or $manifest.migrationRole -ne $MigrationRole) {
    throw 'The existing PosEngine PostgreSQL installation manifest is not recognized; data was left untouched.'
  }
  if ($manifest.installerUserSid -ne $InstallerSid.Value) {
    throw 'This installation is protected for a different Windows user. Run PosEngine using its original installation account.'
  }
  if (-not (Test-Path -LiteralPath $SecretsPath -PathType Leaf) -or
      -not (Test-Path -LiteralPath (Join-Path $DataDirectory 'PG_VERSION') -PathType Leaf) -or
      (Get-Content -LiteralPath (Join-Path $DataDirectory 'PG_VERSION') -Raw).Trim() -ne '18') {
    throw 'The existing PostgreSQL data directory or protected credentials failed validation; data was left untouched.'
  }
  $baseSids = @($InstallerSid.Value, $SystemSid.Value, $AdministratorsSid.Value)
  Set-ProvisionStage 'Validate private PostgreSQL directory ACLs'
  Assert-RestrictedAcl $Root (@($baseSids) + @($NetworkServiceSid.Value)) (@($baseSids) + @($NetworkServiceSid.Value))
  Assert-RestrictedAcl $DataDirectory (@($baseSids) + @($NetworkServiceSid.Value)) (@($baseSids) + @($NetworkServiceSid.Value))
  Assert-RestrictedAcl $SecretsPath $baseSids $baseSids
  Assert-RestrictedAcl (Join-Path $Root 'installation.json') $baseSids $baseSids
  Assert-RestrictedAcl $PgRuntimeDirectory (@($baseSids) + @($NetworkServiceSid.Value)) (@($baseSids) + @($NetworkServiceSid.Value))
  if ((Get-ClusterIdentifier $DataDirectory) -ne [string]$manifest.clusterIdentifier) {
    throw 'The PostgreSQL cluster identity differs from the installation manifest; data was left untouched.'
  }
  $service = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
  $expectedCtl = (Join-Path $PgBin 'pg_ctl.exe').ToLowerInvariant()
  $servicePath = [string]$service.PathName
  if (-not $service -or $service.StartName -ne $ServiceAccount -or
      -not $servicePath.ToLowerInvariant().Contains($expectedCtl) -or
      -not $servicePath.Contains($DataDirectory) -or
      $service.StartMode -ne 'Auto') {
    throw 'The existing Windows service does not match the PosEngine PostgreSQL installation; it was not changed.'
  }
  if ($service.State -ne 'Running') { Start-Service -Name $ServiceName -ErrorAction Stop }
  $ready = $false
  for ($attempt = 0; $attempt -lt 90; $attempt++) {
    $readyResult = Start-Process -FilePath (Join-Path $PgBin 'pg_isready.exe') -ArgumentList @('-h', '127.0.0.1', '-p', [string]$manifest.port, '-d', $DatabaseName) -NoNewWindow -Wait -PassThru
    if ($readyResult.ExitCode -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) { throw 'The existing PostgreSQL service did not become ready; the data was left untouched.' }
  $secrets = Read-ProtectedSecrets
  try { Assert-PosEngineDatabase ([int]$manifest.port) ([string]$secrets.runtimePassword) }
  finally { $secrets.runtimePassword = $null; $secrets.migrationPassword = $null }
  return $manifest
}

try {
  Set-ProvisionStage 'Resolve installer identity'
  $currentIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $InstallerSid = $currentIdentity.User
  $currentPrincipal = [System.Security.Principal.WindowsPrincipal]::new($currentIdentity)
  $isAdministrator = $currentPrincipal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
  $isSystem = $currentIdentity.User -eq $SystemSid
  $identityHasher = [System.Security.Cryptography.SHA256]::Create()
  try {
    $identityFingerprint = [System.BitConverter]::ToString($identityHasher.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($currentIdentity.User.Value))).Replace('-', '').Substring(0, 12)
  } finally { $identityHasher.Dispose() }
  Write-ProvisionLog ("START powershell={0} processBits={1} administrator={2} system={3} identityFingerprint={4} installerDirectory=`"{5}`" logPath=`"{6}`"" -f $PSVersionTable.PSVersion, ([IntPtr]::Size * 8), $isAdministrator, $isSystem, $identityFingerprint, $InstallerDirectory, $ProvisionLogPath)
  if (-not $isAdministrator) {
    throw 'The PostgreSQL Windows service requires an elevated installer. Run the PosEngine installer as an administrator.'
  }
  Set-ProvisionStage 'Secure persistent diagnostic log'
  if ([System.IO.Path]::GetFullPath([System.IO.Path]::GetDirectoryName($ProvisionLogPath)) -eq [System.IO.Path]::GetFullPath($ProvisionLogDirectory)) {
    Set-PrivateDirectoryAcl $ProvisionLogDirectory $false
    Set-PrivateFileAcl $ProvisionLogPath
  } else {
    Write-ProvisionLog 'Persistent log path is unavailable; retaining the per-user fallback log.'
  }
  Set-ProvisionStage 'Load native process helper'
  Import-Module (Join-Path $PSScriptRoot 'postgres-process.psm1') -Force
  if (Test-Path -LiteralPath $ManifestPath -PathType Leaf) {
    Set-ProvisionStage 'Validate existing managed installation'
    Write-ProvisionLog 'A managed manifest was found; validating the existing installation.'
    foreach ($binary in @('postgres.exe', 'initdb.exe', 'pg_ctl.exe', 'psql.exe', 'pg_dump.exe', 'pg_restore.exe', 'pg_isready.exe', 'pg_controldata.exe')) {
      if (-not (Test-Path -LiteralPath (Join-Path $PgBin $binary) -PathType Leaf)) { throw "The installed PostgreSQL runtime is incomplete: $binary" }
    }
    $versionText = Invoke-Native (Join-Path $PgBin 'postgres.exe') @('--version')
    if ($versionText -notmatch "PostgreSQL\) $([regex]::Escape($PostgresVersion))(?:\s|$)") { throw 'The installed PostgreSQL runtime version differs from the manifest.' }
    $null = Assert-ManagedInstallation
    exit 0
  }
  Set-ProvisionStage 'Check for existing PostgreSQL data and service'
  if (Test-Path -LiteralPath $Root) {
    throw 'The PosEngine PostgreSQL directory already exists without a valid manifest. No files or permissions were changed.'
  }
  if (Test-Path -LiteralPath $DataDirectory) {
    throw 'PGDATA already exists without a valid PosEngine manifest. It was not initialized, replaced, or modified.'
  }
  if (Get-CimInstance Win32_Service -Filter "Name='$ServiceName'") {
    throw 'The PosEngine PostgreSQL service name already exists without a valid PosEngine manifest. The service was not changed.'
  }
  if (Test-Path -LiteralPath (Join-Path $Root 'runtime')) {
    throw 'A PostgreSQL runtime directory already exists without a valid PosEngine manifest. It was not overwritten.'
  }
  Set-ProvisionStage 'Validate bundled PostgreSQL binaries and version'
  foreach ($binary in @('postgres.exe', 'initdb.exe', 'pg_ctl.exe', 'psql.exe', 'pg_dump.exe', 'pg_restore.exe', 'pg_isready.exe', 'pg_controldata.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $BundledPgBin $binary) -PathType Leaf)) { throw "Bundled PostgreSQL binary is missing: $binary" }
  }
  $requiredVcRuntimeFiles = @('msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll')
  $missingVcRuntimeFiles = @($requiredVcRuntimeFiles | Where-Object { -not (Test-Path -LiteralPath (Join-Path $BundledPgBin $_) -PathType Leaf) })
  if ($missingVcRuntimeFiles.Count -gt 0) {
    throw "The bundled PostgreSQL runtime is missing required app-local Microsoft VC runtime files: $($missingVcRuntimeFiles -join ', ')."
  }
  $bundledVersion = Invoke-Native (Join-Path $BundledPgBin 'postgres.exe') @('--version')
  if ($bundledVersion -notmatch "PostgreSQL\) $([regex]::Escape($PostgresVersion))(?:\s|$)") { throw 'The bundled PostgreSQL version does not match the pinned package.' }
  Set-ProvisionStage 'Check free disk space'
  $drive = [System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($Root))
  if ($drive.AvailableFreeSpace -lt 2GB) { throw 'At least 2 GB of free space is required to initialize PostgreSQL.' }

  Set-ProvisionStage 'Create and secure PostgreSQL root'
  New-Item -ItemType Directory -Path $Root -Force | Out-Null
  Set-PrivateDirectoryAcl $Root $false
  Set-ProvisionStage 'Copy PostgreSQL runtime'
  New-Item -ItemType Directory -Path (Split-Path -Parent $PgRuntimeDirectory) -Force | Out-Null
  $runtimeCopyLogPath = Join-Path $ProvisionLogDirectory ("runtime-copy-{0}.log" -f $ProvisionRunId)
  $runtimeCopy = Copy-PosEngineRuntime -Source (Join-Path $PSScriptRoot '..\postgres\pgsql') -Destination $PgRuntimeDirectory -LogPath $runtimeCopyLogPath
  Write-ProvisionLog ("Runtime copy complete and verified: method={0} robocopyExitCode={1} copySeconds={2:N2} verifySeconds={3:N2} sourceFiles={4} destinationFiles={5} sourceBytes={6} destinationBytes={7} sourceDirectories={8} destinationDirectories={9} robocopyLog=`"{10}`"" -f `
    $runtimeCopy.Method, $runtimeCopy.ExitCode, $runtimeCopy.CopySeconds, $runtimeCopy.VerificationSeconds, $runtimeCopy.SourceFiles,
    $runtimeCopy.DestinationFiles, $runtimeCopy.SourceBytes, $runtimeCopy.DestinationBytes, $runtimeCopy.SourceDirectories, $runtimeCopy.DestinationDirectories, $runtimeCopy.LogPath)
  Set-ProvisionStage 'Secure PostgreSQL runtime ACL'
  $runtimeAclTimer = [System.Diagnostics.Stopwatch]::StartNew()
  Set-PrivateDirectoryAcl $PgRuntimeDirectory $false
  $runtimeAclTimer.Stop()
  Write-ProvisionLog ("PostgreSQL runtime ACL applied in {0:N2}s." -f $runtimeAclTimer.Elapsed.TotalSeconds)
  Set-ProvisionStage 'Create and secure PostgreSQL data directory'
  New-Item -ItemType Directory -Path $DataDirectory | Out-Null
  Set-PrivateDirectoryAcl $DataDirectory $true

  Set-ProvisionStage 'Select loopback port and generate bootstrap credentials'
  $port = Get-FreeLoopbackPort
  Write-ProvisionLog "Initializing a new PostgreSQL $PostgresVersion cluster on loopback port $port."
  $bootstrapPassword = New-RandomSecret
  $migrationPassword = New-RandomSecret
  $runtimePassword = New-RandomSecret
  $temporaryFiles = @(
    (Join-Path $Root 'initdb-password.tmp'),
    (Join-Path $Root 'bootstrap.pgpass.tmp'),
    (Join-Path $Root 'create-roles.sql.tmp'),
    (Join-Path $Root 'grant-runtime.sql.tmp'),
    (Join-Path $Root 'migrator.pgpass.tmp')
  )
  $seedDumpPath = $null
  $InstallerDirectory = ([string]$InstallerDirectory).Trim().Trim('"')
  if (-not [string]::IsNullOrWhiteSpace($InstallerDirectory)) {
    foreach ($candidateName in @('posengine-seed.dump', 'posengine_backup.dump')) {
      $candidatePath = Join-Path $InstallerDirectory $candidateName
      if (Test-Path -LiteralPath $candidatePath -PathType Leaf) {
        $seedDumpPath = $candidatePath
        break
      }
    }
  }
  if ($seedDumpPath) {
    Set-ProvisionStage 'Verify pendrive seed dump archive'
    Write-ProvisionLog "Seed dump detected next to installer: $seedDumpPath"
    Invoke-Native (Join-Path $PgBin 'pg_restore.exe') @('--list', $seedDumpPath) @{} $true $true 120 | Out-Null
  }
  $secretsTemporary = Join-Path $Root 'secrets.dpapi.tmp'
  $postgresStarted = $false
  try {
    Set-ProvisionStage 'Write and secure temporary initdb password file'
    [System.IO.File]::WriteAllText($temporaryFiles[0], $bootstrapPassword + "`n", [System.Text.UTF8Encoding]::new($false))
    Set-PrivateFileAcl $temporaryFiles[0]
    Set-ProvisionStage 'Initialize PostgreSQL cluster with initdb'
    Invoke-Native (Join-Path $PgBin 'initdb.exe') @(
      '--username', $BootstrapRole, '--pwfile', $temporaryFiles[0], '--encoding', 'UTF8',
      '--auth-host', 'scram-sha-256', '--auth-local', 'scram-sha-256', '-D', $DataDirectory
    ) @{} $true $true | Out-Null
    Set-ProvisionStage 'Write PostgreSQL loopback and logging configuration'
    Add-Content -LiteralPath (Join-Path $DataDirectory 'postgresql.conf') -Encoding ASCII -Value @(
      "listen_addresses = '127.0.0.1'",
      "port = $port",
      "password_encryption = 'scram-sha-256'",
      "logging_collector = on",
      "log_directory = 'log'",
      "log_filename = 'postgres-%Y-%m-%d_%H%M%S.log'"
    )
    $temporaryFiles[0] | Remove-Item -Force

    Set-ProvisionStage 'Start temporary PostgreSQL with pg_ctl'
    Invoke-Native (Join-Path $PgBin 'pg_ctl.exe') @('-D', $DataDirectory, '-l', (Join-Path $Root 'postgres-bootstrap.log'), '-o', "-h 127.0.0.1 -p $port", '-w', '-t', '90', 'start') @{} $false | Out-Null
    $postgresStarted = $true
    Write-ProvisionLog 'Temporary PostgreSQL bootstrap server is ready; creating application roles and database.'
    Set-ProvisionStage 'Write temporary credentials and role creation SQL'
    [System.IO.File]::WriteAllText($temporaryFiles[1], "127.0.0.1:${port}:*:${BootstrapRole}:${bootstrapPassword}`n", [System.Text.UTF8Encoding]::new($false))
    Set-PrivateFileAcl $temporaryFiles[1]
    [System.IO.File]::WriteAllText($temporaryFiles[2], @"
CREATE ROLE $MigrationRole LOGIN PASSWORD '$migrationPassword';
CREATE ROLE $RuntimeRole LOGIN PASSWORD '$runtimePassword';
CREATE DATABASE $DatabaseName OWNER $MigrationRole;
"@, [System.Text.UTF8Encoding]::new($false))
    Set-PrivateFileAcl $temporaryFiles[2]
    $pgpassEnvironment = @{ PGPASSFILE = $temporaryFiles[1] }
    Set-ProvisionStage 'Create application roles and database with psql'
    Invoke-Native (Join-Path $PgBin 'psql.exe') @('-X', '-h', '127.0.0.1', '-p', [string]$port, '-U', $BootstrapRole, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', $temporaryFiles[2]) $pgpassEnvironment | Out-Null

    if ($seedDumpPath) {
      Set-ProvisionStage 'Restore initial seed database from installer media'
      [System.IO.File]::WriteAllText($temporaryFiles[4], "127.0.0.1:${port}:${DatabaseName}:${MigrationRole}:${migrationPassword}`n", [System.Text.UTF8Encoding]::new($false))
      Set-PrivateFileAcl $temporaryFiles[4]
      Invoke-Native (Join-Path $PgBin 'pg_restore.exe') @(
        '--exit-on-error', '--no-owner', '--no-acl', '--schema=public',
        '-h', '127.0.0.1', '-p', [string]$port, '-U', $MigrationRole, '-d', $DatabaseName, $seedDumpPath
      ) @{ PGPASSFILE = $temporaryFiles[4] } $true $true 600 | Out-Null
      Write-ProvisionLog 'Initial public schema and data restored cleanly from seed dump.'
      $seedUploadsSource = Join-Path $InstallerDirectory 'seed-uploads'
      if (Test-Path -LiteralPath $seedUploadsSource -PathType Container) {
        Set-ProvisionStage 'Stage seed product images'
        $seedUploadsDestination = Join-Path (Split-Path -Parent $Root) 'seed-uploads'
        New-Item -ItemType Directory -Path $seedUploadsDestination -Force | Out-Null
        Copy-Item -Path (Join-Path $seedUploadsSource '*') -Destination $seedUploadsDestination -Recurse -Force
        Write-ProvisionLog 'Seed product images staged for first launch.'
      }
    }

    Set-ProvisionStage 'Write runtime database grants SQL'
    [System.IO.File]::WriteAllText($temporaryFiles[3], @"
GRANT CONNECT ON DATABASE $DatabaseName TO $RuntimeRole;
GRANT USAGE ON SCHEMA public TO $RuntimeRole;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO $RuntimeRole;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO $RuntimeRole;
ALTER DEFAULT PRIVILEGES FOR ROLE $MigrationRole IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO $RuntimeRole;
ALTER DEFAULT PRIVILEGES FOR ROLE $MigrationRole IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO $RuntimeRole;
ALTER ROLE $BootstrapRole NOLOGIN;
"@, [System.Text.UTF8Encoding]::new($false))
    Set-PrivateFileAcl $temporaryFiles[3]
    Set-ProvisionStage 'Apply runtime database grants with psql'
    Invoke-Native (Join-Path $PgBin 'psql.exe') @('-X', '-h', '127.0.0.1', '-p', [string]$port, '-U', $BootstrapRole, '-d', $DatabaseName, '-v', 'ON_ERROR_STOP=1', '-f', $temporaryFiles[3]) $pgpassEnvironment | Out-Null

    Set-ProvisionStage 'Read cluster identifier and stop bootstrap server'
    $systemIdentifier = Get-ClusterIdentifier $DataDirectory
    Add-Content -LiteralPath (Join-Path $DataDirectory 'postgresql.conf') -Encoding ASCII -Value "cluster_name = 'PosEngine-$systemIdentifier'"
    Invoke-Native (Join-Path $PgBin 'pg_ctl.exe') @('-D', $DataDirectory, '-m', 'fast', '-w', '-t', '90', 'stop') @{} $false | Out-Null
    $postgresStarted = $false
    Write-ProvisionLog 'Temporary PostgreSQL bootstrap server stopped cleanly.'

    Set-ProvisionStage 'Protect credentials with current-user DPAPI'
    Add-Type -AssemblyName System.Security
    $secretObject = @{ migrationPassword = $migrationPassword; runtimePassword = $runtimePassword } | ConvertTo-Json -Compress
    $secretBytes = [System.Text.Encoding]::UTF8.GetBytes($secretObject)
    $protectedBytes = [System.Security.Cryptography.ProtectedData]::Protect($secretBytes, $Entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    Write-DurableFile $secretsTemporary $protectedBytes
    Move-Item -LiteralPath $secretsTemporary -Destination $SecretsPath
    Set-PrivateFileAcl $SecretsPath

    Set-ProvisionStage 'Register PostgreSQL Windows service'
    Invoke-Native (Join-Path $PgBin 'pg_ctl.exe') @(
      'register', '-N', $ServiceName, '-D', $DataDirectory, '-U', $ServiceAccount, '-S', 'auto',
      '-e', 'PosEnginePostgreSQL', '-o', "-h 127.0.0.1 -p $port"
    ) @{} $true $true | Out-Null
    Set-ProvisionStage 'Start PostgreSQL Windows service'
    Start-Service -Name $ServiceName -ErrorAction Stop
    Write-ProvisionLog 'Registered and started the PostgreSQL Windows service.'
    Set-ProvisionStage 'Wait for PostgreSQL service readiness'
    $ready = $false
    for ($attempt = 0; $attempt -lt 90; $attempt++) {
      $readyResult = Start-Process -FilePath (Join-Path $PgBin 'pg_isready.exe') -ArgumentList @('-h', '127.0.0.1', '-p', [string]$port, '-d', $DatabaseName) -NoNewWindow -Wait -PassThru
      if ($readyResult.ExitCode -eq 0) { $ready = $true; break }
      Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'The PostgreSQL service did not become ready on its persisted loopback port.' }
    Set-ProvisionStage 'Verify application database credentials and identity'
    Assert-PosEngineDatabase $port $runtimePassword

    Set-ProvisionStage 'Write installation manifest'
    $manifest = @{
      formatVersion = 1; product = 'PosEngine'; postgresVersion = $PostgresVersion
      serviceName = $ServiceName; serviceAccount = $ServiceAccount; serviceStartMode = 'Auto'
      dataDirectory = $DataDirectory; databaseName = $DatabaseName; port = $port
      clusterIdentifier = $systemIdentifier; migrationRole = $MigrationRole; runtimeRole = $RuntimeRole
      credentialProtection = 'DPAPI_CurrentUser'; installerUserSid = $InstallerSid.Value
    } | ConvertTo-Json -Compress
    $manifestTemporary = "$ManifestPath.tmp"
    Write-DurableFile $manifestTemporary ([System.Text.UTF8Encoding]::new($false).GetBytes($manifest))
    Set-PrivateFileAcl $manifestTemporary
    [System.IO.File]::Move($manifestTemporary, $ManifestPath)
    Write-ProvisionLog 'PostgreSQL provisioning completed and installation manifest was committed.'
  } finally {
    if ($postgresStarted) {
      try { Invoke-Native (Join-Path $PgBin 'pg_ctl.exe') @('-D', $DataDirectory, '-m', 'fast', '-w', '-t', '30', 'stop') | Out-Null } catch { }
    }
    foreach ($file in $temporaryFiles) { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force } }
    if (Test-Path -LiteralPath $secretsTemporary) { Remove-Item -LiteralPath $secretsTemporary -Force }
    if ($secretBytes) { [Array]::Clear($secretBytes, 0, $secretBytes.Length) }
    $secretObject = $null; $secretBytes = $null; $protectedBytes = $null
    $bootstrapPassword = $null; $migrationPassword = $null; $runtimePassword = $null
  }
  exit 0
} catch {
  $failureRecord = $_
  Write-ProvisionFailure $failureRecord
  $safeMessage = Get-SafeDiagnosticText $failureRecord.Exception.Message
  [Console]::Error.WriteLine("PosEngine PostgreSQL setup failed at stage '$script:ProvisionStage'. Existing data was not overwritten. $safeMessage Diagnostic log: $ProvisionLogPath")
  exit 1
}
