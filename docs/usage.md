# Using TesPlay

[Back to the README](../README.md)

## Tesla rear screen

Launch your deployed TesPlay URL from a link in a YouTube video description: use your own video (**Private recommended**), open it in the Tesla rear-screen YouTube app, expand the description and tap the website link. For a private video, sign into an account allowed to view it. Follow the [rear-screen walkthrough and screenshots](../README.md#on-the-rear-screen) for the full setup.

On a Tesla browser reporting 1280 × 720 (measured Model 3 rear-browser size) or 1280 × 800 (supplied panel specification), TesPlay opens its phone-remote screen automatically. Detection uses the reported display size and pixel ratio, including CSS-pixel rounding, rather than the browser viewport. A desktop or tablet at the same resolution keeps the regular interface; other Tesla display resolutions also keep it.

Scan the QR on your phone. A signed-out screen asks you to sign in and approve it on the phone, then opens that phone's remote automatically. An authorized screen pairs a guest phone directly. Once connected, the QR disappears and a short icon guide, connection indicator and Disconnect remote button appear. Media selection and playback controls stay on the phone; video fills the rear-screen page. Disconnect stops playback, revokes guest remotes and replaces the pairing code. Some browser versions require one tap to enable sound. Exact vehicle-model identification and the browser's surrounding system UI remain firmware-dependent; verify the flow on the actual rear screen.


## QR login and account settings

On the screen choose **Sign in with your phone**, scan the QR, sign in on the phone if necessary, compare the six-digit code, and explicitly approve the screen. The code expires after five minutes and works once. The QR contains a short-lived approval credential, not your password. It is rendered locally; no QR service receives it. First-time owners can create their account on the phone using the server setup token before approving the screen.

In **Settings → Sources → Add a source**, the owner scans a one-time code (valid ten minutes) to add an IPTV, M3U, Plex, Jellyfin, Emby, Silo or Channels DVR source with the phone's keyboard. The screen updates by itself when the phone saves it. The buttons below the code add a source on this screen; tap a saved source to browse, test, edit, choose IPTV categories or the Plex server and profile, reconnect Google, or remove it. Empty secret fields on an edit preserve saved values. Changing a Google OAuth client requires fresh consent for that client.

Both devices must reach the same installation. A QR containing `localhost` or `127.0.0.1` cannot connect a phone to your Mac: publish the installation and set `PUBLIC_URL=https://media.example.com`, or configure a reachable LAN address for local testing. Any existing Cloudflare Access login remains required on both devices. QR login authenticates TesPlay; it does not bypass the outer Access layer.

**Watch history** includes started and completed titles for the selected profile. Progress is checkpointed during playback, pauses and leaving the player. **Settings → Playback → Play the next episode** defaults on and is saved to your account. Xtream and Plex episode metadata determine the next episode across seasons, including when resumed from history. A short countdown offers **Stay here**.

Existing accounts keep using the original database filename, session cookie, Plex client identifiers and Docker volume name. These internal names are retained deliberately so the TesPlay rename does not create a fresh installation or sign out saved accounts.


## Libraries, playlists and shared accounts

Plex shows its actual library sections. Movies/TV libraries show the server’s existing hubs and collections, including recently added/watched and removal collections when supplied by that server. Click a row heading or **View all** for the complete paginated list. Plex Watchlist matches saved titles to the local server; titles absent from the server are shown as unavailable.

Home keeps the last successful preview across page reloads. IPTV and playlist catalogs stay encrypted on the server until you press **Refresh** or change the connection settings; there is no timed catalog refresh. A failed manual refresh retains the saved catalog. IPTV Home previews prefer recent titles with artwork supplied by the provider, while Movies and Series keep the complete collection.

Settings opens as a sheet over the current page with ten pages in four groups at the side; on a phone the list comes first and each page has a back button. [Navigation](navigation.md#settings) lists what each one holds. Signed-in screens marks this screen and lets you sign others out. You stay signed in for 30 days after your last visit. Passwords are changed on the phone: **Account and devices → Password** opens the page on the paired phone, or shows a QR code to it.

Movies, Series and Live TV combine supported libraries from connected services, with a connector filter beside search. Posters, contained channel logos and wide YouTube thumbnails follow their source. Star sidebar categories or Plex sections to keep them first.

In **YouTube → Subscriptions**, star channels to show their newest-first rows in **For you** and on Home. The add button saves videos to **YouTube → Playlists → Watch playlist** in order. **Play all** starts the first video; TesPlayer advances after its five-second countdown. This is a saved TesPlay playlist, separate from Google-owned playlists. Existing YouTube favorites migrate into it.

The owner manages people in **Settings → Household accounts**: create an account, share selected connectors and content types, restrict Plex libraries or IPTV categories, reset passwords, or disable access. Each account can also add and manage its own connections under **Settings → Sources**, alongside the libraries shared with it. Personal connections stay private to that account; shared connections can only be edited or reauthorized by their owner. Only the server owner can connect folders on the server. A member's own source can use an address on your home network only after you turn on **Can use home network addresses** for that person; sources they had before this setting existed keep working at the same address. A shared YouTube source gives others search, channel pages, public playlists and playback, but not your subscriptions, playlists, suggestions or private and unlisted videos. On a shared Plex source, what others watch is saved in TesPlay only, so it doesn't reach your Plex history, and they don't see your progress, watched marks or Watchlist. Shared credentials remain encrypted on the server. Each account has independent profiles, history, stars and playlists. Password resets/disable revoke sessions and approved sign-in QR codes. Changing grants takes effect on ongoing media requests too. Multiple accounts can stream independently, within the connected provider’s own simultaneous-stream allowance.

Anonymous visitors see only the QR/password login screen; private catalog, account and playback APIs require authentication.


## Live TV and the guide

Live TV has a list, a grid and a guide. In the list, choosing a channel plays it in the preview; full screen continues the same stream. **Edit** hides or reorders channels and categories for your profile.

The guide comes from the playlist, from Xtream or from an XMLTV address you add to the source, and refreshes every six hours. A clock marks channels with catch-up: choose a past programme to play it from the start. Choose one that has not started to get a reminder on that browser.

## Profiles and parental controls

**Who's watching?** opens once per visit when there are two or more profiles. Under **Edit**, a profile can be a kids profile, have a film age limit, hide adult content or be locked. A household code of 4 to 8 digits protects these settings. A kids profile sees only rated films and series, so IPTV titles without a rating stay hidden.

## Google sign-in on a screen

If the owner has [set it up](deployment.md#sign-in-with-google-on-the-car-screen), a signed-out screen offers **Sign in with Google**. Scan the code and approve on your phone. The owner links your Google address first under **Settings → Household accounts**.

## Rear screen troubleshooting

Open `/?screen-check=1` on the vehicle screen to see its browser identity, CSS screen size, pixel ratio and page dimensions. This opt-in page sends only those readings to the server log under `tesplay-screen-check` and displays a check code. Normal visits do not send diagnostic reports. The scaled pixel estimate is not a hardware measurement, particularly when page zoom is enabled. Rear mode recognises either the `Tesla` or `QtCarBrowser` browser identifier and still requires the specified display resolution.


## Title details, episodes and Plex continuity

Choose a title to open its page, with artwork, synopsis, cast, file details and playback settings. Pick the audio, subtitles and quality, and resume or start over. If several sources have the title, you can choose which copy plays. A series shows its episodes as a row with a tab per season.

In the player, Settings holds quality, audio, subtitles, speed (0.5× to 2×) and source. The episodes button opens a season and episode picker. Double-tapping the left or right side skips; the length is 5, 10, 15 or 30 seconds under **Settings → Playback → Player controls**. **Hold to speed up** plays at 2× while you hold the picture and is off until you turn it on. Previous and next follow series order or the saved Watch playlist.

Subtitles can come from the source, from an `.srt` or `.vtt` file, or from an OpenSubtitles search when the owner has added an API key. OpenSubtitles allows five downloads a day without an account. Move the timing earlier or later in the player or on the phone remote if they do not match the sound.

Available tracks depend on the source. Plex, Jellyfin, Emby and Silo list their audio and subtitles before playback. **Direct Play only** is on by default, so the original file plays unchanged; turn it off in **Settings → Playback** to let the media server convert or lower the quality. Direct files list the audio tracks they contain; HLS lists the audio, subtitles and qualities it advertises. Unsupported/absent tracks are not manufactured.

Account creation includes **Playback defaults** for audio language, subtitles and quality. Change them later for the selected profile: quality under **Settings → Playback**, languages under **Settings → Subtitles and audio**. Direct playback applies these defaults, and the title page preselects the matching available options. A title's selections take priority. Missing languages fall back to the source's audio or no subtitles; unavailable HLS resolutions use the nearest supported quality, and direct files retain their original resolution. Existing profiles keep their subtitle preferences while audio and quality begin at Automatic / Auto.

**My List → Plex Watchlist** reflects the connected Plex account; the plus button continues to manage your separate TesPlay list. **History** includes recent Plex viewing and resume positions. Opening a Plex title reads its current watch time, while TesPlay sends playback/pause/stop checkpoints back to Plex. Use the matching **Plex Home profile** for each TesPlay profile. Failed synchronization keeps local progress and shows a message. History synchronization is limited to the latest 200 titles per library, and cloud Watchlist preview to 60 entries per content kind; larger Watchlists remain paginated in Plex library browsing.

**Settings → Home and Live TV → Hide YouTube Reels / Shorts** applies across Home, YouTube, search, saved lists, history and phone browsing. It is saved to your account and shared across profiles and browsers. YouTube videos with known duration up to three minutes are hidden, including ordinary short uploads; explicitly marked Shorts are also hidden, while videos with unknown duration may remain visible. Hidden saved items are retained and return when you turn the setting off. Automatic queue navigation skips hidden videos without interrupting current playback. An existing browser choice is imported once when the account has no saved choice.
