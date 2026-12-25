import { createHash, randomBytes } from 'node:crypto';
import { plainText as cleanText, mediaDate } from './text.js';
import { jellyfinFacts } from './media-facts.js';
import { jellyfinFileInfo } from './file-info.js';
import { providerError, validateRemoteUrl } from './media.js';
import { httpError } from './security.js';
import { chapterSkips, segmentSkips, withinTime } from './skips.js';

const VERSION = '0.2.2';
const jellyfinId = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const ticks = 10_000_000;
const qualities = { auto: [1920, 1080, 20000], original: [7680, 4320, 120000], '1080p': [1920, 1080, 8000], '720p': [1280, 720, 4000], '480p': [854, 480, 2000] };
const qualityChoices = [{ id: 'auto', label: 'Auto' }, { id: 'original', label: 'Original' }, { id: '1080p', label: '1080p · 8 Mbps' }, { id: '720p', label: '720p · 4 Mbps' }, { id: '480p', label: '480p · 2 Mbps' }];
const folders = [
  ['jellyfin:resume', 'Continue watching', null],
  ['jellyfin:movies', 'Movies', 'movie'],
  ['jellyfin:series', 'TV shows', 'series'],
  ['jellyfin:favorites', 'Favorites', null],
  ['jellyfin:collections', 'Collections', null],
];
const listQuery = {
  'jellyfin:movies': { includeItemTypes: 'Movie', sortBy: 'SortName', sortOrder: 'Ascending' },
  'jellyfin:series': { includeItemTypes: 'Series', sortBy: 'SortName', sortOrder: 'Ascending' },
  'jellyfin:resume': { includeItemTypes: 'Movie,Episode', filters: 'IsResumable', sortBy: 'DatePlayed', sortOrder: 'Descending' },
  'jellyfin:favorites': { includeItemTypes: 'Movie,Series,Episode', filters: 'IsFavorite', sortBy: 'SortName', sortOrder: 'Ascending' },
  search: { includeItemTypes: 'Movie,Series,Episode', sortBy: 'SortName', sortOrder: 'Ascending' },
};
const personal = new Set(['jellyfin:resume', 'jellyfin:favorites']);
const audioTracks = streams => (Array.isArray(streams) ? streams : []).filter(s => s.Type === 'Audio' && !s.IsExternal && Number.isSafeInteger(s.Index)).map(s => ({
  id: `jellyfin-audio-${s.Index}`, label: cleanText(s.DisplayTitle || s.Language || s.Codec || 'Audio'), language: s.Language || undefined, codec: String(s.Codec || 'aac').toLowerCase(), selected: !!s.IsDefault,
}));
const kindOf = type => type === 'Movie' ? 'movie' : ['Series', 'Season', 'Episode'].includes(type) ? 'series' : null;

export function validateJellyfinConfig(config = {}, label = 'Jellyfin') {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw httpError(400, `${label} settings are required.`);
  if (typeof config.url !== 'string' || !config.url.trim()) throw httpError(400, `Enter your ${label} server address, for example http://192.168.1.20:8096.`);
  let url;
  try { url = validateRemoteUrl(config.url.trim()); }
  catch (error) { throw httpError(400, error.message); }
  if (url.search) throw httpError(400, `Enter the ${label} server address without a query string.`);
  for (const [key, max] of [['username', 128], ['password', 256]])
    if (config[key] !== undefined && config[key] !== null && (typeof config[key] !== 'string' || config[key].length > max))
      throw httpError(400, `The ${label} ${key} is invalid.`);
  return { ...config, url: url.toString().replace(/\/+$/, '') };
}

export function createJellyfin(app, { fetchData, art, itemBase, permitted, ensure, media, connection, route, saveConfig,
  pageData, directPlayOnly, ctx }, flavor = 'jellyfin') {
  const emby = flavor === 'emby', jellyfin = flavor === 'jellyfin', silo = flavor === 'silo', NAME = { jellyfin: 'Jellyfin', emby: 'Emby', silo: 'Silo' }[flavor];
  const itemId = emby ? /^(?:\d{1,20}|[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i : jellyfinId;
  const base = url => String(url).replace(/\/+$/, '');
  const endpoint = (url, pathname, params) => {
    const u = new URL(base(url) + pathname);
    if (params) for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') for (const part of [v].flat()) u.searchParams.append(k, String(part));
    return u;
  };
  const deviceId = c => c.config.deviceId || createHash('sha256').update(`tesplay-${flavor}:${c.id}`).digest('hex').slice(0, 32);
  const quote = value => String(value).replace(/["\\\r\n]/g, '');
  const authorization = (device, token) => `MediaBrowser Client="TesPlay", Device="TesPlay", DeviceId="${quote(device)}", Version="${VERSION}"${token ? `, Token="${quote(token)}"` : ''}`;
  const authHeaders = (device, token) => emby
    ? { 'X-Emby-Authorization': authorization(device, token), ...(token ? { 'X-Emby-Token': token } : {}) }
    : { Authorization: authorization(device, token) };
  const siteOf = c => ({ url: c.config.url, privateHosts: c.privateHosts });
  async function call({ url, privateHosts }, device, token, pathname, { method = 'GET', params, body, text = false, signal } = {}) {
    return fetchData(endpoint(url, pathname, params), {
      method, text, ...(signal ? { signal } : {}),
      headers: { Accept: 'application/json', ...authHeaders(device, token), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      allowedPrivateHosts: privateHosts,
    });
  }
  async function signIn(site, device, username, password) {
    const result = await call(site, device, null, '/Users/AuthenticateByName', { method: 'POST', body: { Username: username, Pw: password || '' } })
      .catch(error => { throw /HTTP 40[13]/.test(error.message) ? providerError(`${NAME} did not accept this username and password.`, 400) : error; });
    return session(result);
  }
  function session(result) {
    if (!result?.AccessToken || !itemId.test(String(result.User?.Id || ''))) throw providerError(`${NAME} returned an invalid sign-in response.`, 502);
    return { accessToken: result.AccessToken, userId: String(result.User.Id), serverId: String(result.ServerId || '') };
  }
  const logins = new Map();
  async function auth(req, c) {
    if (c.config.accessToken && c.config.userId) return { token: c.config.accessToken, userId: c.config.userId };
    if (!c.config.username) throw providerError(`Sign in to ${NAME} first. Edit this connection and enter your username and password${jellyfin ? ', or use Quick Connect' : ''}.`, 409);
    if (!logins.has(c.id)) logins.set(c.id, (async () => {
      const signed = await signIn(siteOf(c), deviceId(c), c.config.username, c.config.password);
      saveConfig(req, c, { ...signed, deviceId: deviceId(c), password: '' });
      return { token: signed.accessToken, userId: signed.userId };
    })().finally(() => logins.delete(c.id)));
    return logins.get(c.id);
  }
  async function request(req, c, pathname, options = {}) {
    const { token, userId } = await auth(req, c);
    const params = options.user === false ? options.params : { userId, ...options.params };
    try { return await call(siteOf(c), deviceId(c), token, pathname, { ...options, params }); }
    catch (error) {
      if (error.status === 400 && /HTTP 40[13]/.test(error.message)) throw providerError(`${NAME} rejected the saved sign-in. Edit this connection and sign in again.`, 409);
      throw error;
    }
  }
  const id = value => { if (!itemId.test(String(value || ''))) throw providerError(`Invalid ${NAME} item.`); return String(value); };
  const image = (req, c, x, type = 'Primary') => {
    const tag = type === 'Backdrop' ? x.BackdropImageTags?.[0] : x.ImageTags?.[type];
    const owner = tag ? x.Id : type === 'Primary' && x.SeriesPrimaryImageTag ? x.SeriesId : type === 'Backdrop' && x.ParentBackdropImageTags?.[0] ? x.ParentBackdropItemId : type === 'Logo' && x.ParentLogoImageTag ? x.ParentLogoItemId : null;
    if (!owner || !itemId.test(String(owner))) return undefined;
    const fallbackTag = type === 'Logo' ? x.ParentLogoImageTag : x.SeriesPrimaryImageTag || x.ParentBackdropImageTags?.[0];
    return art(req, c, endpoint(c.config.url, `/Items/${owner}/Images/${type}`, { maxHeight: type === 'Backdrop' ? 720 : type === 'Logo' ? 300 : 600, tag: tag || fallbackTag }).toString());
  };
  function item(req, c, x) {
    const kind = kindOf(x.Type);
    const type = x.Type === 'Movie' ? 'movie' : x.Type === 'Series' ? 'series' : 'episode';
    return itemBase(c, {
      id: String(x.Id), title: cleanText(x.Name), type, contentKind: kind,
      artwork: type === 'episode' ? 'thumbnail' : 'poster',
      poster: image(req, c, x), backdrop: image(req, c, x, 'Backdrop'), logo: image(req, c, x, 'Logo'),
      description: cleanText(x.Overview), year: String(x.ProductionYear || ''),
      duration: Number(x.RunTimeTicks) / ticks || undefined,
      addedAt: mediaDate(x.DateCreated),
      ...(c.shared ? {} : {
        resumeSeconds: Math.max(0, Number(x.UserData?.PlaybackPositionTicks || 0) / ticks),
        watched: x.Type === 'Series' ? Number(x.UserData?.UnplayedItemCount) === 0 : !!x.UserData?.Played,
      }),
      ...jellyfinFacts(x),
      ...(type !== 'episode' && /^\d{1,10}$/.test(String(x.ProviderIds?.Tmdb || '')) ? { tmdb: { id: String(x.ProviderIds.Tmdb) } } : {}),
      ...(type === 'episode' ? {
        subtitle: cleanText(x.SeriesName), seriesId: x.SeriesId ? String(x.SeriesId) : undefined,
        seasonNumber: Number.isSafeInteger(x.ParentIndexNumber) ? x.ParentIndexNumber : 0,
        episodeNumber: Number.isSafeInteger(x.IndexNumber) ? x.IndexNumber : 0,
      } : {}),
    });
  }
  const fields = 'Overview,DateCreated,Genres,ProviderIds';
  async function lookup(req, c, value, extra = '') {
    const data = await request(req, c, '/Items', { params: { ids: id(value), fields: extra ? `${fields},${extra}` : fields, enableUserData: true } });
    const x = data?.Items?.[0];
    if (!x || String(x.Id).replace(/-/g, '').toLowerCase() !== String(value).replace(/-/g, '').toLowerCase()) throw providerError(`This ${NAME} title is unavailable.`, 404);
    const kind = kindOf(x.Type);
    if (!kind || x.Type === 'Season') throw providerError(`This ${NAME} item type is not supported.`, 400);
    ensure(req, c, { type: kind });
    return x;
  }
  async function list(req, c, folder, query) {
    const { page, limit, q } = pageData(query);
    const kind = { 'jellyfin:movies': 'movie', 'jellyfin:series': 'series' }[folder];
    if (kind) ensure(req, c, { type: kind });
    const data = await request(req, c, '/Items', { params: {
      ...listQuery[folder], ...(query.sort === 'recent' ? { sortBy: 'DateCreated', sortOrder: 'Descending' } : {}),
      recursive: true, fields, enableUserData: true, startIndex: (page - 1) * limit, limit, searchTerm: q,
    } });
    const rows = Array.isArray(data?.Items) ? data.Items : [];
    return {
      items: rows.filter(x => kindOf(x.Type) && itemId.test(String(x.Id))).map(x => item(req, c, x)).filter(x => permitted(req, c, x)),
      hasMore: Number(data?.TotalRecordCount || 0) > page * limit,
    };
  }
  async function collections(req, c, query) {
    const { page, limit, q } = pageData(query);
    const data = await request(req, c, '/Items', { params: { includeItemTypes: 'BoxSet', recursive: true, sortBy: 'SortName', sortOrder: 'Ascending',
      fields: 'Overview,ChildCount', startIndex: (page - 1) * limit, limit, searchTerm: q } });
    const rows = (Array.isArray(data?.Items) ? data.Items : []).filter(x => itemId.test(String(x.Id)));
    return {
      items: rows.map(x => itemBase(c, { id: `jellyfin:collection:${x.Id}`, title: cleanText(x.Name), type: 'folder', artwork: 'poster',
        poster: image(req, c, x), backdrop: image(req, c, x, 'Backdrop'), description: cleanText(x.Overview) })),
      hasMore: Number(data?.TotalRecordCount || 0) > page * limit,
    };
  }
  async function collection(req, c, boxSet, query) {
    const { page, limit } = pageData(query);
    const data = await request(req, c, '/Items', { params: { parentId: id(boxSet), sortBy: 'ProductionYear,SortName', sortOrder: 'Ascending',
      fields, enableUserData: true, startIndex: (page - 1) * limit, limit } });
    const rows = Array.isArray(data?.Items) ? data.Items : [];
    return {
      items: rows.filter(x => ['Movie', 'Series'].includes(x.Type) && itemId.test(String(x.Id))).map(x => item(req, c, x)).filter(x => permitted(req, c, x)),
      hasMore: Number(data?.TotalRecordCount || 0) > page * limit,
    };
  }
  async function episodes(req, c, seriesId) {
    ensure(req, c, { type: 'series' });
    const data = await request(req, c, `/Shows/${id(seriesId)}/Episodes`, { params: { fields, enableUserData: true } });
    return (Array.isArray(data?.Items) ? data.Items : []).filter(x => x.Type === 'Episode' && itemId.test(String(x.Id)))
      .map(x => item(req, c, x)).filter(x => permitted(req, c, x))
      .sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
  }

  const playSession = (req, c, value) => createHash('sha256').update(`${req.session?.id}:${c.id}:${value}`).digest('hex').slice(0, 32);
  async function siloSession(req, c, value, mediaSourceId, [maxWidth, maxHeight, kbps], audioStreamIndex) {
    const { userId } = await auth(req, c);
    const limit = (Property, Value) => ({ Condition: 'LessThanEqual', Property, Value: String(Value), IsRequired: false });
    const info = await request(req, c, `/Items/${value}/PlaybackInfo`, { method: 'POST', body: {
      UserId: userId, MediaSourceId: mediaSourceId, MaxStreamingBitrate: kbps * 1000, AudioStreamIndex: audioStreamIndex,
      EnableDirectPlay: false, EnableDirectStream: false, EnableTranscoding: true,
      DeviceProfile: { MaxStreamingBitrate: kbps * 1000, DirectPlayProfiles: [], SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }],
        TranscodingProfiles: [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }],
        CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: [limit('Width', maxWidth), limit('Height', maxHeight)] }] },
    } });
    if (!/^[A-Za-z0-9-]{1,64}$/.test(String(info?.PlaySessionId || ''))) throw providerError(`${NAME} could not start converting this title.`, 502);
    return String(info.PlaySessionId);
  }
  const playing = new Map();
  function remember(key, value) {
    playing.delete(key); playing.set(key, value);
    if (playing.size > 2000) playing.delete(playing.keys().next().value);
  }

  if (jellyfin) {
  const manager = (req, res, next) => ctx.requireConnectionManager ? ctx.requireConnectionManager(req, res, next) : next();
  const pending = new Map();
  function target(req, userId = req.user.id) {
    if (req.body?.connectionId) {
      const c = ctx.getManagedConnection ? ctx.getManagedConnection(req, String(req.body.connectionId)) : connection(req, req.body.connectionId);
      if (c.type !== 'jellyfin') throw providerError('Incorrect connection type.');
      return { ...siteOf(c), device: deviceId(c), connection: c };
    }
    const { url } = validateJellyfinConfig({ url: req.body?.url });
    return { url, privateHosts: ctx.privateHosts?.(userId, { url }), device: randomBytes(16).toString('hex') };
  }
  const signedConfig = (t, signed) => ({ url: t.url, deviceId: t.device, ...signed, password: '' });
  function store(req, t, signed, name) {
    const config = signedConfig(t, signed);
    if (t.connection) { saveConfig(req, t.connection, config); return ctx.getConnection(req, t.connection.id); }
    return ctx.saveConnection(req, { type: 'jellyfin', name: cleanText(name || 'Jellyfin').slice(0, 80) || 'Jellyfin', config });
  }
  const publicConnection = value => { const { config, privateHosts, ...rest } = value; return rest; };
  async function quickStart(t) {
    const result = await call(t, t.device, null, '/QuickConnect/Initiate', { method: 'POST' })
      .catch(error => { throw /HTTP 40[13]/.test(error.message) ? providerError(`Quick Connect is turned off on this ${NAME} server. Sign in with a username and password instead.`, 400) : error; });
    if (!result?.Secret || !/^\d{4,8}$/.test(String(result.Code || ''))) throw providerError(`${NAME} returned an invalid Quick Connect code.`, 502);
    return { secret: String(result.Secret), code: String(result.Code) };
  }
  async function quickCheck(t, secret) {
    const state = await call(t, t.device, null, '/QuickConnect/Connect', { params: { secret } });
    if (!state?.Authenticated) return null;
    return session(await call(t, t.device, null, '/Users/AuthenticateWithQuickConnect', { method: 'POST', body: { Secret: secret } }));
  }
  ctx.jellyfinQuickConnect = {
    async start(url, userId) { const t = target({ body: { url } }, userId); return { ...t, ...(await quickStart(t)) }; },
    check: pending => quickCheck(pending, pending.secret),
    config: signedConfig,
  };
  app.post('/api/jellyfin/quickconnect', manager, route(async (req, res) => {
    for (const [key, value] of pending) if (value.expires < Date.now()) pending.delete(key);
    const t = target(req);
    const { secret, code } = await quickStart(t);
    const key = randomBytes(16).toString('hex');
    pending.set(key, { userId: req.user.id, sessionId: req.session?.id, secret, target: t, name: req.body?.name, expires: Date.now() + 10 * 60000 });
    res.json({ id: key, code, expiresAt: new Date(Date.now() + 10 * 60000).toISOString() });
  }));
  app.post('/api/jellyfin/quickconnect/check', manager, route(async (req, res) => {
    const key = String(req.body?.id || ''), entry = pending.get(key);
    if (!entry || entry.userId !== req.user.id || entry.sessionId !== req.session?.id || entry.expires < Date.now()) {
      pending.delete(key);
      throw providerError('Quick Connect expired. Start again.', 410);
    }
    const signed = await quickCheck(entry.target, entry.secret);
    if (!signed) return res.json({ pending: true });
    pending.delete(key);
    res.json({ connection: publicConnection(store(req, entry.target, signed, entry.name)) });
  }));
  app.post('/api/jellyfin/login', manager, route(async (req, res) => {
    const t = target(req);
    const username = String(req.body?.username || '');
    if (!username || username.length > 128 || String(req.body?.password || '').length > 256) throw providerError(`Enter your ${NAME} username and password.`);
    const signed = await signIn(t, t.device, username, String(req.body?.password || ''));
    res.json({ connection: publicConnection(store(req, t, signed, req.body?.name)) });
  }));

  }

  return {
    async label(req, c, value) { return itemId.test(value) ? item(req, c, await lookup(req, c, value)) : { type: 'folder' }; },
    async index(req, c) {
      const data = await request(req, c, '/Items', { params: { includeItemTypes: 'Movie,Series', recursive: true, fields, enableUserData: true, limit: 20000 } });
      return (Array.isArray(data?.Items) ? data.Items : []).filter(x => kindOf(x.Type) && itemId.test(String(x.Id))).map(x => ({ x, value: item(req, c, x) }))
        .filter(({ value }) => permitted(req, c, value))
        .map(({ x, value }) => ({ item: value, kind: value.type, title: value.title, year: value.year, tmdbId: x.ProviderIds?.Tmdb ? String(x.ProviderIds.Tmdb) : undefined }));
    },
    async test(req, c) {
      await request(req, c, '/Items', { params: { recursive: true, includeItemTypes: 'Movie,Series', limit: 1 } });
    },
    async catalog(req, c, query) {
      const parent = String(query.parentId || ''), kind = String(query.kind || 'all');
      if (!parent) {
        if (kind === 'movie' || kind === 'series') return list(req, c, `jellyfin:${kind === 'movie' ? 'movies' : 'series'}`, query);
        if (query.q) return list(req, c, 'search', query);
        return { items: folders.filter(([folderId, , k]) => k ? permitted(req, c, { type: k }) : !(c.shared && personal.has(folderId)))
          .map(([folderId, title, k]) => itemBase(c, { id: folderId, title, type: 'folder', ...(k ? { contentKind: k } : {}) })), hasMore: false };
      }
      if (c.shared && personal.has(parent)) throw providerError(`This ${NAME} list belongs to the owner of this server.`, 403);
      if (parent === 'jellyfin:collections') return collections(req, c, query);
      if (parent.startsWith('jellyfin:collection:')) return collection(req, c, parent.slice('jellyfin:collection:'.length), query);
      if (listQuery[parent] && parent !== 'search') return list(req, c, parent, query);
      if (itemId.test(parent)) {
        const { page, limit, q } = pageData(query);
        const all = (await episodes(req, c, parent)).filter(x => !q || x.title.toLowerCase().includes(q.toLowerCase()));
        return { items: all.slice((page - 1) * limit, page * limit), hasMore: all.length > page * limit };
      }
      throw providerError(`Invalid ${NAME} folder.`);
    },
    async episodes(req, c, value, kind) {
      if (kind === 'series') return episodes(req, c, id(value));
      const x = await lookup(req, c, value);
      if (x.Type === 'Series') return episodes(req, c, String(x.Id));
      if (x.Type !== 'Episode' || !itemId.test(String(x.SeriesId || ''))) return [];
      return episodes(req, c, String(x.SeriesId));
    },
    async options(req, c, query) {
      const x = await lookup(req, c, query.itemId, 'MediaSources,MediaStreams');
      const streams = x.MediaSources?.[0]?.MediaStreams;
      const subtitles = (Array.isArray(streams) ? streams : []).filter(s => s.Type === 'Subtitle' && s.IsTextSubtitleStream && Number.isSafeInteger(s.Index)).slice(0, 20)
        .map(s => ({ id: `jellyfin-subtitle-${s.Index}`, label: cleanText(s.DisplayTitle || s.Language || 'Subtitles'), language: s.Language || 'und' }));
      return { item: item(req, c, x), audio: audioTracks(streams), subtitles, qualities: x.Type === 'Series' || directPlayOnly(req) ? [] : qualityChoices, directPlay: directPlayOnly(req) };
    },
    async fileInfo(req, c, query) {
      const x = await lookup(req, c, query.itemId, 'MediaSources,MediaStreams');
      const source = Array.isArray(x.MediaSources) ? x.MediaSources[0] : undefined;
      return jellyfinFileInfo(source && { ...source, RunTimeTicks: source.RunTimeTicks || x.RunTimeTicks });
    },
    async playback(req, c, query) {
      const value = id(query.itemId);
      const segments = emby ? null : withinTime(signal => request(req, c, `/MediaSegments/${value}`, { params: { includeSegmentTypes: ['Intro', 'Outro'] }, user: false, signal }));
      const x = await lookup(req, c, value, emby ? 'MediaSources,MediaStreams,Chapters' : 'MediaSources,MediaStreams');
      if (x.Type === 'Series') throw providerError('Select an episode before playing.');
      const qualityId = String(query.qualityId || 'auto');
      const cap = qualities[qualityId];
      if (!cap) throw providerError('This quality is unavailable.');
      const source = (Array.isArray(x.MediaSources) ? x.MediaSources : [])[0];
      if (!source?.Id || !/^[A-Za-z0-9_-]{1,64}$/.test(String(source.Id))) throw providerError(`${NAME} returned no playable media.`, 404);
      const streams = Array.isArray(source.MediaStreams) ? source.MediaStreams : [];
      const video = streams.find(s => s.Type === 'Video');
      const tracks = audioTracks(streams);
      const audioTrackId = query.audioTrackId ? String(query.audioTrackId) : undefined;
      if (audioTrackId && !tracks.some(track => track.id === audioTrackId)) throw providerError('This audio track is unavailable.');
      const selectedAudioTrackId = audioTrackId || tracks.find(track => track.selected)?.id || tracks[0]?.id;
      const audio = streams.find(s => s.Type === 'Audio' && `jellyfin-audio-${s.Index}` === selectedAudioTrackId) || streams.find(s => s.Type === 'Audio');
      const containers = String(source.Container || '').toLowerCase().split(',');
      const directPlay = directPlayOnly(req);
      const direct = directPlay || query.transcode !== '1' && ['mp4', 'm4v', 'mkv', 'hls'].some(name => containers.includes(name)) &&
        String(video?.Codec || '').toLowerCase() === 'h264' && (!audio || String(audio.Codec || '').toLowerCase() === 'aac') &&
        Number(video?.Height || 0) <= cap[1] && (!Number(source.Bitrate) || Number(source.Bitrate) <= cap[2] * 1000);
      const playSessionId = silo && !direct ? await siloSession(req, c, value, source.Id, cap, audio?.Index) : playSession(req, c, value);
      remember(`${req.session?.id}:${c.id}:${value}`, { playSessionId, mediaSourceId: String(source.Id), started: false });
      const { token } = await auth(req, c);
      const url = direct
        ? endpoint(c.config.url, `/Videos/${value}/stream`, { static: true, mediaSourceId: source.Id, deviceId: deviceId(c), playSessionId })
        : endpoint(c.config.url, `/Videos/${value}/master.m3u8`, {
            mediaSourceId: source.Id, deviceId: deviceId(c), playSessionId,
            videoCodec: 'h264', audioCodec: 'aac', maxWidth: cap[0], maxHeight: cap[1], videoBitRate: cap[2] * 1000,
            audioBitRate: 192000, transcodingMaxAudioChannels: 2, segmentContainer: 'ts',
            ...(audio && Number.isSafeInteger(audio.Index) ? { audioStreamIndex: audio.Index } : {}),
          });
      const headers = authHeaders(deviceId(c), token);
      const subtitles = streams.filter(s => s.Type === 'Subtitle' && s.IsTextSubtitleStream && Number.isSafeInteger(s.Index)).slice(0, 20).map(s => ({
        id: `jellyfin-subtitle-${s.Index}`, label: cleanText(s.DisplayTitle || s.Language || 'Subtitles'), language: s.Language || 'und',
        url: media.register(req, c, { url: endpoint(c.config.url, `/Videos/${value}/${source.Id}/Subtitles/${s.Index}${emby ? '' : '/0'}/Stream.vtt`).toString(),
          headers, allowedPrivateHosts: c.privateHosts, kind: 'subtitle' }),
      }));
      const duration = Number(source.RunTimeTicks || x.RunTimeTicks) / ticks;
      return {
        skips: emby ? chapterSkips(x.Chapters, duration) : segmentSkips(await segments, duration),
        url: media.register(req, c, { url: url.toString(), headers, allowedPrivateHosts: c.privateHosts, kind: direct ? 'video' : 'hls' }),
        type: direct ? 'video' : 'hls', provider: flavor, subtitles, directPlay, audioTracks: tracks, selectedAudioTrackId,
        ...(c.shared ? {} : { resumeSeconds: Math.max(0, Number(x.UserData?.PlaybackPositionTicks || 0) / ticks) }),
        ...(direct ? {} : { message: `${NAME} is converting this title for browser playback.` }),
      };
    },
    async syncProgress(req, c, value, seconds, _duration, state) {
      const x = await lookup(req, c, value.id);
      const key = `${req.session?.id}:${c.id}:${value.id}`;
      const known = playing.get(key) || { playSessionId: playSession(req, c, String(value.id)), started: false };
      const body = { ItemId: String(x.Id), PositionTicks: Math.round(seconds * ticks), PlaySessionId: known.playSessionId,
        ...(known.mediaSourceId ? { MediaSourceId: known.mediaSourceId } : {}) };
      if (state === 'reset') {
        playing.delete(key);
        const { userId } = await auth(req, c);
        return request(req, c, emby ? `/Users/${userId}/PlayedItems/${x.Id}` : `/UserPlayedItems/${x.Id}`, { method: 'DELETE', text: true });
      }
      if (state === 'stopped') {
        playing.delete(key);
        return request(req, c, '/Sessions/Playing/Stopped', { method: 'POST', body, text: true, user: false });
      }
      const paused = state === 'paused';
      if (!known.started) {
        await request(req, c, '/Sessions/Playing', { method: 'POST', body: { ...body, IsPaused: paused, CanSeek: true }, text: true, user: false });
        remember(key, { ...known, started: true });
        return;
      }
      await request(req, c, '/Sessions/Playing/Progress', { method: 'POST', body: { ...body, IsPaused: paused, CanSeek: true }, text: true, user: false });
    },
    async favorite(req, c, value, on) {
      const x = await lookup(req, c, value.id);
      const { userId } = await auth(req, c);
      await request(req, c, emby ? `/Users/${userId}/FavoriteItems/${x.Id}` : `/UserFavoriteItems/${x.Id}`, { method: on ? 'POST' : 'DELETE', text: true });
    },
  };
}
