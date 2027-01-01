# Aulos privacy policy

Effective 1 January 2027. This policy covers the Android app **Aulos** (`com.anywecon.aulos`),
published by Any WeCon, from Google Play and from
[GitHub Releases](https://github.com/anywecon/aulos/releases).

**In short:** Aulos has no accounts, no ads, no analytics and no crash reporting, and its developer
runs no server. The developer receives no data from the app. Aulos uses the network when you
search, stream or download from the Internet Archive, and to control the Nuclear player on your own
PC once you have connected it.

## What stays on your phone

Aulos reads the title, artist, album, cover, folder, size and date of the music files on your
phone to show your library. It keeps these in its own storage:

- your library index, playlists, favourites, listening history and settings;
- the addresses of the PCs you connected to;
- files you downloaded, and a cache of recent Internet Archive answers that includes the words you
  searched for. An answer is used for up to 1 hour (searches) or 24 hours (items); older ones are
  no longer used, but stay stored until you clear the app's storage.

None of it is sent to the developer. If the app hits an error, the error screen can copy the details
for you; nothing is sent by itself.

## What Aulos sends, and to whom

### The Internet Archive (archive.org)

Only when you use the Internet Archive as the source, over HTTPS:

- **Search:** the words in the search box while "Internet Archive" is selected, including words you
  typed before you selected it. The search runs shortly after you stop typing, without a separate
  button, and also loads the details of the first results.
- **Albums, streaming and downloads:** which item or file you opened, played or downloaded. An
  interrupted download continues by itself when Aulos opens or the network returns.

As with any website, the Internet Archive also sees your IP address and the app's User-Agent. For
searches and downloads that is the Aulos version and the address of its source code; for streaming
it is the one of Android's media player, which can name your Android version and phone model. Aulos
adds no identifier of you or your phone. The Internet Archive handles this data under
[its own terms and privacy policy](https://archive.org/about/terms).

You can turn the source off in Settings → Sources. Aulos then sends nothing to the Internet
Archive, except that a download or track already in progress can finish. Tracks you already
downloaded keep playing.

### Nuclear on your own PC

Only after you connect Aulos to a PC in the PC tab. From then on Aulos **connects to the last PC you
used each time it starts**, also when you do not open the PC tab, and stays connected while it is
open, until you tap Disconnect. To stop this for good, disconnect and remove the PC from the saved
list.

- **Finding the PC:** when you tap the button that searches for it, Aulos asks every address of
  your Wi-Fi network whether Nuclear is running there. You can enter the address by hand instead.
- **Remote control:** playback, volume, queue and favourite commands, the words you type in "Search
  on PC", the name you give a playlist saved on the PC, and the title and artist of a track you send
  to the PC.

This traffic goes directly from your phone to your PC on your own network. Nuclear offers only
plain HTTP without a password, so it is **not encrypted**, and others on the same network could
read it. Use it only on networks you trust. What Nuclear itself does with a search is up to Nuclear.

### Covers of tracks playing on the PC

While Aulos is connected to a PC that plays a track, it loads the track's cover from the web address
Nuclear gives. That
address can belong to the music service Nuclear uses, which then sees your IP address and which
picture was loaded.

### Links

The source code, licence and privacy policy links open in your browser.

## Android backup

If backup is on in your phone's settings, Android saves the app's data (library index, playlists,
favourites, history, settings, saved PC addresses and the cache above) to your own Google account,
and can copy it to a new phone. Downloaded files are left out. The backup is run by Android and
Google under Google's privacy policy; the developer cannot see it. You can turn it off in the
Android settings.

## Permissions

- **Music and audio** (storage on Android 12 and lower): to read the music on your phone.
- **Notifications:** playback controls and download progress. Aulos works without it.
- **Internet and network state:** for the uses above and for "Wi-Fi only" downloads.
- **Foreground service and user-initiated data transfer:** to keep music and downloads running
  when you leave the app.

Aulos does not ask for your location, contacts, camera or microphone.

## Keeping and deleting data

The data on your phone stays until you delete it in the app, clear the app's storage in the Android
settings or uninstall Aulos. Backups can be deleted in your Google account. The developer holds no
data about you, so there is nothing to ask the developer to delete. For data held by the Internet
Archive, contact the Internet Archive.

## Children

Aulos is not directed at children. The Internet Archive holds audio from many contributors that
the developer does not select or review.

## Changes and contact

Changes to this policy are published on this page; its
[history](https://github.com/anywecon/aulos/commits/main/PRIVACY.md) is public. Questions:
**anywecon@gmail.com**.
