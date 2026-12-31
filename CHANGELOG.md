# Changelog

## Unreleased

This update adds skip buttons, linked screens and YouTube's own subtitles, and closes security problems found in a review of 0.3.0. Update when you can. The [user guide](docs/usage.md) shows the new features with screenshots.

### Name

- TesPlay's old name is gone from the database file, the backup folders, the session cookie and the Docker names. An existing database is renamed on the first start and nobody has to sign in again. Docker installations keep their `aperture-data` volume as long as `DATA_VOLUME_NAME=aperture-data` is in `.env`, as it is in earlier copies of `.env.example`. [Check this before you update](docs/deployment.md#upgrading-an-older-docker-installation).

### New

- **Skip Intro, Skip credits and Next episode:** buttons at the marked parts of a title from Plex, Jellyfin, Emby or Silo. "Show skip buttons" in Settings › Playback turns them off. Based on an idea from FreeStuffCrazy.
- **Skip sponsors on YouTube:** a skip button, or automatic skipping. Off by default. It uses [SponsorBlock](https://sponsor.ajay.app).
- **YouTube's own subtitles:** the subtitles of the video itself, automatic captions and a translation into your subtitle language. OpenSubtitles, upload and paste no longer show for YouTube. Based on an idea from Drive-In.
- **Linked screens:** watch the same video in step on your other signed-in screens, such as the rear screen, an iPad or a phone. Play, pause, skip and speed work for everyone; sound, subtitles and quality stay separate. Based on an idea from FreeStuffCrazy.
- **Steering wheel controls:** the car's next and previous buttons change the episode or queue item, and skip forward or back when there is none. This uses the browser's standard media buttons, so it depends on the car's software.
- **Channel logos for IPTV lists from every country:** TesPlay matches each channel by name, country and guide ID, saves the logos on your server and checks for changes every week. Channels without a clear match keep the logo from your list.
- **Daily yt-dlp updates:** the Docker YouTube resolver looks for a new version every day, tests it first and keeps the working one if the test fails. `YT_DLP_AUTO_UPDATE=false` turns this off.
- **New Settings layout:** ten pages in four groups (Watching, Your library, You and Server), so each setting sits with the ones it belongs to. Customize Home, the order of live channels, parental control and the household code can be opened from Settings too. Old links to a Settings section still work.
- **Source logos:** sources show their own logo wherever they are listed, in Settings, on Home and on the phone.

To update, rebuild `app` and, if you use it, `youtube` together. Compose creates a new `yt-dlp-versions` volume, which needs no backup.

### Faster

- Plex pictures load at the size a screen shows instead of the original size, so Home uses far less memory and data. If Plex can't resize a picture, TesPlay shows the original.
- An IPTV film or episode you just opened starts without asking your provider for the same details again.

### Security

- Another account's own source can only use an address on your home network after you turn on "Can use home network addresses" for that person in Settings › Household accounts. Sources they already had keep working at the same address.
- Changing the address of a source asks for its password again (for Plex, the token). A Jellyfin, Emby or Silo account without a password has to be removed and added again.
- Signing in opens the first profile without a lock. If every profile is locked, TesPlay asks who is watching and wants the household code. That also applies to a car screen signed in with a QR code.
- Connecting a phone to a screen on a locked profile asks for the household code, unless you scan or type the code shown on that screen.
- Kids profiles and age limits also apply when a title is played, saved, queued or sent from a phone. A source that gives no age rating can't play films and series on a kids profile.
- A shared YouTube source gives others search, channels, public playlists and playback. They no longer see your subscriptions, playlists, suggestions or private and unlisted videos.
- What others watch on a shared Plex, Jellyfin, Emby, Silo or Channels DVR source stays in TesPlay. It doesn't reach your history or favorites there, and they don't see your progress, watched marks, Watchlist or favorites.
- When Plex converts a video, people using your shared Plex source hear the audio track you have set there and can't change it. Plex would change it for you too. With "Direct Play only" on, every track stays available.
- Phone videos may take 2 GB per account and 3 GB together, and one account can have two of them converted at a time. That leaves room for the others.
- A damaged subtitle file no longer holds the server up for seconds.
- Password sign-in stops for 15 minutes after 20 wrong tries for one name from one address, or 100 from one address. Behind a proxy or tunnel, set `TRUST_PROXY=1`; the start-up log warns when it looks forgotten.
- Broken or oversized answers from a provider no longer stop the server or hold it up. A playlist with more than 15,000 parts is refused.
- Lists of episodes from different shows, such as Continue Watching and Recently Released Episodes in a Plex library, show posters with the show, season, episode and title instead of bare numbers. Saved episodes in My List are named the same way.
- When Plex can't be reached for a moment, Home tries again instead of keeping bare library names until you open a new tab. The library tiles now show artwork.
- Servers whose DNS returns made-up addresses in 198.18.0.0/15, as some VPN tools do, can't reach their sources. Turn that DNS option off for TesPlay.
- The Docker images are pinned to exact versions of Node and cloudflared.

## 0.3.0 (2026-12-24)

TesPlay has a new interface, five more sources, a full TV guide, server-side conversion and a rebuilt Settings screen. Read [Upgrading to 0.3.0](#upgrading-to-030) before you update an existing installation.

No Tesla test results have been recorded for this version yet. The [tested vehicles](docs/compatibility.md) were reported on earlier versions.

### New look

- The whole interface is redesigned: near-black background, large artwork, one typeface and red for the things that need attention. TesPlay is dark only.
- One bar at the top holds Home, Live TV, Movies, Series, YouTube and My List, then search and your profile. Recordings joins them when a Channels DVR server is connected. The bottom dock is gone.
- Home opens on a large rotating title. Customize Home chooses which rows show and in what order, and live channels you watch often come first.
- Titles open on a page of their own with a backdrop, title logo, cast, file details and quality badges. Series show their episodes as a row with season tabs.
- Settings is one sheet with four sections: Playback, Accounts, Sources and, for the owner, Server.
- "Who's watching?" is a full-screen profile picker. A screen can be given a start-up profile to skip it.
- Tesla's updated browser draws pages about 50% larger. The new Interface size setting corrects that automatically on a Tesla screen, or you can set the size yourself.
- With Reduce Motion on, movement becomes short fades.

### Sources

- **Jellyfin:** movies, shows, collections, search, artwork, resume, progress and favorites, with a username and password or Quick Connect from the phone.
- **Emby and Silo:** the same library features as Jellyfin, without Quick Connect. Emby has only been checked against a simulated server so far; Jellyfin and Silo were checked against real ones.
- **Channels DVR:** live TV, a guide, recordings, resume and watched sync, and an optional quality cap per connection. Based on the d31tcjg fork.
- **Free TV:** seven official free 24/7 news channels (DW, Sky News, CBS News 24/7, TRT World, Al Jazeera English, NHK World-Japan and CGTN). On by default; the owner can turn it off in Settings.
- **YouTube Home:** your own suggestions from the YouTube app, after signing in once with your phone. YouTube offers no official way to do this, so it can stop working. The rest of the YouTube page does not depend on it. Based on work by forrestpowers.
- The newest uploads from your YouTube subscriptions refresh every 15 minutes.
- Plex plays the original file by default. A connection with no saved server address asks you to reconnect instead of failing with "Invalid URL" (from the Todua992 fork).
- Stremio shows anime and other custom catalogs, titles still open when an add-on fails, and subtitles made for your file come first. Based on work by chocomint02.
- Owners can add a source from their phone: scan the QR code in Settings › Sources and fill in the details there. Codes last ten minutes and work once. Plex sign-in can finish on the phone too.

### Live TV

- Live TV has a list with a preview, a grid and a guide. Choosing a channel in the list plays it in the preview, and full screen continues the same stream.
- The guide fills itself for M3U and Xtream from the playlist's own guide link, Xtream's guide or an XMLTV address you add. It refreshes every six hours.
- Catch-up plays past programmes on channels whose provider keeps an archive.
- Choose a programme that has not started to be reminded when it does.
- Edit hides or reorders channels and categories, per profile.
- Channel and title names lose provider labels such as "NL |" and tags such as MULTI.
- Turkish and Dutch channels without a logo of their own get one, on a tile coloured to match. See the [credits](docs/credits.md#channel-logos).

### Finding something to watch

- Search covers all sources at once and shows a title once when several sources have it. If one copy fails to play, the player moves on to the next.
- Discover lists trending, top-rated and genre picks from TMDB, limited to titles your own libraries have. It needs the owner's TMDB API key.
- With that key, films and series also get TMDB posters, backgrounds, logos and episode pictures.
- Start-up, large libraries, search and jumping through a video are faster.

### Playback

- "Direct Play only" is on by default for Plex, Jellyfin, Emby and Silo: the original file plays and nothing is converted. Turn it off in Settings › Playback to allow conversion or a lower quality.
- The server can repackage streams the browser cannot open, and convert their sound to AAC. Converting video to H.264 is a separate choice for the owner. The timeline still covers the whole title.
- When a screen cannot decode a file, TesPlay tries server processing at the same position, if the owner allows it, before it shows an error.
- Dolby Digital and Dolby Digital Plus play in stereo on browsers that cannot decode them. DTS and TrueHD still need conversion.
- Downloaded video stays in memory around the current position, so short skips and pauses do not reload the stream. Interrupted downloads continue where they stopped.
- Speech and music keep their pitch at other speeds. Speeds run from 0.5× to 2×.
- Skips are 5, 10, 15 or 30 seconds, set per screen. "Hold to speed up" plays at 2× while you hold the picture and is off by default.
- When TesPlayer cannot decode a stream, the browser's own video player takes over if it can play the file.
- A stream that fails reconnects up to twice by itself. Errors now say what the server reported and which formats were involved.
- The title, artwork, play and pause can show in the car's media player.
- A passenger reminder appears before the first video in a Tesla browser. It can be turned off per screen.
- Playback works on Tesla browsers that lack `AbortSignal.any`.
- "Original" can be saved as the default quality.
- YouTube plays at 720p by default, or 1080p on newer screens. It keeps the original soundtrack instead of an automatic dub, unless your profile prefers another language.

### Subtitles

- Text subtitles inside MKV files show while the original file plays.
- Subtitles can be searched on OpenSubtitles, and results made for exactly your file come first. The owner adds an API key.
- You can load an `.srt` or `.vtt` file in the player.
- Timing can be shifted in the player and on the phone remote. Size, colour and background are set per screen.
- Older text encodings show the right letters.

Much of the subtitle work is based on work by chocomint02.

### Accounts and profiles

- Sign in with Google on the car screen: scan the code, approve on your phone. The owner links each Google address to an account first. The same approval can connect that person's YouTube subscriptions.
- You stay signed in for 30 days, and each day you use TesPlay starts the 30 days again. It was 7 days. Based on work by Todua992.
- Everyone can change their own password, on their phone. That signs out their other screens.
- Profiles have avatars and parental controls: a kids profile, a film age limit, hidden adult content and a lock, behind one household code.
- `scripts/reset-password.mjs` resets any account's password from the server, including the owner's.
- Failed sign-ins are logged with the reason, browser and address, without the typed name or password.

### For the owner

- Settings › Server covers what the server may convert, how many conversions run at once, hardware acceleration, HDR colour conversion, Free TV, and the TMDB and OpenSubtitles keys.
- New environment settings: `GOOGLE_DEVICE_CLIENT_ID`, `GOOGLE_DEVICE_CLIENT_SECRET` and `YOUTUBE_MAX_HEIGHT`. Native installs can also set `TMDB_API_KEY`, `TRANSCODE_DIR` and `TRANSCODE_SCRATCH_BYTES`; Compose fixes the last two itself. See the [deployment guide](docs/deployment.md#environment-settings).
- The YouTube resolver uses yt-dlp 2026.12.12.
- Vite and the XML parser are updated for published security advisories.

### Upgrading to 0.3.0

1. [Back up](docs/deployment.md#backups-and-moving-hosts) the database and its encryption key.
2. Rebuild `app` and, if you use it, `youtube` together. The new app sends options that an older resolver rejects.
3. If your `.env` sets `YT_DLP_VERSION`, change it to `2026.12.12`.
4. Docker Compose now mounts a 1 GiB `/transcode` area in memory for conversions, which counts towards the container's memory. Lower it on a small host.
5. Press Refresh once on M3U playlists added before this version to pick up their catch-up details.
6. HDR colour conversion needs an FFmpeg with the `zscale` and `tonemap` filters.

## 0.2.2 (2026-11-05)

- Watch History opens with the 20 most recent titles and shows 20 more at a time.
- Docker Compose groups the services under `tesplay` and reuses the existing named data volume.

## 0.2.0 (2026-11-04)

Initial versioned source release of TesPlay, a self-hosted media hub for the Tesla browser.

- Connected-library browsing for Plex, IPTV, Google Drive, Stremio addons, YouTube and radio, subject to source requirements.
- TesPlayer canvas playback, profiles, saved lists, history, resume and episode navigation.
- QR sign-in, paired phone controls and temporary phone-video upload/conversion.
- Native Node.js and Docker Compose setup with SQLite persistence and encrypted connection credentials.
- Maintainer-reported compatibility with six Intel/AMD Tesla configurations; see [tested vehicles](docs/compatibility.md).
- Paid subscription features removed; noncommercial source licensing and attribution requirements documented.
- Public-facing documentation, demo screenshots and community issue-reporting guidance.

Bring your own authorized media and service accounts. Use only while safely parked in Park. See the [README](README.md) for capabilities, current limits, installation and license terms.
