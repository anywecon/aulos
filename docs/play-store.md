# Google Play listing and declarations

Ready to copy into Play Console for `com.anywecon.aulos`. Only the `clean` flavour (local library,
Internet Archive, Nuclear remote) goes to Play. Rules were read on Google's help pages on
2027-01-01; links are next to each section. Answers marked **(judgement)** are our reading where
Google's page does not settle the point: check them again in the Console.

Publishing steps are in [RELEASING.md](../RELEASING.md) → Google Play.

## Before the production release

1. **Internet Archive search is not limited to free licences** (see [the finding](#internet-archive-finding)).
   Decide on it before submitting: it bears on the
   [Intellectual Property policy](https://support.google.com/googleplay/android-developer/answer/9888072),
   whose examples of violations include streaming apps that let users download copyrighted content
   without authorisation.
2. **Testing:** a personal developer account created after 13 November 2023 needs a closed test with
   at least 12 testers opted in for 14 days in a row before production
   ([rule](https://support.google.com/googleplay/android-developer/answer/14151465)).
3. **16 KB pages:** from 1 February 2027 updates without support cannot be released; the bundle
   supports them (`scripts/release-bundle.ps1` checks it).

## Store listing

| Field             | Value                                                                    |
| ----------------- | ------------------------------------------------------------------------ |
| App name          | `Aulos` (30 characters at most)                                          |
| Short description | `fastlane/metadata/android/en-US/short_description.txt` (80 at most)     |
| Full description  | `fastlane/metadata/android/en-US/full_description.txt` (4,000 at most)   |
| Release notes     | `fastlane/metadata/android/en-US/changelogs/<versionCode>.txt`           |
| App icon          | `fastlane/metadata/android/en-US/images/icon.png` (512 × 512)            |
| Feature graphic   | `fastlane/metadata/android/en-US/images/featureGraphic.png` (1024 × 500) |
| Phone screenshots | `fastlane/metadata/android/en-US/images/phoneScreenshots/` (2 to 8)      |
| App or game, type | App, Music & Audio, free                                                 |
| Contact email     | `anywecon@gmail.com`                                                     |
| Website           | `https://github.com/anywecon/aulos`                                      |
| Privacy policy    | `https://github.com/anywecon/aulos/blob/main/PRIVACY.md`                 |

The texts live only in the fastlane files, so GitHub, F-Droid and Play cannot drift apart. They do
not say that the Internet Archive results are all public domain or Creative Commons, because they
are not.

The privacy policy must be a public page that users cannot edit, not a PDF, and linked in the app
([rule](https://support.google.com/googleplay/android-developer/answer/9859455)); Settings → About
links it. Push `PRIVACY.md` to `main` before entering the URL.

## App access, ads and other App content forms

| Form                                         | Answer                                                                                                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| App access                                   | All functionality is available without special access. The PC tab needs the free Nuclear player on the user's own PC; tell the reviewer in the notes. |
| Ads                                          | No ads                                                                                                                                                |
| Advertising ID                               | Not used (no `AD_ID` permission)                                                                                                                      |
| News, health, financial, government features | None                                                                                                                                                  |
| Account deletion                             | The app has no accounts                                                                                                                               |

## Data safety

Source: [Data safety form](https://support.google.com/googleplay/android-developer/answer/10787469).
Google counts data as _collected_ when the app transmits it off the device, whoever receives it.
So "the developer receives nothing" is not enough to answer "No data collected".

| Question                                      | Answer | Reason                                                                                                                                                                             |
| --------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does the app collect or share user data?      | Yes    | Search words leave the phone for archive.org                                                                                                                                       |
| Is all collected data encrypted in transit?   | No     | archive.org is HTTPS only, but "Search on PC" sends the same type of data to the user's own PC over plain HTTP, the only thing Nuclear offers **(judgement: the cautious answer)** |
| Can users request that their data is deleted? | No     | The developer holds no data, so there is nothing to request; data on the phone is deleted in the app or by uninstalling                                                            |

### Declared: App activity → In-app search history

| Question              | Answer                 | Reason                                                                                                                                                                                          |
| --------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Collected             | Yes                    | The words typed in Search with "Internet Archive" selected go to archive.org; words typed in "Search on PC" go to the user's PC                                                                 |
| Shared                | No **(judgement)**     | archive.org is a third party, but the transfer follows a specific user action where the user expects it: they choose "Internet Archive" and type the search. Google exempts this from "sharing" |
| Processed ephemerally | No                     | We cannot state how long archive.org keeps requests; Aulos itself keeps recent answers, with their words, on the phone                                                                          |
| Required or optional  | Users can choose       | Library search stays on the phone; nothing is sent until the user selects the source, which can be disabled in Settings → Sources                                                               |
| Purpose               | App functionality only | It returns the results; no analytics, ads or personalisation                                                                                                                                    |

### Not declared, and why

| Data                                                     | Why                                                                                                                                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opened, streamed and downloaded items                    | The request for the file the user asked for; no record of use is sent besides it **(judgement: "App interactions" is the type to add if Google asks)**                        |
| Title and artist in "Send to PC"                         | Sent, on the user's tap, to the user's own PC; no music file is sent **(judgement: the page does not cover a user's own device)**                                             |
| IP address, User-Agent                                   | Part of every connection; not used to infer location or identify anyone. Google asks to declare an IP address by its use                                                      |
| Music files, tags, playlists, history                    | Read and stored on the phone only                                                                                                                                             |
| Android backup                                           | Run by Android into the user's own Google account; the developer has no access **(judgement: the page covers user-made uploads to their own cloud storage, not Auto Backup)** |
| Error details                                            | Copied to the clipboard by the user; never sent                                                                                                                               |
| Location, contacts, identifiers, crash logs, diagnostics | Not accessed; there is no analytics, ad or crash SDK                                                                                                                          |

## Content rating

Source: [Content ratings](https://support.google.com/googleplay/android-developer/answer/9859655).
The page does not publish the questions, so these are the facts to answer from, matched to the
topics the IARC questionnaire is known for. Use `anywecon@gmail.com` and the category for apps that
are not games, social or communication apps.

| Topic                                                                   | Answer  | Fact                                                                                                                                             |
| ----------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Violence, sexual content, language, drugs, gambling in the app itself   | No      | The app ships no media and has no such content                                                                                                   |
| Content that is not part of the download (internet or streamed content) | **Yes** | It searches and streams Internet Archive audio, uploaded by many people and not reviewed by us; some of it has explicit language or adult themes |
| Is that content curated or filtered by us?                              | No      | Results come straight from archive.org                                                                                                           |
| User interaction, chat, sharing content with others                     | No      | There are no accounts and no contact between users                                                                                               |
| Shares the user's location                                              | No      | No location permission                                                                                                                           |
| Digital purchases                                                       | No      | No payments                                                                                                                                      |
| Web browser or search engine                                            | No      | It searches one audio catalogue and opens a few fixed links and licence pages in the browser                                                     |

Expect a "Parental guidance" type of rating in some regions: Google describes it for apps that work
as portals to streamed content. Do not answer "No" to internet content to get a lower rating:
misrepresentation can lead to removal.

## Target audience

- **Age groups:** 18 and over only **(judgement)**. Results from the Internet Archive are not filtered
  and can hold adult themes. 16–17 could be added later; the groups under 13 would bring in the
  [Families policy](https://support.google.com/googleplay/android-developer/answer/9867159).
- **Could the store listing appeal to children unintentionally?** No: no characters, games or child themes.

## Foreground services

Source: [Foreground service declaration](https://support.google.com/googleplay/android-developer/answer/13392821).
App content → Foreground service permissions. The bundle declares two types. Each needs a
description, the effect of a delay or interruption, a use case and a link to a video that shows the
user starting the feature.

### `mediaPlayback` (`FOREGROUND_SERVICE_MEDIA_PLAYBACK`)

- **Use case:** Media Playback.
- **Description:** Aulos is a music player. When the user taps a track, an album or Play, the service
  plays the music from the phone or the Internet Archive and keeps it playing while the screen is off
  or another app is open. A media notification shows the track with play, pause, next and previous.
  The service never starts on its own.
- **If the start is deferred:** the music does not start when the user taps Play.
- **If it is interrupted:** the music stops in the middle of a track, and the notification,
  lock-screen and Bluetooth controls disappear.
- **Video:** [`docs/play/media-playback.mp4`](play/media-playback.mp4)

### `dataSync` (`FOREGROUND_SERVICE_DATA_SYNC`)

- **Use case:** Network transfer: Upload or download.
- **Description:** The user taps Download on a track or album from the Internet Archive. The service
  downloads the audio files and shows a notification with progress and a Cancel button, and stops
  when the last file is done. It is used on Android 7 to 13 only; on Android 14 and later the same
  download runs as a user-initiated data transfer job. Only files the user asked
  for are downloaded; an interrupted download resumes when the user opens Aulos again or the network
  returns.
- **If the start is deferred:** the download does not begin while the user waits for it.
- **If it is interrupted:** the download pauses and the file cannot be played offline until Aulos
  resumes it.
- **Video:** [`docs/play/background-download.mp4`](play/background-download.mp4), recorded on Android 12,
  where the service is used.

Google does not name a required video host. Upload the files where the reviewer can open them
without signing in (an unlisted YouTube video is the usual choice), or use the GitHub page of the
file on `main`.

Both videos come from an Android 12 emulator and show fictional media only (`scripts/store-video-*.yaml`). In the download video the archive
is `scripts/mock-archive.ts`: the same app, with only the archive.org address pointing to it.

## Internet Archive finding

Checked on 2027-01-01 with the app's own search query (`src/providers/archive/api.ts`):
`mediatype:(audio) AND format:("VBR MP3" OR "MP3")` has **no licence condition**.

| Items that match the app's query                                         | Count      | Share |
| ------------------------------------------------------------------------ | ---------- | ----- |
| All                                                                      | 13,570,936 | 100 % |
| With any licence link                                                    | 2,027,281  | 15 %  |
| With a creativecommons.org link (Creative Commons or public domain mark) | 1,951,763  | 14 %  |
| **Without a licence link**                                               | 11,543,655 | 85 %  |
| Marked access-restricted                                                 | 4,527,484  | 33 %  |

- Searching "beatles" gives 29 of the first 30 results without a licence. Such items can still be
  streamed and downloaded (4 of 4 tried answered).
- Access-restricted items show up in results but cannot be played (3 of 3 tried answered 401).
- The licence link is set by the uploader. The app shows it, or "Not stated by the source".

**Proposed fix, not made:** add
`AND licenseurl:(*creativecommons.org*) AND NOT access-restricted-item:true` to the query. Tried on
"jazz", "mozart", "beatles", "love song", "piano", "rock" and "podcast": every one of the first 30
results then has a creativecommons.org licence. It leaves 1,946,789 items. The cost: about 86 % of
results disappear, among them old recordings that are free but not marked. A licence link set by an
uploader can also be wrong ("beatles" still has 2,564 results), so the filter lowers the risk and
does not remove it. NC and ND licences allow personal listening and downloading.

The store texts, the README and the in-app hint (`search.remoteHint`) no longer say that the results
are public domain or Creative Commons.
