#Requires -Version 5.1
# Owner-only release-signing helper. Passwords are prompted at run time, held as
# SecureString, exposed only as PROCESS-scoped env vars for the duration of a
# script block, then removed. Nothing is written to disk, the registry,
# user/machine env vars or the console.

Set-StrictMode -Version Latest

$script:OwnerOnlyMessage = 'Release signing is owner-only: run this script yourself in a PowerShell window.'
$script:EnvNamePattern = '^[A-Za-z_][A-Za-z0-9_]*$'
$script:WrongPasswordMessage = 'Wrong keystore password'
$script:KeystoreAttempts = 3

function Test-SigningInteractive {
    [CmdletBinding()]
    [OutputType([bool])]
    param()

    if (-not [Environment]::UserInteractive) { return $false }
    if ([Console]::IsInputRedirected) { return $false }
    if (-not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable('CLAUDECODE', 'Process'))) { return $false }
    if (-not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable('CI', 'Process'))) { return $false }
    return $true
}

function Get-SigningPassword {
    [CmdletBinding()]
    [OutputType([securestring])]
    param(
        [Parameter(Mandatory = $true)]
        [ValidateNotNullOrEmpty()]
        [string]$Label
    )

    if (-not (Test-SigningInteractive)) { throw $script:OwnerOnlyMessage }

    $secure = Read-Host -Prompt $Label -AsSecureString
    if ($null -eq $secure) { return New-Object System.Security.SecureString }
    return $secure
}

function Get-KeytoolPath {
    # keytool of JAVA_HOME (the JDK Gradle builds with), else the first one on PATH.
    [CmdletBinding()]
    [OutputType([string])]
    param()

    if (-not [string]::IsNullOrEmpty($env:JAVA_HOME)) {
        $candidate = Join-Path (Join-Path $env:JAVA_HOME 'bin') 'keytool.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    $command = Get-Command keytool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $command) { return $command.Source }
    throw 'keytool was not found: set JAVA_HOME to the JDK that builds the release.'
}

function Resolve-KeystorePath {
    # One absolute path for the check, keytool and the build (a relative path would otherwise
    # resolve against different directories).
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory = $true)]
        [ValidateNotNullOrEmpty()]
        [string]$KeystorePath
    )

    if (-not (Test-Path -LiteralPath $KeystorePath -PathType Leaf)) { throw "Keystore not found: $KeystorePath" }
    return (Convert-Path -LiteralPath $KeystorePath)
}

function Test-KeystorePassword {
    # Opens the keystore with `keytool -list -storepass:env`; throws when it cannot. A wrong
    # password throws a message that starts with $script:WrongPasswordMessage. The password
    # reaches only keytool's own environment (never this process's environment, a command
    # line, a file or the console).
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [ValidateNotNullOrEmpty()]
        [string]$KeystorePath,

        [Parameter(Mandatory = $true)]
        [ValidateNotNull()]
        [securestring]$Password,

        [ValidateRange(1, 600)]
        [int]$TimeoutSeconds = 60
    )

    $path = Resolve-KeystorePath -KeystorePath $KeystorePath
    $keytool = Get-KeytoolPath
    $envName = 'SIGNING_KEYTOOL_STOREPASS'

    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $keytool
    $startInfo.WorkingDirectory = Split-Path -Parent $path
    # English messages so a wrong password is recognised whatever the JDK's locale.
    $startInfo.Arguments = "-J-Duser.language=en -J-Duser.country=US -list -keystore `"$path`" -storepass:env $envName"
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.RedirectStandardInput = $true

    $bstr = [IntPtr]::Zero
    $process = $null
    try {
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password)
        $startInfo.EnvironmentVariables[$envName] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
        $process = [System.Diagnostics.Process]::Start($startInfo)
        $startInfo.EnvironmentVariables.Remove($envName)
        $process.StandardInput.Close()
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
            try { $process.Kill() } catch [System.InvalidOperationException] { $null = $_ } # exited meanwhile
            throw "keytool did not finish within $TimeoutSeconds s while checking the keystore password."
        }
        $process.WaitForExit()
        if ($process.ExitCode -eq 0) { return }

        $message = (($stdout.Result, $stderr.Result) -join "`n") -split "`r?`n" |
            Where-Object { $_ -match 'keytool error' } | Select-Object -First 1
        if ($message -match 'password was incorrect') { throw "$script:WrongPasswordMessage for $path." }
        if ([string]::IsNullOrWhiteSpace($message)) { $message = "exit code $($process.ExitCode)" }
        throw "keytool could not open $path ($($message.Trim()); keytool: $keytool). Nothing was built."
    }
    finally {
        $startInfo.EnvironmentVariables.Remove($envName)
        if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
        if ($null -ne $process) { $process.Dispose() }
    }
}

function Use-SigningSecrets {
    [CmdletBinding()]
    param(
        # ENV_NAME = 'Prompt label'. Use [ordered]@{} when there is more than one entry:
        # an entry left empty reuses the FIRST entry's password (PKCS12: store == key).
        [Parameter(Mandatory = $true)]
        [ValidateNotNull()]
        [System.Collections.IDictionary]$Map,

        [Parameter(Mandatory = $true)]
        [ValidateNotNull()]
        [scriptblock]$ScriptBlock,

        # When given, the FIRST entry is the keystore (store) password: it is checked with
        # keytool right after it is typed, so a wrong one is asked again (up to
        # $script:KeystoreAttempts tries) before anything is exposed or built.
        [string]$KeystorePath
    )

    if ($Map.Count -eq 0) { throw "Map must contain at least one ENV_NAME = 'Prompt label' entry." }
    if ($Map.Count -gt 1 -and -not ($Map -is [System.Collections.Specialized.IOrderedDictionary])) {
        throw 'Map must be an [ordered] dictionary when it has more than one entry, so prompt order and the empty-reuses-first rule are deterministic.'
    }

    $names = New-Object 'System.Collections.Generic.List[string]'
    foreach ($key in $Map.Keys) {
        if ($key -isnot [string] -or $key -notmatch $script:EnvNamePattern) { throw "Invalid environment variable name: '$key'." }
        $label = $Map[$key]
        if ($label -isnot [string] -or [string]::IsNullOrWhiteSpace($label)) { throw "Prompt label for '$key' must be a non-empty string." }
        $names.Add($key)
    }

    if (-not (Test-SigningInteractive)) { throw $script:OwnerOnlyMessage }
    $checkPath = $null
    if (-not [string]::IsNullOrEmpty($KeystorePath)) {
        # Before any prompt: a missing keystore or JDK needs no password to report.
        $checkPath = Resolve-KeystorePath -KeystorePath $KeystorePath
        $null = Get-KeytoolPath
    }

    $secrets = New-Object 'System.Collections.Generic.List[System.Security.SecureString]'
    $bstrs = New-Object 'System.Collections.Generic.List[System.IntPtr]'
    $setNames = New-Object 'System.Collections.Generic.List[string]'
    try {
        # Prompt for everything before exposing anything.
        foreach ($name in $names) {
            $attempt = 0
            while ($true) {
                $attempt++
                $secure = Get-SigningPassword -Label $Map[$name]
                if ($secure.Length -eq 0) {
                    $secure.Dispose()
                    if ($secrets.Count -eq 0) { throw "Password for '$($Map[$name])' must not be empty." }
                    $secure = $secrets[0].Copy()
                }
                if ($secrets.Count -gt 0 -or $null -eq $checkPath) { break }
                try {
                    Test-KeystorePassword -KeystorePath $checkPath -Password $secure
                    break
                }
                catch {
                    $secure.Dispose()
                    $wrong = $_.Exception.Message.StartsWith($script:WrongPasswordMessage)
                    if (-not $wrong -or $attempt -ge $script:KeystoreAttempts) { throw }
                    Write-Warning "$script:WrongPasswordMessage. Try again ($($script:KeystoreAttempts - $attempt) left)."
                }
            }
            $secrets.Add($secure)
        }

        for ($i = 0; $i -lt $names.Count; $i++) {
            $name = $names[$i]
            if ($null -ne [Environment]::GetEnvironmentVariable($name, 'Process')) {
                Write-Warning "$name was already set in this process; it is overridden now and removed afterwards."
            }
            $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secrets[$i])
            $bstrs.Add($bstr)
            $setNames.Add($name)
            [Environment]::SetEnvironmentVariable($name, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr), 'Process')
        }

        & $ScriptBlock
    }
    finally {
        # [NullString]::Value, not $null: PowerShell passes $null to a string parameter as "",
        # and on .NET 9+ (PowerShell 7.5+) "" sets an empty variable instead of removing it.
        foreach ($name in $setNames) { [Environment]::SetEnvironmentVariable($name, [NullString]::Value, 'Process') }
        foreach ($bstr in $bstrs) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
        foreach ($secure in $secrets) { $secure.Dispose() }
    }
}

Export-ModuleMember -Function Get-KeytoolPath, Get-SigningPassword, Resolve-KeystorePath, Use-SigningSecrets
