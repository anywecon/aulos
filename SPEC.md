# Aulos — SPEC v1

Binding copy for implementation. Discussion copy: Claude Doc "Android Music App — SPEC v1" (2026-10-23).
"Aulos" is the final app name (confirmed 2026-10-26).

## Decisions (confirmed by Fiouri 2026-10-23)

| Decision | Default |
| --- | --- |
| App name / package | `Aulos`, `com.anywecon.aulos` (full flavour: `com.anywecon.aulos.full`); repo `anywecon/aulos` |
| Aulos Link plugin | No-go for v1 (2026-10-26); playlist transfer stays JSON export/import. Revisit after v1 |
| Background downloads | 1.1.0 (2026-12-09): downloads continue in the background. Android 14+: a user-initiated data transfer job; Android 7–13: a `dataSync` foreground service. Both only keep the process alive and show progress with Cancel; the JS download manager still runs every transfer. Started only from a user action while the app is visible; a stop by the system pauses cleanly and resumes later. (1.0.0: downloads paused in the background without playback) |
| Licence | GPL-3.0-or-later |
| Licence: App Store exception | GPL-3.0-or-later + App Store exception (§7), decided 2026-12-09, for M6 iOS: `LICENSE-EXCEPTION.md` (additional permission to convey through the App Store and similar stores; recipients may remove it from their copies); contributions under the same terms (`CONTRIBUTING.md`) |
| YouTube (`full` flavour) | Not in v1; planned for v1.1 after the `clean` build is stable |
| Upstream Nuclear PR | Dropped (2026-10-25): Nuclear does not accept code contributions (its CONTRIBUTING.md). Replaced by Nuclear JSON import in M3 and a spike on an "Aulos Link" Nuclear plugin |
| Pairing | LAN discovery + manual host entry; no QR scanning in v1 (no camera permission, no ML Kit) |
| Cleartext HTTP | Allowed only to private-network hosts (LAN, Tailscale 100.64/10, link-local), enforced in app code; everything else HTTPS only (M3) |
| Languages | English only in v1; all UI strings go through i18n so a translation can be added later without code changes |
| Jamendo | Deferred (2026-10-24): not in v1; may be added later as another provider |
| Nuclear Jam access (Nuclear 1.55+) | 2026-11-15: since upstream commit `ad0a14f` (2026-11-01, `http_api/access.rs`) Jam answers 403 unless the caller is on a loopback, private or link-local address and the Host header is an IP address or `localhost`; Tailscale `100.64.0.0/10` and host names (MagicDNS) are refused. 1.0.0: the remote is same-Wi-Fi only, manual pairing takes IP addresses only, and a 403 shows "Nuclear refused the connection…". The cleartext guard is unchanged |
| Playlist import from the PC | PC playlist import via Jam: not possible, index only; JSON export/import stays (2026-12-09). Nuclear's `GET /api/playlists` (`http_api/routes.rs` `get_playlists` → `Playlists.getIndexTree`) returns only id, name, itemCount, totalDurationMs and artwork, and no HTTP endpoint returns a playlist's tracks. Planned for v1.1, dropped |
| Build-tool dependency overrides | 2026-11-14: npm `overrides` pin `node-forge` ^1.4.3 (GHSA-86w9-cpqp-85rv and the other 1.4.0 advisories), Expo CLI build-time tooling, not in the APK. The `@expo/cli` → `zod` override (GHSA-mrhx-c7xc-m3w5) was removed on 2026-11-14: `@expo/cli` 58.1.20 no longer depends on zod. 2027-01-01: `node-forge` ^1.7.0; `parse5` ^8.1.1 (GHSA-wp8c-jm64-5g84; only under jsdom in Jest, which asks for ^7, proven by `test/jsdom/`; drop it when jest-environment-jsdom ships a fixed parse5); `cross-spawn` ^7.1.2 (since 1.1.0). No HIGH finding is accepted. Re-check on every Expo patch release (incl. `npx expo start --dev-client`) and drop the override once Expo ships the fixed version |
| iOS | 2026-12-09: planned after v1.1 (publicly committed, nukeop/nuclear Discussion #2265); licence decided 2026-12-09 (App Store exception, see Licence rows). Plan in PROGRESS.md → M6, dependency licences in `docs/licences-ios-review.md` |
| Google Play | 2027-01-01: in scope from 1.1.1, `clean` flavour only; GitHub Releases continue in parallel. Play uses our existing app signing key (same certificate as GitHub, `e4126faa…`), so GitHub and Play installs can update each other; a separate upload key signs the bundle. Bundle versionCode = base + 9 (RELEASING.md). Listing texts and declarations: `docs/play-store.md`; privacy policy: `PRIVACY.md` |
| 1.0.0 release gate | 2026-11-13: the rc.1 dogfood was light use, not 7 days of daily use; no crash or bug seen, and the S23 crash logs held on 2026-11-13 (recent days only) are clean. Fiouri accepted releasing 1.0.0 on that basis; the GitHub release is created only after the full Maestro suite passes on the S23 with the signed 1.0.0 installed over rc.1 |

## 1. Summary and goals

An open-source, offline-first Android music player that plays local files and downloads, streams from pluggable sources, and pairs with Nuclear on the PC. No backend, no account, no tracking. It fills the one gap Nuclear does not cover: there is no Nuclear app for phones, only a LAN browser remote.

Goals for v1:

- Plays reliably in the background with notification, lock-screen and Bluetooth controls.
- The whole library works with zero network: local files plus downloaded tracks.
- Pairs with desktop Nuclear: remote-control the PC player and import its playlists and favorites.
- Sources are plugins behind one interface, so a risky source can be left out of a build without touching the app.

Success targets (confirm during M1):

- Cold start under 2 s on a mid-range phone.
- Library scan of 2,000 tracks under 30 s.
- 1 h of screen-off playback with no stop or skip.
- 7 days of personal daily use with zero crashes before the first public release.

## 2. Scope v1 and non-goals

| Area | In v1 | Out of v1 |
| --- | --- | --- |
| Library | Scan chosen folders; MP3, FLAC, M4A/AAC, OGG, OPUS; tags and embedded artwork | Cloud libraries, tag editing |
| Playback | Queue, shuffle, repeat, gapless, background playback, media notification, Bluetooth and lock-screen controls, sleep timer | Equalizer, crossfade, Chromecast/DLNA, Android Auto |
| Collections | Playlists, favorites (tracks, albums, artists), listening history; JSON import/export | Smart playlists, recommendations |
| Sources | Provider interface; Local, Internet Archive | Jamendo (deferred), running Nuclear's JS plugins unchanged |
| Offline | Download a track, album or playlist from a provider; storage limit and cleanup | Background sync of new releases |
| Nuclear pairing | Remote-control the PC player; import playlists and favorites from the PC | Two-way live sync, playing PC audio on the phone |
| UI | English; light and dark themes | Translations, custom theme editor |

Non-goals for v1: iOS, any server or account, lyrics, scrobbling.

## 3. Architecture

One Expo app plus one small Kotlin module. Data flows one way: UI → state → services. Only the providers and the Nuclear link touch the network.

```text
UI (expo-router screens: library, search, now playing, playlists, downloads, PC remote)
  └─> State (Zustand: player, library, settings; rebuilt from SQLite on start)
        ├─> Player        expo-audio playlist, gapless, media controls ──> Android media session / foreground service
        ├─> Library scan  Kotlin Expo module over Android MediaStore ──> SQLite
        ├─> Downloads     expo-file-system, resume, storage limit    ──> SQLite
        ├─> Providers     local, archive (youtube: full only, v1.1) ──HTTPS──> Internet Archive
        └─> Nuclear link  Jam API client, LAN discovery, SSE           ──HTTP/SSE──> Nuclear on the PC (port 4120–4129)
SQLite (expo-sqlite): tracks, playlists, favorites, downloads, history, pairings, kv
```

Stack:

- Expo SDK 58 (React Native 0.88), TypeScript strict, expo-router. Dev client with `npx expo run:android`; release with local `gradlew assembleRelease`. No Expo Go; EAS only as a fallback. Continuous Native Generation: `android/` is generated by `npx expo prebuild` and not committed.
- Audio: expo-audio `AudioPlaylist` for the queue and gapless playback. `setActiveForLockScreen` keeps the media foreground service alive; without it Android stops audio after about 3 minutes in the background. Config plugin option `enableBackgroundPlayback: true`. Gapless on Android is verified in M1.
- Not react-native-track-player: v5 needs a paid licence for freelancers and revenue apps; v4 is frozen.
- Library: a local Expo module in Kotlin reads `MediaStore.Audio` (title, artist, album, album artist, track number, duration, size, date modified, album id) in one query, because expo-media-library does not expose tags.
- Storage: expo-sqlite with hand-written forward migrations behind a small `Db` interface, so tests run on better-sqlite3 in Node.
- Network: `fetch` for providers and the Jam API; an SSE client for `/api/events` (evaluate react-native-sse in M3).
- Tests: Jest (jest-expo) with React Native Testing Library; Maestro flows on a real device.

Module layout:

```text
app/                  expo-router screens
src/
  db/                 Db interface, migrations, queries
  stores/             zustand: player, library, settings
  player/             expo-audio wrapper, queue, play counter
  library/            scanner service, artwork cache
  providers/          SourceProvider interface; local, archive
  providers-youtube/  full flavour only; excluded from clean builds at bundle time (v1.1)
  downloads/          queue, resume, storage limit
  nuclear/            Jam API client, SSE, pairing
  i18n/               en
modules/media-store/  Kotlin Expo module over MediaStore
```

## 4. Music sources

```ts
interface SourceProvider {
  id: string; // 'local' | 'archive' | 'jamendo' | 'youtube'
  capabilities: Array<'search' | 'stream' | 'download' | 'albums' | 'artists'>;
  search(q: string, opts: { types: SearchType[]; limit: number }): Promise<SearchResult>;
  resolveStream(ref: ProviderRef): Promise<{ url: string; mime: string; expiresAt?: number }>;
  download?(ref: ProviderRef, dest: string, onProgress: (p: number) => void): Promise<LocalFile>;
}
```

| Provider | Build | What it gives | Key / limit | Licence of content |
| --- | --- | --- | --- | --- |
| Local files | All | The device library, fully offline | None | The user's own files |
| Internet Archive | All | Search, stream, download of public audio collections | No key | Mostly public domain or CC; per item |
| Jamendo (deferred, not in v1) | — | Search, stream, download of independent music | `client_id`; non-commercial tier 35,000 requests/month, so each user would enter their own key | CC licences, per track |
| YouTube (youtubei.js, MIT) | `full` only (v1.1) | Search and stream; download | None; breaks when YouTube changes | Copyrighted; against YouTube's terms |

Not in v1: SoundCloud (API keys need a paid Artist Pro subscription), Spotify (no audio access for third-party players). NewPipeExtractor (GPL-3.0, Java) is not used.

## 5. Desktop sync with Nuclear

Nuclear Jam's HTTP API binds to `0.0.0.0` on ports 4120–4129 and has no authentication. Since Nuclear 1.55 (`http_api/access.rs`) it answers only callers on loopback, private and link-local addresses whose Host header is an IP address or `localhost`; everything else, Tailscale `100.64.0.0/10` and host names included, gets 403 `{"error":"Forbidden"}`. Remote control therefore works on the PC's own Wi-Fi only, and needs no change to Nuclear.

| Feature | Endpoint(s) | Works today |
| --- | --- | --- |
| Pair by LAN discovery or manual IP address | probe `/api/health` on ports 4120–4129 | Yes (same Wi-Fi) |
| Live now-playing and queue | `GET /api/events` (SSE: `queue`, `playback`, `settings`) | Yes |
| Play, pause, next, previous, seek, volume, shuffle, repeat | `POST /api/playback/*` | Yes |
| Search on the PC and send tracks to its queue | `POST /api/search`, `POST /api/queue/add` | Yes |
| Favorite the PC's current track | `POST /api/favorites/tracks/add` | Yes |
| Lyrics of the PC's current track | `GET /api/lyrics/current` | Yes |
| Import the PC's playlists | `GET /api/playlists` (Nuclear 1.55+, `routes.rs`) | Not possible: the endpoint returns the index only, no tracks (dropped 2026-12-09, see Decisions) |
| Import the PC's favorites | No read endpoint | No |

v1 import path: Nuclear exports playlists as JSON; the phone imports those files via the share sheet or file picker. Track refs are re-resolved through the matching provider; unresolved items stay marked "not available offline". Imports are one-way and additive; a re-import updates the playlist with the same Nuclear id and never deletes phone-only items.

No upstream PR: Nuclear does not accept code contributions. Reading the PC's playlists and favorites directly is evaluated in M3 as an "Aulos Link" Nuclear plugin that would use the existing Jam settings endpoints as a mailbox (spike only).

Reference: nukeop/nuclear `packages/docs/integrations/http-api.md`, `packages/player/src-tauri/src/http_api/mod.rs` at commit `5221018` (2026-10-22); access rule `http_api/access.rs` and `GET /api/playlists` in `routes.rs` as of commit `ad0a14f` (2026-11-01, Nuclear 1.55).

## 6. Data model

One SQLite database holds everything durable; Zustand holds only UI and player state. A track is one row whether local, downloaded or streamed, keyed by `(provider, provider_ref)`.

| Table | Key columns | Purpose |
| --- | --- | --- |
| `tracks` | `id` PK, `provider`, `provider_ref` (unique pair), `title`, `artist`, `album`, `album_artist`, `track_no`, `disc_no`, `duration_ms`, `artwork_uri`, `local_path` (null if not on device), `file_mtime`, `file_size` | Every playable track |
| `tracks_fts` | FTS5 over `title`, `artist`, `album` | Instant offline search |
| `playlists` | `id` PK, `name`, `nuclear_id` (unique, nullable), `created_at`, `updated_at` | User and imported playlists |
| `playlist_items` | (`playlist_id`, `position`) PK, `track_id` | Ordered playlist contents |
| `favorites` | (`kind`, `key`) PK, `added_at`; `kind` = track, album or artist | Favorites |
| `downloads` | `track_id` PK, `status`, `bytes_done`, `bytes_total`, `error`, `updated_at` | Download queue and resume |
| `history` | `id` PK, `track_id`, `played_at`, `ms_played` | A play counts after 30 s or half the track |
| `pairings` | `id` PK, `name`, `base_url`, `last_seen_at` | Paired Nuclear desktops |
| `kv` | `key` PK, `value` (JSON) | Settings |
| `http_cache` | `key` PK (provider + normalised request), `body` (JSON), `fetched_at`, `ttl_s` | Provider response cache (M2) |
| `schema_migrations` | `version` PK, `applied_at` | Forward-only migrations |

Albums and artists are SQL views over `tracks`. Remote tracks (M2) also store `license_url` and `attribution`, and are written to `tracks` only when the user queues, saves, favourites or downloads them, not for every search result. Nothing secret ships in the APK or the repo.

## 7. Licensing, distribution and risks

The app copies no Nuclear code (it only calls Nuclear's HTTP API), so AGPL does not apply. Licence: GPL-3.0-or-later. All planned dependencies are permissive (expo-audio MIT, youtubei.js MIT); check every new dependency's licence for GPL-3.0 compatibility.

| Flavour | Providers | Channel | Signing |
| --- | --- | --- | --- |
| `clean` | Local, Internet Archive | GitHub Releases, F-Droid, Google Play (from 1.1.1) | Own release keystore, kept outside the repo with an offline backup; the Play bundle is signed with a separate upload key |
| `full` (v1.1) | `clean` + YouTube | GitHub Releases only (F-Droid only with the NonFreeNet anti-feature) | Same keystore, `applicationId` `com.anywecon.aulos.full` |

Every release ships the APK and its SHA-256 checksum, built locally with `gradlew assembleRelease`.

| Risk | Impact | Mitigation |
| --- | --- | --- |
| YouTube changes break the extractor | `full` stops streaming until updated | Isolated provider; `clean` unaffected |
| YouTube terms / takedown requests | Repo or release takedown | YouTube provider in its own repo |
| Play copyright policy bans unauthorised download apps | `full` can never be listed; Internet Archive search has no licence filter (about 85 % of the matching items state no licence, 2027-01-01) | Only `clean` goes to Play; decide on a licence filter before the production release (`docs/play-store.md`) |
| Jam API has no authentication | Anyone on the same network controls the PC player | Warn in pairing UI; Windows firewall: allow Nuclear on Private networks only; turn Jam off on public Wi-Fi |
| Cleartext HTTP to the PC | LAN traffic to Jam is unencrypted | App-level guard allows HTTP only to private-network hosts; Nuclear 1.55+ itself answers only its local network |
| MediaStore returns nothing or a part of the library (permission revoked, SD card unmounted, index rebuilt after an OS update, first-launch race) | The scan would remove those tracks, and their playlist entries, favourites and history with them | Removal guard (1.0.0): when the MediaStore returns no tracks while the library has local tracks, or more than 50 % of at least 20 local tracks are missing in one scan, nothing is removed (additions and updates still apply) and the Library says so; "Remove missing tracks" removes them after a confirmation. Tracks in excluded folders do not count as missing |
| Nuclear changes Jam's access rules or API | The remote stops working for some setups (1.55 refused Tailscale and host names) | Typed 403 error with an explanation in the app; Maestro M3 flows against the real Nuclear before each release; re-check upstream `http_api/` on Nuclear updates |
| OEM battery killers stop background audio | Playback stops with screen off | Media foreground service via lock-screen controls; one-time battery-optimisation prompt |
| Play personal accounts created after 2023-11-13 need 12 testers opted in for 14 days in a row | Delay before production | Closed test before production; rule checked 2027-01-01 (`docs/play-store.md`) |

## 8. Milestones and verification gate

None starts until the previous gate passes on a real phone.

| Milestone | Scope | Gate |
| --- | --- | --- |
| M0 Foundation | Expo SDK 58 project, TS strict, lint, Jest; SQLite schema and migrations; Kotlin MediaStore module; i18n scaffolding | Release APK builds locally with Gradle; typecheck, lint and tests pass with 0 warnings; app starts on a real phone and shows the scanned track count |
| M1 Offline player | Library browse, queue, gapless, background; lock screen, Bluetooth, sleep timer; playlists, favorites, history; FTS search that ignores accents (Greek tonos included); R8 minify and resource shrinking on release | 2,000-track scan under 30 s; 1 h screen-off playback with no stop; cold start under 2 s; all Maestro flows pass on the S23 and on an API 31 emulator |
| M2 Sources and downloads | SourceProvider interface; Internet Archive; downloads with resume and storage limit | Search, stream and download a track, then play it in airplane mode; provider tests use recorded HTTP fixtures |
| M3 Nuclear pairing | LAN discovery and manual pairing, live remote over SSE; PC search and send to the PC queue; import Nuclear JSON playlists; Aulos Link plugin spike | Control the PC over LAN and Tailscale (Tailscale void since Nuclear 1.55, see Decisions); an imported Nuclear playlist plays on the phone; spike report with go/no-go |
| M4 Release | English UI; app icon; ABI splits; release signing; `clean` flavour; public repo `anywecon/aulos`; signed APKs and SHA-256 on GitHub Releases | RC: full suite on the S23, fresh install on API 31 and API 36 emulators, F-Droid metadata ready; final: 7 days of daily use on the S23 with zero crashes |
| M5 1.1.0 | Downloads continue in the background (user-initiated data transfer job on Android 14+, `dataSync` foreground service on 7–13) with progress and Cancel; Node 24; TLS proxy via the Windows certificate store; licence text with the App Store exception | A download started without playback completes with the app backgrounded and the screen off and plays offline; Cancel in the notification stops it; it resumes after a force-stop on the next launch; Wi-Fi only holds |
| M7 1.1.1 | First Google Play release next to GitHub: app bundle build with an upload key; privacy policy linked in About; store texts, Data safety, content rating and foreground service declarations; feature graphic and two videos | The unsigned bundle passes `scripts/release-bundle.ps1 -Unsigned` (versionCode 10039, 16 KB pages); the 4 APKs keep their versionCode scheme; Maestro passes on API 31 and 36; the owner signs, uploads and completes the Console forms |

Verification gate (every milestone and in CI):

```bash
npm run typecheck        # tsc --noEmit
npm run lint             # eslint . --max-warnings 0
npm test -- --ci         # jest
cd android && ./gradlew lint assembleRelease
maestro test .maestro/   # where flows exist; otherwise the on-device checklist in SESSIONS.md
```
