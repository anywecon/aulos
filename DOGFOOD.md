# Dogfood: Aulos 1.0.0-rc.1

Seven days of daily use on the S23 before 1.0.0 (SPEC §8, M4b). The final release needs **zero
crashes** in this period; every bug found is fixed with a test or recorded as a known issue.

- **Build:** 1.0.0-rc.1, `aulos-1.0.0-rc.1-arm64-v8a.apk` (versionCode 10002), release-signed.
- **Device:** Samsung S23 (SM-S911B), Android 17 (API 37), arm64-v8a.
- **Start:** 2026-10-29. **End:** 2026-11-05 (seven full days, then M4b).

## Daily checklist

Tick each day; write anything odd under the day, with the time.

| Day | Date       | Daily use | No crash / error screen | Battery normal | Downloads OK | PC remote OK |
| --- | ---------- | --------- | ----------------------- | -------------- | ------------ | ------------ |
| 1   | 2026-10-29 | [ ]       | [ ]                     | [ ]            | [ ]          | [ ]          |
| 2   | 2026-10-30 | [ ]       | [ ]                     | [ ]            | [ ]          | [ ]          |
| 3   | 2026-10-31 | [ ]       | [ ]                     | [ ]            | [ ]          | [ ]          |
| 4   | 2026-11-01 | [ ]       | [ ]                     | [ ]            | [ ]          | [ ]          |
| 5   | 2026-11-02 | [ ]       | [ ]                     | [ ]            | [ ]          | [ ]          |
| 6   | 2026-11-03 | [ ]       | [ ]                     | [ ]            | [ ]          | [ ]          |
| 7   | 2026-11-04 | [ ]       | [ ]                     | [ ]            | [ ]          | [ ]          |

What each column means:

- **Daily use:** at least one real listening session from the library (local files), with the
  screen off for part of it; use the queue, a playlist or favourites, and search at least once.
- **No crash / error screen:** Aulos never closed by itself and never showed "Something went
  wrong". If it did: tap **Copy error details**, paste them into the log below, then **Restart**.
  If the app closed without the error screen, note the time; the agent reads the crash buffer
  (`adb logcat -b crash`) at the end.
- **Battery normal:** Settings → Battery → Aulos shows nothing unusual for the hours played
  (note the percentage for a long session), and the phone did not warn about Aulos.
- **Downloads OK:** at least every other day, download something from the Internet Archive (a
  track or an album). It finishes in the foreground, pauses when the app is in the background
  without playback (known v1 limitation) and resumes when you come back; downloaded tracks play in
  airplane mode.
- **PC remote OK:** when the PC is on, the PC tab connects to Nuclear, shows what plays, and the
  controls work. Try "Send to PC" once. (Tailscale away from home was planned here; Nuclear 1.55
  refuses such connections, see the outcome below.)

## Also try once during the week

- [ ] Gapless: the "Gapless Test" album or a live album plays without gaps.
- [ ] Bluetooth headset or car: play/pause/next from the device; disconnecting pauses.
- [ ] Wired headphones: unplugging pauses.
- [ ] Sleep timer stops playback with the screen off.
- [ ] Import a playlist exported from Nuclear through the share sheet.
- [ ] Export a playlist from Aulos and import it again.
- [ ] Rotate through light and dark theme; the splash screen matches the theme.
- [ ] Themed icon: with Material You themed icons on, the Aulos icon follows the theme.

## How to report

- Write it in the log below (date, time, what you did, what happened, what you expected), or
  tell the agent in the next session. Paste copied error details verbatim; they contain no
  personal data (paths, addresses and URLs are replaced).
- A crash or data loss is a release blocker. Anything else can become a known issue for 1.0.0 if
  you agree.

## Log

Day 1 (2026-10-29): rc.1 installed; see SESSIONS.md for how the data was carried over.

## Outcome (recorded 2026-11-13)

- **Use:** light use only, not daily; the daily checklist above was not filled in. The period ran
  from 2026-10-29 to 2026-11-13 on rc.1 (versionCode 10002).
- **Crashes and bugs:** none seen by Fiouri. On the S23, `adb logcat -b crash` and
  `dumpsys dropbox` (34 entries) held no Aulos crash, native crash or ANR on 2026-11-13. Both keep
  recent days only, so they do not cover the whole period.
- **Gate:** SPEC §8 asks for 7 days of daily use with zero crashes. That was not met in full;
  Fiouri accepted releasing 1.0.0 on this basis (2026-11-13). The full Maestro suite must pass on
  the S23 with the signed 1.0.0 installed over rc.1 before the GitHub release is created.
- **Also try once:** not reported; these items remain untested owner checks for 1.0.0.

## M4b step 2 manual checks (2026-11-15)

- **Tailscale pairing:** not possible by design upstream. Nuclear auto-updated to 1.55.0, whose
  Jam (commit ad0a14f, 2026-11-01, `http_api/access.rs`) answers 403 unless the caller is on a
  loopback, private or link-local address and the Host header is an IP address or localhost;
  Tailscale's `100.64.0.0/10` is rejected explicitly. From the S23 over Tailscale: 403; over the
  LAN: OK. Aulos 1.0.0 now pairs by IP address only and explains a 403.
- **Real Nuclear export:** an export from Nuclear 1.55 (`{ version: 1, playlist }`, 11 tracks, one
  of them twice) imported on the S23 from the file picker: "0 matched, 11 not on this phone".
  Correct for this file: none of its tracks is in the phone's library (checked against
  MediaStore). The import itself and the unavailable rows work; matching is covered by
  `m3-import-nuclear` with test media.
- **Wi-Fi only on mobile data:** untested, no SIM with data.
- **Nuclear 1.55 on the LAN:** `m3-pair-manual` and `m3-remote-controls` pass on the S23 with the
  signed 1.0.0 build (before the pairing change).

## 1.1.0 background downloads (on-device checks)

Run on the S23 (Android 14+: user-initiated data transfer job) and once on an Android 12–13
device or emulator (foreground service). Use an Internet Archive album of 10+ tracks; nothing
plays during the checks. Note the time and result of each.

1. **Screen off:** Settings → Sources → Wi-Fi only on, on Wi-Fi. Download the album, go to the
   home screen and turn the screen off for about 10 minutes. Expected: the "Downloading N tracks"
   notification with progress stays; after 10 minutes the Downloads list has advanced or
   finished, with no error.
2. **Offline playback:** airplane mode on; play a track that finished in step 1.
3. **Cancel:** start another download, leave the app, tap **Cancel** in the notification.
   Expected: the notification goes away; Downloads shows nothing in progress; finished downloads
   stay. Note whether the first tap works: the notification now updates at most every 2.5 s
   (it was once a second, when about one in three `adb input tap` taps on the emulator was lost;
   12 of 12 taps worked after the change).
4. **Force-stop resume:** start a download, wait until one track is part-way, then Settings →
   Apps → Aulos → Force stop. Open Aulos again. Expected: the download continues from where it
   stopped (Downloads shows it moving again) and the notification comes back.
5. **Wi-Fi only:** with Wi-Fi only on, start a download and turn Wi-Fi off (mobile data on).
   Expected: transfers pause; with the app in the background the notification disappears (the
   job waits for Wi-Fi); turning Wi-Fi back on continues the downloads, also with the app in the
   background.
6. **Notification permission (Android 13+):** on a fresh install, the first download asks to
   allow notifications. Refuse: downloads still run and finish in the background.

**Results, S23, signed 1.1.0 (versionCode 10022) installed over 1.0.0, 2026-12-10:**

| Check                      | Result                                                                                                                                                                           |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Screen off              | **Fail.** 27-track album, screen off 10 min: the notification stayed at "Downloading 18 tracks", 0 %, job running, nothing advanced. Force stop and reopen finished the album.   |
| 2. Offline playback        | Pass. Airplane mode on, a finished track played; Wi-Fi back on the same network in about 8 s.                                                                                    |
| 3. Cancel                  | Pass, first tap: notification and job gone, nothing in progress, finished downloads kept.                                                                                        |
| 4. Force-stop resume       | Pass: the stalled queue finished within seconds of reopening.                                                                                                                    |
| 5. Wi-Fi only              | Not run (no mobile data). Wi-Fi-only logic stays covered by unit tests.                                                                                                          |
| 6. Notification permission | **Fail (partial).** The prompt came with the first download and was refused; the job ran in the background without a notification, as expected, but the queue stalled at 5 of 9. |

Checks 1 and 6 fail for one cause: a download whose start write hit "database is locked" kept its
transfer slot, and after two such failures nothing started until the app restarted. Fixed on main
(merge 020de65, single database writer, retried state writes, native timer for holds); re-run 1
and 6 on the rebuilt 1.1.0, then the full S23 suite.

**Results, S23, rebuilt signed 1.1.0 (versionCode 10022, same certificate) installed over the
first 1.1.0 build with data kept, 2026-12-11:**

| Check                      | Result                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Screen off              | Pass. 20-track album, home screen, screen off 02:15:56–02:25:12: "Downloading 20 tracks" with progress (46 % at screen off); the job finished at 02:16:45, Downloads 20 of 20 completed, no error. |
| 6. Notification permission | Pass. Prompt refused (second refusal: "don't ask again"), 28-track album, home screen, screen off 01:38–01:49: no notification, the job finished at 01:38:50, 28 of 28 completed.                  |

After both: 49 downloads completed (one earlier single track, 28, 20), none waiting, paused or
failed; no Aulos crash.

**Found on the way, open:** at 02:00 the phone's scheduled Google backup ran a full-data backup
of Aulos, which failed the pre-flight size check (86 MB, quota exceeded: downloads count towards
Auto Backup's 25 MB) and the system killed the app while it was in the foreground (02:05:50, no
crash entry). With downloads over about 25 MB, Aulos's settings, playlists and favourites are not
backed up at all. Fix: exclude `files/downloads` (and the HTTP cache) from backup via backup
rules in a config plugin.

**Fixed in the 1.1.0 rebuild (2026-12-11):** backup rules exclude `files/downloads` from cloud
backup and device transfer (`dataExtractionRules`, Android 12+) and from Auto Backup on Android
7–11 (`fullBackupContent`); the database stays in. The HTTP cache needs no rule (`getCacheDir()`
is never backed up; the provider cache is a table in the database). After a restore, completed
downloads without a file are removed (track streams again). Emulator results with the local
backup transport (final build, release x86_64 with the debug key), one completed Internet Archive
download of 87.1 MB (83 MB on disk):

| Check                           | API 31                                                                                                             | API 36                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| `bmgr backupnow`                | Success, 615 936 bytes                                                                                             | Success, 667 648 bytes |
| Backup contents                 | `files/SQLite` (db, wal, shm), shared_prefs, WebView; no `downloads`                                               | Same                   |
| `pm clear` + `bmgr restore 1`   | Database back, no `downloads`                                                                                      | Same                   |
| After restore (UI and database) | Light theme, playlist with its track, favourite back; Downloads empty, "0 B of 2 GB used"; track `local_path` NULL | Same                   |

## 1.1.0 rebuild: backup on the phone (owner)

Run on the S23 with the signed 1.1.0 built 2026-12-11 19:03 (installed the same evening). The
Maestro suite left Aulos empty, so seed it first. Menu names are One UI's; they can differ
slightly between versions.

0. **Seed** (Aulos): Settings → set the theme to Light. Library → Remove missing tracks →
   Remove (clears the guard card). Library → Playlists → New playlist "Backup check", add two
   songs. Tap the heart on one song. Search → Internet Archive → download one or two albums until
   Settings → Downloads shows **more than 25 MB** used (allow or refuse the notification prompt,
   either works). Wait until Downloads shows them all completed.
1. **Back up now:** phone Settings → Accounts and backup → Back up data (Google Drive) → Back up
   now (or Settings → Google → All services → Backup → Back up now). Expected: it completes with
   no error. Aulos may close by itself a second after its turn (Android stops an app after
   backing it up); open it again, nothing is lost.
2. **Size:** in the same Backup screen → App data (or Google One → Storage → Backups → this
   phone → App data): Aulos is listed with a few hundred KB, not tens of MB. Before the fix it
   was missing or failed with the downloads counted (86 MB).
3. **Scheduled backup:** leave the phone charging on Wi-Fi overnight. Next morning the Backup
   screen shows a backup time from the night, and Aulos's downloads are still there.
4. **Restore (optional; only on a reset or new phone):** after restoring from that backup Aulos
   shows the light theme, "Backup check" with its songs and the favourite; Downloads lists none
   of the old downloads and those tracks stream (Download works again).

Record: pass/fail per step, the backup time and Aulos's size in step 2.

**Results (2026-12-11 evening, steps 0–2 run by Claude with Fiouri's OK; `bmgr` instead of the
Settings button):**

| Step                                                                         | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Seed                                                                      | **Done.** Light theme; Remove missing tracks (22 removed, 14 left); playlist "Backup check" with 2 Internet Archive tracks; 1 favourite; 2 Internet Archive albums downloaded (59.7 MB + 2.7 MB), Settings → Downloads **62.4 MB of 2 GB**, both completed. Driven by Maestro flows without `launchApp` and by adb taps, so no permission was granted; the notification prompt was refused once and dismissed with Back once (still not granted, not "don't ask again").                                                                                                                                                                                                                                                                                                     |
| 1. Back up now (`bmgr backupnow com.anywecon.aulos`, Google transport, once) | **Not conclusive.** `Package com.anywecon.aulos with result: Transport rejected package because it wasn't able to process it at the time`; overall `Backup finished with result: Success` (only `@pm@` was backed up). The Google transport refused Aulos about 90 ms after the start, before asking the app for any data: no size pre-flight, **no quota message**, Aulos was not stopped. The lines just before the refusal: `[FullBackupSession] Using encrypted processor`, `[RotateSecondaryKeyTask] Key rotation … is pending`, `Sync still pending`. Most likely Google's backup encryption key was waiting to sync (a transport state, not Aulos's size); not proven. Before the fix the scheduled backup failed differently: pre-flight run, 86 MB, quota exceeded. |
| 2. Size                                                                      | **Not visible over adb:** no size line in the log (the data was never read) and `dumpsys backup` shows no per-app size.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| After                                                                        | Aulos unchanged and still running: 62.4 MB / 2 downloads completed, "Backup check" 2 tracks, 1 favourite, Light theme; no Aulos crash entry. No other `bmgr` call, no restore, no setting changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

**Step 3 (night of 2026-12-11/12, read-only filtered logcat on the PC, nothing changed on the
phone): inconclusive.** The Google transport rejected Aulos twice, each time before reading any
data, with the same lines as step 1 (`Key rotation … is pending`, `Sync still pending`):

- 01:07, `bmgr backupnow com.anywecon.aulos`: "Transport rejected backup of com.anywecon.aulos,
  skipping".
- 01:09, manual Settings → Back up now: the same rejection (result `-1002` for Aulos). Apps that
  already had a backup on this phone (`EncryptedFullBackupTask` "Found previous chunk listing")
  were backed up in the same pass; Aulos has no earlier backup there.
- The transport then set a **7-day backoff** (`Transport suggested backoff=604800000`), so no
  other full backup ran that night (03:02 was a key-value pass without Aulos). No quota message,
  no size.

Re-check after **2026-12-19**. Until then the evidence for the fix is the emulator `bmgr` backup
and restore on API 31 and 36 (backup at about 0.6 MB with 87 MB downloaded; SESSIONS.md
2026-12-11).
