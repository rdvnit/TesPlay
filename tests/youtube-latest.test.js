import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { registerYouTubeBrowser, LATEST_CHANNELS_PER_REFRESH, LATEST_REFRESH_MS } from '../server/youtube-browser.js';
import { registerProviderRoutes } from '../server/providers.js';
import { encryptJSON, decryptJSON } from '../server/security.js';

const channelId = (n) => 'UC' + String(n).padStart(22, '0');
const videoId = (channel, n) => (channel.slice(-8) + 'v' + n).padStart(11, 'x');

function harness({ subscriptions = 30, hideYouTubeShorts = false, account = async () => null, failing = () => false } = {}) {
  const routes = {}, calls = [];
  let time = 1_000_000, hide = hideYouTubeShorts;
  const request = async (_req, c, path, params) => {
    calls.push({ path, params });
    if (path === 'subscriptions') {
      const page = Number(params.pageToken || 0), ids = Array.from({ length: subscriptions }, (_, i) => channelId(i)).slice(page * 50, page * 50 + 50);
      return { items: ids.map((id) => ({ snippet: { resourceId: { channelId: id } } })), nextPageToken: page * 50 + 50 < subscriptions ? String(page + 1) : undefined };
    }
    if (path === 'playlistItems') {
      const channel = 'UC' + params.playlistId.slice(2);
      if (failing(channel)) throw Object.assign(new Error('quotaExceeded'), { status: 403 });
      const n = Number(channel.slice(-4));
      return { items: [0, 1].map((k) => ({ contentDetails: { videoId: videoId(channel, k), videoPublishedAt: new Date(Date.UTC(2026, 10, 1 + (n % 28), k)).toISOString() }, snippet: { title: `Channel ${n} video ${k}`, channelId: channel, thumbnails: {} } })) };
    }
    if (path === 'videos') {
      assert.ok(params.id.split(',').length <= 50, 'videos.list takes 50 IDs per call');
      return { items: params.id.split(',').map((id) => ({ id, contentDetails: { duration: id.endsWith('v0') ? 'PT59S' : 'PT10M' } })) };
    }
    throw new Error('Unexpected ' + path);
  };
  registerYouTubeBrowser({ get: (path, handler) => { routes[path] = handler; } }, {
    connection: (_req, id) => ({ id, type: 'youtube', config: { authMode: 'oauth', accessToken: 'token' } }),
    request, route: (fn) => fn, art: () => undefined, cached: (_key, get) => get(), cacheKey: (c) => c.id, library: () => ({ progress: [] }),
    account, preferences: () => ({ hideYouTubeShorts: hide }), now: () => time,
  });
  const latest = async (connectionId = 'yt') => {
    let body;
    await routes['/api/youtube/:connectionId/latest']({ params: { connectionId }, query: {} }, { json: (value) => { body = value; } });
    return body;
  };
  return { latest, calls, advance: (ms) => { time += ms; }, setHide: (value) => { hide = value; } };
}

test('latest uploads read a bounded number of channels per refresh, oldest-read first, cached for 15 minutes', async () => {
  const h = harness({ subscriptions: 60 });
  const first = await h.latest();
  const read = (calls) => calls.filter((c) => c.path === 'playlistItems').map((c) => c.params.playlistId);
  assert.equal(read(h.calls).length, LATEST_CHANNELS_PER_REFRESH);
  assert.equal(first.totalChannels, 60);
  assert.equal(first.channelsRead, LATEST_CHANNELS_PER_REFRESH);
  assert.equal(first.basis, 'subscriptions');
  assert.ok(first.items.length > 0 && first.items.length <= 60);
  assert.ok(first.items.every((item, i, all) => i === 0 || all[i - 1].publishedAt >= item.publishedAt), 'newest first');
  assert.equal(h.calls.filter((c) => c.path === 'subscriptions').length, 2, 'all subscription pages');

  const before = h.calls.length;
  await h.latest();
  assert.equal(h.calls.length, before, 'served from the cache');

  h.advance(LATEST_REFRESH_MS);
  await h.latest();
  const second = read(h.calls.slice(before));
  assert.equal(second.length, LATEST_CHANNELS_PER_REFRESH);
  assert.ok(second.every((playlist) => !read(h.calls.slice(0, before)).includes(playlist)), 'channels not yet read come first');
  assert.ok(second.every((playlist) => /^UU/.test(playlist)), 'uploads playlists, no channels.list calls');

  h.advance(LATEST_REFRESH_MS);
  const third = await h.latest();
  assert.equal(third.channelsRead, 60);
});

test('Shorts follow the account setting; unknown durations stay; quota errors serve the last list', async () => {
  let broken = false;
  const h = harness({ subscriptions: 3, failing: () => broken });
  const shown = await h.latest();
  assert.equal(shown.items.length, 6);
  assert.equal(shown.hiddenShorts, false);
  assert.equal(shown.items.find((item) => item.id.endsWith('v0')).duration, 59);
  h.setHide(true);
  const hidden = await h.latest();
  assert.equal(hidden.hiddenShorts, true);
  assert.deepEqual(hidden.items.map((item) => item.duration), [600, 600, 600]);

  broken = true;
  h.advance(LATEST_REFRESH_MS);
  const stale = await h.latest();
  assert.equal(stale.stale, true);
  assert.equal(stale.items.length, 3);
  const asked = h.calls.length;
  h.advance(30_000);
  assert.equal((await h.latest()).stale, true);
  assert.equal(h.calls.length, asked, 'no retry within a minute of a failure');
  broken = false; h.advance(30_000);
  assert.equal((await h.latest()).stale, false);

  const empty = harness({ subscriptions: 2, failing: () => true });
  await assert.rejects(empty.latest(), { status: 403 });
  await assert.rejects(empty.latest(), { status: 403 }, 'the failure is repeated without asking Google');
  assert.equal(empty.calls.filter((c) => c.path === 'subscriptions').length, 1);
});

test('a signed-in Google account token unlocks the feed and keys its cache', async () => {
  const tokens = { a: { accessToken: 'token-a', accountId: 'google-a' }, b: { accessToken: 'token-b', accountId: 'google-b' } };
  let who = 'a';
  const routes = {}, seen = [];
  registerYouTubeBrowser({ get: (path, handler) => { routes[path] = handler; } }, {
    connection: (_req, id) => ({ id, type: 'youtube', config: { authMode: 'apiKey', apiKey: 'public' } }),
    request: async (_req, _c, path) => { seen.push(`${who}:${path}`); return { items: [] }; },
    route: (fn) => fn, art: () => undefined, cached: (_key, get) => get(), cacheKey: (c) => c.id, library: () => ({ progress: [] }),
    account: async () => tokens[who] || null,
  });
  const call = async (path) => { let body; await routes[path]({ params: { connectionId: 'yt' }, query: {} }, { json: (value) => { body = value; } }); return body; };
  await call('/api/youtube/:connectionId/latest');
  who = 'b'; await call('/api/youtube/:connectionId/latest');
  who = 'a'; await call('/api/youtube/:connectionId/latest');
  assert.deepEqual(seen, ['a:subscriptions', 'b:subscriptions'], 'one cache per Google account');
  who = 'none';
  await assert.rejects(call('/api/youtube/:connectionId/latest'), { status: 409 });
  await assert.rejects(call('/api/youtube/:connectionId/subscriptions'), { status: 409 });
});

test('YouTube playback passes size, screen and audio choices to the resolver and returns the size menu', async (t) => {
  const key = randomBytes(32), received = [];
  const app = express();
  app.use((req, _res, next) => { req.user = { id: 'owner' }; req.session = { id: 'session' }; next(); });
  const connections = new Map([['1', { id: '1', type: 'youtube', name: 'YouTube', config: { authMode: 'apiKey', apiKey: 'secret' } }]]);
  registerProviderRoutes(app, {
    sealMedia: (value) => Buffer.from(encryptJSON(value, key, 'media-resource:v1'), 'base64').toString('base64url'),
    openMedia: (token) => decryptJSON(Buffer.from(token, 'base64url').toString('base64'), key, 'media-resource:v1'),
    getProfileId: () => 'p1', getConnection: (_req, id) => connections.get(id), saveConnection: () => {},
    playerPreferences: () => ({ audioLanguage: 'nl' }),
  }, { resolveYouTube: async (id, _signal, options) => {
    received.push(options);
    return { video: { url: 'https://rr1---sn-test.googlevideo.com/videoplayback?itag=136', headers: {} }, audio: { url: 'https://rr1---sn-test.googlevideo.com/videoplayback?itag=140', headers: {} }, isLive: false,
      sizes: [{ height: 1080, fps: 30 }, { height: 720, fps: 30 }], picture: { height: 720, fps: 30, codec: 'avc1' } };
  } });
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api`;

  const playback = await (await fetch(`${base}/playback?connectionId=1&itemId=abcdefghijk&kind=video&height=720&screenProfile=older&codecs=vp9`)).json();
  assert.deepEqual(received[0], { height: 720, maxHeight: undefined, screenProfile: 'older', codecs: ['vp9'], audioLanguage: 'nl', subtitleLanguage: undefined });
  assert.deepEqual(playback.youtubeSizes, [{ height: 1080, fps: 30 }, { height: 720, fps: 30 }]);
  assert.deepEqual(playback.youtubePicture, { height: 720, fps: 30, codec: 'avc1' });
  assert.equal(playback.youtubeHeight, 720);
  const linked = await (await fetch(`${base}/youtube/resolve/abcdefghijk?maxHeight=1080&audioLanguage=en`)).json();
  assert.equal(linked.youtubeHeight, undefined);
  assert.deepEqual(received[1], { height: undefined, maxHeight: 1080, screenProfile: undefined, codecs: [], audioLanguage: 'en', subtitleLanguage: undefined });
  assert.equal((await fetch(`${base}/playback?connectionId=1&itemId=abcdefghijk&kind=video&height=2160`)).status, 400);
});
