# Releasing Aulos

Releases are built locally with Gradle, signed with the Aulos release key and published on
GitHub Releases with a `SHA256SUMS.txt`. CI never sees the key: it builds unsigned APKs. From
1.1.1 the same version also goes to Google Play as an app bundle ([Google Play](#google-play)).

## Version scheme

- **versionName** follows [Semantic Versioning](https://semver.org): `1.0.0-rc.1`, `1.0.0`, `1.0.1`, …
- **versionCode** = _base_ + _ABI digit_.
  - The base is a multiple of 10. It was 10000 for `1.0.0-rc.1` and grows by 10 with every build
    that is published (release candidates included): `1.0.0` is 10010, the next release 10020.
  - ABI digit: `0` universal, `1` armeabi-v7a, `2` arm64-v8a, `3` x86_64. The universal APK has
    the lowest code of a release, so an ABI APK always installs over it.
  - The Google Play bundle adds `9` (`PLAY_DIGIT`): higher than every GitHub APK of the same
    version, so those users can move to Play, and lower than the next release.
- Both live at the top of `app.config.ts` (`VERSION`, `VERSION_CODE_BASE`, `ABI_DIGITS`, `PLAY_DIGIT`); the
  ABI split plugin there applies the digits. `package.json` carries the same version name.

| Release    | Base  | universal | armeabi-v7a | arm64-v8a | x86_64 | Play bundle |
| ---------- | ----- | --------- | ----------- | --------- | ------ | ----------- |
| 1.0.0-rc.1 | 10000 | 10000     | 10001       | 10002     | 10003  | none        |
| 1.0.0      | 10010 | 10010     | 10011       | 10012     | 10013  | none        |
| 1.1.0      | 10020 | 10020     | 10021       | 10022     | 10023  | none        |
| 1.1.1      | 10030 | 10030     | 10031       | 10032     | 10033  | 10039       |

## Signing certificate

|         |                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------- |
| Subject | `CN=Any WeCon, O=Any WeCon, C=GR`                                                                 |
| Key     | RSA 4096                                                                                          |
| SHA-256 | `E4:12:6F:AA:AC:F8:C7:A8:DB:98:9E:0D:7E:87:C4:50:50:40:8A:99:DC:F6:C1:5E:10:94:B2:58:1C:4E:DC:A1` |

The same fingerprint without colons is what `apksigner verify --print-certs` prints, and what
`scripts/release-apks.ps1` checks: `e4126faaacf8c7a8db989e0d7e87c45050408a99dcf6c15e1094b2581c4edca1`.

## Release keystore (once)

The owner creates the keystore; it never enters the repository, CI or any log.

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.keystores\aulos" | Out-Null
keytool -genkeypair -v -storetype PKCS12 `
  -keystore "$env:USERPROFILE\.keystores\aulos\aulos-release.jks" `
  -alias aulos -keyalg RSA -keysize 4096 -validity 10950 -dname "CN=Any WeCon, O=Any WeCon, C=GR"
```

- 4096-bit RSA, 10,950 days (30 years) of validity: the key must outlive the app, because Android
  only accepts updates signed with the same key.
- Keep an **offline backup** of the `.jks` file and its password (for example an encrypted USB
  stick stored away from the PC). Losing either means no more updates for existing installs.
- PKCS12 keystores use one password for the store and the key.

The keystore path and alias are not secret. `scripts/Build-Release.ps1` uses
`%USERPROFILE%\.keystores\aulos\aulos-release.jks` and the alias `aulos`; to use another path or
alias, set `AULOS_STORE_FILE` / `AULOS_KEY_ALIAS` in the PowerShell session (or as Gradle
properties) before running it.

The passwords are never stored: not in `~/.gradle/gradle.properties`, `keystore.properties`, a
`.env` file or a user/machine environment variable. `scripts/Build-Release.ps1` prompts for them
(`Tools/Signing.psm1`) and hands them to one `gradlew --no-daemon` run as the process-scoped
variables `AULOS_STORE_PASSWORD` and `AULOS_KEY_PASSWORD`, which it removes when Gradle exits. The
release signing plugin in `app.config.ts` reads the passwords only from the environment. If a
value is missing, `assembleRelease` stops with "Release signing is not configured: … not set"; it
never falls back to the debug keystore. `-Paulos.unsignedRelease=true` builds unsigned APKs (CI).

Release builds are owner-only: the prompts refuse non-interactive sessions, so agents and CI
cannot run the script.

## Build, sign and verify

1. Update `VERSION` and `VERSION_CODE_BASE` in `app.config.ts`, `npm version <name>
--no-git-tag-version`, `CHANGELOG.md` and
   `fastlane/metadata/android/en-US/changelogs/<versionCode>.txt` (one file per APK versionCode
   and one for the Play bundle, at most 500 characters). Commit.
2. Gate, build, sign, verify and collect, in a PowerShell window (owner only):

   ```powershell
   .\scripts\Build-Release.ps1             # add -TlsProxy behind the TLS-intercepting proxy
   ```

   It runs `npm ci`, typecheck, lint, the unit tests and `scripts/check-privacy.ps1`, then
   `npm run android:prebuild`, then asks for the keystore password and the key password (Enter
   reuses the keystore password) and runs `gradlew --no-daemon lint assembleRelease` with them.
   The keystore password is checked with `keytool -list -storepass:env` as soon as it is typed
   (the password goes only into keytool's environment): a wrong one is asked again, up to three
   tries, before Gradle starts. The keystore file and `keytool` (`JAVA_HOME`) are checked before
   the gate, and Gradle gets the checked file as `-PAULOS_STORE_FILE`. This needs
   `AULOS_STORE_FILE` in the environment (the script sets it for the default path); with the
   path only as a Gradle property the check is skipped with a warning. Tests:
   `Invoke-Pester .\Tools\Signing.Tests.ps1` (throwaway keystores, no real password).
   No Gradle or Kotlin daemon outlives the build. Last, it runs `scripts/release-apks.ps1`.

3. `scripts/release-apks.ps1` (also runnable on its own, it needs no password) checks, for every
   APK, APK Signature Scheme v2 and v3, the certificate fingerprint above and the
   versionName/versionCode, then writes `dist/<version>/aulos-<version>-<abi>.apk` and
   `dist/<version>/SHA256SUMS.txt`. By hand, the same check is
   `apksigner verify --verbose --print-certs <apk>`.

4. Upgrade check on a phone: with the previous release installed, run
   `maestro test -e JAM_HOST=<PC>:4120 scripts/upgrade-before.yaml` (playlist, favourite,
   download, saved PC), then `adb install -r dist/<version>/aulos-<version>-arm64-v8a.apk` and
   `maestro test scripts/upgrade-after.yaml`. Then run the Maestro suite (README → Build from
   source).

## Publish

1. Tag: `git tag -a v<version> -m "Aulos <version>"`, then `git push origin main v<version>`.
2. Create the release with the APKs, the checksums and the notes from `CHANGELOG.md`:

   ```powershell
   gh release create v<version> dist\<version>\*.apk dist\<version>\SHA256SUMS.txt `
     --title "Aulos <version>" --notes-file <notes.md>   # add --prerelease for an rc
   ```

   The notes end with the certificate SHA-256 fingerprint and a pointer to README → Verify the
   download.

3. F-Droid builds from source using `fastlane/metadata`; nothing is uploaded there by hand.

## Google Play

Only the `clean` flavour goes to Play. Texts, forms and declarations: [docs/play-store.md](docs/play-store.md).

**Two keys.** Play signs what users install with our existing app signing key, the certificate above,
so an app from GitHub and one from Play can update each other. We sign the bundle we upload with a
separate upload key. Google can reset a lost upload key; it cannot replace the app signing key for
the GitHub APKs.

### Once, by the owner

1. Create the upload keystore (RSA, 2048 bits or more):

   ```powershell
   keytool -genkeypair -v -storetype PKCS12 `
     -keystore "$env:USERPROFILE\.keystores\aulos\aulos-upload.jks" `
     -alias aulos-upload -keyalg RSA -keysize 4096 -validity 10950 -dname "CN=Any WeCon, O=Any WeCon, C=GR"
   ```

2. In Play Console create the app, then open **Play app signing → Change key** and provide a copy of
   the Aulos app signing key by following the instructions there (the PEPK tool encrypts it on the
   PC). **Do this before the first open testing or production release:** by default Google creates its
   own key, and then GitHub and Play installs could not update each other. Register the upload key
   certificate on the same page.
3. Check that the app signing certificate Play shows is the SHA-256 above.
4. Install bundletool: `scoop install bundletool`.

### Every release

1. Build the GitHub APKs first, as above, and the bundle from the same commit:

   ```powershell
   .\scripts\Build-Release.ps1 -Play       # add -TlsProxy behind the TLS-intercepting proxy
   ```

   It runs the same gate and prebuild, asks for the upload key's passwords (checked and passed like
   the others, as `AULOS_UPLOAD_STORE_PASSWORD` and `AULOS_UPLOAD_KEY_PASSWORD`) and runs
   `gradlew --no-daemon lint bundleRelease -Paulos.playBundle=true`. Another path or alias:
   `AULOS_UPLOAD_STORE_FILE`, `AULOS_UPLOAD_KEY_ALIAS`.

2. `aulos.playBundle` turns the ABI splits off and adds `PLAY_DIGIT`. `bundleRelease` stops without
   it, and `assembleRelease` stops with it, so neither file can get the other's versionCode or key.
3. `scripts/release-bundle.ps1` then checks the bundle with bundletool: package, version and
   versionCode, ABIs, 16 KB alignment (the bundle setting and the LOAD segments of every 64-bit
   library) and the signer (one certificate, neither the app signing key nor the debug key). It
   writes `dist/<version>/play/aulos-<version>.aab` and `SHA256SUMS.txt`. Compare the printed
   fingerprint with the upload certificate in Play Console.
4. Upload the `.aab` to a testing track, test, then promote it.

Without a key (agents, CI): `gradlew bundleRelease -Paulos.playBundle=true
-Paulos.unsignedRelease=true`, then `.\scripts\release-bundle.ps1 -Unsigned`.
