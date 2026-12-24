import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createYouTubeHome, homePage, registerYouTubeHome } from '../server/youtube-home.js';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const tile = (id, title, { lines = ['Channel', '9.7K views', '3 days ago'], length = '12:34', style = 'DEFAULT', type = 'VIDEO' } = {}) => ({ tileRenderer: {
  contentId: id, contentType: `TILE_CONTENT_TYPE_${type}`,
  header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: `//i.ytimg.com/vi/${id}/small.jpg`, width: 100 }, { url: `https://i.ytimg.com/vi/${id}/big.jpg`, width: 900 }] }, thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: length }, style } }] } },
  metadata: { tileMetadataRenderer: { title: { simpleText: title }, lines: lines.map(text => ({ lineRenderer: { items: [{ lineItemRenderer: { text: { runs: [{ text }] } } }] } })) } },
  onLongPressCommand: { menu: { browseEndpoint: { browseId: 'UC' + 'a'.repeat(22) } } },
} });
const answer = (tiles, next) => ({ contents: { shelf: { items: tiles } }, ...(next ? { continuations: [{ nextContinuationData: { continuation: next } }] } : {}) });

test('the TV answer becomes videos with length, channel, date and live state', () => {
  const page = homePage(answer([tile('aaaaaaaaaaa', 'First'), tile('aaaaaaaaaaa', 'Again'), tile('bbbbbbbbbbb', 'Live now', { style: 'LIVE', length: 'LIVE', lines: ['News', '20 watching'] }),
    tile('ccccccccccc', 'Later', { style: 'UPCOMING' }), tile('ddddddddddd', 'Quick', { type: 'SHORTS' }), tile('PLxxxxxxxxxxxx', 'A playlist', { type: 'PLAYLIST' })], 'token-2'), NOW);
  assert.deepEqual(page.items.map(i => [i.id, i.title, i.contentKind]), [['aaaaaaaaaaa', 'First', undefined], ['bbbbbbbbbbb', 'Live now', 'live'], ['ddddddddddd', 'Quick', 'short']]);
  assert.equal(page.items[0].duration, 754);
  assert.equal(page.items[0].subtitle, 'Channel');
  assert.equal(page.items[0].publishedAt, '2026-12-21T12:00:00.000Z');
  assert.equal(page.items[0].poster, 'https://i.ytimg.com/vi/aaaaaaaaaaa/big.jpg');
  assert.equal(page.items[0].channelId, 'UC' + 'a'.repeat(22));
  assert.equal(page.next, 'token-2');
});

async function fixture(t, { shared = false } = {}) {
  let time = NOW;
  const state = { approved: false, expired: false, revoked: false, empty: false, calls: [] };
  const connection = { id: 'yt', type: 'youtube', shared, config: {} };
  const service = createYouTubeHome({ now: () => time, log: {}, getConnection: () => connection, saveConfig: (_req, c, patch) => { connection.config = { ...connection.config, ...patch }; },
    request: async (path, { body, token } = {}) => {
      state.calls.push({ path, body, token });
      const json = (value, status = 200) => ({ status, text: JSON.stringify(value) });
      if (path === '/tv') return { status: 200, text: '<script id="base-js" src="/s/tv.js" nonce="x"></script>' };
      if (path === '/s/tv.js') return { status: 200, text: 'var a={clientId:"tv-client",b:"tv-secret"}' };
      if (path === '/o/oauth2/device/code') return json({ device_code: 'device', user_code: 'ABCD-EFGH', interval: 5, expires_in: 1800 });
      if (path === '/o/oauth2/token') {
        if (body.grant_type === 'refresh_token') return state.revoked ? json({ error: 'invalid_grant' }, 400) : json({ access_token: 'renewed', expires_in: 3600 });
        return state.approved ? json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }) : json({ error: 'authorization_pending' }, 428);
      }
      if (path.startsWith('/youtubei/')) {
        if (state.expired && token === 'access') return json({ error: { status: 'UNAUTHENTICATED' } }, 401);
        if (state.empty) return json({});
        return json(body.continuation ? answer([tile('eeeeeeeeeee', 'Page two')]) : answer([tile('aaaaaaaaaaa', 'First')], 'secret-continuation'));
      }
      return json({});
    } });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: String(req.headers['x-user'] || 'owner') }; req.session = { scope: req.headers['x-scope'] }; next(); });
  registerYouTubeHome(app, { service, connection: () => connection, route: fn => fn, art: (_req, _c, url) => `/art?${url}` });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => server.close());
  const call = async (path = '', method = 'GET', headers = {}) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/youtube/yt/home${path}`, { method, headers }); return { status: r.status, data: await r.json() }; };
  return { state, connection, call, advance: ms => { time += ms; } };
}

test('phone sign-in stores the tokens on the server and opens the feed page by page', async t => {
  const f = await fixture(t);
  assert.equal((await f.call()).status, 409);
  const started = await f.call('/sign-in', 'POST');
  assert.equal(started.status, 201);
  assert.equal(started.data.userCode, 'ABCD-EFGH');
  assert.ok(!JSON.stringify(started.data).includes('tv-secret') && !JSON.stringify(started.data).includes('"device"'));
  assert.equal((await f.call('/sign-in/poll', 'POST')).data.status, 'pending');
  f.advance(6000); assert.equal((await f.call('/sign-in/poll', 'POST')).data.status, 'pending');
  f.state.approved = true;
  f.advance(6000); assert.deepEqual((await f.call('/sign-in/poll', 'POST')).data, { status: 'ok' });
  assert.equal(f.connection.config.homeRefreshToken, 'refresh');
  const first = await f.call();
  assert.equal(first.data.items[0].connectionId, 'yt');
  assert.match(first.data.items[0].poster, /^\/art\?/);
  assert.ok(!JSON.stringify(first.data).includes('secret-continuation'));
  const asked = f.state.calls.length;
  await f.call(); assert.equal(f.state.calls.length, asked);
  const second = await f.call(`?pageToken=${first.data.nextPageToken}`);
  assert.deepEqual([second.data.items[0].title, second.data.nextPageToken], ['Page two', null]);
  assert.equal((await f.call(`?pageToken=${first.data.nextPageToken}`, 'GET', { 'x-user': 'other' })).status, 410);
  f.state.expired = true;
  assert.equal((await f.call('?refresh=1')).status, 200);
  assert.equal(f.connection.config.homeAccessToken, 'renewed');
  f.state.empty = true;
  const changed = await f.call('?refresh=1');
  assert.equal(changed.status, 502); assert.match(changed.data.error, /subscriptions still work/);
  f.advance(2 * 3600_000); f.state.revoked = true;
  assert.equal((await f.call('?refresh=1')).status, 409);
  await f.call('/sign-in', 'DELETE');
  assert.equal(f.connection.config.homeRefreshToken, null);
});

test('a shared connection and a phone remote never see the owner\'s Home feed', async t => {
  assert.equal((await (await fixture(t, { shared: true })).call()).status, 403);
  assert.equal((await (await fixture(t)).call('', 'GET', { 'x-scope': 'remote' })).status, 403);
});
