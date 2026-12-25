import { createHash } from 'node:crypto';
import { addAbortSignal } from 'node:stream';
import { rateLimit } from 'express-rate-limit';
import { readBytes, requestRemote } from './media.js';
import { validateYouTubeId } from './youtube.js';

const SITE = 'https://sponsor.ajay.app';
const CATEGORIES = ['sponsor', 'selfpromo'];
const FOUND_MS = 60 * 60_000, FAILED_MS = 60_000;
const MAX_VIDEOS = 500, MAX_SEGMENTS = 100, MAX_BYTES = 4 * 1024 * 1024, TIMEOUT_MS = 4000;

export function sponsorSegments(answer, videoId) {
  if (!Array.isArray(answer)) throw new Error('Unexpected answer.');
  const listed = answer.find(entry => entry?.videoID === videoId)?.segments;
  const parts = (Array.isArray(listed) ? listed : []).flatMap(part => {
    const [start, end] = Array.isArray(part?.segment) ? part.segment : [];
    if (part?.actionType !== 'skip' || !CATEGORIES.includes(part.category) || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 1) return [];
    return [{ kind: 'sponsor', category: part.category, start, end }];
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (last && part.start <= last.end) last.end = Math.max(last.end, part.end);
    else merged.push(part);
  }
  return merged.slice(0, MAX_SEGMENTS);
}

export function createSponsorBlock({ request = requestRemote, now = Date.now, timeout = TIMEOUT_MS } = {}) {
  const cache = new Map(), flights = new Map();
  async function ask(videoId) {
    const url = new URL(`/api/skipSegments/${createHash('sha256').update(videoId).digest('hex').slice(0, 4)}`, SITE);
    url.searchParams.set('categories', JSON.stringify(CATEGORIES));
    url.searchParams.set('actionTypes', '["skip"]');
    const signal = AbortSignal.timeout(timeout);
    const response = await request(url, { headers: { Accept: 'application/json' }, allowedPrivateHosts: [], timeout, signal });
    if (response.statusCode !== 200) {
      response.resume();
      if (response.statusCode === 404) return [];
      throw new Error('SponsorBlock did not answer.');
    }
    return sponsorSegments(JSON.parse((await readBytes(addAbortSignal(signal, response), MAX_BYTES)).toString('utf8')), videoId);
  }
  async function load(videoId) {
    const record = await ask(videoId).then(segments => ({ segments, life: FOUND_MS }), () => ({ segments: [], life: FAILED_MS }));
    cache.delete(videoId);
    if (cache.size >= MAX_VIDEOS) cache.delete(cache.keys().next().value);
    cache.set(videoId, { segments: record.segments, expires: now() + record.life });
    return record.segments;
  }
  return async function segments(videoId) {
    const kept = cache.get(videoId);
    if (kept?.expires > now()) return kept.segments;
    if (!flights.has(videoId)) flights.set(videoId, load(videoId).finally(() => flights.delete(videoId)));
    return flights.get(videoId);
  };
}

export function registerSponsorBlock(app, { route, ...options }) {
  const segments = createSponsorBlock(options);
  const limit = rateLimit({ windowMs: 60000, limit: 30, keyGenerator: req => req.user.id, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many YouTube requests. Try again in a minute.' } });
  app.get('/api/youtube/skips/:videoId', limit, route(async (req, res) => res.json({ segments: await segments(validateYouTubeId(req.params.videoId)) })));
}
