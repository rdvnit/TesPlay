import { createHash, randomBytes } from 'node:crypto';
import https from 'node:https';
import { rateLimit } from 'express-rate-limit';
import { providerError, validateRemoteUrl } from './media.js';
import { plainText } from './text.js';

const SITE = 'https://www.youtube.com';
const USER_AGENT = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version';
const CLIENT = { clientName: 'TVHTML5', clientVersion: '7.20260311.12.00', hl: 'en', gl: 'US' };
const SCOPE = 'http://gdata.youtube.com https://www.googleapis.com/auth/youtube-paid-content';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/, CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const FIRST_PAGE_MS = 5 * 60_000, PAGE_MS = 15 * 60_000;
const SIGN_IN = 'Sign in to YouTube to see your Home feed.';
const AGAIN = 'YouTube no longer accepts this sign-in. Sign in again to see your Home feed.';
const CHANGED = 'YouTube changed how its Home feed works, so TesPlay cannot read it right now. Your subscriptions still work.';

export function youtubeRequest(path, { body, token } = {}) {
  const url = new URL(path, SITE);
  if (url.protocol !== 'https:' || url.hostname !== 'www.youtube.com') return Promise.reject(new Error('Unexpected YouTube address.'));
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: body ? 'POST' : 'GET', maxHeaderSize: 256 * 1024, timeout: 15000, signal: AbortSignal.timeout(25000),
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US', Origin: SITE, Referer: `${SITE}/tv`, ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}`, 'X-Youtube-Client-Name': '7', 'X-Youtube-Client-Version': CLIENT.clientVersion } : {}) },
    }, response => {
      const parts = []; let size = 0;
      response.on('data', part => { size += part.length; if (size > 24 * 1024 * 1024) request.destroy(new Error('The answer is too large.')); else parts.push(part); });
      response.on('end', () => resolve({ status: response.statusCode, text: Buffer.concat(parts).toString('utf8') }));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('YouTube did not answer in time.')));
    request.on('error', reject);
    request.end(body ? JSON.stringify(body) : undefined);
  });
}

function find(data, key, found = [], depth = 0) {
  if (!data || typeof data !== 'object' || depth > 60) return found;
  for (const [name, value] of Object.entries(data)) { if (name === key) found.push(value); find(value, key, found, depth + 1); }
  return found;
}
const written = value => plainText(value?.simpleText ?? (Array.isArray(value?.runs) ? value.runs.map(run => run?.text || '').join('') : '')).trim();
const clock = value => /^\d{1,2}(?::\d{2}){1,2}$/.test(value) ? value.split(':').reduce((total, part) => total * 60 + Number(part), 0) || undefined : undefined;
const UNITS = { second: 1000, minute: 60000, hour: 3600000, day: 86400000, week: 604800000, month: 2592000000, year: 31536000000 };
function agoDate(value, now) {
  const match = /(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i.exec(value || '');
  return match ? new Date(now - Number(match[1]) * UNITS[match[2].toLowerCase()]).toISOString() : undefined;
}
function picture(thumbnails) {
  const best = (Array.isArray(thumbnails) ? thumbnails : []).filter(t => typeof t?.url === 'string').sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  try { const url = validateRemoteUrl(String(best?.url || '').replace(/^\/\//, 'https://')); return url.protocol === 'https:' ? url.href : undefined; } catch { return undefined; }
}

export function homePage(data, now = Date.now()) {
  const tiles = find(data, 'tileRenderer');
  const items = new Map();
  for (const tile of tiles) {
    const kind = String(tile?.contentType || '').replace('TILE_CONTENT_TYPE_', '');
    if (!['VIDEO', 'SHORTS', 'SHORT', ''].includes(kind) || !VIDEO_ID.test(String(tile?.contentId || '')) || items.has(tile.contentId)) continue;
    const metadata = tile.metadata?.tileMetadataRenderer, title = written(metadata?.title);
    if (!title) continue;
    const lines = (metadata.lines || []).flatMap(line => (line.lineRenderer?.items || []).map(item => written(item.lineItemRenderer?.text)).filter(Boolean));
    const states = (tile.header?.tileHeaderRenderer?.thumbnailOverlays || []).flatMap(o => o.thumbnailOverlayTimeStatusRenderer ? [{ text: written(o.thumbnailOverlayTimeStatusRenderer.text), style: String(o.thumbnailOverlayTimeStatusRenderer.style || '') }] : []);
    if (states.some(s => s.style === 'UPCOMING')) continue;
    const author = lines[0] && !/\b(?:views?|watching|waiting|ago)\b/i.test(lines[0]) ? lines[0] : '';
    const channelId = find(tile.onLongPressCommand, 'browseEndpoint').map(e => e?.browseId).find(id => CHANNEL_ID.test(String(id || '')));
    const duration = states.map(s => clock(s.text)).find(Boolean), publishedAt = agoDate(lines.find(line => /\bago\b/i.test(line)), now);
    items.set(tile.contentId, { id: tile.contentId, source: 'YouTube', providerType: 'youtube', type: 'video', title,
      poster: picture(tile.header?.tileHeaderRenderer?.thumbnail?.thumbnails) || `https://i.ytimg.com/vi/${tile.contentId}/hqdefault.jpg`,
      ...(author ? { subtitle: author, categoryLabel: author } : {}), ...(channelId ? { channelId } : {}), ...(duration ? { duration } : {}), ...(publishedAt ? { publishedAt } : {}),
      ...(states.some(s => s.style === 'LIVE') ? { contentKind: 'live' } : kind.startsWith('SHORT') ? { contentKind: 'short' } : {}) });
  }
  const next = [...find(data, 'nextContinuationData').map(c => c?.continuation), ...find(data, 'continuationCommand').map(c => c?.token)].find(token => typeof token === 'string' && token && token.length <= 16384);
  return { items: [...items.values()], next: next || null, tiles: tiles.length };
}

export function createYouTubeHome({ request = youtubeRequest, saveConfig, getConnection, now = Date.now, log = console }) {
  const flows = new Map(), firstPages = new Map(), pages = new Map(), refreshes = new Map();
  const signedIn = c => Boolean(c.config.homeRefreshToken);
  const ask = async (path, options) => {
    let answer;
    try { answer = await request(path, options); } catch (error) { log.warn?.('YouTube Home request failed:', error.message); throw providerError('YouTube could not be reached. Try again in a moment.', 502); }
    if (!options?.body) return answer.status === 200 ? answer.text : Promise.reject(providerError(CHANGED, 502));
    let data = {};
    try { data = JSON.parse(answer.text); } catch {}
    return { status: answer.status, data, error: data.error_code || (typeof data.error === 'string' ? data.error : data.error?.status) || (answer.status === 200 ? '' : `HTTP ${answer.status}`) };
  };
  let identity = null;
  async function client() {
    if (identity && identity.expires > now()) return identity.promise;
    const promise = (async () => {
      const script = /<script\s+id="base-js"\s+src="([^"]+)"/.exec(await ask('/tv'))?.[1];
      const match = script && /clientId:"([^"]+)",[^"]*?:"([^"]+)"/.exec(await ask(script).catch(() => ''));
      if (!match) throw providerError(CHANGED, 502);
      return { id: match[1], secret: match[2] };
    })();
    identity = { promise, expires: now() + 12 * 3600_000 };
    promise.catch(() => { identity = null; });
    return promise;
  }
  const forget = id => {
    for (const key of firstPages.keys()) if (key.startsWith(`${id}:`)) firstPages.delete(key);
    for (const [key, page] of pages) if (page.connectionId === id) pages.delete(key);
  };
  async function start(req, c) {
    for (const [id, flow] of flows) if (flow.expires < now()) flows.delete(id);
    if (flows.size >= 100) throw providerError('Too many YouTube sign-ins are waiting. Try again shortly.', 429);
    const app = await client();
    const { data } = await ask('/o/oauth2/device/code', { body: { client_id: app.id, scope: SCOPE, device_id: randomBytes(16).toString('hex'), device_model: 'ytlr::' } });
    if (!data.device_code || !data.user_code) throw providerError(CHANGED, 502);
    const interval = Math.min(30, Math.max(5, Number(data.interval) || 5));
    const flow = { userId: req.user.id, app, code: data.device_code, interval, next: now() + interval * 1000, expires: now() + Math.min(1800, Number(data.expires_in) || 1800) * 1000 };
    flows.set(c.id, flow);
    return { userCode: String(data.user_code), verificationUrl: 'https://www.google.com/device', qrUrl: `https://www.google.com/device?user_code=${encodeURIComponent(data.user_code)}`, interval, expiresAt: flow.expires };
  }
  async function poll(req, c) {
    const flow = flows.get(c.id);
    if (!flow || flow.userId !== req.user.id) return { status: signedIn(c) ? 'ok' : 'expired' };
    if (flow.expires < now()) { flows.delete(c.id); return { status: 'expired' }; }
    if (flow.busy || flow.next > now()) return { status: 'pending', interval: flow.interval };
    flow.busy = true;
    try {
      const { data, error } = await ask('/o/oauth2/token', { body: { client_id: flow.app.id, client_secret: flow.app.secret, code: flow.code, grant_type: 'http://oauth.net/grant_type/device/1.0' } });
      if (error === 'slow_down') flow.interval += 5;
      if (['authorization_pending', 'slow_down'].includes(error)) return { status: 'pending', interval: flow.interval };
      if (flows.get(c.id) !== flow) return { status: 'expired' };
      flows.delete(c.id);
      if (error === 'access_denied') return { status: 'denied' };
      if (error === 'expired_token') return { status: 'expired' };
      if (!data.access_token || !data.refresh_token) throw providerError('YouTube did not complete the sign-in. Start again.', 502);
      forget(c.id);
      saveConfig(req, c, { homeRefreshToken: data.refresh_token, homeAccessToken: data.access_token, homeExpiresAt: now() + (Number(data.expires_in) || 3600) * 1000, homeClient: flow.app });
      return { status: 'ok' };
    } finally { flow.busy = false; flow.next = now() + flow.interval * 1000; }
  }
  async function signOut(req, c) {
    flows.delete(c.id); forget(c.id);
    const token = c.config.homeRefreshToken;
    saveConfig(req, c, { homeRefreshToken: null, homeAccessToken: null, homeExpiresAt: 0, homeClient: null });
    if (token) await ask(`/o/oauth2/revoke?token=${encodeURIComponent(token)}`, { body: {} }).catch(() => {});
  }
  async function accessToken(req, id, renew = false) {
    const c = getConnection(req, id);
    if (!signedIn(c)) throw providerError(SIGN_IN, 409);
    if (!renew && c.config.homeAccessToken && Number(c.config.homeExpiresAt) > now() + 60_000) return c.config.homeAccessToken;
    if (!refreshes.has(id)) refreshes.set(id, (async () => {
      const app = c.config.homeClient || await client();
      const { data, error } = await ask('/o/oauth2/token', { body: { client_id: app.id, client_secret: app.secret, refresh_token: c.config.homeRefreshToken, grant_type: 'refresh_token' } });
      if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(error)) throw providerError(AGAIN, 409);
      if (!data.access_token) throw providerError('YouTube could not refresh the sign-in. Try again in a moment.', 502);
      saveConfig(req, c, { homeAccessToken: data.access_token, homeExpiresAt: now() + (Number(data.expires_in) || 3600) * 1000 });
      return data.access_token;
    })().finally(() => refreshes.delete(id)));
    return refreshes.get(id);
  }
  async function browse(req, c, target) {
    const read = async renew => ask('/youtubei/v1/browse?prettyPrint=false', { token: await accessToken(req, c.id, renew), body: { context: { client: CLIENT, user: { lockedSafetyMode: false } }, ...target } });
    let answer = await read(false);
    if (answer.status === 401) answer = await read(true);
    if (answer.status === 401) throw providerError(AGAIN, 409);
    if (answer.status !== 200) { log.warn?.('YouTube Home answered', answer.status, String(answer.error).slice(0, 100)); throw providerError(CHANGED, 502); }
    const page = homePage(answer.data, now());
    if (!page.tiles && !target.continuation) { log.warn?.('YouTube Home answered without videos'); throw providerError(CHANGED, 502); }
    return page;
  }
  const hand = (req, c, { items, next }) => {
    for (const [key, page] of pages) if (page.expires < now()) pages.delete(key);
    if (pages.size >= 500) pages.delete(pages.keys().next().value);
    let nextPageToken = null;
    if (next) { nextPageToken = randomBytes(18).toString('base64url'); pages.set(nextPageToken, { next, userId: req.user.id, connectionId: c.id, expires: now() + PAGE_MS }); }
    return { items, nextPageToken };
  };
  async function feed(req, c, token, fresh = false) {
    if (!signedIn(c)) throw providerError(SIGN_IN, 409);
    if (token) {
      const page = pages.get(token);
      if (!page || page.userId !== req.user.id || page.connectionId !== c.id || page.expires < now()) throw providerError('This page expired. Refresh your Home feed.', 410);
      return hand(req, c, await browse(req, c, { continuation: page.next }));
    }
    const key = `${c.id}:${createHash('sha256').update(c.config.homeRefreshToken).digest('hex')}`;
    let kept = firstPages.get(key);
    if (!kept || fresh || kept.expires < now()) {
      if (firstPages.size >= 200) firstPages.delete(firstPages.keys().next().value);
      kept = { expires: now() + FIRST_PAGE_MS, promise: browse(req, c, { browseId: 'FEwhat_to_watch' }) };
      firstPages.set(key, kept);
      kept.promise.catch(() => { if (firstPages.get(key) === kept) firstPages.delete(key); });
    }
    return hand(req, c, await kept.promise);
  }
  return { start, poll, cancel: (req, c) => { if (flows.get(c.id)?.userId === req.user.id) flows.delete(c.id); }, signOut, feed, signedIn };
}

export function registerYouTubeHome(app, { service, connection, route, art, preferences = () => ({}) }) {
  const root = '/api/youtube/:connectionId/home';
  const own = (req, res, next) => {
    const c = connection(req, req.params.connectionId, 'youtube');
    if (c.shared || req.session?.scope === 'remote') throw providerError('Only the owner of this YouTube connection can use its Home feed.', 403);
    res.locals.youtube = c;
    next();
  };
  const limit = rateLimit({ windowMs: 15 * 60_000, limit: 10, keyGenerator: req => req.user.id, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many YouTube sign-ins. Try again in 15 minutes.' } });
  app.post(`${root}/sign-in`, own, limit, route(async (req, res) => res.status(201).json(await service.start(req, res.locals.youtube))));
  app.post(`${root}/sign-in/poll`, own, route(async (req, res) => res.json(await service.poll(req, res.locals.youtube))));
  app.delete(`${root}/sign-in`, own, route(async (req, res) => {
    if (req.query.cancel === '1') service.cancel(req, res.locals.youtube); else await service.signOut(req, res.locals.youtube);
    res.json({ ok: true });
  }));
  app.get(root, own, route(async (req, res) => {
    const c = res.locals.youtube, { items, nextPageToken } = await service.feed(req, c, String(req.query.pageToken || '').slice(0, 100), req.query.refresh === '1');
    const hideShorts = !!preferences(req)?.hideYouTubeShorts;
    res.json({ nextPageToken, items: items.filter(item => !(hideShorts && item.contentKind === 'short')).map(({ poster, ...item }) => ({ ...item, connectionId: c.id, poster: art(req, c, poster) })) });
  }));
}
