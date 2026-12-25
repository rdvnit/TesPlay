import { mkdirSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4193), base = `http://127.0.0.1:${port}`;
const dataDir = resolve(process.env.DATA_DIR || join(here, '../../.tmp/visual-check', String(port)));
const password = process.env.VC_PASSWORD, setupToken = process.env.VC_SETUP_TOKEN || randomBytes(12).toString('hex');
if (!password) throw new Error('Set VC_PASSWORD.');
rmSync(dataDir, { recursive: true, force: true }); mkdirSync(dataDir, { recursive: true });

const art = i => `https://art.example/slot-${i % 6}.svg`;
const names = ['The Quiet Coast', 'Northern Hours', 'Low Tide', 'Paper Cities', 'Harbor Lines', 'Glass Orchard', 'Second Summer', 'Orbit', 'Field Notes', 'The Long Road', 'Cold Water', 'Small Hours',
  'The Extraordinary Voyage of the Last Lighthouse Keeper of the North'];
const shows = ['Harbor Station', 'The Archive', 'Night Ferry', 'Common Ground', 'Signal and Noise', 'Two Rivers', 'The Long Winter of Everyone Who Stayed Behind'];
const summary = 'A lighthouse keeper finds a logbook that was written fifty years from now, and has one winter to decide who should read it.';
const hour = 3600, now = () => Math.floor(Date.now() / 1000), start = Math.floor(now() / 1800) * 1800;
const b64 = value => Buffer.from(value).toString('base64');

const media = (id, height) => ({ videoResolution: String(height), width: height * 16 / 9, height, container: 'mkv', videoCodec: 'hevc', audioCodec: 'eac3', audioChannels: 6, bitrate: 12000,
  Part: [{ id: `${id}0`, key: `/library/parts/${id}0/file.mkv`, size: 6e9, Stream: [
    { id: `${id}1`, streamType: 1, codec: 'hevc', height, width: height * 16 / 9, bitDepth: 10, colorTrc: 'smpte2084' },
    { id: `${id}2`, streamType: 2, codec: 'eac3', channels: 6, languageCode: 'eng', language: 'English', displayTitle: 'English (EAC3 5.1)', selected: 1 },
    { id: `${id}3`, streamType: 2, codec: 'aac', channels: 2, languageCode: 'nld', language: 'Nederlands', displayTitle: 'Nederlands (AAC Stereo)' },
    { id: `${id}4`, streamType: 3, codec: 'srt', languageCode: 'eng', language: 'English', displayTitle: 'English (SRT)', key: `/library/streams/${id}4` }] }] });
const facts = i => ({ summary, year: 2014 + i % 12, contentRating: i % 3 ? 'PG-13' : 'R', duration: 5400000 + i * 60000, addedAt: now() - i * 86400, thumb: `/slot/${i}`, art: `/slot/${i + 2}`,
  Rating: [{ value: 8 - i % 4 * 0.3, image: 'imdb://image.rating', type: 'audience' }, { value: 7.8, image: 'themoviedb://image.rating', type: 'audience' }, { value: 9, image: 'rottentomatoes://image.rating.ripe', type: 'critic' }, { value: 9.3, image: 'rottentomatoes://image.rating.upright', type: 'audience' }],
  Genre: [{ tag: 'Drama' }, { tag: 'Mystery' }], Director: [{ tag: 'Ana Vermeer' }], Role: [{ tag: 'Noor Bakker' }, { tag: 'Sam Okafor' }, { tag: 'Lena Holt' }] });
const plexMovies = Array.from({ length: 72 }, (_, i) => ({ ratingKey: String(100 + i), type: 'movie', title: i < names.length ? names[i] : `${names[i % 12]} ${Math.floor(i / 12) + 1}`, librarySectionID: '1', guid: `plex://movie/${i}`,
  ...facts(i), ...(i > 0 && i < 4 ? { viewOffset: i * 1300000, lastViewedAt: now() - i * hour, viewCount: 0 } : i === 5 ? { viewCount: 1, lastViewedAt: now() - 90000 } : {}), Media: [media(1000 + i, i % 2 ? 1080 : 2160)] }));
const plexShows = Array.from({ length: 14 }, (_, i) => ({ ratingKey: String(300 + i), type: 'show', title: i < shows.length ? shows[i] : `${shows[i % 6]} ${Math.floor(i / 6) + 1}`, librarySectionID: '2', guid: `plex://show/${i}`, ...facts(i + 3), leafCount: 18, viewedLeafCount: i === 2 ? 18 : i, childCount: 3 }));
const episodesOf = key => Array.from({ length: 18 }, (_, i) => ({ ratingKey: String(Number(key) * 100 + i), type: 'episode', title: ['Pilot', 'Undertow', 'The Pier', 'What the Harbourmaster Knew About the Missing Boats', 'Salt', 'Homecoming'][i % 6], grandparentRatingKey: key,
  grandparentTitle: plexShows.find(s => s.ratingKey === key)?.title, parentIndex: Math.floor(i / 6) + 1, index: i % 6 + 1, librarySectionID: '2', ...facts(i), thumb: `/slot/${i}`, grandparentThumb: `/slot/${Number(key) % 6}`, grandparentArt: `/slot/${Number(key) % 6}`,
  ...(i === 0 ? { viewCount: 1, lastViewedAt: now() - 2 * hour } : i === 1 && key === '300' ? { viewOffset: 900000, lastViewedAt: now() - hour } : {}), Media: [media(3000 + i, 1080)] }));
const mixedEpisodes = ['300', '301', '302', '303', '304', '306'].flatMap((key, i) => episodesOf(key).slice(i * 2, i * 2 + 2));
const page = (url, list) => { const from = Number(url.searchParams.get('X-Plex-Container-Start') || 0), size = Number(url.searchParams.get('X-Plex-Container-Size') || 200); return { Metadata: list.slice(from, from + size), totalSize: list.length }; };
function plex(url) {
  const p = url.pathname, title = url.searchParams.get('title')?.toLowerCase(), match = list => title ? list.filter(x => x.title.toLowerCase().includes(title)) : list;
  if (p === '/api/v2/pins') return { id: 77, code: 'ABCD' };
  if (p.startsWith('/api/v2/pins/')) return { id: 77, authToken: null };
  if (p.startsWith('/api/v2/resources')) return [{ name: 'Den server', clientIdentifier: 'den', provides: 'server', accessToken: 'fixture', connections: [{ uri: 'http://10.20.30.30:32400', local: true, protocol: 'http' }] }];
  if (p === '/api/v2/home/users' || p === '/api/home/users') return { MediaContainer: { User: [{ id: 1, title: 'Owner', admin: 1 }, { id: 7, title: 'Child', protected: 1 }] } };
  const key = /\/library\/metadata\/(\d+)/.exec(p)?.[1];
  const container = p === '/library/sections' ? { Directory: [{ key: '1', type: 'movie', title: 'Films' }, { key: '2', type: 'show', title: 'TV shows' }, { key: '3', type: 'artist', title: 'Music' }].map((x, i) => ({ ...x, composite: `/slot/${i}` })) }
    : p === '/library/sections/watchlist/all' ? { Metadata: plexMovies.slice(6, 9), totalSize: 3 }
    : p === '/library/all' ? { Metadata: [...plexMovies, ...plexShows].filter(x => x.guid === url.searchParams.get('guid')) }
    : p.endsWith('/continueWatching/items') ? page(url, mixedEpisodes)
    : p.startsWith('/hubs/sections/') ? { Hub: [...(p.endsWith('2') ? [{ title: 'Continue Watching', key: '/hubs/sections/2/continueWatching/items', Metadata: mixedEpisodes }] : []), { title: 'Recently added', key: `/library/sections/${p.at(-1)}/all?sort=addedAt:desc`, Metadata: (p.endsWith('1') ? plexMovies : plexShows).slice(0, 12) }, { title: 'Rediscover', key: `/library/sections/${p.at(-1)}/all`, Metadata: (p.endsWith('1') ? plexMovies.slice(12, 24) : plexShows.slice(4, 12)) }] }
    : p === '/library/sections/1/all' ? page(url, match(url.searchParams.has('lastViewedAt>') ? plexMovies.filter(x => x.lastViewedAt) : plexMovies))
    : p === '/library/sections/2/all' ? page(url, url.searchParams.has('lastViewedAt>') ? episodesOf('300').slice(0, 2) : url.searchParams.get('type') === '4' ? match(episodesOf('301')) : match(plexShows))
    : p.startsWith('/library/sections/3') ? { Metadata: [], totalSize: 0 }
    : p.endsWith('/allLeaves') ? page(url, episodesOf(key))
    : p.endsWith('/children') ? { Metadata: [1, 2, 3].map(n => ({ ratingKey: `${key}${n}`, type: 'season', title: `Season ${n}`, parentRatingKey: key, index: n, leafCount: 6, childCount: 6, thumb: `/slot/${n}`, librarySectionID: '2' })) }
    : key ? { Metadata: [plexMovies.find(x => x.ratingKey === key) || plexShows.find(x => x.ratingKey === key) || episodesOf(key.slice(0, 3)).find(x => x.ratingKey === key)].filter(Boolean) } : {};
  return { MediaContainer: container };
}

const channels = ['NPO 1 HD', 'NPO 2 HD', 'RTL 4 HD', 'World News 24', 'Harbor Sports 1', 'Harbor Sports 2', 'Cinema Classics', 'Kids Club', 'Nature Channel', 'City Radio Television of the Greater Northern Harbour Region', 'Music Box', 'Late Movies'];
const guide = ['Morning news', 'The harbour today', 'Kitchen stories', 'Football: Rotterdam against Utrecht, second half and analysis', 'Evening news', 'Night ferry', 'Weather'];
const xcategories = { live: ['Netherlands', 'News', 'Sports', 'Film and series'], vod: ['Drama', 'Comedy', 'Documentary'], series: ['Drama', 'Crime'] };
const category = list => list.map((name, i) => ({ category_id: String(i + 1), category_name: name }));
function xtream(url) {
  const action = url.searchParams.get('action'), only = url.searchParams.get('category_id'), pick = list => only ? list.filter(x => x.category_id === only) : list;
  if (!action) return { user_info: { auth: 1 }, server_info: { timezone: 'UTC' } };
  if (action === 'get_live_categories') return category(xcategories.live);
  if (action === 'get_vod_categories') return category(xcategories.vod);
  if (action === 'get_series_categories') return category(xcategories.series);
  if (action === 'get_live_streams') return pick(channels.map((name, i) => ({ stream_id: i + 1, name, category_id: String(i % 4 + 1), stream_icon: i % 5 === 4 ? '' : art(i), epg_channel_id: `ch${i + 1}`, tv_archive: i % 2 ? 0 : 1, tv_archive_duration: 7 })));
  if (action === 'get_vod_streams') return pick(Array.from({ length: 40 }, (_, i) => ({ stream_id: 500 + i, name: `${names[(i + 4) % 12]} (${2010 + i % 15})`, category_id: String(i % 3 + 1), stream_icon: i % 7 === 6 ? '' : art(i), added: String(now() - i * 9000), rating: '7.4', plot: summary })));
  if (action === 'get_series') return pick(Array.from({ length: 12 }, (_, i) => ({ series_id: 700 + i, name: `${shows[i % 6]} ${i > 5 ? 'II' : ''}`.trim(), category_id: String(i % 2 + 1), cover: art(i + 1), last_modified: String(now() - i * 9000), rating: '8.1', plot: summary })));
  if (action === 'get_vod_info') return { movie_data: { container_extension: 'mp4' }, info: { duration_secs: 6120, bitrate: 4520, plot: summary, genre: 'Drama', cast: 'Noor Bakker, Sam Okafor', director: 'Ana Vermeer', video: { codec_name: 'h264', width: 1920, height: 1080 }, audio: { codec_name: 'aac', channels: 2 } } };
  if (action === 'get_series_info') return { info: { name: shows[0], cover: art(1), plot: summary }, episodes: Object.fromEntries([1, 2].map(s => [s, Array.from({ length: 5 }, (_, i) => ({ id: s * 1000 + i, title: `Chapter ${i + 1}`, episode_num: i + 1, season: s, container_extension: 'mp4', info: { movie_image: art(i), plot: summary, duration_secs: 2700 } }))])) };
  if (action === 'get_short_epg' || action === 'get_simple_data_table') return { epg_listings: guide.map((title, i) => ({ title: b64(title), description: b64(summary), start_timestamp: String(start + (i - 1) * hour), stop_timestamp: String(start + i * hour), has_archive: i ? 0 : 1 })) };
  return [];
}
const stamp = seconds => new Date(seconds * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
const xmltv = () => `<tv>${channels.map((name, i) => `<channel id="ch${i + 1}"><display-name>${name}</display-name></channel>`).join('')}${channels.flatMap((_, c) => c === 9 ? [] : Array.from({ length: 30 }, (_, i) => `<programme start="${stamp(start + (i - 8) * hour - c % 3 * 600)}" stop="${stamp(start + (i - 7) * hour - c % 3 * 600)}" channel="ch${c + 1}"><title>${guide[(i + c) % guide.length]}</title><desc>${summary}</desc></programme>`)).join('')}</tv>`;

const jf = (id, name, type, extra = {}) => ({ Id: String(id).padStart(32, 'a'), Name: name, Type: type, ProductionYear: 2020, RunTimeTicks: 6e10, ImageTags: { Primary: 'p' }, BackdropImageTags: ['b'], Overview: summary, CommunityRating: 7.9, CriticRating: 88, OfficialRating: 'PG-13', Genres: ['Drama'], UserData: {}, DateCreated: new Date().toISOString(), ...extra });
const jellyShow = jf('b1', 'Common Ground', 'Series');
const jellyItems = [...names.slice(0, 9).map((name, i) => jf(`c${i}`, name, 'Movie', { ProductionYear: 2014 + i })), jellyShow, ...[1, 2, 3].map(i => jf(`e${i}`, `Part ${i}`, 'Episode', { SeriesId: jellyShow.Id, SeriesName: jellyShow.Name, ParentIndexNumber: 1, IndexNumber: i }))];
function jellyfin(url) {
  const p = url.pathname, q = url.searchParams;
  if (p === '/Users/AuthenticateByName') return { AccessToken: 'fixture', User: { Id: 'e'.repeat(32) }, ServerId: 'server-1' };
  if (p === '/QuickConnect/Initiate') return { Secret: 'fixture-secret', Code: '123456' };
  if (p === '/QuickConnect/Connect') return { Authenticated: false };
  if (/\/Shows\/.+\/Episodes/.test(p)) return { Items: jellyItems.filter(x => x.Type === 'Episode') };
  if (p !== '/Items') return '';
  const types = (q.get('includeItemTypes') || '').split(','), ids = q.get('ids'), search = q.get('searchTerm')?.toLowerCase();
  const found = jellyItems.filter(x => ids ? ids.split(',').includes(x.Id) : (!types[0] || types.includes(x.Type)) && (!search || x.Name.toLowerCase().includes(search)))
    .map(x => ({ ...x, MediaSources: [{ Id: 'f'.repeat(32), Container: 'mp4', Bitrate: 6e6, MediaStreams: [{ Type: 'Video', Codec: 'h264', Height: 1080, Index: 0 }, { Type: 'Audio', Codec: 'aac', IsDefault: true, Index: 1, DisplayTitle: 'English' }] }] }));
  const from = Number(q.get('startIndex') || 0);
  return { Items: found.slice(from, from + Number(q.get('limit') || 100)), TotalRecordCount: found.length };
}

const channelId = i => 'UC' + String(i).padStart(22, 'a'), videoId = i => 'vid' + String(i).padStart(8, '0');
const thumbs = i => ({ high: { url: art(i) }, medium: { url: art(i) }, default: { url: art(i) } });
const creators = ['Harbour Workshop', 'Slow Kitchen', 'Map Room', 'Night Trains', 'A Very Long Channel Name About Restoring Old Wooden Boats'];
const video = (i, extra = {}) => ({ id: videoId(i), snippet: { title: ['Building a cedar canoe from scratch', 'Bread for a cold morning', 'Why every old map has a sea monster', 'Sleeper train across the Alps: twelve hours in one compartment with everything that happened', 'Fixing a 1960s radio'][i % 5], description: summary, channelTitle: creators[i % 5], channelId: channelId(i % 5), publishedAt: new Date(Date.now() - i * 7e6).toISOString(), thumbnails: thumbs(i) }, contentDetails: { videoId: videoId(i), duration: i % 6 === 5 ? 'PT45S' : 'PT14M22S' }, ...extra });
function youtube(url) {
  const resource = url.pathname.split('/').pop(), q = url.searchParams;
  if (resource === 'videos') return { items: q.get('id') ? q.get('id').split(',').map(id => ({ ...video(Number(id.slice(3)) || 0), id })) : Array.from({ length: 24 }, (_, i) => video(i)) };
  if (resource === 'subscriptions') return { items: creators.map((title, i) => ({ snippet: { title, description: summary, resourceId: { channelId: channelId(i) }, thumbnails: thumbs(i) }, contentDetails: { totalItemCount: 120 + i } })), pageInfo: { totalResults: 5 } };
  if (resource === 'playlists') return { items: ['Boats', 'Long train rides', 'Recipes to try'].map((title, i) => ({ id: `PLfixture${i}0000`, snippet: { title, thumbnails: thumbs(i) }, contentDetails: { itemCount: 8 + i } })) };
  if (resource === 'playlistItems') { const of = Math.max(0, Number(q.get('playlistId').at(-1)) || 0); return { items: Array.from({ length: 10 }, (_, i) => video(of + i * 5)) }; }
  if (resource === 'channels') return { items: [{ id: q.get('id'), contentDetails: { relatedPlaylists: { uploads: 'UU' + (q.get('id') || channelId(0)).slice(2) } } }] };
  if (resource === 'search') return q.get('q') === 'zzzz' ? { items: [] } : q.get('type') === 'channel' ? { items: creators.slice(0, 3).map((title, i) => ({ id: { channelId: channelId(i) }, snippet: { title, thumbnails: thumbs(i) } })) } : { items: Array.from({ length: 12 }, (_, i) => ({ ...video(i), id: { videoId: videoId(i) } })) };
  return { items: [] };
}

const manifest = { id: 'com.linvo.cinemeta', name: 'Cinemeta', version: '1.0.0', resources: ['catalog', 'meta'], types: ['movie', 'series'], idPrefixes: ['tt'], catalogs: ['movie', 'series'].map(type => ({ id: 'top', type, name: type === 'movie' ? 'Movies' : 'Series', extra: [{ name: 'skip' }, { name: 'search' }] })) };
const sources = { id: 'org.fixture.streams', name: 'My sources', version: '1.0.0', resources: [{ name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt'] }], types: ['movie', 'series'], idPrefixes: ['tt'], catalogs: [], behaviorHints: { configurable: true } };
const stremioMeta = (i, type) => ({ id: `tt${type}${i}`, type, name: (type === 'movie' ? names : shows)[i % 6], description: summary, poster: art(i), background: art(i + 1), releaseInfo: '2024', imdbRating: '7.9', genres: ['Drama'] });
function stremio(url) {
  const p = url.pathname;
  if (url.hostname === 'link.stremio.com') return p === '/api/create' ? { result: { code: 'ABCD', link: 'https://link.stremio.com/ABCD' } } : { error: { code: 2 }, result: null };
  if (p.endsWith('manifest.json')) return url.hostname.startsWith('v3-cinemeta') ? manifest : sources;
  if (p.includes('/stream/')) return { streams: [{ name: '4K · Direct', title: 'A long release name with every detail about codec, audio and size 18.4 GB', url: 'https://video.example/a.mp4' }, { name: '1080p', title: 'Web 6.1 GB', url: 'https://video.example/b.mp4' }, { name: 'Torrent', infoHash: 'a'.repeat(40) }] };
  const type = p.includes('/series/') ? 'series' : 'movie';
  if (p.includes('/meta/')) { const i = Number(/tt[a-z]+(\d+)/.exec(p)?.[1] || 0); return { meta: { ...stremioMeta(i, type), ...(type === 'series' ? { videos: [1, 2, 3].map(n => ({ id: `ttseries${i}:1:${n}`, title: `Part ${n}`, season: 1, episode: n, thumbnail: art(n) })) } : {}) } }; }
  return { metas: /skip=|search=zzzz/.test(decodeURIComponent(p)) ? [] : Array.from({ length: 12 }, (_, i) => stremioMeta(i, type)) };
}

function dvr(url) {
  const p = decodeURIComponent(url.pathname), numbers = ['2.1', '5.1', '9.1', '36.1', '215'];
  const airing = (number, i) => ({ Channel: number, Time: start + (i - 1) * hour, Duration: hour, Title: guide[(i + Number(number[0])) % guide.length], ProgramID: `${number}-${i}`, Summary: summary, Image: art(i), Genres: ['News'], Tags: i % 2 ? ['New', 'Live'] : [] });
  const row = (number, from, to) => ({ Channel: { ChannelID: `id-${number}`, Number: number, Name: `Antenna ${number}`, CallSign: `CS${number}`, Image: art(Number(number[0])) }, Airings: Array.from({ length: to - from }, (_, i) => airing(number, i + from)) });
  const episodes = Array.from({ length: 6 }, (_, i) => ({ id: String(10 + i), show_id: 'Harbor Station', title: 'Harbor Station', episode_title: `Part ${i + 1}`, season_number: 1, episode_number: i + 1, created_at: (now() - i * 86400) * 1000, duration: 2700, playback_time: i === 1 ? 900 : 0, thumbnail_url: art(i), image_url: art(i), summary }));
  if (p === '/status') return { version: '2026.01.01', features: { dvr: true } };
  if (p === '/api/v1/channels') return numbers.map(number => ({ number, name: `Antenna ${number}`, hd: true, source_name: 'Antenna' }));
  if (p === '/devices/ANY/channels') return numbers.map(number => ({ GuideNumber: number, Logo: art(1) }));
  if (p === '/devices/ANY/guide/now') return numbers.map(number => row(number, 1, 2));
  if (p === '/devices/ANY/guide') return numbers.map(number => row(number, 0, 8));
  if (p === '/api/v1/shows') return [{ id: 'Harbor Station', name: 'Harbor Station', summary, number_unwatched: 4, last_recorded_at: Date.now(), image_url: art(1) }];
  if (p.endsWith('/episodes')) return episodes;
  if (p === '/api/v1/movies') return [{ id: '99', title: 'Low Tide', release_year: 2020, duration: 6000, image_url: art(3), summary }];
  return [];
}

function tmdb(url) {
  const p = url.pathname;
  if (p.includes('/search/')) return { results: [{ id: 603, title: url.searchParams.get('query'), name: url.searchParams.get('query') }] };
  if (p.endsWith('/images')) return { logos: [] };
  if (/\/(movie|tv)\/\d+$/.test(p)) return { id: 603, title: 'Low Tide', original_title: 'Laagwater', release_date: '2024-03-08', first_air_date: '2024-03-08', runtime: 104, genres: [{ name: 'Drama' }], original_language: 'nl', production_countries: [{ name: 'Netherlands' }], production_companies: [{ name: 'Harbour Pictures' }], status: 'Returning Series', number_of_seasons: 3, number_of_episodes: 18, budget: 12000000, revenue: 48000000,
    credits: { cast: ['Noor Bakker', 'Sam Okafor', 'Lena Holt', 'Bartholomew Featherstonehaugh-Cholmondeley'].map((name, i) => ({ name, character: ['Mara', 'Joost', 'The harbourmaster', 'Himself'][i], profile_path: i % 2 ? `/slot-${i}.svg` : null })), crew: [{ name: 'Ana Vermeer', job: 'Director' }, { name: 'Pim de Wit', job: 'Writer' }] } };
  return { results: [...names.slice(0, 12), ...shows].map((title, i) => ({ id: 900 + i, title, name: title, media_type: i < 12 ? 'movie' : 'tv', release_date: `${2014 + i % 12}-01-01`, first_air_date: '2020-01-01' })) };
}

const remoteData = async (input, options = {}) => {
  const url = new URL(input), host = url.hostname;
  const value = host === '10.20.30.99' ? Promise.reject(Object.assign(new Error('Provider returned HTTP 503.'), { status: 502 }))
    : host.endsWith('plex.tv') || host === '10.20.30.30' ? plex(url) : host === 'iptv.example' ? xtream(url) : host === '10.20.30.20' ? jellyfin(url) : host === '10.20.30.10' ? dvr(url)
    : host.includes('stremio') || host.includes('strem.io') || host === 'addon.example' ? stremio(url) : host.endsWith('googleapis.com') ? youtube(url) : host === 'api.themoviedb.org' ? tmdb(url)
    : host === 'playlist.example' ? '#EXTM3U\n#EXTINF:-1 group-title="Radio",City Radio\nhttps://video.example/radio.m3u8\n#EXTINF:-1,Unsorted channel\nhttps://video.example/other.m3u8\n' : Promise.reject(Object.assign(new Error('Provider returned HTTP 404.'), { status: 502 }));
  const result = await value;
  return options.text && typeof result !== 'string' ? JSON.stringify(result) : structuredClone(result);
};

const { createGuideCache } = await import('../../server/xmltv.js');
const instance = await createApp({ dataDir, setupToken, publicUrl: base, quiet: !process.env.VC_VERBOSE, providerDependencies: { remoteData, guides: createGuideCache({ open: async () => Object.assign(Readable.from([Buffer.from(xmltv())]), { statusCode: 200, headers: {} }) }) } });
const server = instance.app.listen(port, '127.0.0.1');
await new Promise((done, fail) => { server.once('listening', done); server.once('error', fail); });
process.on('SIGTERM', () => { server.closeAllConnections(); server.close(); instance.close(); process.exit(0); });

let cookie = '';
const call = async (path, body, method = body ? 'POST' : 'GET') => {
  const response = await fetch(`${base}/api${path}`, { method, headers: { cookie, origin: base, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
  const value = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${value.error}`);
  return value;
};
if (!process.env.VC_FRESH) {
  await call('/auth/setup', { name: 'Visual check', username: 'visualcheck', password, setupToken });
  if (!process.env.VC_EMPTY) {
    const add = (type, name, config) => call('/connections', { type, name, config });
    await add('plex', 'Demo cinema', { url: 'http://10.20.30.30:32400', token: 'fixture' });
    await add('xtream', 'Harbor IPTV', { url: 'https://iptv.example', username: 'fixture', password: 'fixture' });
    await add('jellyfin', 'Den shelf', { url: 'http://10.20.30.20:8096', username: 'fixture', password: 'fixture' });
    await add('channels', 'Antenna DVR', { url: 'http://10.20.30.10:8089' });
    await add('youtube', 'YouTube', { authMode: 'oauth', clientId: 'fixture', clientSecret: 'fixture', accessToken: 'fixture', refreshToken: 'fixture', expiresAt: Date.now() + 864e5 });
    await add('local', 'Test videos', { rootPath: join(here, 'media/test') });
    await add('emby', 'Offline shelf', { url: 'http://10.20.30.99:8096', username: 'fixture', password: 'fixture' });
    await call('/stremio/addon', { url: 'https://addon.example/manifest.json' }).catch(e => console.error(e.message));
    await call('/settings/tmdb', { key: 'a'.repeat(32) }, 'PUT').catch(e => console.error(e.message));
    await call('/profiles', { name: 'Noor', color: '#ff375f' });
    const { profiles } = await call('/profiles', { name: 'Kids', color: '#30d158' });
    await call('/account/household-code', { code: '2468' }, 'PUT');
    await call(`/profiles/${profiles.find(p => p.name === 'Noor').id}`, { locked: true, code: '2468' }, 'PATCH');
    await call(`/profiles/${profiles.find(p => p.name === 'Kids').id}`, { kids: true, maxAge: 9, code: '2468' }, 'PATCH');
    const member = { name: 'Guest', username: 'guest', password, grants: [] };
    await call('/accounts', member).catch(e => console.error(e.message));
  }
}
console.log(`Visual check server ready on ${base}`);
