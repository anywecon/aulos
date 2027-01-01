<#
.SYNOPSIS
  Verifies the Google Play app bundle and collects it in dist/<version>/play/.

.DESCRIPTION
  Run after `gradlew bundleRelease -Paulos.playBundle=true` (RELEASING.md). It checks:
    - bundletool validates the bundle;
    - package, versionName and versionCode match app.config.ts (base + PLAY_DIGIT);
    - the bundle holds native code for exactly the ABIs of app.config.ts;
    - 16 KB pages: BundleConfig asks for PAGE_ALIGNMENT_16K, and every LOAD segment of every
      64-bit library is aligned to at least 16 KB (read from the ELF headers);
    - signature: valid, by one certificate that is neither the Aulos app signing certificate nor
      the SDK's debug certificate. Its SHA-256 is printed: compare it with the upload key
      certificate shown in Play Console.
  Then it copies the bundle to dist/<version>/play/aulos-<version>.aab with SHA256SUMS.txt.
  Prints no secrets; needs no keystore password.

  Needs bundletool on PATH (`scoop install bundletool`) and a JDK (JAVA_HOME or PATH).

.PARAMETER Unsigned
  For a bundle built with -Paulos.unsignedRelease=true: checks that it is unsigned, runs every
  other check and copies nothing.

.EXAMPLE
  .\scripts\release-bundle.ps1 -Unsigned
#>
param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [switch]$Unsigned
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Package = 'com.anywecon.aulos'
# Certificate of the app signing key (RELEASING.md): Play holds that key, the bundle must not be
# signed with it.
$AppCertificate = 'e4126faaacf8c7a8db989e0d7e87c45050408a99dcf6c15e1094b2581c4edca1'
$PageSize = 16384
$Abis64 = @('arm64-v8a', 'x86_64')

function Get-JdkTool([string]$Name) {
  if ($env:JAVA_HOME) {
    $candidate = Join-Path $env:JAVA_HOME "bin\$Name.exe"
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $command) { throw "$Name was not found: set JAVA_HOME to a JDK." }
  return $command.Source
}

function Invoke-Tool([string]$Path, [string[]]$Arguments) {
  # The tools write notes to stderr; Windows PowerShell would turn that into a terminating error.
  $ErrorActionPreference = 'Continue'
  $output = & $Path @Arguments 2>&1 | ForEach-Object { "$_" }
  # Scoop's bundletool shim always exits 0, so its error line counts too.
  if ($LASTEXITCODE -ne 0 -or $output -match '^\[BT:[^\]]*\] Error') { throw "$(Split-Path -Leaf $Path) $($Arguments[0]) failed: $($output -join "`n")" }
  return @($output)
}

function Read-ConfigValue([string]$Pattern) {
  $match = Select-String -Path (Join-Path $Root 'app.config.ts') -Pattern $Pattern | Select-Object -First 1
  if (-not $match) { throw "app.config.ts: no match for $Pattern" }
  return $match.Matches[0].Groups[1].Value
}

function Get-Sha256([string]$Path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($Path)
  try { return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $sha.Dispose() }
}

# Smallest p_align of the LOAD segments of a little-endian ELF64 library.
function Get-LoadAlignment([byte[]]$Elf, [string]$Name) {
  if ($Elf.Length -lt 64 -or [BitConverter]::ToUInt32($Elf, 0) -ne 0x464C457F) { throw "${Name}: not an ELF file" }
  if ($Elf[4] -ne 2 -or $Elf[5] -ne 1) { throw "${Name}: not a little-endian ELF64 file" }
  $offset = [BitConverter]::ToUInt64($Elf, 32)
  $size = [BitConverter]::ToUInt16($Elf, 54)
  $count = [BitConverter]::ToUInt16($Elf, 56)
  $alignments = for ($i = 0; $i -lt $count; $i++) {
    $header = [int]($offset + $i * $size)
    if ([BitConverter]::ToUInt32($Elf, $header) -eq 1) { [BitConverter]::ToUInt64($Elf, $header + 48) }
  }
  if (-not $alignments) { throw "${Name}: no LOAD segment" }
  return ($alignments | Measure-Object -Minimum).Minimum
}

$command = Get-Command bundletool -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $command) { throw 'bundletool was not found on PATH: scoop install bundletool' }
$bundletool = $command.Source

$version = Read-ConfigValue "^const VERSION = '([^']+)'"
$code = [int](Read-ConfigValue '^const VERSION_CODE_BASE = (\d+)') + [int](Read-ConfigValue '^const PLAY_DIGIT = (\d+)')
$abis = [regex]::Matches((Read-ConfigValue '^const ABI_DIGITS = \{(.+)\}'), "'?([\w-]+)'?:") |
  ForEach-Object { $_.Groups[1].Value } | Sort-Object
$bundle = Join-Path $Root 'android\app\build\outputs\bundle\release\app-release.aab'
if (-not (Test-Path -LiteralPath $bundle)) { throw "No bundle at $bundle. Run gradlew bundleRelease first." }

$null = Invoke-Tool $bundletool @('validate', "--bundle=$bundle")

$manifest = [xml]((Invoke-Tool $bundletool @('dump', 'manifest', "--bundle=$bundle")) -join "`n")
$android = 'http://schemas.android.com/apk/res/android'
$manifestRoot = $manifest.DocumentElement
$found = '{0} {1} {2}' -f $manifestRoot.GetAttribute('package'), $manifestRoot.GetAttribute('versionName', $android),
$manifestRoot.GetAttribute('versionCode', $android)
if ($found -ne "$Package $version $code") { throw "Expected $Package $version $code, the bundle has $found" }
Write-Host "Manifest: $found"

$config = (Invoke-Tool $bundletool @('dump', 'config', "--bundle=$bundle")) -join "`n"
if ($config -notmatch '"alignment":\s*"PAGE_ALIGNMENT_16K"') { throw 'BundleConfig does not ask for PAGE_ALIGNMENT_16K.' }

$zip = [IO.Compression.ZipFile]::OpenRead($bundle)
try {
  $libraries = @($zip.Entries | Where-Object { $_.FullName -match '^[^/]+/lib/[^/]+/[^/]+\.so$' })
  $bundleAbis = @($libraries | ForEach-Object { $_.FullName.Split('/')[2] } | Sort-Object -Unique)
  if (($bundleAbis -join ',') -ne ($abis -join ',')) { throw "Expected ABIs $($abis -join ', '), the bundle has $($bundleAbis -join ', ')" }
  $checked = 0
  $bad = @()
  foreach ($entry in $libraries | Where-Object { $_.FullName.Split('/')[2] -in $Abis64 }) {
    $memory = New-Object IO.MemoryStream
    $stream = $entry.Open()
    try { $stream.CopyTo($memory) } finally { $stream.Dispose() }
    $alignment = Get-LoadAlignment $memory.ToArray() $entry.FullName
    if ($alignment -lt $PageSize -or $alignment % $PageSize -ne 0) { $bad += "$($entry.FullName) ($alignment)" }
    $checked++
  }
  if ($bad) { throw "Not aligned to 16 KB: $($bad -join ', ')" }
  Write-Host "16 KB pages: BundleConfig PAGE_ALIGNMENT_16K, $checked 64-bit libraries aligned ($($bundleAbis -join ', '))"
  $signed = @($zip.Entries | Where-Object { $_.FullName -match '^META-INF/[^/]+\.(RSA|DSA|EC)$' }).Count -gt 0
}
finally { $zip.Dispose() }

if ($Unsigned) {
  if ($signed) { throw 'The bundle is signed; run without -Unsigned.' }
  Write-Host 'Unsigned bundle OK. Nothing was copied.'
  return
}
if (-not $signed) { throw 'The bundle is not signed.' }

$verify = Invoke-Tool (Get-JdkTool 'jarsigner') @('-J-Duser.language=en', '-verify', $bundle)
if (-not ($verify -match '^jar verified\.')) { throw "jarsigner did not verify the bundle: $($verify -join "`n")" }
$printed = Invoke-Tool (Get-JdkTool 'keytool') @('-J-Duser.language=en', '-printcert', '-jarfile', $bundle)
if (@($printed -match '^Signer #').Count -ne 1) { throw 'Expected exactly one signer.' }
$digest = ((@($printed -match 'SHA256:')[0] -split 'SHA256:')[1]).Trim()
if (($digest -replace ':', '').ToLowerInvariant() -eq $AppCertificate) {
  throw 'The bundle is signed with the app signing key. Sign it with the upload key.'
}
if (@($printed -match 'CN=Android Debug').Count -gt 0) { throw 'The bundle is signed with the debug key.' }

$dist = Join-Path $Root "dist\$version\play"
New-Item -ItemType Directory -Force $dist | Out-Null
$name = "aulos-$version.aab"
Copy-Item -LiteralPath $bundle -Destination (Join-Path $dist $name) -Force
$hash = Get-Sha256 (Join-Path $dist $name)
[IO.File]::WriteAllText((Join-Path $dist 'SHA256SUMS.txt'), "$hash  $name`n")
Write-Host "Upload key certificate SHA-256: $digest"
Write-Host "Wrote $dist\$name (versionCode $code)"
