import channels from './assets/sources/channels.svg';
import crunchyroll from './assets/sources/crunchyroll.svg';
import drive from './assets/sources/drive.svg';
import emby from './assets/sources/emby.svg';
import iptv from './assets/sources/iptv.svg';
import jellyfin from './assets/sources/jellyfin.svg';
import local from './assets/sources/local.svg';
import plex from './assets/sources/plex.svg';
import silo from './assets/sources/silo.svg';
import stremio from './assets/sources/stremio.svg';
import youtube from './assets/sources/youtube.svg';

/** Logo per connection type. IPTV and Free TV have no brand of their own, so they get a TV symbol, and local files get a folder. */
export const sourceLogos: Record<string, string> = { channels, crunchyroll, drive, emby, jellyfin, local, plex, silo, stremio, youtube, xtream: iptv, m3u: iptv, freetv: iptv };
