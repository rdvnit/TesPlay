import { plainText as cleanText, mediaDate } from './text.js';
import { providerError, validateRemoteUrl } from './media.js';
import { httpError } from './security.js';

export const channelsQualities = ['original', '8000-1080', '4000-720', '2000-720', '1000-576'];
const qualityCaps = {
  '8000-1080': {cap:8000, width:1920, height:1080},
  '4000-720': {cap:4000, width:1280, height:720},
  '2000-720': {cap:2000, width:1280, height:720},
  '1000-576': {cap:1000, width:1024, height:576},
};

export function validateChannelsConfig(config = {}) {
  if (config.url !== undefined) {
    try { validateRemoteUrl(String(config.url)); }
    catch (error) { throw httpError(400, error.message); }
  }
  if (config.maxQuality !== undefined && !channelsQualities.includes(config.maxQuality))
    throw httpError(400, 'Choose a supported Channels max streaming quality.');
  return config;
}

export function createChannelsDvr(app, { fetchData, cached, cacheKey, art, itemBase, permitted, ensure, media, connection, route,
  pageData, paginate, episodeNumber, now = Date.now }) {
  async function channelsRequest(c, pathname, options = {}) {
    const url = new URL(pathname, validateRemoteUrl(c.config.url));
    return fetchData(url, { ...options, allowedPrivateHosts: c.privateHosts });
  }
  const channelsNumber = /^\d{1,5}(\.\d{1,3})?$/;
  const channelsFileId = /^\d{1,10}$/;
  const channelsFolders = [
    ['channels:live', 'Live TV', 'live'],
    ['channels:recordings', 'Recordings', 'series'],
  ];
  const channelsRevisions = new Map();
  function channelsList(c, pathname, force = false) {
    const key = `${cacheKey(c)}:channels:${pathname}`;
    if (force) {
      channelsRevisions.set(key, (channelsRevisions.get(key) || 0) + 1);
      if (channelsRevisions.size > 300) channelsRevisions.delete(channelsRevisions.keys().next().value);
    }
    return cached(`${key}:${channelsRevisions.get(key) || 0}`,
      async () => {
        const data = await channelsRequest(c, pathname);
        if (!Array.isArray(data)) throw providerError('Channels DVR returned an invalid catalog.', 502);
        return data;
      }, 30);
  }
  function channelsShowId(id) {
    if (typeof id !== 'string' || !id.length || id.length > 200 || /[\x00-\x1f\x7f/\\]/.test(id) || ['.', '..'].includes(id))
      throw providerError('Invalid Channels DVR show identifier.');
    return encodeURIComponent(id);
  }
  const channelsTime = value => Number.isFinite(Number(value)) ? Number(value) : Date.parse(value) || 0;
  function channelsRecording(req, c, x, movie = false, showId = x.show_id) {
    return itemBase(c, {
      id:`${movie ? 'movie' : 'file'}:${x.id}`, type:movie ? 'movie' : 'episode',
      contentKind:movie ? 'movie' : 'series', title:cleanText(x.episode_title || x.title),
      ...(!movie && showId != null ? {seriesId:`show:${showId}`} : {}),
      seasonNumber:episodeNumber(x.season_number, undefined), episodeNumber:episodeNumber(x.episode_number, undefined),
      description:cleanText(x.summary), year:String(x.release_year || ''),
      duration:Math.max(0, Number(x.duration) || 0),
      ...(c.shared ? {} : {resumeSeconds:Math.max(0, Number(x.playback_time) || 0), watched:!!(x.watched || x.completed)}), poster:art(req, c, x.image_url), backdrop:art(req, c, x.thumbnail_url),
      addedAt:mediaDate(x.created_at),
    });
  }
  async function channelsEpisodes(req, c, showId, force = false) {
    ensure(req, c, {type:'series'});
    const raw = await channelsList(c, `/api/v1/shows/${channelsShowId(showId)}/episodes`, force);
    return raw.filter(x => !x.cancelled && channelsFileId.test(String(x.id)))
      .sort((a,b) => {
        const numbered = [a,b].every(x => episodeNumber(x.season_number, undefined) !== undefined && episodeNumber(x.episode_number, undefined) !== undefined);
        return (numbered ? Number(a.season_number)-Number(b.season_number) || Number(a.episode_number)-Number(b.episode_number) : channelsTime(b.created_at)-channelsTime(a.created_at)) || String(a.id).localeCompare(String(b.id), undefined, {numeric:true});
      }).map(x => channelsRecording(req, c, x, false, showId)).filter(x => permitted(req, c, x));
  }
  async function channelsFile(c, id, movie = false) {
    if (!channelsFileId.test(id)) throw providerError('Invalid Channels DVR recording identifier.');
    const raw = await channelsList(c, movie ? '/api/v1/movies' : '/api/v1/episodes');
    const file = raw.find(x => String(x.id) === id && !x.cancelled);
    if (!file) throw providerError('Channels DVR recording not found.', 404);
    return file;
  }
  async function channelsRecordingsPage(req, c, query, force) {
    const series = permitted(req, c, { type: 'episode', contentKind: 'series' }), movie = permitted(req, c, { type: 'movie', contentKind: 'movie' });
    if (!series && !movie) ensure(req, c, { type: 'episode', contentKind: 'series' });
    const [episodes, movies] = await Promise.all([
      series ? channelsList(c, '/api/v1/episodes', force) : [],
      movie ? channelsList(c, '/api/v1/movies', force).catch(() => []) : [],
    ]);
    const { page, limit, q } = pageData(query), needle = q.toLowerCase();
    const usable = x => x && !x.cancelled && !x.corrupted && x.processed !== false && channelsFileId.test(String(x.id));
    const matches = ([x, isMovie]) => !needle || [isMovie ? x.title : x.episode_title || x.title, isMovie ? '' : x.title]
      .some(t => cleanText(t).toLowerCase().includes(needle));
    const rows = [...episodes.filter(usable).map(x => [x, false]), ...movies.filter(usable).map(x => [x, true])].filter(matches)
      .sort(([a], [b]) => channelsTime(b.created_at) - channelsTime(a.created_at) || Number(b.id) - Number(a.id));
    const items = rows.slice((page - 1) * limit, page * limit).map(([x, isMovie]) => {
      const item = channelsRecording(req, c, x, isMovie);
      item.recordedAt = item.addedAt;
      if (!isMovie) item.subtitle = cleanText(x.title);
      const channel = String(x.channel ?? '').trim();
      if (channelsNumber.test(channel)) item.channel = channel;
      return item;
    });
    return { items, hasMore: rows.length > page * limit };
  }
  async function channelsCatalog(req, c, parent, force) {
    if (!parent) return channelsFolders
      .filter(([id, , type]) => id === 'channels:recordings' ? ['series', 'movie'].some(t => permitted(req, c, { type: t })) : permitted(req, c, { type }))
      .map(([id, title, contentKind]) => itemBase(c, { id, title, contentKind, type: 'folder' }));
    if (parent === 'channels:live') {
      ensure(req, c, {type:'live'});
      const [channels, logos] = await Promise.all([
        channelsList(c, '/api/v1/channels', force), channelsList(c, '/devices/ANY/channels', force),
      ]);
      const byNumber = new Map(logos.map(x => [String(x.GuideNumber), x]));
      return channels.filter(x => !x.hidden && channelsNumber.test(String(x.number)))
        .sort((a,b) => String(a.number).localeCompare(String(b.number), undefined, {numeric:true}))
        .map(x => itemBase(c, {
          id:`live:${x.number}`, title:cleanText(`${x.number} ${x.name}`), type:'live',
          category:cleanText(x.source_name), subtitle:x.hd ? 'HD' : undefined,
          poster:art(req, c, byNumber.get(String(x.number))?.Logo),
        })).filter(x => permitted(req, c, x));
    }
    if (parent === 'channels:shows') {
      ensure(req, c, {type:'series'});
      return (await channelsList(c, '/api/v1/shows', force))
        .sort((a,b) => channelsTime(b.last_recorded_at)-channelsTime(a.last_recorded_at))
        .map(x => {
          const id = String(x.id); channelsShowId(id);
          return itemBase(c, {id:`show:${id}`, title:cleanText(x.name), type:'series',
            description:cleanText(x.summary), poster:art(req,c,x.image_url), year:String(x.release_year || ''),
            unwatchedCount:Math.max(0, Number(x.number_unwatched) || 0),
            subtitle:`${Math.max(0, Number(x.number_unwatched) || 0)} unwatched`,
          });
        }).filter(x => permitted(req,c,x));
    }
    if (parent.startsWith('show:')) return channelsEpisodes(req, c, parent.slice(5), force);
    if (parent === 'channels:recent') {
      const [episodes, movies] = await Promise.all([
        channelsList(c, '/api/v1/episodes', force), channelsList(c, '/api/v1/movies', force).catch(() => []),
      ]);
      const usable = x => !x.cancelled && !x.corrupted && !x.watched && x.processed !== false && channelsFileId.test(String(x.id));
      return [...episodes.filter(usable).map(x => [x, false]), ...movies.filter(usable).map(x => [x, true])]
        .sort(([a], [b]) => channelsTime(b.created_at)-channelsTime(a.created_at))
        .map(([x, movie]) => {
          const item = channelsRecording(req, c, x, movie);
          if (!movie) item.subtitle = cleanText(x.title);
          return item;
        }).filter(x => permitted(req, c, x)).slice(0, 60);
    }
    if (parent === 'channels:movies') {
      ensure(req, c, {type:'movie'});
      return (await channelsList(c, '/api/v1/movies', force))
        .filter(x => !x.cancelled && channelsFileId.test(String(x.id)))
        .map(x => channelsRecording(req,c,x,true)).filter(x => permitted(req,c,x));
    }
    throw providerError('Invalid Channels DVR folder.');
  }

  const guideNow = () => Math.floor(now() / 1000);
  const guideCache = new Map();
  const GUIDE_TTL = 60, GUIDE_ART_BUDGET = 400;
  function guideFetch(c, start, hours, path) {
    const key = `${cacheKey(c)}:${path ? 'now' : `${start}:${hours}`}`;
    const hit = guideCache.get(key);
    if (hit && hit.expires > guideNow()) return hit.promise;
    const promise = channelsRequest(c, path || `/devices/ANY/guide?time=${start}&duration=${hours * 3600}`).then(data => {
      if (!Array.isArray(data)) throw providerError('Channels DVR returned an invalid guide.', 502);
      return data;
    });
    guideCache.set(key, { promise, expires: guideNow() + GUIDE_TTL, start, hours, prefix: cacheKey(c) });
    if (guideCache.size > 12) guideCache.delete(guideCache.keys().next().value);
    promise.catch(() => { if (guideCache.get(key)?.promise === promise) guideCache.delete(key); });
    return promise;
  }
  function guidePeek(c, time) {
    const prefix = cacheKey(c);
    for (const entry of guideCache.values())
      if (entry.prefix === prefix && entry.hours && entry.expires > guideNow() && entry.start <= time && time < entry.start + entry.hours * 3600) return entry.promise;
  }
  const guideInt = (value, fallback) => { const n = Number.parseInt(value, 10); return Number.isFinite(n) ? n : fallback; };
  function guideWindow(query) {
    const current = guideNow();
    const hours = Math.min(6, Math.max(1, guideInt(query.hours, 3)));
    const wanted = Math.min(current + 7 * 86400, Math.max(current - 2 * 3600, guideInt(query.start, current)));
    return { hours, start: Math.floor(wanted / 1800) * 1800 };
  }
  const guideMeta = async (c, force = false) => {
    const rows = await channelsList(c, '/api/v1/channels', force).catch(() => []);
    return new Map(rows.map(x => [String(x.number), x]));
  };
  function guideAiring(req, c, a, { image = false, long = false } = {}) {
    const start = Number(a.Time), end = start + Number(a.Duration);
    const tags = Array.isArray(a.Tags) ? a.Tags : [];
    const text = long ? (a.FullSummary || a.Summary) : a.Summary;
    const genres = (Array.isArray(a.Genres) ? a.Genres : []).slice(0, 3).map(cleanText).filter(Boolean);
    return {
      start, end, title: cleanText(a.Title), episodeTitle: cleanText(a.EpisodeTitle) || undefined,
      summary: cleanText(text).slice(0, long ? 1500 : 400) || undefined,
      image: image ? art(req, c, a.Image) : undefined,
      season: episodeNumber(a.SeasonNumber, undefined), episode: episodeNumber(a.EpisodeNumber, undefined),
      isNew: tags.includes('New'), isLive: tags.includes('Live'),
      genres: genres.length ? genres : undefined, seriesId: a.SeriesID ? String(a.SeriesID).slice(0, 100) : undefined,
    };
  }
  async function guideChannels(req, c, rows, { start, end, now: current, mode }) {
    ensure(req, c, { type: 'live' });
    const meta = await guideMeta(c);
    const needLogos = rows.some(r => !r?.Channel?.Image);
    const logos = needLogos ? new Map((await channelsList(c, '/devices/ANY/channels').catch(() => [])).map(x => [String(x.GuideNumber), x.Logo])) : new Map();
    let budget = GUIDE_ART_BUDGET;
    const seen = new Set();
    return rows.filter(r => r && r.Channel && channelsNumber.test(String(r.Channel.Number)) && !r.Channel.Hidden
      && !meta.get(String(r.Channel.Number))?.hidden && !seen.has(String(r.Channel.Number)) && seen.add(String(r.Channel.Number)))
      .sort((a, b) => String(a.Channel.Number).localeCompare(String(b.Channel.Number), undefined, { numeric: true }))
      .flatMap(r => {
        const number = String(r.Channel.Number), m = meta.get(number);
        const item = { id: `live:${number}`, type: 'live', category: cleanText(m?.source_name) };
        if (!permitted(req, c, item)) return [];
        const airings = (Array.isArray(r.Airings) ? r.Airings : [])
          .filter(a => a && Number.isFinite(Number(a.Time)) && Number(a.Duration) > 0 && Number(a.Time) + Number(a.Duration) > start && Number(a.Time) < end)
          .sort((a, b) => Number(a.Time) - Number(b.Time));
        const logo = budget > 0 ? (budget--, art(req, c, r.Channel.Image || logos.get(number))) : undefined;
        return [{ r, number, m, airings, logo }];
      }).map(({ r, number, m, airings, logo }) => {
        const out = airings.map(a => {
          const onNow = mode === 'now' || (Number(a.Time) <= current && current < Number(a.Time) + Number(a.Duration));
          const image = onNow && budget > 0;
          if (image) budget--;
          return guideAiring(req, c, a, { image });
        });
        return { id: `live:${number}`, number, name: cleanText(r.Channel.Name), callSign: cleanText(r.Channel.CallSign) || undefined,
          logo, hd: m?.hd ? true : undefined, source: cleanText(m?.source_name) || undefined, airings: out };
      });
  }
  app.get('/api/channels/:connectionId/guide', route(async (req, res) => {
    const c = connection(req, req.params.connectionId, 'channels');
    ensure(req, c, { type: 'live' });
    const { start, hours } = guideWindow(req.query), end = start + hours * 3600;
    const rows = await guideFetch(c, start, hours);
    res.json({ start, end, channels: await guideChannels(req, c, rows, { start, end, now: guideNow(), mode: 'guide' }) });
  }));
  app.get('/api/channels/:connectionId/now', route(async (req, res) => {
    const c = connection(req, req.params.connectionId, 'channels');
    ensure(req, c, { type: 'live' });
    const current = guideNow();
    const rows = await guideFetch(c, 0, 0, '/devices/ANY/guide/now');
    const channels = await guideChannels(req, c, rows, { start: -Infinity, end: Infinity, now: current, mode: 'now' });
    const window = guidePeek(c, current);
    if (window) {
      const upstream = new Map((await window).filter(r => r?.Channel).map(r => [String(r.Channel.Number), r.Airings || []]));
      for (const channel of channels) {
        const playing = channel.airings[0], after = (upstream.get(channel.number) || [])
          .filter(a => Number(a.Time) >= (playing ? playing.end : current)).sort((a, b) => Number(a.Time) - Number(b.Time))[0];
        if (after) channel.next = { start: Number(after.Time), end: Number(after.Time) + Number(after.Duration), title: cleanText(after.Title), episodeTitle: cleanText(after.EpisodeTitle) || undefined };
      }
    }
    res.json({ start: current, end: current, channels });
  }));
  app.get('/api/channels/:connectionId/airing', route(async (req, res) => {
    const c = connection(req, req.params.connectionId, 'channels');
    ensure(req, c, { type: 'live' });
    const number = String(req.query.channel || '');
    if (!channelsNumber.test(number)) throw providerError('Invalid Channels DVR channel.');
    const current = guideNow(), timeText = req.query.time;
    const wanted = typeof timeText === 'string' && /^-?\d{1,12}$/.test(timeText) ? Number(timeText) : current;
    const time = Math.min(current + 7 * 86400, Math.max(current - 2 * 3600, wanted));
    const rows = await (guidePeek(c, time) || guideFetch(c, Math.floor(time / 1800) * 1800, 1));
    const row = rows.find(r => String(r?.Channel?.Number) === number);
    const airing = (row?.Airings || []).find(a => Number(a.Time) <= time && time < Number(a.Time) + Number(a.Duration));
    const meta = (await guideMeta(c)).get(number);
    if (!row || !airing || row.Channel.Hidden || meta?.hidden) throw providerError('Channels DVR airing not found.', 404);
    if (!permitted(req, c, { id: `live:${number}`, type: 'live', category: cleanText(meta?.source_name) })) throw providerError('Channels DVR airing not found.', 404);
    res.json({ channel: { id: `live:${number}`, number, name: cleanText(row.Channel.Name) }, airing: guideAiring(req, c, airing, { image: true, long: true }) });
  }));

  return {
    async label(req, c, id) {
      const recording = /^(file|movie):(\d{1,10})$/.exec(id);
      if (recording) {
        const movie = recording[1] === 'movie', file = await channelsFile(c, recording[2], movie);
        return { ...channelsRecording(req, c, file, movie), ...(movie ? {} : { subtitle: cleanText(file.title) }) };
      }
      if (id.startsWith('channels:')) return { type: 'folder' };
      return (await channelsCatalog(req, c, id.startsWith('show:') ? 'channels:shows' : 'channels:live')).find(x => x.id === id);
    },
    async test(req, c) {
      const refused = () => providerError("Channels DVR refused this address. Use the server's local network address, for example http://192.168.1.20:8089.", 400);
      let status;
      try {
        status = await channelsRequest(c, '/status');
      } catch (error) {
        if (error?.status === 400 || /invalid response/i.test(String(error?.message))) throw refused();
        throw providerError('Channels DVR could not be reached or returned an invalid status response.', 502);
      }
      if (typeof status === 'string' && /^\s*</.test(status)) throw refused();
      if (!status || typeof status !== 'object' || Array.isArray(status))
        throw providerError('Channels DVR could not be reached or returned an invalid status response.', 502);
    },
    async catalog(req, c, query) {
      const parent = String(query.parentId || ''), force = query.refresh === '1';
      if (parent === 'channels:recordings') return { ...await channelsRecordingsPage(req, c, query, force), categories: [] };
      const items = await channelsCatalog(req, c, parent, force);
      return { ...paginate(items, query),
        categories:[...new Set(items.map(x => x.category).filter(Boolean))].map(name => ({id:name,name})) };
    },
    async episodes(req, c, id, kind) {
      ensure(req, c, {type:'series'});
      if (kind === 'series' && id.startsWith('show:')) return channelsEpisodes(req, c, id.slice(5));
      if (!id.startsWith('file:')) throw providerError('Choose a Channels DVR episode.');
      const file = await channelsFile(c, id.slice(5));
      return channelsEpisodes(req, c, String(file.show_id));
    },
    async playback(req, c, query) {
      const id = String(query.itemId || '');
      let sessionPath, resumeSeconds;
      const live = /^live:(\d{1,5}(?:\.\d{1,3})?)$/.exec(id);
      const recording = /^(file|movie):(\d{1,10})$/.exec(id);
      if (live) {
        ensure(req, c, {type:'live'});
        sessionPath = `/devices/ANY/channels/${live[1]}/hls`;
      } else if (recording) {
        ensure(req, c, {type:recording[1] === 'movie' ? 'movie' : 'series'});
        const file = await channelsFile(c, recording[2], recording[1] === 'movie');
        resumeSeconds = Math.max(0, Number(file.playback_time) || 0);
        sessionPath = `/dvr/files/${recording[2]}/hls`;
      } else throw providerError('Invalid Channels DVR playback identifier.');
      const quality = qualityCaps[c.config.maxQuality];
      const masterUrl = new URL(`${sessionPath}/master.m3u8`, validateRemoteUrl(c.config.url));
      if (quality) {
        masterUrl.searchParams.set('bitrate', quality.cap);
        masterUrl.searchParams.set('abr', 'false');
      }
      return {
        url:media.register(req, c, {
          kind:'hls', url:masterUrl.toString(),
          channelsSessionPath:sessionPath, allowedPrivateHosts:c.privateHosts,
          ...(quality ? {channelsQuality:quality, channelsBoundary:sessionPath} : {}),
        }),
        type:'hls', provider:'channels', isLive:!!live, streamKind:'direct-file',
        ...(recording && !c.shared ? {resumeSeconds} : {}),
      };
    },
    async syncProgress(req, c, item, seconds, _duration, state) {
      if (item.id.startsWith('live:')) return;
      const match = /^(file|movie):(\d{1,10})$/.exec(item.id);
      if (!match) throw providerError('Invalid Channels DVR recording identifier.');
      ensure(req, c, {type:match[1] === 'movie' ? 'movie' : 'series'});
      const file = await channelsFile(c, match[2], match[1] === 'movie');
      const base = `/dvr/files/${match[2]}`;
      await channelsRequest(c, `${base}/playback_time/${Math.floor(seconds)}`, {method:'PUT', text:true});
      const fileDuration = file.duration;
      if (state === 'stopped' && Number.isFinite(fileDuration) && fileDuration > 0 && seconds / fileDuration >= .97)
        await channelsRequest(c, `${base}/watch`, {method:'PUT', text:true});
    },
  };
}
