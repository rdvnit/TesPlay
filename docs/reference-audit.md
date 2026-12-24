# Feature scope and limits

TesPlay brings media from accounts and sources you configure into its own browser interface. It does not supply a media catalog, provider subscription or streaming credentials. The [README integration table](../README.md#made-for-your-collection) describes each source.

## Supported scope

- Plex, Jellyfin, Emby and Silo libraries, with resume and progress sync.
- Authorized Xtream Codes and M3U sources, with an XMLTV guide and catch-up where the provider offers them.
- Channels DVR live TV and recordings.
- Free TV, a short built-in list of official free news channels.
- Google Drive browsing through your own OAuth client.
- Stremio addon catalogs and supported direct HTTP(S)/HLS sources.
- YouTube browsing and optional resolver playback.
- Household accounts, profiles with parental controls, saved lists, progress and a paired phone remote.
- Server repackaging and conversion with FFmpeg, within limits the owner sets.
- Temporary phone-video upload and conversion.

## Current limits

Crunchyroll, raw torrents, DRM-protected streams, general screen mirroring, games and widgets are not supported. TesPlay does not import YouTube watch history or synchronize Stremio's cloud history. The server has radio endpoints, but the interface has no radio page.

The YouTube Home feed uses an unofficial sign-in and can stop working when YouTube changes something. YouTube playback depends on yt-dlp in the same way.

Emby has only been tested against a simulated server.

DTS and TrueHD sound play only when a server converts them. Browser decoding, service authorization, provider restrictions and stream allowances decide what else can play.

TesPlay has no access to the vehicle's gear state and does not claim a safety interlock. Use it only while safely parked in Park. See [tested vehicles](compatibility.md) and [player details](tesplayer.md).
