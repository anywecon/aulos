# Changelog

All notable changes to Aulos are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Version codes are explained in
[RELEASING.md](RELEASING.md).

## [Unreleased]

## [1.1.1] - Unreleased

First version prepared for Google Play. The APKs on GitHub continue, signed with the same
certificate.

### Added

- Privacy policy ([PRIVACY.md](PRIVACY.md)), linked in Settings → About.
- App bundle build for Google Play (versionCode 10039), signed with a separate upload key.

### Changed

- The privacy note in Settings also names the cover of the track playing on the PC, which is loaded
  from the address Nuclear gives.
- The Internet Archive hint in Search no longer says that all results are public domain or Creative
  Commons; the licence of an item is shown when the source states one.
- Expo SDK 58 updates (expo 58.1.5, expo-router 58.1.2 and 7 more) and tooling security updates.

## [1.1.0] - 2026-12-12

### Fixed

- Saving a favourite, the listening history, a playlist change or a setting could fail with
  "database is locked" while a library scan or a download wrote at the same moment. All database
  writes now wait for each other.
- Android's backup left Aulos out entirely once downloads passed about 25 MB, so settings,
  playlists, favourites and history were not backed up, and the backup could close the app.
  Downloads are now excluded from backup and from transfers to a new phone (Android 7 and later);
  the library database is still backed up. After a restore, downloads whose files did not come
  along are removed from the list and their tracks stream again until you download them again.

### Added

- Downloads continue when Aulos is in the background and the screen is off, with a progress
  notification and a Cancel button that cancels the unfinished downloads. On Android 14 and later
  this is a user-initiated data transfer, which waits for Wi-Fi by itself when "Wi-Fi only" is on;
  on Android 7–13 a foreground service. Android 13 and later ask for permission to show the
  notification when you first download; downloads also run without it. If Android stops the
  download in the background, it pauses cleanly and continues later; nothing half-written is
  ever marked as downloaded.

### Changed

- Settings → About shows the licence as GPL-3.0-or-later with the Aulos App Store Exception, an
  additional permission under GPL-3.0 section 7 (LICENSE-EXCEPTION.md). It allows distribution
  through app stores whose terms conflict with the GPL, for a future iPhone version.
- Importing playlists straight from the paired PC, planned for this release, is not possible:
  Nuclear's API lists playlists without their tracks. Exporting from Nuclear and importing the
  file stays the way to bring a playlist over.

## [1.0.0] - 2026-11-13

First stable release, with the same features as 1.0.0-rc.1, which showed no crash or bug in light
use during its test period (not the planned seven days of daily use).

### Changed

- Nuclear pairing accepts IP addresses only, and the remote works on the same Wi-Fi only: since
  Nuclear 1.55, Jam refuses connections from other networks (Tailscale included) and requests
  that use a host name. When Nuclear refuses, Aulos now says so and asks for the PC's Wi-Fi
  address instead of reporting that Nuclear did not answer.
- Updated to the latest Expo SDK 58 patch releases (React Native 0.88.1, expo-router,
  expo-audio, expo-sqlite and the other Expo modules).
- The source code moved to [github.com/anywecon/aulos](https://github.com/anywecon/aulos);
  Settings → About and the app's User-Agent now point there.

### Fixed

- A library scan could fail with "database is locked" when the app saved something at the same
  moment; database writes now wait for each other.
- Music removed from the phone left its entries behind in playlists (the playlist list counted
  them, the playlist showed nothing), in the listening history and in track favourites. They are
  now removed with the track, and the update cleans up what earlier versions left. A favourite
  that an earlier version already moved onto a newer track cannot be told apart and stays.
- When the phone suddenly reports no music, or less than half of a library of 20 or more tracks
  (music permission revoked, SD card removed, media index being rebuilt), a scan no longer
  removes anything: the Library explains why, and "Remove missing tracks" removes them after a
  confirmation when the music is really gone.

### Security

- Build tooling only, not part of the app: vulnerable `node-forge` and `zod` versions used by
  the Expo command-line tools are replaced with fixed versions.

## [1.0.0-rc.1] - 2026-10-29

First release candidate, for seven days of daily use before 1.0.0.

### Added

- Local library: scans the phone's music (MP3, FLAC, M4A/AAC, Ogg, Opus) through MediaStore, with
  library folders that can be left out; browse by songs, albums and artists with sorting.
- Offline search that ignores accents in every script, Greek tonos included.
- Player: queue, shuffle, repeat, gapless playback, background playback with notification,
  lock-screen and Bluetooth controls, sleep timer, mini player and Now Playing.
- Playlists with drag-to-reorder and JSON export/import, favourites (tracks, albums, artists),
  listening history and Recent.
- Internet Archive: search, stream and download (MP3, FLAC or Ogg, with MD5 check); downloads
  resume after a restart or a lost connection, respect Wi-Fi only and a storage limit.
- Nuclear pairing: Wi-Fi discovery or manual address (LAN, Tailscale), live remote over Nuclear
  Jam (play/pause, next, previous, seek, volume, shuffle, repeat, favourite), the PC's queue, PC
  search, "Send to PC", and import of Nuclear playlist exports from the file picker or share sheet.
- Settings → About: version, licence, source code link, third-party licences generated from the
  dependency tree, and a privacy statement.
- An error screen with "Copy error details" and "Restart" instead of a crash.
- App icon (adaptive, with a themed-icon layer) and light/dark splash screen.
- Separate APKs for arm64-v8a, armeabi-v7a and x86_64, plus a universal APK, signed with the Aulos
  release key.

### Security

- Plain HTTP is allowed only to private-network hosts (LAN, Tailscale, link-local); every other
  connection must use HTTPS. Nuclear Jam itself has no password: see the pairing guide in the
  README.

[Unreleased]: https://github.com/anywecon/aulos/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/anywecon/aulos/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/anywecon/aulos/releases/tag/v1.0.0
[1.0.0-rc.1]: https://github.com/anywecon/aulos/releases/tag/v1.0.0-rc.1
