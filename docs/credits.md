# Credits and licenses

## TesPlay

Required Notice: Copyright 2026 rdvnit. TesPlay (https://github.com/rdvnit/TesPlay)

The original TesPlay code and the owner-authored TesPlayer engine/contracts bundled here are available under the [PolyForm Noncommercial License 1.0.0](../LICENSE). Keep the [required credit notice](../NOTICE) with copies and modifications. The licenses below continue to govern third-party material.

## Fonts

The interface self-hosts Inter (weights 400, 500, 600, 700 and 800) and Anton (weight 400) from the pinned `@fontsource/inter` and `@fontsource/anton` npm packages, plus DM Sans (weights 400, 500, 600 and 700) and Manrope (weights 400, 500, 600, 700 and 800) as fallback fonts for older styles. All four are distributed under the **SIL Open Font License 1.1**. The full copyright notices and license texts are included beside the font files and are copied into production builds.

| Font | Copyright | Included license | Official source |
|---|---|---|---|
| Inter | Copyright 2016 The Inter Project Authors | [LICENSE-Inter.txt](../public/fonts/LICENSE-Inter.txt) | [rsms/inter](https://github.com/rsms/inter/blob/master/LICENSE.txt) |
| Anton | Copyright 2020 The Anton Project Authors | [LICENSE-Anton.txt](../public/fonts/LICENSE-Anton.txt) | [Google Fonts OFL.txt](https://github.com/google/fonts/blob/main/ofl/anton/OFL.txt) |
| DM Sans | Copyright 2014 The DM Sans Project Authors | [LICENSE-DM-Sans.txt](../public/fonts/LICENSE-DM-Sans.txt) | [Google Fonts OFL.txt](https://github.com/google/fonts/blob/main/ofl/dmsans/OFL.txt) |
| Manrope | Copyright 2018 The Manrope Project Authors | [LICENSE-Manrope.txt](../public/fonts/LICENSE-Manrope.txt) | [Google Fonts OFL.txt](https://github.com/google/fonts/blob/main/ofl/manrope/OFL.txt) |

## TesPlayer engine

The user-owned canvas-stream-player source is pinned and retained in `vendor/tesplayer`. Player dependency notices and licenses are shipped in [public/licenses](../public/licenses), including Mediabunny (MPL-2.0), the MPEG audio decoder wrapper (MIT), embedded mpg123 (LGPL-2.1), the Dolby Digital decoder `@mediabunny/ac3` (MPL-2.0) with embedded FFmpeg codecs (LGPL-2.1 or later), web-worker (Apache-2.0) and puff (zlib). MPEG audio decoder code is emitted as an independent browser module. See [integration notes](tesplayer.md).

TesPlayer's controls use SVG artwork adapted from Mux's [Sutro theme](https://player.style/themes/sutro), distributed under the [MIT license](../vendor/sutro/LICENSE). The canvas playback engine remains canvas-stream-player.

## Channel logos

Live channels from IPTV lists show logos from these collections. Your TesPlay server downloads the lists of names and image addresses from tv-logos and iptv-org, saves the logos that match your channels in its data folder, and checks the lists for changes once a week. The images are not part of TesPlay. `server/channel-logos.json` holds checked names and image addresses for Turkish and Dutch channels, some of them from picons. The logos are trademarks of their channels.

- [tv-logos](https://github.com/tv-logo/tv-logos), offered under Creative Commons ShareAlike licenses (CC BY-SA and CC BY-NC-SA)
- [iptv-org database](https://github.com/iptv-org/database), released under the [Unlicense](https://github.com/iptv-org/database/blob/master/LICENSE)
- [picons](https://github.com/picons/picons), released under the GPL-3.0
- [Exxen logo](https://commons.wikimedia.org/wiki/File:Exxen.png) on Wikimedia Commons

## Source logos

The logos in `src/assets/sources` show which service a source belongs to. They are trademarks of their owners, and TesPlay is not endorsed by or affiliated with any of them.

- Channels DVR, Crunchyroll, Emby, Google Drive, Jellyfin, Plex, Silo and YouTube: [selfh.st icons](https://selfh.st/icons/), offered under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The dark square behind the Plex logo is removed, because TesPlay draws its own.
- Stremio: [Simple Icons](https://simpleicons.org), released under CC0 1.0, in Stremio's own purple with a white play symbol.
- IPTV has no logo of its own and uses the TV symbol from [Lucide](https://lucide.dev), and local files use its folder symbol. Both are released under the ISC license.

## SponsorBlock

"Skip sponsors on YouTube" uses SponsorBlock data under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) from https://sponsor.ajay.app. TesPlay merges overlapping parts and leaves out very short ones. When the setting is on, the TesPlay server sends SponsorBlock the first four characters of the video ID's hash, not the video ID or who is watching.

## TMDB

Discover uses the TMDB API for its lists (trending, top rated, genres, studios and film series), and films and series show its posters, backgrounds, logos and episode images. This product uses the TMDB API but is not endorsed or certified by TMDB. The owner supplies their own API key; see [TMDB's API terms](https://www.themoviedb.org/api-terms-of-use).
