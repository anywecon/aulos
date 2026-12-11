# Keystore password check in Signing.psm1. Written for Pester 3.4 (installed here): setup in
# BeforeAll, plain throws for assertions, one Context per Read-Host mock (Pester 3 scopes mocks
# to the Context). The keystores are throwaway files made here with dummy passwords; no real
# secret is involved. Run: Invoke-Pester .\Tools\Signing.Tests.ps1

Describe 'Signing keystore password check' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot 'Signing.psm1') -Force
        $module = Get-Module Signing

        function New-TestSecure([string]$Text) {
            $secure = New-Object System.Security.SecureString
            foreach ($c in $Text.ToCharArray()) { $secure.AppendChar($c) }
            return $secure
        }

        # Test-KeystorePassword is private to the module.
        function Invoke-Check([string]$Path, [string]$Text) {
            $secure = New-TestSecure $Text
            & $module { param($p, $s) Test-KeystorePassword -KeystorePath $p -Password $s } $Path $secure
        }

        function Get-Error([scriptblock]$Block) {
            try { & $Block } catch { return $_.Exception.Message }
            return $null
        }

        function New-TestKeystore([string]$Path, [string]$StoreType) {
            & (Get-KeytoolPath) -genkeypair -keystore $Path -storetype $StoreType -storepass 'right-pass' `
                -keypass 'right-pass' -alias test -keyalg RSA -keysize 2048 -validity 1 `
                -dname 'CN=Signing test' 2>&1 | Out-Null
            if (-not (Test-Path -LiteralPath $Path)) { throw "keytool did not create $Path" }
        }

        $dir = Join-Path ([IO.Path]::GetTempPath()) ("signing-test-" + [guid]::NewGuid())
        New-Item -ItemType Directory -Path $dir | Out-Null
        $pkcs12 = Join-Path $dir 'test release.jks'
        $jks = Join-Path $dir 'legacy.jks'
        $junk = Join-Path $dir 'junk.jks'
        New-TestKeystore $pkcs12 'PKCS12'
        New-TestKeystore $jks 'JKS'
        Set-Content -LiteralPath $junk -Value 'not a keystore'

        $testVars = @('SIGNING_TEST_STORE', 'SIGNING_TEST_KEY')
        foreach ($v in $testVars) { [Environment]::SetEnvironmentVariable($v, [NullString]::Value, 'Process') }
        $twoEntries = [ordered]@{ SIGNING_TEST_STORE = 'Store'; SIGNING_TEST_KEY = 'Key' }

        function Assert-NoTestVars {
            foreach ($v in $testVars) {
                if ($null -ne [Environment]::GetEnvironmentVariable($v, 'Process')) { throw "$v is set." }
            }
        }
    }

    AfterAll {
        foreach ($v in $testVars) { [Environment]::SetEnvironmentVariable($v, [NullString]::Value, 'Process') }
        Remove-Variable -Name SigningTestAnswers -Scope Global -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Module Signing -Force -ErrorAction SilentlyContinue
    }

    Context 'Test-KeystorePassword' {
        It 'accepts the right password (PKCS12, path with a space)' {
            Invoke-Check $pkcs12 'right-pass'
        }

        It 'rejects a wrong password with a message that does not contain it' {
            $message = Get-Error { Invoke-Check $pkcs12 'wrong-pass' }
            if ($message -notmatch '^Wrong keystore password') { throw "Unexpected message: $message" }
            if ($message -match 'wrong-pass') { throw 'The message contains the password.' }
        }

        It 'rejects a wrong password on a JKS keystore' {
            $message = Get-Error { Invoke-Check $jks 'wrong-pass' }
            if ($message -notmatch '^Wrong keystore password') { throw "Unexpected message: $message" }
        }

        It 'reports a file that is not a keystore as a keytool failure, not a wrong password' {
            $message = Get-Error { Invoke-Check $junk 'right-pass' }
            if ($message -notmatch '^keytool could not open') { throw "Unexpected message: $message" }
        }

        It 'resolves a relative path against the current location' {
            Push-Location $dir
            try { Invoke-Check 'legacy.jks' 'right-pass' } finally { Pop-Location }
        }

        It 'reports a missing keystore' {
            $message = Get-Error { Invoke-Check (Join-Path $dir 'none.jks') 'x' }
            if ($message -notmatch '^Keystore not found') { throw "Unexpected message: $message" }
        }
    }

    Context 'Use-SigningSecrets: wrong keystore password three times' {
        It 'asks again, then fails before the key prompt and the block' {
            Mock Test-SigningInteractive -ModuleName Signing { $true }
            # Mock bodies run in the module's scope: build the SecureString inline.
            Mock Read-Host -ModuleName Signing { $s = New-Object System.Security.SecureString; foreach ($c in 'wrong-pass'.ToCharArray()) { $s.AppendChar($c) }; $s }
            $ran = @{ Value = $false }  # a reference: the block runs in its own scope

            $message = Get-Error { Use-SigningSecrets -KeystorePath $pkcs12 -Map $twoEntries -ScriptBlock { $ran.Value = $true } }

            if ($message -notmatch '^Wrong keystore password') { throw "Unexpected message: $message" }
            if ($ran.Value) { throw 'The script block ran.' }
            Assert-MockCalled Read-Host -ModuleName Signing -Exactly -Times 3 -Scope It
            Assert-NoTestVars
        }
    }

    Context 'Use-SigningSecrets: wrong, then right keystore password' {
        It 'accepts the second try and runs the block' {
            Mock Test-SigningInteractive -ModuleName Signing { $true }
            $global:SigningTestAnswers = New-Object 'System.Collections.Generic.Queue[string]'
            foreach ($a in @('wrong-pass', 'right-pass', 'key-pass')) { $global:SigningTestAnswers.Enqueue($a) }
            Mock Read-Host -ModuleName Signing { $s = New-Object System.Security.SecureString; foreach ($c in $global:SigningTestAnswers.Dequeue().ToCharArray()) { $s.AppendChar($c) }; $s }

            $seen = Use-SigningSecrets -KeystorePath $pkcs12 -Map $twoEntries -ScriptBlock { "$env:SIGNING_TEST_STORE|$env:SIGNING_TEST_KEY" }

            if ($seen -ne 'right-pass|key-pass') { throw 'The block saw unexpected values.' }
            Assert-MockCalled Read-Host -ModuleName Signing -Exactly -Times 3 -Scope It
            Assert-NoTestVars
        }
    }

    Context 'Use-SigningSecrets: right keystore password, Enter at the key prompt' {
        It 'reuses the keystore password for the key and removes both afterwards' {
            Mock Test-SigningInteractive -ModuleName Signing { $true }
            $global:SigningTestAnswers = New-Object 'System.Collections.Generic.Queue[string]'
            foreach ($a in @('right-pass', '')) { $global:SigningTestAnswers.Enqueue($a) }
            Mock Read-Host -ModuleName Signing { $s = New-Object System.Security.SecureString; foreach ($c in $global:SigningTestAnswers.Dequeue().ToCharArray()) { $s.AppendChar($c) }; $s }

            $seen = Use-SigningSecrets -KeystorePath $pkcs12 -Map $twoEntries -ScriptBlock { "$env:SIGNING_TEST_STORE|$env:SIGNING_TEST_KEY" }

            if ($seen -ne 'right-pass|right-pass') { throw 'The block saw unexpected values.' }
            Assert-MockCalled Read-Host -ModuleName Signing -Exactly -Times 2 -Scope It
            Assert-NoTestVars
        }
    }

    Context 'Use-SigningSecrets: keystore that is not one' {
        It 'fails on the first try without asking again' {
            Mock Test-SigningInteractive -ModuleName Signing { $true }
            Mock Read-Host -ModuleName Signing { $s = New-Object System.Security.SecureString; foreach ($c in 'right-pass'.ToCharArray()) { $s.AppendChar($c) }; $s }

            $message = Get-Error { Use-SigningSecrets -KeystorePath $junk -Map $twoEntries -ScriptBlock { } }

            if ($message -notmatch '^keytool could not open') { throw "Unexpected message: $message" }
            Assert-MockCalled Read-Host -ModuleName Signing -Exactly -Times 1 -Scope It
            Assert-NoTestVars
        }
    }

    Context 'Use-SigningSecrets: missing keystore' {
        It 'fails before any prompt' {
            Mock Test-SigningInteractive -ModuleName Signing { $true }
            Mock Read-Host -ModuleName Signing { throw 'Read-Host must not be called' }

            $message = Get-Error { Use-SigningSecrets -KeystorePath (Join-Path $dir 'none.jks') -Map $twoEntries -ScriptBlock { } }

            if ($message -notmatch '^Keystore not found') { throw "Unexpected message: $message" }
            Assert-MockCalled Read-Host -ModuleName Signing -Exactly -Times 0 -Scope It
        }
    }

    Context 'Use-SigningSecrets: no keytool' {
        It 'fails before any prompt' {
            Mock Test-SigningInteractive -ModuleName Signing { $true }
            Mock Get-KeytoolPath -ModuleName Signing { throw 'keytool was not found: set JAVA_HOME to the JDK that builds the release.' }
            Mock Read-Host -ModuleName Signing { throw 'Read-Host must not be called' }

            $message = Get-Error { Use-SigningSecrets -KeystorePath $pkcs12 -Map $twoEntries -ScriptBlock { } }

            if ($message -notmatch '^keytool was not found') { throw "Unexpected message: $message" }
            Assert-MockCalled Read-Host -ModuleName Signing -Exactly -Times 0 -Scope It
        }
    }
}
