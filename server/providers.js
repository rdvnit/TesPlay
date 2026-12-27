import { plainText, scalarText, webUrl, mediaDate, mediaTime } from "./text.js";
import { cleanName, isSeparatorName } from "./iptv-names.js";
import { plexFacts } from "./media-facts.js";
import { plexFileInfo, xtreamFileInfo, badges } from "./file-info.js";
import { plexSkips } from "./skips.js";
import { registerStremioRoutes } from './stremio.js';
import { createItemLabel } from './playback-rules.js';
import { createYouTubeResolver, youtubeOptions } from "./youtube.js";
import { registerYouTubeBrowser } from "./youtube-browser.js";
import { createYouTubeHome, registerYouTubeHome } from "./youtube-home.js";
import { registerSponsorBlock } from "./sponsorblock.js";
import { registerPlexLibrary } from "./plex-library.js";
import { createChannelsDvr } from "./channels-dvr.js";
import { createJellyfin } from "./jellyfin.js";
import { createFreeTv } from "./free-tv.js";
import { createProviderCache } from "./provider-cache.js";
import { categoryLoaded } from './iptv-selection.js';
import { validateConnection } from './connection-routes.js';
import { createGoogleAuth, deviceYouTubeAccount } from "./google-auth.js";
import { rateLimit } from "express-rate-limit";
import { randomBytes, createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { channelCountry } from "./channel-logos.js";
import { createGuideCache, m3uGuideUrls, channelKey } from "./xmltv.js";
import { createTmdb, DISCOVER, matchLibrary } from "./tmdb.js";
import { registerOpenSubtitlesRoutes } from "./opensubtitles.js";
import { parseCatchupId, catchupAllowed, xtreamCatchupUrl, m3uCatchup, m3uCatchupUrl } from "./catchup.js";
import {
  createMediaService,
  remoteData,
  requestRemote,
  validateRemoteUrl,
  networkAddress,
  containedPath,
  mediaTypes,
  addressClass,
  providerError,
} from "./media.js";

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  processEntities: false,
});
const array = (value) =>
  value == null ? [] : Array.isArray(value) ? value : [value];
const idPattern = /^[A-Za-z0-9_-]{1,200}$/;
const numeric = (input) => {
  if (!/^\d{1,20}$/.test(String(input)))
    throw providerError("Invalid media identifier.");
  return String(input);
};
const tmdbHint = (id) => /^[1-9]\d{0,9}$/.test(String(id ?? "").trim()) ? { tmdb: { id: String(id).trim() } } : {};
const plexTmdbId = (x) => array(x.Guid).map((g) => /^tmdb:\/\/(\d+)$/.exec(String(g?.id || ""))?.[1]).find(Boolean);
const opaque = (text) => Buffer.from(text).toString("base64url");
const decode = (text) => {
  if (
    typeof text !== "string" ||
    text.length > 5000 ||
    !/^[A-Za-z0-9_-]*$/.test(text)
  )
    throw providerError("Invalid media identifier.");
  return Buffer.from(text, "base64url").toString("utf8");
};
const cleanText = plainText;
const named = (value, type) => cleanName(plainText(value), type);
export function sharperTmdb(url, size = "w500") {
  if (typeof url !== "string") return url;
  return url.replace(/^(https?:\/\/image\.tmdb\.org\/t\/p\/)w(\d{2,4})(\/[^/?#]+)$/i, (whole, base, width, file) => Number(width) < Number(size.slice(1)) ? `${base}${size}${file}` : whole);
}
export function xtreamRatings(x) {
  let score = Number(x?.rating);
  if (!(score > 0 && score <= 10)) score = Number(x?.rating_5based) * 2;
  return score > 0 && score <= 10 ? { ratings: [{ source: "score", value: score.toFixed(1) }] } : {};
}
const pageData = (query) => ({
  page: Math.min(10000, Math.max(1, Number.parseInt(query.page, 10) || 1)),
  limit: Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 60)),
  q: String(query.q || "")
    .trim()
    .slice(0, 200),
  category: String(query.category || ""),
});
export function plexExceeds1080(format) {
  const h = Number(format?.height);
  if (Number.isFinite(h) && h > 0) return h > 1080;
  const r = String(format?.videoResolution ?? "").toLowerCase();
  if (r === "4k") return true;
  const n = Number(r.replace(/p$/, ""));
  return Number.isFinite(n) && n > 1080;
}

class CatalogEntry {
  constructor(source, category, reader) {
    this.source = source;
    this.category = category;
    this.reader = reader;
    this.addedAt = reader.time(source) || 0;
    this.names = this.words = this.media = this.artwork = undefined;
  }
  get name() { return this.names ??= this.reader.name(this.source); }
  get title() { return this.words ??= this.name.title.toLowerCase(); }
  get picture() { return this.source.stream_icon || this.source.cover; }
  get item() { return this.media ??= this.reader.item(this.source, this.name, this.category); }
}
export function paginate(items, query = {}) {
  const { page, limit, q, category } = pageData(query);
  const filtered = items.filter(
    (item) =>
      (!q || item.title.toLowerCase().includes(q.toLowerCase())) &&
      (!category || item.category === category),
  );
  if(query.sort === "recent") filtered.sort((a,b)=>(Date.parse(b.publishedAt || b.addedAt || "")||0)-(Date.parse(a.publishedAt || a.addedAt || "")||0));
  return {
    items: filtered.slice((page - 1) * limit, page * limit),
    hasMore: filtered.length > page * limit,
    total: filtered.length,
  };
}

const MAX_INFO_LINE = 1_000_000, MAX_LIST_LINES = 1_000_000;
function titleComma(line) {
  let quoted = line.split('"').length % 2 === 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === "," && !quoted) return i;
  }
  return -1;
}
export function parseM3U(text, baseUrl) {
  const entries = [];
  let info = null;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/, MAX_LIST_LINES)) {
    const full = raw.trim();
    const line = full.startsWith("#") ? full.slice(0, MAX_INFO_LINE) : full;
    if (line.startsWith("#EXTINF:")) {
      const attributes = Object.fromEntries(
        [...line.matchAll(/(?<![\w-])([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
      );
      const comma = titleComma(line);
      info = {
        title: cleanText(
          comma >= 0
            ? line.slice(comma + 1)
            : attributes["tvg-name"] || "Untitled channel",
        ),
        logo: attributes["tvg-logo"],
        category: attributes["group-title"] || "",
        epgId: attributes["tvg-id"] || "",
        catchup: m3uCatchup(attributes),
      };
    } else if (line && !line.startsWith("#")) {
      try {
        const url = validateRemoteUrl(webUrl(line, baseUrl)).toString();
        entries.push({
          ...info,
          title: info?.title || `Channel ${entries.length + 1}`,
          id: createHash("sha256").update(url).digest("hex").slice(0, 32),
          url,
        });
      } catch {
      }
      info = null;
    }
  }
  return entries;
}

const episodeOrder = (a, b) =>
  (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0) ||
  (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0) ||
  a.id.localeCompare(b.id, undefined, { numeric: true });
const episodeNumber = (value, fallback) => {
  const n = Number(scalarText(value));
  return ["string", "number"].includes(typeof value) &&
    value !== "" &&
    Number.isSafeInteger(n) &&
    n >= 0
    ? n
    : fallback;
};

const episodeId = (x) => typeof x?.id === "number" ? String(x.id) : scalarText(x?.id);
export function parseXtreamEpisodes(data, connectionId) {
  const seriesId = numeric(data.series_id || data.info?.series_id || "0");
  const items = Object.entries(data.episodes || {}).flatMap(
    ([season, episodes]) =>
      array(episodes).flatMap((episode, index) => {
        if (!episode || !/^\d{1,20}$/.test(episodeId(episode))) return [];
        const seasonNumber = episodeNumber(
          episode.season,
          episodeNumber(season, 0),
        );
        const number = episodeNumber(episode.episode_num, index + 1);
        const extension = /^[a-z0-9]{1,8}$/i.test(
          scalarText(episode.container_extension),
        )
          ? episode.container_extension
          : "mp4";
        return [
          {
            id: `${seriesId}:${numeric(episode.id)}:${extension}`,
            connectionId,
            seriesId,
            seasonNumber,
            episodeNumber: number,
            title: cleanText(episode.title) || `Episode ${number}`,
            type: "episode",
            source: "IPTV",
            subtitle: named(data.info?.name, "series").title,
            description: cleanText(episode.info?.plot),
            duration: Number(scalarText(episode.info?.duration_secs)) || undefined,
            category: `Season ${seasonNumber}`,
            poster: sharperTmdb(episode.info?.movie_image, "w780") || sharperTmdb(data.info?.cover),
          },
        ];
      }),
  );
  return [...new Map(items.map((item) => [item.id, item])).values()].sort(
    episodeOrder,
  );
}

export function registerProviderRoutes(app, ctx, dependencies = {}) {
  const fetchData = dependencies.remoteData || remoteData;
  const media = ctx.media || createMediaService(ctx);
  const stremioLabel = registerStremioRoutes(app, { ...ctx, media }, dependencies);
  const resolveYouTube = dependencies.resolveYouTube || createYouTubeResolver();
  const { cached, cacheKey, catalogCached } = createProviderCache(ctx);
  const openRemote = dependencies.requestRemote || requestRemote;
  // The guide cache is shared between accounts, so its key carries the private access a guide was opened with.
  const guideSources = new Map();
  const guides = dependencies.guides || createGuideCache({
    open: async (key) => {
      const { url, hosts } = guideSources.get(key);
      const response = await openRemote(url, { allowedPrivateHosts: hosts });
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        throw providerError(`The TV guide returned HTTP ${response.statusCode}.`, 502);
      }
      return response;
    },
  });
  async function guideUrls(c) {
    const keys = [];
    const add = (value) => {
      try {
        const url = validateRemoteUrl(value).toString(), { host, exact } = networkAddress(url);
        const hosts = (c.privateHosts || []).filter((entry) => entry === host || entry === exact);
        const key = hosts.length ? `${url}#${hosts[0]}` : url;
        guideSources.set(key, { url, hosts });
        keys.push(key);
      } catch {}
    };
    if (c.config.guideUrl) add(String(c.config.guideUrl));
    if (c.type === "xtream" && c.config.url) {
      const u = validateRemoteUrl(c.config.url);
      u.pathname = u.pathname.replace(/\/?(?:player_api\.php)?$/, "/") + "xmltv.php";
      u.search = new URLSearchParams({ username: c.config.username || "", password: c.config.password || "" }).toString();
      add(u.toString());
    }
    if (c.type === "m3u")
      for (const url of await catalogCached(c, "guide-urls", async () => m3uGuideUrls(c.config.content || await fetchData(c.config.url, {
        text: true, allowedPrivateHosts: c.privateHosts, maxBytes: 32 * 1024 * 1024,
      }))).catch(() => [])) add(url);
    return [...new Set(keys)];
  }
  const guideKeeps = new Map();
  async function guideKeep(c) {
    const key = cacheKey(c), hit = guideKeeps.get(key);
    if (hit) return hit;
    const channels = c.type === "m3u" ? (await playlist(c)).map((x) => [x.epgId, x.title])
      : array(await xtreamCatalog(c, "live").catch(() => [])).map((x) => [x?.epg_channel_id, x?.name]);
    const keep = { ids: new Set(), names: new Set() };
    for (const [id, name] of channels) {
      if (id) { keep.ids.add(String(id).toLowerCase()); keep.names.add(channelKey(id)); }
      if (name) { keep.names.add(channelKey(name)); keep.names.add(channelKey(cleanName(plainText(name), "live").title)); }
    }
    keep.names.delete("");
    guideKeeps.set(key, keep);
    if (guideKeeps.size > 50) guideKeeps.delete(guideKeeps.keys().next().value);
    return keep;
  }
  const pins = new Map();
  const route = (fn) => (req, res, next) =>
    Promise.resolve(fn(req, res)).catch(next);
  const connection = (req, id, type) => {
    const c = ctx.getConnection(req, String(id || ""));
    if (type && c.type !== type)
      throw providerError("Incorrect connection type.");
    return c;
  };
  const permitted = (req,c,value) => categoryLoaded(c,value) && (ctx.canAccess ? ctx.canAccess(req,c,value) : true);
  const ensure = (req,c,value) => { if (!categoryLoaded(c,value)) throw providerError('This category is not loaded. Enable it in IPTV settings.',403); if(ctx.assertAccess) ctx.assertAccess(req,c,value); };
  const saveConfig = (req, c, config) => {
    const current = ctx.getConnection(req, c.id);
    return ctx.saveConnection(req, {
      id: c.id,
      type: c.type,
      name: current.name,
      config: { ...current.config, ...config },
    }, { allowShared: true });
  };
  const art = (req, c, url, headers = {}) => {
    if (!url) return undefined;
    try {
      const u = validateRemoteUrl(url);
      return media.register(req, c, {
        kind: "artwork",
        url: u.toString(),
        headers:
          c.config.url && new URL(c.config.url).origin === u.origin
            ? headers
            : {},
        allowedPrivateHosts: c.privateHosts,
      });
    } catch {
      return undefined;
    }
  };
  const itemBase = (c, data) => ({
    connectionId: c.id,
    source: c.type === "youtube" ? "YouTube" : c.name,
    providerType: c.type,
    ...data,
  });
  async function xtream(c, action, params = {}) {
    const u = validateRemoteUrl(c.config.url);
    u.pathname = u.pathname.replace(
      /\/?(?:player_api\.php)?$/,
      "/player_api.php",
    );
    u.search = new URLSearchParams({
      username: c.config.username || "",
      password: c.config.password || "",
      ...(action ? { action } : {}),
      ...params,
    }).toString();
    const result = await fetchData(u, {
      allowedPrivateHosts: c.privateHosts,
    });
    if (result?.user_info && String(result.user_info.auth) !== "1")
      throw providerError("The IPTV provider rejected these credentials.");
    return result;
  }
  async function readPlaylist(c) {
    return parseM3U(
      c.config.content || (await fetchData(c.config.url, {
        text: true,
        allowedPrivateHosts: c.privateHosts,
        maxBytes: 32 * 1024 * 1024,
      })),
      c.config.url || 'https://playlist.invalid/',
    );
  }
  async function playlist(c, force = false) {
    return catalogCached(c, 'playlist', () => readPlaylist(c), force);
  }
  const xtreamActions = { movie: 'get_vod_streams', series: 'get_series', live: 'get_live_streams' };
  const catalogEntries = new WeakMap(), catalogViews = new WeakMap(), mergedCatalogs = new Map();
  const xtreamReaders = Object.fromEntries(["movie", "series", "live"].map((k) => [k, {
    time: (x) => mediaTime(x.added || x.last_modified),
    name: (x) => named(x.name, k),
    item: (x, name, category) => ({
      id: String(x.series_id || x.stream_id),
      title: name.title,
      addedAt: mediaDate(x.added || x.last_modified),
      type: k,
      poster: k === "live" ? x.stream_icon || x.cover : sharperTmdb(x.stream_icon || x.cover),
      description: cleanText(x.plot),
      year: String(x.year || scalarText(x.releaseDate).slice(0, 4) || name.year || ""),
      ...(k !== "live" ? { ...xtreamRatings(x), ...tmdbHint(x.tmdb || x.tmdb_id) } : {}),
      ...(k === "live" && x.epg_channel_id ? { guideId: String(x.epg_channel_id) } : {}),
      ...(k === "live" && String(x.tv_archive) === "1" ? { catchupDays: Math.min(30, Number(x.tv_archive_duration) || 1) } : {}),
      category,
    }),
  }]));
  const playlistReader = {
    time: () => 0,
    name: (x) => cleanName(x.title, "live"),
    item: (x, name, category) => ({
      id: x.id,
      title: name.title,
      ...(x.catchup ? { catchupDays: x.catchup.days } : {}),
      ...(x.epgId ? { guideId: x.epgId } : {}),
      category,
      type: "live",
      poster: x.logo,
    }),
  };
  const prepareTitles = (entries, from = 0) => setImmediate(() => {
    const end = Math.min(from + 200, entries.length);
    for (let i = from; i < end; i++) try { entries[i].title; } catch {}
    if (end < entries.length) prepareTitles(entries, end);
  });
  function catalogView(req, c, raw, kind, listed, categoryOf, reader) {
    let views = catalogViews.get(raw);
    if (!views) catalogViews.set(raw, views = new Map());
    const rule = JSON.stringify([c.config.loadedCategories ?? null, c.access ?? null]);
    let view = views.get(rule);
    if (view) return view;
    view = { entries: [], counts: new Map(), recent: undefined };
    const allowed = new Map();
    for (const x of raw) {
      if (!listed(x)) continue;
      const category = categoryOf(x);
      if (!allowed.has(category)) allowed.set(category, permitted(req, c, { type: kind, category }));
      if (!allowed.get(category)) continue;
      let entry = catalogEntries.get(x);
      if (!entry) catalogEntries.set(x, entry = new CatalogEntry(x, category, reader));
      view.entries.push(entry);
      view.counts.set(category, (view.counts.get(category) || 0) + 1);
    }
    if (views.size >= 20) views.delete(views.keys().next().value);
    views.set(rule, view);
    prepareTitles(view.entries);
    return view;
  }
  const newestFirst = (a, b) => b.addedAt - a.addedAt;
  const usableHosts = new Map();
  const usableAddress = (url) => {
    const host = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\//i.exec(url)?.[0];
    if (host && usableHosts.has(host)) return usableHosts.get(host);
    let usable = true;
    try { validateRemoteUrl(host || url); } catch { usable = false; }
    if (usableHosts.size >= 1000) usableHosts.clear();
    if (host) usableHosts.set(host, usable);
    return usable;
  };
  const hasArtwork = (entry) => entry.artwork ??= !!entry.picture && usableAddress(entry.picture);
  function catalogPage(views, query, category = String(query.category || ""), artworkOnly = false) {
    const { page, limit, q } = pageData(query), recent = query.sort === "recent";
    const lists = views.map((view) => recent ? view.recent ??= view.entries.toSorted(newestFirst) : view.entries);
    let entries = lists.length === 1 ? lists[0] : lists.flat();
    if (recent && lists.length > 1) entries.sort(newestFirst);
    if (category) entries = entries.filter((entry) => entry.category === category);
    if (artworkOnly) {
      const withArtwork = entries.filter(hasArtwork);
      if (withArtwork.length) entries = withArtwork;
    }
    if (q) {
      const text = q.toLowerCase();
      entries = entries.filter((entry) => entry.title.includes(text));
    }
    return { items: entries.slice((page - 1) * limit, page * limit).map((entry) => entry.item), hasMore: entries.length > page * limit, total: entries.length };
  }
  const rowFields = ["series_id", "stream_id", "category_id", "added", "last_modified", "name", "cover", "stream_icon", "plot", "year", "releaseDate",
    "rating", "rating_5based", "tmdb", "tmdb_id", "tv_archive", "tv_archive_duration", "epg_channel_id"];
  const isObject = (x) => x !== null && typeof x === "object";
  const usableRows = new WeakMap();
  function catalogRows(raw) {
    if (!isObject(raw)) return [];
    let rows = usableRows.get(raw);
    if (!rows) usableRows.set(raw, rows = array(raw).filter(isObject).map((x) => rowFields.some((field) => isObject(x[field]))
      ? { ...x, ...Object.fromEntries(rowFields.filter((field) => isObject(x[field])).map((field) => [field, undefined])) } : x));
    return rows;
  }
  const categoryRows = (raw) => array(raw).filter((x) => ["string", "number"].includes(typeof x?.category_id));
  async function xtreamCatalog(c, kind, force = false) {
    const action = xtreamActions[kind];
    const selected = c.config.loadedCategories;
    if (!Array.isArray(selected)) return catalogRows(await catalogCached(c, action, () => xtream(c, action), force));
    const ids = selected.filter(id => id.startsWith(`${kind}:`));
    const lists = [];
    for (let i = 0; i < ids.length; i += 4)
      lists.push(...await Promise.all(ids.slice(i, i + 4).map(id =>
        catalogCached(c, `${action}:${id}`, () => xtream(c, action, { category_id: id.split(':')[1] }), force))));
    const key = `${cacheKey(c)}:${kind}`, merged = mergedCatalogs.get(key);
    if (merged?.lists.length === lists.length && merged.lists.every((list, i) => list === lists[i])) return merged.items;
    const items = [...new Map(lists.flatMap(catalogRows).filter(x => selected.includes(`${kind}:${x?.category_id ?? ''}`))
      .map(x => [String(x.series_id ?? x.stream_id), x])).values()];
    mergedCatalogs.delete(key);
    mergedCatalogs.set(key, { lists, items });
    if (mergedCatalogs.size > 50) mergedCatalogs.delete(mergedCatalogs.keys().next().value);
    return items;
  }
  async function iptvCategories(c, kinds, force = false, draft = false) {
    const read = (resource, get) => draft ? get() : catalogCached(c, resource, get, force);
    if (c.type === 'm3u') return [...new Set((await (draft ? readPlaylist(c) : playlist(c, force))).map(x => x.category || '__ungrouped__'))]
      .map(id => ({ id, name: id === '__ungrouped__' ? 'Uncategorized' : id, kind: 'live' }));
    return (await Promise.all(kinds.map(async kind => {
      const raw = await read(`categories:${kind}`, () => xtream(c,
        { movie: 'get_vod_categories', series: 'get_series_categories', live: 'get_live_categories' }[kind]));
      return categoryRows(raw).map(x => ({
        id: `${kind}:${x.category_id}`, name: cleanText(x.category_name), kind,
      }));
    }))).flat();
  }
  const plexHeaders = (c, token) => ({
    Accept: "application/json",
    "X-Plex-Product": "TesPlay",
    "X-Plex-Version": "0.1.0",
    "X-Plex-Client-Identifier":
      c?.config?.clientIdentifier || `aperture-${c?.id || "pairing"}`,
    ...(token ? { "X-Plex-Token": token } : {}),
  });
  function plexToken(req, c) {
    const profile = c.config.profileTokens?.[ctx.getProfileId(req)];
    if (profile?.token) return profile.token;
    if (
      c.config.ownerProfileId &&
      c.config.ownerProfileId !== ctx.getProfileId(req) && !c.shared
    )
      throw providerError(
        "Choose a Plex Home profile for this TesPlay profile first.",
      );
    if (!c.config.token) throw providerError("Sign in to Plex first.");
    return c.config.token;
  }
  // A member without their own Plex profile uses the owner's token, so the owner's viewing state must stay out of it.
  const plexBorrowed = (req, c) => !!c.shared && !c.config.profileTokens?.[ctx.getProfileId(req)]?.token;
  ctx.plexArtworkHeaders = (req, c) => plexHeaders(c, plexToken(req, c));
  function plexUrl(c, pathname) {
    if (/^https?:\/\//i.test(pathname)) return new URL(pathname);
    if (!c.config?.url)
      throw providerError("This Plex connection has no server address saved. Reconnect it from Connections.", 400);
    return new URL(pathname, c.config.url);
  }
  async function plexRequest(c, pathname, token, options = {}) {
    const url = new URL(plexUrl(c, pathname));
    if (tmdb.configured() && /^\/(?:library\/(?:all$|sections\/|collections\/)|hubs\/)/.test(url.pathname) && !["4", "10"].includes(url.searchParams.get("type"))) url.searchParams.set("includeGuids", "1");
    const body = await fetchData(url, {
      text: true,
      headers: plexHeaders(c, token),
      allowedPrivateHosts: c.privateHosts,
      ...options,
    });
    if (!body) return {};
    try {
      return JSON.parse(body);
    } catch {
      try {
        return xml.parse(body);
      } catch {
        throw providerError("Plex returned an invalid response.", 502);
      }
    }
  }
  const homeNetwork = (req) => ctx.homeNetwork?.(req.user.id) !== false;
  async function plexResources(c, token, homeNetwork = true) {
    const data = await plexRequest(
      c,
      "https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1",
      token,
    );
    return array(data)
      .filter((s) => String(s.provides).split(",").includes("server"))
      .map((s) => ({
        ...s,
        connections: array(s.connections)
          .filter((x) => {
            try {
              validateRemoteUrl(x.uri);
              return true;
            } catch {
              return false;
            }
          })
          .sort(
            (a, b) =>
              (homeNetwork ? Number(b.local) - Number(a.local) : Number(plexPrivate(a)) - Number(plexPrivate(b))) ||
              Number(a.relay) - Number(b.relay) ||
              Number(b.protocol === "https") - Number(a.protocol === "https"),
          ),
      }));
  }
  const plexPrivate = (x) => !!x.local || isIP(x.address) > 0 && addressClass(x.address) !== "public" || networkAddress(x.uri).private;
  const publicServers = (servers) =>
    servers.flatMap((s) =>
      s.connections.map((x) => ({
        id: s.clientIdentifier,
        name: s.name,
        url: x.uri,
        local: !!x.local,
      })),
    );
  const googleAuth = createGoogleAuth({ fetchData, saveConfig, getConnection: (req, id) => ctx.getConnection(req, id) });
  const googleToken = googleAuth.token;
  const driveToken = googleToken;
  ctx.youtubeAccountToken ??= deviceYouTubeAccount(googleToken);
  const youtubeAccount = async (req, c) => { const account = await ctx.youtubeAccountToken?.(req, c); return typeof account?.accessToken === "string" && account.accessToken ? account : null; };
  async function youtubeRequest(req, c, pathname, params) {
    const u = new URL(`https://www.googleapis.com/youtube/v3/${pathname}`);
    const account = await youtubeAccount(req, c);
    const oauth =
      !!account ||
      c.config.authMode === "oauth" ||
      (c.config.authMode !== "apiKey" &&
        !!(c.config.refreshToken || c.config.accessToken));
    if (!oauth && !c.config.apiKey)
      throw providerError(
        "Connect YouTube with Google or save an API key in settings.",
      );
    u.search = new URLSearchParams({
      ...params,
      ...(!oauth ? { key: c.config.apiKey } : {}),
    });
    return fetchData(
      u,
      oauth
        ? {
            headers: { Authorization: `Bearer ${account?.accessToken || await googleToken(req, c)}` },
          }
        : {},
    );
  }
  async function ensureXtream(req,c,kind,id) {
    if(!c.access && !Array.isArray(c.config.loadedCategories)) { const value={type:kind};ensure(req,c,value);return value; }
    const items=await xtreamCatalog(c,kind);
    const x=array(items).find(x=>String(x.series_id??x.stream_id)===String(id));
    if(!x) throw providerError('This title is not available.',404);
    const value={type:kind,category:`${kind}:${x.category_id??''}`};ensure(req,c,value);return value;
  }
  const plexAccess = x => ({type:['show','season','episode'].includes(x.type)?'series':['track','album','artist'].includes(x.type)?'audio':'movie',sectionId:String(x.librarySectionID||'')});
  async function xtreamEpisodes(req, c, seriesId, force = false) {
    const access=await ensureXtream(req,c,"series",seriesId);
    const data = await catalogCached(
      c, `series:${numeric(seriesId)}`,
      () => xtream(c, "get_series_info", { series_id: numeric(seriesId) }), force,
    );
    const parsed = parseXtreamEpisodes({ ...data, series_id: seriesId }, c.id);
    const name = named(data?.info?.name, "series"), id = scalarText(data?.info?.tmdb) || scalarText(data?.info?.tmdb_id);
    const tmdb = { id: /^\d{1,10}$/.test(id) ? id : undefined, year: (scalarText(data?.info?.releaseDate) || scalarText(data?.info?.release_date)).slice(0, 4) || name.year };
    return parsed.map(
      (item) => ({
        ...item,
        tmdb,
        source: c.name,
        providerType: c.type, contentKind:"series", accessCategory:access?.category,
        poster: art(req, c, item.poster),
      }),
    );
  }
  // Plex keeps original artwork, often far larger than a card. Its own resizer sends what the screen needs.
  function plexPicture(c, value, width, height) {
    const url = webUrl(value, c.config.url);
    if (url.origin !== new URL(c.config.url).origin || !/^\/library\/(?:metadata|sections|collections)\/\d+\/(?:thumb|art|composite)(?:\/|$)/.test(url.pathname)) return url.toString();
    const sized = new URL("/photo/:/transcode", c.config.url);
    sized.search = new URLSearchParams({ url: url.pathname + url.search, width: String(width), height: String(height), minSize: "1", upscale: "0" });
    return sized.toString();
  }
  function plexItem(req, c, x, token, root = false) {
    const poster = x.type === "episode" ? x.grandparentThumb || x.parentThumb || x.thumb : root ? x.composite || x.thumb : x.thumb;
    const folder =
      root ||
      ["show", "season", "artist", "album"].includes(x.type) ||
      (x.childCount != null && !x.Media);
    const key = root
      ? `/library/sections/${numeric(x.key)}/all`
      : folder
        ? `/library/metadata/${numeric(x.ratingKey)}/children`
        : numeric(x.ratingKey);
    return itemBase(c, {
      id: folder ? opaque(key) : key,
      title: cleanText(x.title),
      contentKind: root ? ({show:"series",movie:"movie",artist:"audio"}[x.type]||"movie") : plexAccess(x).type,
      sectionId: String(root ? x.key : x.librarySectionID || ""),
      artwork: root ? "thumbnail" : ["artist","album","track"].includes(x.type) ? "logo" : "poster",
      ...(plexBorrowed(req, c) ? {} : {
        resumeSeconds: Math.max(0, Number(x.viewOffset || 0) / 1000),
        watched: ["show","season"].includes(x.type) ? Number(x.leafCount)>0 && Number(x.viewedLeafCount)>=Number(x.leafCount) : Number(x.viewCount||0)>0,
      }),
      type: root ? "folder" : x.type === "show" ? "series" : folder
        ? "folder"
        : x.type === "track"
          ? "audio"
          : x.type === "episode"
            ? "episode"
            : "movie",
      poster: art(
        req,
        c,
        poster ? plexPicture(c, poster, 400, 600) : null,
        plexHeaders(c, token),
      ),
      backdrop: art(
        req,
        c,
        x.art ? plexPicture(c, x.art, 1280, 720) : null,
        plexHeaders(c, token),
      ),
      description: cleanText(x.summary),
      year: String(x.year || ""),
      duration: Number(x.duration) / 1000 || undefined,
      addedAt: mediaDate(x.addedAt),
      subtitle: cleanText(x.grandparentTitle),
      ...(root ? {} : plexFacts(x)),
      ...(["movie", "show"].includes(x.type) ? tmdbHint(plexTmdbId(x)) : {}),
      ...(x.type === "season" ? {seriesId:String(x.parentRatingKey || '')} : {}),
      ...(x.type === "episode"
        ? {
            seriesId: x.grandparentRatingKey
              ? String(x.grandparentRatingKey)
              : undefined,
            seasonNumber: episodeNumber(x.parentIndex, 0),
            episodeNumber: episodeNumber(x.index, 0),
          }
        : {}),
    });
  }
  async function plexSeriesEpisodes(req, c, seriesId, token, sectionId = '') {
    const items = new Map();
    const size = 200;
    for (let page = 0; page < 100; page++) {
      const container =
        (
          await plexRequest(
            c,
            `/library/metadata/${numeric(seriesId)}/allLeaves?X-Plex-Container-Start=${page * size}&X-Plex-Container-Size=${size}`,
            token,
          )
        ).MediaContainer || {};
      const entries = array(container.Metadata || container.Video);
      const before = items.size;
      for (const entry of entries) {
        if (entry.type !== "episode") continue;
        const item = plexItem(
          req,
          c,
          { ...entry, grandparentRatingKey: seriesId, librarySectionID:entry.librarySectionID || container.librarySectionID || sectionId },
          token,
        );
        items.set(item.id, item);
      }
      const total = Number(container.totalSize);
      if (
        Number.isFinite(total)
          ? page * size + entries.length >= total
          : entries.length < size
      )
        return [...items.values()].sort(episodeOrder);
      if (!entries.length || items.size === before)
        throw providerError(
          "Plex did not return the remaining episodes. Try again later.",
          502,
        );
    }
    throw providerError(
      "This Plex series is too large to determine the next episode safely.",
      502,
    );
  }
  async function driveFile(c, id, token) {
    if (!idPattern.test(id)) throw providerError("Invalid Drive identifier.");
    const u = new URL(`https://www.googleapis.com/drive/v3/files/${id}`);
    u.search = new URLSearchParams({
      fields:
        "id,name,mimeType,parents,thumbnailLink,capabilities(canDownload)",
      supportsAllDrives: "true",
    });
    return fetchData(u, { headers: { Authorization: `Bearer ${token}` } });
  }
  async function checkDriveRoot(c, id, token) {
    if (!c.config.folderId || id === c.config.folderId) return;
    let ancestors = [id];
    const seen = new Set();
    for (let depth = 0; ancestors.length && depth < 40; depth++) {
      const next = [];
      for (const candidate of ancestors.slice(0, 10)) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        const f = await driveFile(c, candidate, token);
        if (array(f.parents).includes(c.config.folderId)) return;
        next.push(...array(f.parents));
      }
      ancestors = next;
    }
    throw providerError(
      "This Drive item is outside the configured folder.",
      403,
    );
  }

  registerPlexLibrary(app,{ctx,connection,request:plexRequest,token:plexToken,borrowed:plexBorrowed,item:plexItem,route,art});
  const directPlayOnly = req => ctx.accountPreferences?.(req)?.plexDirectPlay !== false;
  const shared = { directPlayOnly, fetchData, cached, cacheKey, art, itemBase, permitted, ensure, media, connection, route, saveConfig,
    pageData, paginate, episodeNumber, ctx, now: dependencies.now || Date.now };
  const typed = {
    channels: createChannelsDvr(app, shared),
    jellyfin: createJellyfin(app, shared),
    emby: createJellyfin(app, shared, 'emby'),
    silo: createJellyfin(app, shared, 'silo'),
    freetv: createFreeTv(app, shared),
  };
  const tmdb = dependencies.tmdb || createTmdb({ fetchData, key: () => process.env.TMDB_API_KEY?.trim() || ctx.tmdbKey?.() || "" });
  ctx.itemLabel = createItemLabel({ stremioLabel, typed, xtreamCatalog, iptvCategories, playlist, named, plexRequest, plexToken, plexItem, decode, driveFile, driveToken, youtubeRequest });
  const indexes = new Map();
  async function libraryIndex(req, c) {
    const key = `${req.user.id}:${cacheKey(c)}`, hit = indexes.get(key);
    if (hit && Date.now() - hit.at < 30 * 60_000) return hit.value;
    const value = readLibraryIndex(req, c);
    indexes.set(key, { at: Date.now(), value });
    if (indexes.size > 200) indexes.delete(indexes.keys().next().value);
    value.catch(() => { if (indexes.get(key)?.value === value) indexes.delete(key); });
    return value;
  }
  async function readLibraryIndex(req, c) {
    let value = [];
    if (typed[c.type]?.index) value = await typed[c.type].index(req, c);
    else if (c.type === "xtream") {
      for (const k of ["movie", "series"]) {
        if (c.access && !c.access.kinds.includes(k)) continue;
        for (const x of array(await xtreamCatalog(c, k).catch(() => []))) {
          if (!x || (x.stream_id == null && x.series_id == null) || !permitted(req, c, { type: k, category: `${k}:${x.category_id ?? ""}` })) continue;
          const name = named(x.name, k), year = String(x.year || scalarText(x.releaseDate).slice(0, 4) || name.year || "");
          const tmdbId = String(x.tmdb || x.tmdb_id || "").trim();
          value.push({ kind: k, title: name.title, year, tmdbId: /^\d{1,10}$/.test(tmdbId) ? tmdbId : undefined,
            make: () => itemBase(c, { id: String(x.series_id || x.stream_id), title: name.title, type: k, poster: art(req, c, sharperTmdb(x.stream_icon || x.cover)),
              year, ...tmdbHint(tmdbId), category: `${k}:${String(x.category_id ?? "")}`, description: cleanText(x.plot) }) });
        }
      }
    } else if (c.type === "plex") {
      const token = plexToken(req, c);
      const sections = array(((await plexRequest(c, "/library/sections", token)).MediaContainer || {}).Directory).filter((s) => ["movie", "show"].includes(s.type));
      for (const s of sections) {
        if (!permitted(req, c, { ...plexAccess(s), sectionId: String(s.key) })) continue;
        const data = (await plexRequest(c, `/library/sections/${numeric(s.key)}/all?includeGuids=1`, token).catch(() => ({}))).MediaContainer || {};
        for (const x of [...array(data.Metadata), ...array(data.Directory), ...array(data.Video)]) {
          const item = plexItem(req, c, { ...x, librarySectionID: x.librarySectionID || s.key }, token);
          const tmdbId = plexTmdbId(x);
          value.push({ item, kind: x.type === "show" ? "series" : "movie", title: item.title, year: String(x.year || ""), tmdbId });
        }
      }
    }
    return value;
  }
  const isOwner = (req) => req.user?.role === "owner" && req.session?.scope !== "remote";
  ctx.titleArtwork = tmdb;
  const tmdbState = (req) => {
    const fromEnvironment = !!process.env.TMDB_API_KEY?.trim();
    return { configured: tmdb.configured(), fromEnvironment, keyEnd: isOwner(req) && !fromEnvironment && ctx.tmdbKey?.().slice(-4) || undefined };
  };
  const tmdbKey = (req) => {
    if (!isOwner(req)) throw providerError("Only the server owner can set the TMDB key.", 403);
    const value = String(req.body?.key ?? "").trim();
    if (value && !/^[A-Za-z0-9._-]{20,400}$/.test(value)) throw providerError("That doesn't look like a TMDB API key or read access token.");
    return value;
  };
  app.get("/api/settings/tmdb", route(async (req, res) => res.json(tmdbState(req))));
  app.post("/api/settings/tmdb/test", route(async (req, res) => { await tmdb.check(tmdbKey(req)); res.json({ ok: true }); }));
  app.put("/api/settings/tmdb", route(async (req, res) => {
    const value = tmdbKey(req);
    if (value) await tmdb.check(value);
    ctx.setTmdbKey?.(value);
    res.json(tmdbState(req));
  }));
  registerOpenSubtitlesRoutes(app, { ctx, route, tmdb, fetchData, dataDir: ctx.dataDir, fetch: dependencies.opensubtitlesFetch, now: dependencies.now });
  app.get("/api/tmdb/logo", route(async (req, res) => {
    const kind = req.query.kind === "series" ? "series" : "movie";
    const title = cleanText(String(req.query.title || "")).slice(0, 200), year = /^\d{4}$/.test(String(req.query.year || "")) ? String(req.query.year) : "";
    if (!tmdb.configured() || !title) return res.json({ logo: null });
    const id = (await tmdb.match(kind, { title, year }).catch(() => null))?.id;
    res.json({ logo: id ? await tmdb.logo(kind, id).catch(() => null) : null });
  }));
  app.get("/api/tmdb/info", route(async (req, res) => {
    const kind = req.query.kind === "series" ? "series" : "movie";
    const title = cleanText(String(req.query.title || "")).slice(0, 200), year = /^\d{4}$/.test(String(req.query.year || "")) ? String(req.query.year) : "";
    if (!tmdb.configured() || !title) return res.json({});
    const id = await tmdb.findId(kind, { tmdbId: req.query.tmdbId, title, year }).catch(() => null);
    res.json(id ? await tmdb.info(kind, id).catch(() => ({})) : {});
  }));
  app.get("/api/discover", route(async (req, res) => {
    res.json({ configured: tmdb.configured(), lists: DISCOVER.map(({ id, title, group }) => ({ id, title, group })) });
  }));
  app.get("/api/discover/:id", route(async (req, res) => {
    const list = DISCOVER.find((x) => x.id === req.params.id);
    if (!list) throw providerError("That Discover list does not exist.", 404);
    const wanted = await tmdb.titles(list);
    const sources = ctx.listConnections(req).filter((c) => ["xtream", "plex", "jellyfin", "emby", "silo"].includes(c.type));
    const indexed = await Promise.allSettled(sources.map((c) => libraryIndex(req, c)));
    const items = matchLibrary(wanted, indexed.flatMap((r) => r.status === "fulfilled" ? r.value : []));
    res.json({ id: list.id, title: list.title, items, checked: wanted.length, failed: indexed.filter((r) => r.status === "rejected").length });
  }));
  // Members sign in to a shared source as its owner, so what they watch and save stays in TesPlay.
  ctx.syncProviderProgress = async (req, c, item, seconds, duration, state) =>
    c.shared ? undefined : typed[c.type]?.syncProgress?.(req, c, item, seconds, duration, state);
  ctx.syncProviderFavorite = async (req, c, item, on) => c.shared ? undefined : typed[c.type]?.favorite?.(req, c, item, on);
  registerYouTubeHome(app, { connection, route, art, preferences: (req) => ctx.accountPreferences ? ctx.accountPreferences(req) : {},
    service: createYouTubeHome({ saveConfig, getConnection: (req, id) => ctx.getConnection(req, id), request: dependencies.youtubeRequest, now: dependencies.now }) });
  const youtubeBrowser = registerYouTubeBrowser(app, { connection, request: youtubeRequest, route, art, cached, cacheKey, account: youtubeAccount,
    preferences: (req) => ctx.accountPreferences ? ctx.accountPreferences(req) : {},
    library: (req) => ctx.libraryState ? ctx.libraryState(req) : { progress: [] },
    stars: (req) => ctx.stars ? ctx.stars(req) : [],
  });
  if (!ctx.media) {
    app.get(["/api/media/:token", "/api/v1/media/:token"], media.handler);
    app.post('/api/media/:token/heartbeat', media.heartbeatHandler);
    app.delete(["/api/media/:token", "/api/v1/media/:token"], media.releaseHandler);
  }
  async function youtubePlayback(req, videoId, c = null) {
    const controller = new AbortController();
    req.res.once("close", () => { if (!req.res.writableEnded) controller.abort(); });
    const options = youtubeOptions(req.query);
    const preferences = ctx.playerPreferences?.(req);
    options.audioLanguage ??= preferences?.audioLanguage || undefined;
    options.subtitleLanguage ??= preferences?.subtitleLanguage || undefined;
    const resolved = await resolveYouTube(videoId, controller.signal, options);
    const register = (resource) => media.register(req, c, {
      url: resource.url, headers: resource.headers, kind: resource.hls ? "hls" : "video",
    });
    const url = register(resolved.video), audioUrl = resolved.audio ? register(resolved.audio) : null;
    const fallbackUrl = audioUrl && resolved.video.hls && resolved.audio.hls ? media.register(req, c, {
      kind: "hls",
      manifest: { text: `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Sound",DEFAULT=YES,AUTOSELECT=YES,URI="${audioUrl}"\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,AUDIO="sound"\n${url}\n`, expires: Infinity },
    }) : null;
    return {
      url,
      ...(audioUrl ? { audioUrl } : {}),
      ...(fallbackUrl ? { fallbackUrl } : {}),
      type: resolved.video.hls ? "hls" : "video",
      isLive: resolved.isLive,
      streamKind: resolved.audio ? "dual-input" : "direct-file",
      provider: "youtube",
      youtubeId: videoId,
      youtubeSizes: resolved.sizes || [],
      ...(resolved.picture ? { youtubePicture: resolved.picture } : {}),
      ...(options.height ? { youtubeHeight: options.height } : {}),
      subtitles: (resolved.subtitles || []).map(({ id, url, headers, label, language, automatic }) => ({ id, label, language,
        url: media.register(req, c, { url, headers, kind: "subtitle", captions: automatic ? "automatic" : "human" }) })),
    };
  }
  const youtubeLimit = rateLimit({ windowMs: 60000, limit: 10, keyGenerator: (req) => req.user.id, standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Too many YouTube requests. Try again in a minute." } });
  app.get("/api/youtube/resolve/:videoId", youtubeLimit, route(async (req, res) => {
    ctx.assertViewable?.(req, null);
    res.json(await youtubePlayback(req, req.params.videoId));
  }));
  registerSponsorBlock(app, { route, request: dependencies.sponsorRequest, now: dependencies.now });

  app.post(
    "/api/connections/:id/test",
    route(async (req, res) => {
      const c = connection(req, req.params.id);
      if (typed[c.type]) await typed[c.type].test(req, c);
      else if (c.type === "xtream") {
        const data = await xtream(c);
        if (!data.user_info)
          throw providerError(
            "This does not appear to be an Xtream Codes endpoint.",
          );
      } else if (c.type === "m3u") {
        if (!(await playlist(c)).length)
          throw providerError(
            "The playlist contains no supported HTTP streams.",
          );
      } else if (c.type === "plex")
        await plexRequest(c, "/library/sections", plexToken(req, c));
      else if (c.type === "drive")
        await driveFile(
          c,
          c.config.folderId || "root",
          await driveToken(req, c),
        );
      else if (c.type === "local") {
        const dir = await containedPath(c.config.rootPath);
        if (!(await stat(dir)).isDirectory())
          throw providerError("Choose a folder, not a file.");
      } else if (c.type === "youtube") {
        await youtubeRequest(req, c, "videos", {
          part: "id",
          chart: "mostPopular",
          maxResults: "1",
        });
      } else throw providerError("Unsupported connection type.");
      res.json({ ok: true, message: `${c.name} is connected.` });
    }),
  );

  app.post('/api/connections/categories/preview', route(async (req, res) => {
    const c = validateConnection(req.body);
    c.privateHosts = ctx.privateHosts?.(req.user.id, c.config);
    if (!['xtream', 'm3u'].includes(c.type)) throw providerError('Choose an IPTV connection.', 400);
    const config = c.config;
    if (c.type === 'xtream' && ['url', 'username', 'password'].some(key => typeof config[key] !== 'string' || !config[key].trim()))
      throw providerError('Enter the provider URL, username and password first.', 400);
    if (c.type === 'm3u' && ![config.url, config.content].some(value => typeof value === 'string' && value.trim()))
      throw providerError('Enter a playlist URL or paste a playlist first.', 400);
    try {
      res.json({ categories: await iptvCategories(c, ['live', 'movie', 'series'], false, true) });
    } catch (error) {
      if ([502, 503, 504].includes(error.status))
        throw Object.assign(providerError(`Could not load IPTV categories. ${error.message}`, 422), { code: 'IPTV_PROVIDER_UNAVAILABLE' });
      throw error;
    }
  }));

  app.get(
    '/api/connections/:id/categories',
    route(async (req, res) => {
      const c = connection(req, req.params.id);
      if (!['xtream', 'm3u'].includes(c.type)) throw providerError('Choose an IPTV connection.', 400);
      res.json({ categories: await iptvCategories(c, ['live', 'movie', 'series'], req.query.refresh === '1'),
        loadedCategories: c.config.loadedCategories ?? null });
    }),
  );

  app.get(
    "/api/catalog",
    route(async (req, res) => {
      const c = connection(req, req.query.connectionId);
      const p = pageData(req.query);
      const kind = String(req.query.kind || "all");
      const parent = String(req.query.parentId || "");
      const force = req.query.refresh === "1";
      if (typed[c.type]) return res.json(await typed[c.type].catalog(req, c, req.query));
      if (c.type === "xtream") {
        if (parent) {
          const items = await xtreamEpisodes(req, c, parent, force);
          return res.json({
            ...paginate(items, req.query),
            categories: [...new Set(items.map((item) => item.category))].map(
              (name) => ({ id: name, name }),
            ),
          });
        }
        const kinds = kind === "all" ? ["movie", "series", "live"].filter(k=>!c.access || c.access.kinds.includes(k)) : [kind];
        if(kind!=="all" && c.access && !c.access.kinds.includes(kind)) throw providerError("This content type is not shared with your account.",403);
        if (kinds.some((k) => !["movie", "series", "live"].includes(k)))
          throw providerError("Unsupported IPTV catalog.");
        const categoriesReady = Promise.all(
          kinds.map(async (k) => {
            const raw = await catalogCached(c, `categories:${k}`, () =>
              xtream(
                c,
                {
                  movie: "get_vod_categories",
                  series: "get_series_categories",
                  live: "get_live_categories",
                }[k],
              ), force,
            ).catch(() => []);
            return categoryRows(raw)
              .map((x) => ({
                id: `${k}:${String(x.category_id)}`,
                label: cleanText(x.category_name),
                name: `${kinds.length > 1 ? { movie: "Movies · ", series: "Series · ", live: "Live TV · " }[k] : ""}${cleanText(x.category_name)}`,
              }));
          }),
        );
        const views = await Promise.all(kinds.map(async (k) => catalogView(req, c, array(await xtreamCatalog(c, k, force)), k,
          (x) => x && (x.stream_id != null || x.series_id != null) && !(k === "live" && isSeparatorName(x.name)),
          (x) => `${k}:${x.category_id ?? ""}`, xtreamReaders[k])));
        const category =
          p.category && !p.category.includes(":") && kinds.length === 1
            ? `${kinds[0]}:${p.category}`
            : p.category;
        const paged = catalogPage(views, req.query, category, req.query.artwork === 'prefer' && kinds.every(k => k !== 'live'));
        paged.items = paged.items.map((item) => ({
          ...itemBase(c, item),
          poster: art(req, c, item.poster),
        }));
        const categories = (await categoriesReady).flat();
        const categoryLabels = new Map(
          categories.map((entry) => [entry.id, entry.label]),
        );
        const live = kinds.indexOf("live");
        if (live >= 0) ctx.channelLogos?.scan(views[live].entries, (entry) => ({ title: entry.item.title, country: channelCountry(categoryLabels.get(entry.category) || "Live TV"), id: entry.item.guideId }));
        const categoryCounts = new Map(views.flatMap((view) => [...view.counts]));
        paged.items = paged.items.map((item) => ({
          ...item,
          categoryLabel:
            categoryLabels.get(item.category) ||
            { movie: "Movies", series: "Series", live: "Live TV" }[item.type],
        }));
        return res.json({
          ...paged,
          categories: [
            ...new Map(
              categories.filter(x=>(!Array.isArray(c.config.loadedCategories) || c.config.loadedCategories.includes(x.id)) && (!c.access?.categories || c.access.categories.includes(x.id))).map(({ id, name }) => [id, { id, name, count: categoryCounts.get(id) || 0 }]),
            ).values(),
          ],
        });
      }
      if (c.type === "m3u") {
        const view = catalogView(req, c, await playlist(c, force), "live", (x) => !isSeparatorName(x.title),
          (x) => x.category || '__ungrouped__', playlistReader);
        const paged = catalogPage([view], req.query);
        ctx.channelLogos?.scan(view.entries, (entry) => ({ title: entry.item.title, country: channelCountry(entry.category), id: entry.item.guideId }));
        paged.items = paged.items.map((item) => ({
          ...itemBase(c, item),
          poster: art(req, c, item.poster),
        }));
        return res.json({
          ...paged,
          categories: [
            ...view.counts,
          ].map(([x, count]) => ({ id: x, name: x === '__ungrouped__' ? 'Uncategorized' : x, count })),
        });
      }
      if (c.type === "plex") {
        const token = plexToken(req, c);
        let pathname;
        if (!parent) pathname = "/library/sections";
        else {
          const decoded = decode(parent);
          if (
            !/^\/library\/(?:sections\/\d+\/all|metadata\/\d+\/children)$/.test(
              decoded,
            )
          )
            throw providerError("Invalid Plex folder.");
          pathname = decoded;
        }
        let sectionId='', contentKind='movie';
        sectionId=/^\/library\/sections\/(\d+)/.exec(pathname)?.[1] || '';
        if(parent && c.access) {
          const section=/^\/library\/sections\/(\d+)/.exec(pathname);
          if(section) {
            sectionId=section[1];
            const roots=(await plexRequest(c,'/library/sections',token)).MediaContainer||{};
            const root=array(roots.Directory).find(x=>String(x.key)===sectionId);
            if(!root) throw providerError('Plex library not found.',404);
            contentKind=plexAccess(root).type;
          } else {
            const id=/^\/library\/metadata\/(\d+)/.exec(pathname)?.[1];
            const metadata=(await plexRequest(c,`/library/metadata/${id}`,token)).MediaContainer||{};
            const current=array(metadata.Metadata||metadata.Directory)[0];
            if(!current) throw providerError('Plex folder not found.',404);
            ({sectionId,type:contentKind}=plexAccess(current));
          }
          ensure(req,c,{type:contentKind,sectionId});
        }
        const u = plexUrl(c, pathname);
        u.searchParams.set(
          "X-Plex-Container-Start",
          String((p.page - 1) * p.limit),
        );
        u.searchParams.set("X-Plex-Container-Size", String(p.limit));
        if (p.q && parent) u.searchParams.set("title", p.q);
        if(kind==="episode" && parent && /^\/library\/sections\//.test(pathname)) u.searchParams.set("type","4");
        if(req.query.sort === "recent" && parent && /^\/library\/sections\//.test(pathname)) {
          u.searchParams.set("sort","addedAt:desc");
          if(kind === "episode")u.searchParams.set("type","4");
        }
        const container =
          (await plexRequest(c, u.pathname + u.search, token)).MediaContainer ||
          {};
        const entries = [
          ...array(container.Directory),
          ...array(container.Metadata),
          ...array(container.Video),
          ...array(container.Track),
        ];
        const items = entries
          .filter(x=>parent || permitted(req,c,{...plexAccess(x),sectionId:String(x.key)}))
          .map((x) => plexItem(req, c, {...x,librarySectionID:x.librarySectionID||sectionId}, token, !parent))
          .filter(
            (x) =>
              !p.q ||
              parent ||
              x.title.toLowerCase().includes(p.q.toLowerCase()),
          );
        return res.json({
          items: items.slice(0, p.limit),
          hasMore: Number(container.totalSize || 0) > p.page * p.limit,
        });
      }
      if (c.type === "local") {
        if(req.query.recursive==='1' && p.q) {
          const matches=[];const pending=[''];let scanned=0;
          while(pending.length) {
            if(req.res.destroyed)return;
            const relative=pending.shift();const dir=await containedPath(c.config.rootPath,relative);
            for(const entry of await readdir(dir,{withFileTypes:true})) {
              if(entry.name.startsWith('.') || entry.isSymbolicLink())continue;
              if(++scanned>100000)throw providerError('This library is too large to search at once. Search within a folder.',422);
              const name=path.join(relative,entry.name);
              if(entry.isDirectory()){if(ctx.canView?.(req,{type:'folder',title:entry.name})!==false)pending.push(name);continue;}
              const mime=mediaTypes[path.extname(entry.name).toLowerCase()];
              if(!entry.isFile() || !mime || /\.(srt|vtt)$/i.test(entry.name) || !entry.name.toLowerCase().includes(p.q.toLowerCase()))continue;
              const item=itemBase(c,{id:opaque(name),title:entry.name,type:mime.startsWith('audio')?'audio':'video'});
              if(permitted(req,c,item))matches.push(item);
            }
          }
          return res.json(paginate(matches,req.query));
        }
        const relative = parent ? decode(parent) : "";
        const dir = await containedPath(c.config.rootPath, relative);
        const entries = await readdir(dir, { withFileTypes: true });
        const items = entries
          .filter(
            (x) =>
              !x.name.startsWith(".") &&
              (x.isDirectory() ||
                (x.isFile() &&
                  mediaTypes[path.extname(x.name).toLowerCase()] &&
                  !/\.(srt|vtt)$/i.test(x.name))),
          )
          .map((x) =>
            itemBase(c, {
              id: opaque(path.join(relative, x.name)),
              title: x.name,
              addedAt: x.createdTime,
              type: x.isDirectory()
                ? "folder"
                : mediaTypes[path.extname(x.name).toLowerCase()].startsWith(
                      "audio",
                    )
                  ? "audio"
                  : "video",
            }),
          )
          .sort(
            (a, b) =>
              Number(b.type === "folder") - Number(a.type === "folder") ||
              a.title.localeCompare(b.title),
          );
        if(req.query.sort === "recent") await Promise.all(items.filter(i=>i.type!=="folder").map(async item=>{item.addedAt=(await stat(await containedPath(c.config.rootPath,decode(item.id)))).mtime.toISOString();}));
        return res.json(paginate(items.filter(i=>permitted(req,c,i)), req.query));
      }
      if (c.type === "drive") {
        const token = await driveToken(req, c);
        const folder = parent || c.config.folderId || "root";
        if (!idPattern.test(folder))
          throw providerError("Invalid Drive folder.");
        await checkDriveRoot(c, folder, token);
        const query = [
          ...(req.query.recursive==='1'&&p.q?[]:[`'${folder}' in parents`]),
          "trashed = false",
          "(mimeType contains 'video/' or mimeType contains 'audio/' or mimeType = 'application/vnd.google-apps.folder')",
        ];
        if (p.q)
          query.push(
            `name contains '${p.q.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`,
          );
        const u = new URL("https://www.googleapis.com/drive/v3/files");
        u.search = new URLSearchParams({
          q: query.join(" and "),
          pageSize: String(p.limit),
          fields:
            "nextPageToken,files(id,name,mimeType,thumbnailLink,videoMediaMetadata,createdTime)",
          orderBy: req.query.sort === "recent" ? "createdTime desc" : "folder,name",
          supportsAllDrives: "true",
          includeItemsFromAllDrives: "true",
          ...(req.query.pageToken
            ? { pageToken: String(req.query.pageToken) }
            : {}),
        });
        const data = await fetchData(u, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if(req.query.recursive==='1'&&p.q&&c.config.folderId) {
          const permittedFiles=await Promise.all(array(data.files).map(async file=>{try{await checkDriveRoot(c,file.id,token);return file;}catch(error){if(error.status===403)return null;throw error;}}));
          data.files=permittedFiles.filter(Boolean);
        }
        return res.json({
          items: array(data.files).filter(x=>permitted(req,c,{type:x.mimeType==="application/vnd.google-apps.folder"?"folder":x.mimeType.startsWith("audio/")?"audio":"video"})).map((x) =>
            itemBase(c, {
              id: x.id,
              title: x.name,
              addedAt: x.createdTime,
              type:
                x.mimeType === "application/vnd.google-apps.folder"
                  ? "folder"
                  : x.mimeType.startsWith("audio/")
                    ? "audio"
                    : "video",
              poster: x.thumbnailLink
                ? `/api/drive/artwork/${c.id}/${x.id}`
                : undefined,
              duration:
                Number(x.videoMediaMetadata?.durationMillis) / 1000 ||
                undefined,
            }),
          ),
          hasMore: !!data.nextPageToken,
          nextPageToken: data.nextPageToken,
        });
      }
      if (c.type === "youtube") {
        const data = await youtubeRequest(req, c, "search", {
          part: "snippet",
          type: "video",
          videoEmbeddable: "true",
          maxResults: String(Math.min(p.limit, 50)),
          q: p.q || "travel film 4k",
          ...(req.query.pageToken
            ? { pageToken: String(req.query.pageToken) }
            : {}),
        });
        const found = array(data.items).map((x) =>
          itemBase(c, {
            id: x.id.videoId,
            title: cleanText(x.snippet.title),
            type: "video",
            poster: art(req, c, x.snippet.thumbnails?.high?.url),
            description: cleanText(x.snippet.description),
            subtitle: x.snippet.channelTitle,
          }),
        );
        return res.json({
          items: (await youtubeBrowser.borrowed(req, c)) ? await youtubeBrowser.withDurations(req, c, found) : found,
          hasMore: !!data.nextPageToken,
          nextPageToken: data.nextPageToken,
        });
      }
      throw providerError("Unsupported library.");
    }),
  );

  async function seriesEpisodes(req, c, id, kind) {
    if (typed[c.type]) return typed[c.type].episodes ? typed[c.type].episodes(req, c, id, kind) : [];
    if (c.type === "xtream") {
      const seriesId = kind === 'series' ? numeric(id) : /^(\d+):\d+:[a-zA-Z0-9]{1,8}$/.exec(id)?.[1];
      if (!seriesId) throw providerError("Invalid series or episode.");
      return xtreamEpisodes(req, c, seriesId);
    }
    if (c.type !== "plex") return [];
    const token = plexToken(req, c);
    let metadataId = id;
    if (kind === 'series' || kind === 'folder') {
      const path = decode(id);
      metadataId = /^\/library\/metadata\/(\d+)\/children$/.exec(path)?.[1];
      if (!metadataId) throw providerError("Choose a Plex series.");
    }
    const data = (await plexRequest(c, `/library/metadata/${numeric(metadataId)}`, token)).MediaContainer || {};
    const current = array(data.Metadata || data.Video || data.Directory)[0];
    if (!current) throw providerError("This series is unavailable.", 404);
    ensure(req, c, plexAccess(current));
    let seriesId = current.type === 'show' ? current.ratingKey : current.type === 'season' ? current.parentRatingKey : current.grandparentRatingKey;
    if (!seriesId && current.type === 'episode' && current.parentRatingKey) {
      const season = (await plexRequest(c, `/library/metadata/${numeric(current.parentRatingKey)}`, token)).MediaContainer || {};
      seriesId = array(season.Metadata || season.Directory)[0]?.parentRatingKey;
    }
    if (!seriesId) throw providerError("Plex did not identify this episode's series.", 502);
    return (await plexSeriesEpisodes(req, c, seriesId, token, current.librarySectionID)).filter(item => permitted(req,c,item));
  }
  app.get(['/api/episodes', '/api/episodes/next'], route(async (req, res) => {
    const c = connection(req, req.query.connectionId), id = String(req.query.itemId || '');
    const items = await seriesEpisodes(req, c, id, String(req.query.kind || 'episode'));
    const index = items.findIndex(item => item.id === id || c.type === 'xtream' && item.id.split(':').slice(0,2).join(':') === id.split(':').slice(0,2).join(':'));
    if (req.path.endsWith('/next')) {
      if (items.length && index < 0) throw providerError("Episode is no longer available in this series.", 404);
      return res.json({item: items[index + 1] || null});
    }
    res.json({items, next: index >= 0 ? items[index + 1] || null : null, previous: index > 0 ? items[index - 1] : null});
  }));

  const plexAudio = part => array(part?.Stream).filter(x => Number(x.streamType) === 2 && /^\d{1,20}$/.test(String(x.id))).map(x => ({
    id: `plex-audio-${numeric(x.id)}`, label: cleanText(x.displayTitle || x.language || x.codec || 'Audio'), language: x.languageCode, codec: x.codec || 'aac', selected: Number(x.selected) === 1,
  }));
  // Plex keeps the track of a converted stream on the account, so a borrowed account offers only the one it already plays.
  const plexAudioFixed = (req, c) => plexBorrowed(req, c) && !directPlayOnly(req);
  const plexAudioChoices = (req, c, part) => {
    const tracks = plexAudio(part);
    return plexAudioFixed(req, c) ? [tracks.find(x => x.selected) || tracks[0]].filter(Boolean) : tracks;
  };
  const plexSubtitles = part => array(part?.Stream).filter(x => Number(x.streamType) === 3 && /^\/library\/streams\//.test(x.key || '') && ['srt','webvtt','vtt'].includes(x.codec));
  const plexQualities = [{id:'auto',label:'Auto'}, {id:'original',label:'Original'}, {id:'1080p',label:'1080p · 8 Mbps'}, {id:'720p',label:'720p · 4 Mbps'}, {id:'480p',label:'480p · 2 Mbps'}];
  app.get('/api/playback/options', route(async (req,res) => {
    const c = connection(req, req.query.connectionId), id = String(req.query.itemId || '');
    if (typed[c.type]?.options) return res.json(await typed[c.type].options(req, c, req.query));
    if (c.type !== 'plex') {
      if (c.type === 'xtream') await ensureXtream(req,c,req.query.kind === 'episode' ? 'series' : String(req.query.kind), req.query.kind === 'episode' ? id.split(':')[0] : id);
      return res.json({audio:[],subtitles:[],qualities:[]});
    }
    const data = (await plexRequest(c, `/library/metadata/${numeric(id)}`, plexToken(req,c))).MediaContainer || {};
    const meta = array(data.Metadata || data.Video || data.Track)[0];
    if (!meta) throw providerError('This Plex title is unavailable.',404);
    ensure(req,c,plexAccess(meta));
    const part = array(array(meta.Media)[0]?.Part)[0];
    res.json({item:plexItem(req,c,meta,plexToken(req,c)),audio:plexAudioChoices(req,c,part),subtitles:plexSubtitles(part).map(x => ({id:`plex-subtitle-${numeric(x.id)}`,label:cleanText(x.displayTitle || x.language || 'Subtitles'),language:x.languageCode})),qualities:meta.type === 'track' || directPlayOnly(req) ? [] : plexQualities,directPlay:directPlayOnly(req)});
  }));

  app.get('/api/details/file-info', route(async (req, res) => {
    const c = connection(req, req.query.connectionId), id = String(req.query.itemId || ''), kind = String(req.query.kind || '');
    let info = {};
    if (typed[c.type]?.fileInfo) info = await typed[c.type].fileInfo(req, c, req.query);
    else if (c.type === 'plex') {
      const data = (await plexRequest(c, `/library/metadata/${numeric(id)}`, plexToken(req, c))).MediaContainer || {};
      const meta = array(data.Metadata || data.Video)[0];
      if (!meta) throw providerError('This Plex title is unavailable.', 404);
      ensure(req, c, plexAccess(meta));
      info = plexFileInfo(meta);
    } else if (c.type === 'xtream' && kind === 'movie') {
      await ensureXtream(req, c, 'movie', id);
      const data = await cached(`${cacheKey(c)}:vod-info:${numeric(id)}`, () => xtream(c, 'get_vod_info', { vod_id: numeric(id) }), 3600);
      info = xtreamFileInfo(data?.info, data?.movie_data?.container_extension);
    } else if (c.type === 'xtream' && kind === 'episode') {
      const match = /^(\d+):(\d+):/.exec(id);
      if (!match) throw providerError('Invalid episode.');
      await ensureXtream(req, c, 'series', match[1]);
      const data = await catalogCached(c, `series:${match[1]}`, () => xtream(c, 'get_series_info', { series_id: match[1] }));
      const episode = Object.values(data?.episodes || {}).flatMap(array).find(x => episodeId(x) === match[2]);
      info = xtreamFileInfo(episode?.info, episode?.container_extension);
    }
    res.json({ ...info, badges: badges(info) });
  }));

  ctx.syncPlexProgress = async (req, item, seconds, duration, state) => {
    if (!item.connectionId) return;
    const c = connection(req, item.connectionId);
    if (c.type !== 'plex' || plexBorrowed(req, c)) return;
    const id = numeric(item.id), token = plexToken(req,c);
    const data = (await plexRequest(c, `/library/metadata/${id}`, token)).MediaContainer || {};
    const meta = array(data.Metadata || data.Video || data.Track)[0];
    if (!meta) throw providerError('This Plex title is unavailable.',404);
    ensure(req,c,plexAccess(meta));
    const actualDuration = Math.max(0, Number(meta.duration) || duration * 1000);
    const position = Math.min(actualDuration || seconds * 1000, Math.round(seconds * 1000));
    if (state === 'reset') { await plexRequest(c, `/:/unscrobble?${new URLSearchParams({key:id,identifier:'com.plexapp.plugins.library'})}`, token, {method:'PUT'}); return; }
    const params = new URLSearchParams({ratingKey:id,key:`/library/metadata/${id}`,state:['playing','paused','stopped'].includes(state)?state:'stopped',time:String(position),duration:String(actualDuration)});
    await plexRequest(c, `/:/timeline?${params}`, token, {method:'POST',headers:{...plexHeaders(c,token),'X-Plex-Session-Identifier':createHash('sha256').update(`${req.session.id}:${id}`).digest('hex')}});
    if (actualDuration > 0 && position / actualDuration >= .97 && state === 'stopped') await plexRequest(c, `/:/scrobble?${new URLSearchParams({key:id,identifier:'com.plexapp.plugins.library'})}`, token, {method:'PUT'});
  };

  app.get(
    "/api/playback",
    route(async (req, res) => {
      const c = connection(req, req.query.connectionId);
      const id = String(req.query.itemId || "");
      const kind = String(req.query.kind || "movie");
      if (typed[c.type]) return res.json(await typed[c.type].playback(req, c, req.query));
      const programme = kind === "video" && parseCatchupId(id);
      if (programme && c.type === "xtream") {
        await ensureXtream(req, c, "live", programme.channelId);
        const stream = (await xtreamCatalog(c, "live")).find((x) => String(x?.stream_id) === programme.channelId);
        if (!stream || String(stream.tv_archive) !== "1") throw providerError("This channel keeps no catch-up.", 404);
        if (!catchupAllowed(programme, Number(stream.tv_archive_duration) || 1)) throw providerError("This programme is no longer in the catch-up archive.", 404);
        const info = await catalogCached(c, "server-info", () => xtream(c, "")).catch(() => ({}));
        const url = xtreamCatchupUrl(c.config, numeric(programme.channelId), programme, info?.server_info?.timezone);
        return res.json(await media.playback(req, c, {
          resource: { url, allowedPrivateHosts: c.privateHosts, kind: "video" },
          type: "video", streamKind: "continuous-ts", cacheKey: `${c.id}:catchup:${id}`, live: false,
        }));
      }
      if (programme && c.type === "m3u") {
        const entry = (await playlist(c)).find((x) => x.id === programme.channelId);
        if (!entry?.catchup) throw providerError("This channel keeps no catch-up.", 404);
        ensure(req, c, { type: "live", category: entry.category || "__ungrouped__" });
        if (!catchupAllowed(programme, entry.catchup.days)) throw providerError("This programme is no longer in the catch-up archive.", 404);
        const url = validateRemoteUrl(m3uCatchupUrl(entry, programme)).toString();
        const type = /\.m3u8(?:\?|$)/i.test(url) ? "hls" : "video";
        return res.json(await media.playback(req, c, {
          resource: { url, allowedPrivateHosts: c.privateHosts },
          type, streamKind: /\.ts(?:\?|$)/i.test(url) ? "continuous-ts" : "direct-file", cacheKey: `${c.id}:catchup:${id}`, live: false,
        }));
      }
      if (c.type === "xtream") {
        let category, extension, streamId;
        if (kind === "live") {
          await ensureXtream(req,c,"live",id);
          category = "live";
          streamId = numeric(id);
          extension = c.config.output === "ts" ? "ts" : "m3u8";
        } else if (kind === "episode") {
          const match = /^(\d+):(\d+):([a-zA-Z0-9]{1,8})$/.exec(id);
          if (!match) throw providerError("Invalid episode.");
          await ensureXtream(req,c,"series",match[1]);
          const find = async (force) => Object.values((await catalogCached(c, `series:${match[1]}`, () => xtream(c, "get_series_info", { series_id: match[1] }), force))?.episodes || {})
            .flatMap(array)
            .find((x) => episodeId(x) === match[2]);
          const episode = await find() || await find(true);
          if (!episode) throw providerError("Episode not found.", 404);
          category = "series";
          streamId = match[2];
          extension = String(episode.container_extension || "mp4");
        } else if (kind === "movie") {
          await ensureXtream(req,c,"movie",id);
          const data = await cached(`${cacheKey(c)}:vod-info:${numeric(id)}`, () => xtream(c, "get_vod_info", { vod_id: numeric(id) }), 3600);
          if (!data.movie_data) throw providerError("Movie not found.", 404);
          category = "movie";
          streamId = numeric(id);
          extension = String(data.movie_data.container_extension || "mp4");
        } else throw providerError("Select an episode before playing.");
        if (!/^[a-zA-Z0-9]{1,8}$/.test(extension))
          throw providerError("Invalid stream format.");
        const u = validateRemoteUrl(c.config.url);
        u.pathname =
          u.pathname.replace(/\/?(?:player_api\.php)?$/, "/") +
          `${category}/${encodeURIComponent(c.config.username)}/${encodeURIComponent(c.config.password)}/${streamId}.${extension}`;
        u.search = "";
        const type = extension === "m3u8" ? "hls" : "video";
        return res.json(await media.playback(req, c, {
          resource: { url: u.toString(), allowedPrivateHosts: c.privateHosts, kind: type },
          type, streamKind: extension === "ts" ? "continuous-ts" : "direct-file",
          cacheKey: `${c.id}:${kind}:${id}`, live: kind === "live",
        }));
      }
      if (c.type === "m3u") {
        const entry = (await playlist(c)).find((x) => x.id === id);
        if (!entry) throw providerError("Channel not found.", 404);
        ensure(req,c,{type:"live",category:entry.category || '__ungrouped__'});
        const type = /\.m3u8(?:\?|$)/i.test(entry.url) ? "hls" : "video";
        return res.json(await media.playback(req, c, {
          resource: { url: entry.url, allowedPrivateHosts: c.privateHosts },
          type, streamKind: /\.ts(?:\?|$)/i.test(entry.url) ? "continuous-ts" : "direct-file",
          cacheKey: `${c.id}:live:${id}`, live: true,
        }));
      }
      if (c.type === "local") {
        const relative = decode(id);
        const file = await containedPath(c.config.rootPath, relative);
        const type = mediaTypes[path.extname(file).toLowerCase()];
        if (
          !type ||
          !(await stat(file)).isFile() ||
          type.startsWith("text/") ||
          type.includes("subrip")
        )
          throw providerError("Unsupported media file.");
        ensure(req,c,{type:type.startsWith("audio")?"audio":"video"});
        const subtitles = [];
        const entries = await readdir(path.dirname(file));
        const stem = path.basename(file, path.extname(file));
        for (const name of entries
          .filter(
            (x) =>
              x === `${stem}.vtt` ||
              (x.startsWith(`${stem}.`) && x.endsWith(".vtt")),
          )
          .slice(0, 10))
          subtitles.push({
            label: name,
            url: media.register(req, c, {
              root: c.config.rootPath,
              relative: path.join(path.dirname(relative), name),
            }),
            language: "en",
          });
        return res.json({
          url: media.register(req, c, { root: c.config.rootPath, relative }),
          type: type.startsWith("audio") ? "audio" : "video",
          subtitles,
        });
      }
      if (c.type === "drive") {
        const token = await driveToken(req, c);
        await checkDriveRoot(c, id, token);
        const file = await driveFile(c, id, token);
        if (
          !/^(video|audio)\//.test(file.mimeType) ||
          file.capabilities?.canDownload === false
        )
          throw providerError("This Drive file cannot be streamed.");
        ensure(req,c,{type:file.mimeType.startsWith("audio")?"audio":"video"});
        return res.json({
          url: media.register(req, c, {
            url: `https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`,
            getHeaders: async (request, current) => ({
              Authorization: `Bearer ${await driveToken(request, current)}`,
            }),
          }),
          type: file.mimeType.startsWith("audio") ? "audio" : "video",
        });
      }
      if (c.type === "youtube") {
        if (!/^[a-zA-Z0-9_-]{11}$/.test(id))
          throw providerError("Invalid YouTube video.");
        ensure(req,c,{type:"video"});
        return res.json(await youtubePlayback(req, id, c));
      }
      if (c.type === "plex") {
        numeric(id);
        const token = plexToken(req, c);
        const container =
          (await plexRequest(c, `/library/metadata/${id}?includeMarkers=1`, token))
            .MediaContainer || {};
        const meta = array(
          container.Metadata || container.Video || container.Track,
        )[0];
        if(meta) ensure(req,c,plexAccess(meta));
        const format = array(meta?.Media)[0];
        const part = array(format?.Part)[0];
        if (!part?.key)
          throw providerError("Plex returned no playable media.", 404);
        const audioTracks = plexAudioChoices(req, c, part);
        const audioTrackId = req.query.audioTrackId ? String(req.query.audioTrackId) : undefined;
        if (audioTrackId && !audioTracks.some(x => x.id === audioTrackId)) throw providerError('This audio track is unavailable.');
        const qualityId = String(req.query.qualityId || 'auto');
        if (!plexQualities.some(x => x.id === qualityId)) throw providerError('This quality is unavailable.');
        const directPlay = directPlayOnly(req);
        if (audioTrackId && !directPlay && !plexAudioFixed(req, c)) await plexRequest(c, `/library/parts/${numeric(part.id)}?${new URLSearchParams({audioStreamID:audioTrackId.slice(11),allParts:'0'})}`, token, {method:'PUT'});
        const quality = {'1080p':['1920x1080',8000], '720p':['1280x720',4000], '480p':['854x480',2000]}[qualityId];
        const headers = plexHeaders(c, token);
        const compatible =
          ["mp4", "m4v", "mkv", "webm", "mp3", "aac", "m4a", "flac", "ogg"].includes(
            format.container,
          ) &&
          (!format.videoCodec ||
            ["h264", "vp8", "vp9", "av1"].includes(format.videoCodec)) &&
          (!format.audioCodec ||
            ["aac", "mp3", "opus", "vorbis", "flac"].includes(
              format.audioCodec,
            ));
        const transcode = !directPlay && (
          req.query.transcode === "1" ||
          c.config.transcode === true ||
          !!audioTrackId || !!quality || !compatible ||
          (qualityId === 'auto' && plexExceeds1080(format)));
        let url, type, plexSessionId;
        if (transcode) {
          plexSessionId = randomBytes(12).toString('hex');
          const u = new URL(
            "/video/:/transcode/universal/start.m3u8",
            c.config.url,
          );
          u.search = new URLSearchParams({
            path: `/library/metadata/${id}`,
            mediaIndex: "0",
            partIndex: "0",
            protocol: "hls",
            directPlay: "0",
            directStream: quality || req.query.transcode === "1" || c.config.transcode === true || format.videoCodec !== "h264" || plexExceeds1080(format) ? "0" : "1",
            videoCodec: "h264",
            audioCodec: "aac",
            maxVideoBitrate: String(
              Math.min(
                20000,
                Math.max(1000, quality?.[1] || Number(c.config.maxBitrate) || 8000),
              ),
            ),
            videoResolution: quality?.[0] || "1920x1080",
            subtitles: "none",
            session: plexSessionId,
            "X-Plex-Platform": "Chrome",
            "X-Plex-Product": "TesPlay",
            "X-Plex-Client-Identifier":
              c.config.clientIdentifier || `aperture-${c.id}`,
          });
          url = u.toString();
          type = "hls";
        } else {
          if (!/^\/library\/parts\//.test(part.key))
            throw providerError("Unexpected Plex media path.");
          url = webUrl(part.key, c.config.url).toString();
          type = meta.type === "track" ? "audio" : "video";
        }
        const subtitles = array(part.Stream)
          .filter(
            (x) =>
              Number(x.streamType) === 3 &&
              /^\/library\/streams\//.test(x.key || "") &&
              ["srt", "webvtt", "vtt"].includes(x.codec),
          )
          .map((x) => ({
            ...(/^\d{1,20}$/.test(String(x.id)) ? {id:`plex-subtitle-${x.id}`} : {}),
            label: x.displayTitle || x.language || "Subtitles",
            language: x.languageCode || "en",
            url: media.register(req, c, {
              url: webUrl(x.key, c.config.url).toString(),
              headers,
              allowedPrivateHosts: c.privateHosts,
              kind: "subtitle",
              language: x.languageCode,
            }),
          }));
        return res.json({
          url: media.register(req, c, {
            url,
            plexSessionId,
            headers,
            allowedPrivateHosts: c.privateHosts,
            kind: type,
          }),
          type,
          subtitles,
          provider: "plex",
          directPlay,
          skips: plexSkips(meta),
          ...(plexBorrowed(req, c) ? {} : { resumeSeconds: Number(meta.viewOffset || 0) / 1000 }),
          audioTracks, selectedAudioTrackId: audioTrackId || audioTracks.find(x=>x.selected)?.id || audioTracks[0]?.id,
          ...(transcode
            ? {
                message:
                  "Plex is converting this title for browser playback. Server transcoding capability is required.",
              }
            : {}),
        });
      }
      throw providerError("Unsupported playback source.");
    }),
  );

  app.get(
    "/api/epg",
    route(async (req, res) => {
      const c = connection(req, req.query.connectionId);
      if (!["xtream", "m3u"].includes(c.type)) throw providerError("Incorrect connection type.");
      const now = Date.now();
      const listing = (list) => res.json({ programs: list.filter((x) => x.end > now - 7 * 86400_000 && x.start < now + 2 * 86400_000).slice(-500).map((x) => ({
        title: x.title, description: x.description, start: new Date(x.start).toISOString(), end: new Date(x.end).toISOString(),
      })) });
      let channel;
      if (c.type === "m3u") {
        const entry = (await playlist(c)).find((x) => x.id === String(req.query.itemId || ""));
        if (!entry) throw providerError("Channel not found.", 404);
        ensure(req, c, { type: "live", category: entry.category || "__ungrouped__" });
        channel = { epgId: entry.epgId, name: cleanName(entry.title, "live").title };
      } else {
        await ensureXtream(req, c, "live", req.query.itemId);
        const stream = (await xtreamCatalog(c, "live")).find((x) => String(x?.stream_id) === String(req.query.itemId));
        channel = { epgId: stream?.epg_channel_id || "", name: stream ? named(stream.name, "live").title : "" };
      }
      const urls = await guideUrls(c);
      const fromGuide = channel.name || channel.epgId ? await guides.programmes(urls, channel, await guideKeep(c)).catch(() => undefined) : undefined;
      if (fromGuide?.length || c.type === "m3u") return listing(fromGuide || []);
      const data = await xtream(c, "get_short_epg", {
        stream_id: numeric(req.query.itemId),
        limit: "30",
      });
      const decodeText = (s) => {
        try {
          return cleanText(
            Buffer.from(String(s || ""), "base64").toString("utf8"),
          );
        } catch {
          return cleanText(s);
        }
      };
      res.json({
        programs: array(data?.epg_listings).filter(isObject).map((x) => ({
          title: decodeText(x.title),
          description: decodeText(x.description),
          start: mediaDate(x.start_timestamp) || x.start,
          end: mediaDate(x.stop_timestamp) || x.end,
        })),
      });
    }),
  );

  async function startPlexPin(forwardUrl) {
    const clientIdentifier = randomBytes(16).toString("hex");
    const c = { config: { clientIdentifier } };
    const pin = await plexRequest(c, "https://plex.tv/api/v2/pins", null, {
      method: "POST",
      headers: {
        ...plexHeaders(c),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "strong=true",
    });
    const params = new URLSearchParams({
      clientID: clientIdentifier,
      code: pin.code,
      "context[device][product]": "TesPlay",
      ...(forwardUrl ? { forwardUrl } : {}),
    });
    return { id: pin.id, code: pin.code, clientIdentifier, url: `https://app.plex.tv/auth#?${params}` };
  }
  async function checkPlexPin({ id, code, clientIdentifier, homeNetwork }) {
    const c = { config: { clientIdentifier } };
    const pin = await plexRequest(
      c,
      `https://plex.tv/api/v2/pins/${numeric(String(id))}?code=${encodeURIComponent(code)}`,
    );
    if (!pin.authToken) return null;
    return { authToken: pin.authToken, servers: await plexResources(c, pin.authToken, homeNetwork) };
  }
  function plexPinConfig({ clientIdentifier, authToken, server, profileId }) {
    const token = server?.accessToken || authToken;
    return {
      clientIdentifier,
      userToken: authToken,
      token,
      url: server?.connections[0]?.uri || "",
      serverId: server?.clientIdentifier || "",
      ownerProfileId: profileId,
      profileTokens: { [profileId]: { token, userToken: authToken, name: "Owner" } },
    };
  }
  ctx.plexPin = { start: startPlexPin, check: checkPlexPin, config: plexPinConfig };
  app.post(
    "/api/plex/pin",
    route(async (req, res) => {
      for (const [id, pin] of pins)
        if (pin.expires < Date.now()) pins.delete(id);
      const pin = await startPlexPin();
      pins.set(String(pin.id), {
        userId: req.user.id,
        sessionId: req.session.id,
        profileId: ctx.getProfileId(req),
        code: pin.code,
        clientIdentifier: pin.clientIdentifier,
        expires: Date.now() + 10 * 60000,
      });
      res.json({ id: pin.id, code: pin.code, url: pin.url });
    }),
  );
  app.post(
    "/api/plex/pin/check",
    route(async (req, res) => {
      const id = String(req.body.id);
      const pending = pins.get(id);
      if (
        !pending ||
        pending.userId !== req.user.id ||
        pending.sessionId !== req.session.id ||
        pending.code !== req.body.code ||
        pending.expires < Date.now()
      )
        throw providerError("Plex sign-in expired. Start again.");
      const approved = await checkPlexPin({ id, code: pending.code, clientIdentifier: pending.clientIdentifier, homeNetwork: homeNetwork(req) });
      if (!approved) return res.json({ pending: true });
      const { servers } = approved;
      const saved = ctx.saveConnection(req, {
        type: "plex",
        name: "Plex",
        config: plexPinConfig({
          clientIdentifier: pending.clientIdentifier,
          authToken: approved.authToken,
          server: servers.find((s) => s.connections.length),
          profileId: pending.profileId,
        }),
      });
      pins.delete(id);
      res.json({ connection: saved, servers: publicServers(servers) });
    }),
  );
  app.get(
    "/api/plex/:connectionId/servers",
    route(async (req, res) => {
      const c = connection(req, req.params.connectionId, "plex");
      res.json({
        servers: publicServers(
          await plexResources(
            c,
            c.config.profileTokens?.[ctx.getProfileId(req)]?.userToken ||
              c.config.userToken ||
              plexToken(req, c),
            homeNetwork(req),
          ),
        ),
      });
    }),
  );
  app.post(
    "/api/plex/:connectionId/server",
    route(async (req, res) => {
      const c = connection(req, req.params.connectionId, "plex");
      const profileId = ctx.getProfileId(req);
      const userToken =
        c.config.profileTokens?.[profileId]?.userToken ||
        c.config.userToken ||
        plexToken(req, c);
      const servers = await plexResources(c, userToken, homeNetwork(req));
      const server = servers.find((s) => s.clientIdentifier === req.body.id);
      const endpoint = server?.connections.find(
        (x) => !req.body.url || x.uri === req.body.url,
      );
      if (!server || !endpoint)
        throw providerError("Choose a server returned by Plex.");
      const profiles = {};
      for (const [key, value] of Object.entries(c.config.profileTokens || {})) {
        if (key === profileId)
          profiles[key] = { ...value, token: server.accessToken, userToken };
      }
      saveConfig(req, c, {
        url: endpoint.uri,
        serverId: server.clientIdentifier,
        token: server.accessToken,
        ownerProfileId: profileId,
        profileTokens: profiles,
      });
      res.json({ ok: true });
    }),
  );
  app.get(
    "/api/plex/:connectionId/profiles",
    route(async (req, res) => {
      const c = connection(req, req.params.connectionId, "plex");
      const token = c.config.userToken || c.config.token;
      const data = await plexRequest(
        c,
        "https://plex.tv/api/home/users",
        token,
      );
      const users = array(data.MediaContainer?.User || data.users || data.User);
      res.json({
        profiles: users.map((x) => ({
          id: String(x.id),
          name: x.title || x.username,
          thumb: art(req, c, x.thumb),
          protected:
            x.protected === true ||
            x.protected === 1 ||
            x.protected === "1" ||
            x.protected === "true",
        })),
      });
    }),
  );
  app.post(
    "/api/plex/:connectionId/profile",
    route(async (req, res) => {
      const c = connection(req, req.params.connectionId, "plex");
      const id = numeric(req.body.id);
      const pin = String(req.body.pin || "");
      if (pin && !/^\d{4}$/.test(pin))
        throw providerError("Enter the four-digit Plex PIN.");
      const switched = await plexRequest(
        c,
        `https://plex.tv/api/home/users/${id}/switch`,
        c.config.userToken || c.config.token,
        {
          method: "POST",
          headers: {
            ...plexHeaders(c, c.config.userToken || c.config.token),
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams(pin ? { pin } : {}).toString(),
        },
      );
      const user = switched.user || switched.User || switched;
      const userToken = user.authToken || user.authenticationToken;
      if (!userToken)
        throw providerError(
          "Plex did not authorize that profile. Check its PIN.",
        );
      const servers = await plexResources(c, userToken);
      const serverId =
        c.config.serverId ||
        (await plexRequest(c, "/identity", c.config.token)).MediaContainer
          ?.machineIdentifier;
      const server = servers.find((x) => x.clientIdentifier === serverId);
      if (!server?.accessToken)
        throw providerError(
          "This Plex profile does not have access to the selected server.",
          403,
        );
      saveConfig(req, c, {
        serverId,
        profileTokens: {
          ...(c.config.profileTokens || {}),
          [ctx.getProfileId(req)]: {
            token: server.accessToken,
            userToken,
            userId: id,
            name: user.title || user.username,
          },
        },
      });
      res.json({ ok: true });
    }),
  );

  app.get(
    "/api/drive/artwork/:connectionId/:itemId",
    route(async (req, res) => {
      const c = connection(req, req.params.connectionId, "drive");
      const token = await driveToken(req, c);
      const id = req.params.itemId;
      await checkDriveRoot(c, id, token);
      const file = await driveFile(c, id, token);
      ensure(req,c,{type:file.mimeType?.startsWith("audio/")?"audio":file.mimeType==="application/vnd.google-apps.folder"?"folder":"video"});
      if (!file.thumbnailLink)
        throw providerError("This Drive item has no thumbnail.", 404);
      const url = art(req, c, file.thumbnailLink);
      if (!url) throw providerError("Thumbnail is unavailable.", 404);
      res.redirect(url);
    }),
  );
  googleAuth.registerRoutes(app, { connection, route });

  app.get(
    "/api/radio",
    route(async (req, res) => {
      const q = String(req.query.q || "").slice(0, 100);
      const u = new URL(
        q
          ? "https://de1.api.radio-browser.info/json/stations/search"
          : "https://de1.api.radio-browser.info/json/stations/topvote/60",
      );
      if (q)
        u.search = new URLSearchParams({
          name: q,
          limit: "60",
          hidebroken: "true",
          order: "votes",
          reverse: "true",
        });
      const data = await cached(`radio:${q}`, () => fetchData(u), 300);
      const items = array(data)
        .slice(0, 60)
        .flatMap((x) => {
          try {
            validateRemoteUrl(x.url_resolved || x.url);
            return [
              {
                id: x.stationuuid,
                title: cleanText(x.name),
                type: "audio",
                source: "Radio",
                subtitle: [x.country, x.codec].filter(Boolean).join(" · "),
                poster: art(req, { config: {} }, x.favicon),
                playbackUrl: `/api/radio/stream/${x.stationuuid}`,
                category: x.tags,
              },
            ];
          } catch {
            return [];
          }
        });
      res.json({ items });
    }),
  );
  app.get(
    ["/api/radio/stream/:stationId", "/api/radio/playback/:stationId"],
    route(async (req, res) => {
      if (
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
          req.params.stationId,
        )
      )
        throw providerError("Invalid radio station.");
      const data = await cached(
        `station:${req.params.stationId}`,
        () =>
          fetchData(
            `https://de1.api.radio-browser.info/json/stations/byuuid/${req.params.stationId}`,
          ),
        300,
      );
      const station = array(data)[0];
      if (!station)
        throw providerError("This radio station is no longer available.", 404);
      ctx.assertViewable?.(req, { type: "audio", title: cleanText(station.name), category: station.tags });
      const url = validateRemoteUrl(station.url_resolved || station.url);
      const mediaUrl = media.register(req, null, { url: url.toString() });
      if (req.path.startsWith('/api/radio/playback/')) return res.json({ url: mediaUrl, type: 'audio', isLive: true });
      res.redirect(mediaUrl);
    }),
  );
}
