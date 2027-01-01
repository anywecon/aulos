#Requires -Version 5.1
<#
.SYNOPSIS
  Builds, signs, verifies and collects an Aulos release. Owner-only: run it yourself in a
  PowerShell window.

.DESCRIPTION
  1. Gate: npm ci, typecheck, lint, unit tests and scripts/check-privacy.ps1.
  2. npm run android:prebuild (regenerates android/).
  3. Prompts for the keystore and key passwords (Tools/Signing.psm1; the keystore password is
     checked with `keytool -list -storepass:env` right after it is typed) and runs
     `gradlew --no-daemon lint assembleRelease` with them as the process-scoped environment
     variables AULOS_STORE_PASSWORD and AULOS_KEY_PASSWORD. They are removed when Gradle exits;
     nothing is written to disk. Press Enter at the key prompt to reuse the keystore password
     (PKCS12).
  4. scripts/release-apks.ps1: signature, certificate and versionCode checks, then
     dist/<version>/ with SHA256SUMS.txt.

  The keystore path and key alias are not secret. Gradle reads AULOS_STORE_FILE and
  AULOS_KEY_ALIAS from a Gradle property or the environment; when neither environment variable
  is set, this script sets them for the run to the keystore location of RELEASING.md.

  With -Play it builds the Google Play app bundle instead of the APKs: the same gate, then
  `gradlew lint bundleRelease -Paulos.playBundle=true`, signed with the separate upload key
  (AULOS_UPLOAD_STORE_FILE, AULOS_UPLOAD_KEY_ALIAS; default aulos-upload.jks, alias
  aulos-upload, next to the release keystore), then scripts/release-bundle.ps1, which writes
  dist/<version>/play/. The app signing key is not used. The prompts and the password check are
  the same; the variables are AULOS_UPLOAD_STORE_PASSWORD and AULOS_UPLOAD_KEY_PASSWORD.

  Agents and CI cannot run it: the signing prompts refuse non-interactive sessions.

.PARAMETER Play
  Builds the signed Google Play bundle (dist/<version>/play/) instead of the GitHub APKs.

.PARAMETER TlsProxy
  Behind a TLS-intercepting proxy whose root certificate is in the Windows certificate store:
  sets NODE_USE_SYSTEM_CA=1 (Node 24.6+ trusts the Windows store; TLS verification stays on)
  for npm and the Expo CLI and GRADLE_OPTS=-Djavax.net.ssl.trustStoreType=Windows-ROOT for
  Gradle, for this run only.

.EXAMPLE
  .\scripts\Build-Release.ps1

.EXAMPLE
  .\scripts\Build-Release.ps1 -TlsProxy

.EXAMPLE
  .\scripts\Build-Release.ps1 -Play
#>
param(
  [switch]$Play,
  [switch]$TlsProxy
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$keystores = Join-Path $env:USERPROFILE '.keystores\aulos'
if ($Play) {
  $build = @{
    Prefix = 'AULOS_UPLOAD_'; Label = 'Aulos upload'; Store = 'aulos-upload.jks'; Alias = 'aulos-upload'
    Tasks = @('lint', 'bundleRelease', '-Paulos.playBundle=true')
    Collect = 'release-bundle.ps1'
  }
}
else {
  $build = @{
    Prefix = 'AULOS_'; Label = 'Aulos'; Store = 'aulos-release.jks'; Alias = 'aulos'
    Tasks = @('lint', 'assembleRelease')
    Collect = 'release-apks.ps1'
  }
}
$storeFileName = "$($build.Prefix)STORE_FILE"
$keyAliasName = "$($build.Prefix)KEY_ALIAS"
$DefaultStoreFile = Join-Path $keystores $build.Store

# Fail before the long gate, not at the password prompt; Use-SigningSecrets checks again.
if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected -or $env:CLAUDECODE -or $env:CI) {
  throw 'Release signing is owner-only: run this script yourself in a PowerShell window.'
}

Import-Module (Join-Path $root 'Tools\Signing.psm1') -Force

function Invoke-Step([string]$Name, [scriptblock]$Command) {
  Write-Host "==> $Name" -ForegroundColor Cyan
  $global:LASTEXITCODE = 0
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$Name failed with exit code $LASTEXITCODE" }
}

# Non-secret variables this run sets, restored to their previous values at the end.
$runEnv = [ordered]@{}
if (-not [Environment]::GetEnvironmentVariable($storeFileName) -and (Test-Path -LiteralPath $DefaultStoreFile)) {
  $runEnv[$storeFileName] = $DefaultStoreFile
}
if (-not [Environment]::GetEnvironmentVariable($keyAliasName)) { $runEnv[$keyAliasName] = $build.Alias }
if ($TlsProxy) {
  # NODE_USE_SYSTEM_CA was added in Node 24.6.0 (.nvmrc pins Node 24).
  $nodeVersion = [version](node.exe -p 'process.versions.node')
  if ($nodeVersion -lt [version]'24.6.0') {
    throw "-TlsProxy needs Node 24.6.0 or later for NODE_USE_SYSTEM_CA (found $nodeVersion); see .nvmrc."
  }
  $runEnv['NODE_USE_SYSTEM_CA'] = '1'
  $runEnv['GRADLE_OPTS'] = '-Djavax.net.ssl.trustStoreType=Windows-ROOT'
}
$previousEnv = @{}
foreach ($name in $runEnv.Keys) {
  $previousEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
  [Environment]::SetEnvironmentVariable($name, $runEnv[$name], 'Process')
}

Push-Location $root
try {
  # The keystore password is checked with keytool as soon as it is typed, so a wrong one is
  # asked again there instead of failing after the Gradle build. The keystore and keytool are
  # checked now, before the gate. Gradle gets the checked path as a property (-PAULOS_STORE_FILE,
  # which wins over the environment), so it signs with the keystore that was checked.
  # Without the variable in the environment the path is unknown here and Gradle reports a
  # wrong password at the end.
  $keystoreCheck = @{}
  $storeFileProperty = @()
  $storeFileSetting = [Environment]::GetEnvironmentVariable($storeFileName)
  if ($storeFileSetting) {
    $storeFile = Resolve-KeystorePath -KeystorePath $storeFileSetting
    $null = Get-KeytoolPath
    $keystoreCheck['KeystorePath'] = $storeFile
    $storeFileProperty = @("-P$storeFileName=$storeFile")
  }
  else {
    Write-Warning "$storeFileName is not set: the keystore password is not checked before the build."
  }
  if ($Play -and -not (Get-Command bundletool -ErrorAction SilentlyContinue)) {
    throw 'bundletool was not found on PATH: scoop install bundletool'
  }

  Invoke-Step 'npm ci' { npm.cmd ci }
  Invoke-Step 'typecheck' { npm.cmd run typecheck }
  Invoke-Step 'lint' { npm.cmd run lint }
  Invoke-Step 'unit tests' { npm.cmd test -- --ci }
  Invoke-Step 'privacy check' { & (Join-Path $root 'scripts\check-privacy.ps1') }
  Invoke-Step 'prebuild' { npm.cmd run android:prebuild }

  Push-Location (Join-Path $root 'android')
  try {
    Use-SigningSecrets @keystoreCheck -Map ([ordered]@{
        "$($build.Prefix)STORE_PASSWORD" = "$($build.Label) keystore password"
        "$($build.Prefix)KEY_PASSWORD"   = "$($build.Label) key password (Enter = same as keystore)"
      }) -ScriptBlock {
      # No process may outlive the build with the passwords in its environment: --no-daemon
      # for Gradle, and one short-lived compiler process per Kotlin compilation instead of a
      # Kotlin daemon (in-process compilation runs out of Metaspace). Without the configuration
      # cache the signing values are never serialized to disk.
      $tasks = $build.Tasks
      Invoke-Step "gradlew $tasks" {
        .\gradlew.bat --no-daemon --no-configuration-cache '-Pkotlin.compiler.execution.strategy=out-of-process' @tasks @storeFileProperty
      }
    }
  }
  finally {
    Pop-Location
  }

  Invoke-Step 'verify and collect' { & (Join-Path $root "scripts\$($build.Collect)") -Root $root }
}
finally {
  Pop-Location
  foreach ($name in $previousEnv.Keys) {
    # [NullString]::Value removes the variable; $null would be passed as "" (see Signing.psm1).
    if ($null -eq $previousEnv[$name]) {
      [Environment]::SetEnvironmentVariable($name, [NullString]::Value, 'Process')
    }
    else {
      [Environment]::SetEnvironmentVariable($name, $previousEnv[$name], 'Process')
    }
  }
}
