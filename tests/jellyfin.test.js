import test from 'node:test';
import assert from 'node:assert/strict';
import { validateJellyfinConfig } from '../server/jellyfin.js';
import { validateConnection } from '../server/connection-routes.js';
import { appFixture } from './helpers/app-fixture.js';

const HOST = 'http://10.20.30.20:8096';
const MOVIE = 'a'.repeat(32), SHOW = 'b'.repeat(32), EP1 = 'c'.repeat(32), EP2 = 'd'.repeat(32), USER = 'e'.repeat(32), BOXSET = '9'.repeat(32);
const TOKEN = 'jf-secret-access-token';
const stream = (extra = {}) => ({ Id: 'f'.repeat(32), Container: 'mov,mp4,m4a,3gp,3g2,mj2', Bitrate: 6_000_000, MediaStreams: [
  { Type: 'Video', Codec: 'h264', Height: 1080, Index: 0 }, { Type: 'Audio', Codec: 'aac', IsDefault: true, Index: 1 },
  { Type: 'Subtitle', Codec: 'subrip', IsTextSubtitleStream: true, Index: 2, Language: 'eng', DisplayTitle: 'English' }], ...extra });
const items = {
  [MOVIE]: { Id: MOVIE, Name: 'Synthetic Film', Type: 'Movie', ProductionYear: 2024, RunTimeTicks: 60_000_000_000, ImageTags: { Primary: 'p1' },
    BackdropImageTags: ['b1'], UserData: { PlaybackPositionTicks: 300_000_000, Played: false }, Overview: 'An <b>invented</b> film.' },
  [SHOW]: { Id: SHOW, Name: 'Synthetic Show', Type: 'Series', ImageTags: { Primary: 'p2' }, UserData: { UnplayedItemCount: 2 } },
  [EP1]: { Id: EP1, Name: 'Pilot', Type: 'Episode', SeriesId: SHOW, SeriesName: 'Synthetic Show', ParentIndexNumber: 1, IndexNumber: 1, SeriesPrimaryImageTag: 'p2', UserData: {} },
  [EP2]: { Id: EP2, Name: 'Second', Type: 'Episode', SeriesId: SHOW, SeriesName: 'Synthetic Show', ParentIndexNumber: 1, IndexNumber: 2, UserData: {} },
  [BOXSET]: { Id: BOXSET, Name: 'Synthetic Collection', Type: 'BoxSet', ImageTags: { Primary: 'p3' } },
};

function jellyfin(state = {}) {
  state.logins = 0; state.media = state.media || stream(); state.quick = state.quick || { authenticated: false };
  return async (url, options) => {
    assert.equal(url.origin, HOST);
    assert.deepEqual(options.allowedPrivateHosts, ['10.20.30.20']);
    const auth = options.headers?.Authorization || '';
    assert.match(auth, /^MediaBrowser Client="TesPlay", Device="TesPlay", DeviceId="[a-f0-9]{32}", Version="[^"]+"/);
    const p = url.pathname, q = url.searchParams;
    if (p === '/Users/AuthenticateByName') {
      state.logins++; await new Promise(resolve => setTimeout(resolve, 20));
      const body = JSON.parse(options.body);
      if (body.Pw !== 'right') throw Object.assign(new Error('Provider returned HTTP 401.'), { status: 400 });
      return { AccessToken: TOKEN, User: { Id: USER }, ServerId: 'server-1' };
    }
    if (p === '/QuickConnect/Initiate') return { Secret: 'quick-secret-value', Code: '123456' };
    if (p === '/QuickConnect/Connect') { assert.equal(q.get('secret'), 'quick-secret-value'); return { Authenticated: state.quick.authenticated }; }
    if (p === '/Users/AuthenticateWithQuickConnect') { assert.equal(JSON.parse(options.body).Secret, 'quick-secret-value'); return { AccessToken: TOKEN, User: { Id: USER }, ServerId: 'server-1' }; }
    assert.ok(auth.endsWith(`Token="${TOKEN}"`), `missing token for ${p}`);
    if (p === '/Items') {
      if (q.get('ids')) {
        const x = items[q.get('ids')];
        return { Items: x ? [{ ...x, ...(q.get('fields')?.includes('MediaSources') ? { MediaSources: [state.media] } : {}) }] : [], TotalRecordCount: x ? 1 : 0 };
      }
      assert.equal(q.get('userId'), USER);
      if (q.get('parentId') === BOXSET) return { Items: [items[MOVIE], items[SHOW], items[EP1]], TotalRecordCount: 3 };
      const types = (q.get('includeItemTypes') || '').split(',');
      const found = Object.values(items).filter(x => types.includes(x.Type) && (!q.get('searchTerm') || x.Name.toLowerCase().includes(q.get('searchTerm').toLowerCase())));
      return { Items: found.slice(Number(q.get('startIndex') || 0), Number(q.get('startIndex') || 0) + Number(q.get('limit') || 100)), TotalRecordCount: found.length };
    }
    if (p === `/Shows/${SHOW}/Episodes`) return { Items: [items[EP2], items[EP1]] };
    if (p.startsWith('/Sessions/Playing') || p.startsWith('/UserFavoriteItems/')) return '';
    throw new Error(`Unexpected synthetic request ${options.method || 'GET'} ${p}`);
  };
}
async function connected(t, state = {}) {
  const f = await appFixture(t, jellyfin(state));
  const created = await f.request('/connections', { type: 'jellyfin', name: 'Den', config: { url: HOST + '/', username: 'viewer', password: 'right' } });
  assert.equal(created.status, 201, created.raw);
  return { ...f, id: created.data.connection.id };
}

test('Jellyfin config validation is network-free and normalizes the server address', () => {
  assert.equal(validateJellyfinConfig({ url: ' http://192.168.1.20:8096/jellyfin/ ' }).url, 'http://192.168.1.20:8096/jellyfin');
  for (const url of ['', 'ftp://host', 'http://user:pass@host', 'http://169.254.169.254', 'http://localhost:8096', 'http://host/?a=1', 42])
    assert.throws(() => validateJellyfinConfig({ url }), { status: 400 });
  assert.throws(() => validateJellyfinConfig({ url: HOST, password: 7 }), { status: 400 });
  assert.throws(() => validateConnection({ type: 'jellyfin', config: {} }), { status: 400 });
  assert.equal(validateConnection({ type: 'jellyfin', config: { url: HOST } }).type, 'jellyfin');
});

test('generic form credentials become one token, the password is cleared and nothing secret is returned', async t => {
  const f = await connected(t);
  const tested = await Promise.all([f.request(`/connections/${f.id}/test`, {}), f.request(`/catalog?connectionId=${f.id}&kind=movie`)]);
  assert.deepEqual(tested.map(r => r.status), [200, 200]);
  assert.equal(f.calls.filter(c => c.url.pathname === '/Users/AuthenticateByName').length, 1);
  const saved = f.store.visibleConnection(f.owner.id, f.id).config;
  assert.equal(saved.accessToken, TOKEN); assert.equal(saved.userId, USER); assert.equal(saved.password, '');
  const config = await f.request(`/connections/${f.id}/config`);
  assert.ok(!config.raw.includes(TOKEN));
  await f.request(`/connections/${f.id}`, { config: { password: 'other' } }, 'PUT');
  assert.equal(f.store.visibleConnection(f.owner.id, f.id).config.accessToken, null);
  const rejected = await f.request(`/connections/${f.id}/test`, {});
  assert.equal(rejected.status, 400); assert.match(rejected.data.error, /did not accept/);
});

test('catalog lists folders, movies, series, search and episodes with proxied artwork only', async t => {
  const f = await connected(t);
  const root = await f.request(`/catalog?connectionId=${f.id}`);
  assert.deepEqual(root.data.items.map(i => i.id), ['jellyfin:resume', 'jellyfin:movies', 'jellyfin:series', 'jellyfin:favorites', 'jellyfin:collections']);
  const movies = await f.request(`/catalog?connectionId=${f.id}&parentId=jellyfin:movies`);
  const [movie] = movies.data.items;
  assert.equal(movie.type, 'movie'); assert.equal(movie.year, '2024'); assert.equal(movie.duration, 6000); assert.equal(movie.resumeSeconds, 30);
  assert.equal(movie.description, 'An invented film.');
  assert.match(movie.poster, /^\/api\/media\/a_/); assert.match(movie.backdrop, /^\/api\/media\/a_/);
  const art = f.resources.find(r => r.kind === 'artwork');
  assert.equal(art.url, `${HOST}/Items/${MOVIE}/Images/Primary?maxHeight=600&tag=p1`);
  assert.deepEqual(art.headers, {});
  const series = await f.request(`/catalog?connectionId=${f.id}&kind=series`);
  assert.deepEqual(series.data.items.map(i => [i.type, i.id]), [['series', SHOW]]);
  const search = await f.request(`/catalog?connectionId=${f.id}&kind=all&q=pilot&recursive=1`);
  assert.deepEqual(search.data.items.map(i => i.id), [EP1]);
  const episodes = await f.request(`/episodes?connectionId=${f.id}&itemId=${SHOW}&kind=series`);
  assert.deepEqual(episodes.data.items.map(i => [i.id, i.seasonNumber, i.episodeNumber, i.seriesId]), [[EP1, 1, 1, SHOW], [EP2, 1, 2, SHOW]]);
  const next = await f.request(`/episodes/next?connectionId=${f.id}&itemId=${EP1}&kind=episode`);
  assert.equal(next.data.item.id, EP2);
  for (const r of [root, movies, series, search, episodes]) assert.ok(!r.raw.includes(TOKEN) && !r.raw.includes(HOST));
  assert.equal((await f.request(`/catalog?connectionId=${f.id}&parentId=../../Users`)).status, 400);
});

test('playback streams H.264/AAC MP4 directly and asks Jellyfin for capped H.264/AAC HLS otherwise', async t => {
  const state = {};
  const f = await connected(t, state);
  const play = async (query = '') => {
    f.resources.length = 0;
    const r = await f.request(`/playback?connectionId=${f.id}&itemId=${MOVIE}&kind=movie${query}`);
    assert.equal(r.status, 200, r.raw);
    assert.ok(!r.raw.includes(TOKEN) && !r.raw.includes(HOST));
    const main = f.resources.find(x => x.kind === 'video' || x.kind === 'hls');
    return { body: r.data, url: new URL(main.url), resource: main };
  };
  let r = await play();
  assert.equal(r.body.type, 'video'); assert.equal(r.body.provider, 'jellyfin'); assert.equal(r.body.resumeSeconds, 30);
  assert.equal(r.url.pathname, `/Videos/${MOVIE}/stream`); assert.equal(r.url.searchParams.get('static'), 'true');
  assert.ok(r.resource.headers.Authorization.endsWith(`Token="${TOKEN}"`));
  assert.equal(r.body.subtitles[0].id, 'jellyfin-subtitle-2');
  assert.ok(f.resources.some(x => x.kind === 'subtitle' && x.url.endsWith(`/Subtitles/2/0/Stream.vtt`)));
  const hls = (u, cap) => { assert.equal(u.pathname, `/Videos/${MOVIE}/master.m3u8`); assert.equal(u.searchParams.get('videoCodec'), 'h264');
    assert.equal(u.searchParams.get('audioCodec'), 'aac'); assert.equal(u.searchParams.get('maxHeight'), cap); assert.equal(u.searchParams.get('mediaSourceId'), 'f'.repeat(32));
    assert.match(u.searchParams.get('playSessionId'), /^[a-f0-9]{32}$/); assert.ok(!u.search.includes(TOKEN)); };
  state.media = stream({ Container: 'avi', MediaStreams: [{ Type: 'Video', Codec: 'hevc', Height: 2160 }, { Type: 'Audio', Codec: 'truehd', Index: 1 }] });
  r = await play('&qualityId=720p&transcode=1'); assert.deepEqual([r.body.type, r.body.directPlay], ['video', true], 'nothing is converted while Direct Play only is on');
  assert.deepEqual((await f.request(`/playback/options?connectionId=${f.id}&itemId=${MOVIE}&kind=movie`)).data.qualities, []);
  state.media = stream();
  assert.equal((await f.request('/settings', { preferences: { plexDirectPlay: false } }, 'PATCH')).status, 200);
  r = await play(); assert.deepEqual([r.body.type, r.body.directPlay], ['video', false]);
  r = await play('&qualityId=720p'); assert.equal(r.body.type, 'hls'); hls(r.url, '720');
  state.media = stream({ Container: 'mkv' }); r = await play(); assert.equal(r.body.type, 'video', 'TesPlay reads MKV itself');
  state.media = stream({ Container: 'avi' }); r = await play(); assert.equal(r.body.type, 'hls'); hls(r.url, '1080');
  state.media = stream({ MediaStreams: [{ Type: 'Video', Codec: 'hevc', Height: 1080 }, { Type: 'Audio', Codec: 'aac' }] }); r = await play(); hls(r.url, '1080');
  state.media = stream({ MediaStreams: [{ Type: 'Video', Codec: 'h264', Height: 2160 }, { Type: 'Audio', Codec: 'aac' }] }); r = await play(); hls(r.url, '1080');
  state.media = stream({ MediaStreams: [{ Type: 'Video', Codec: 'h264', Height: 1080 }, { Type: 'Audio', Codec: 'ac3' }] }); r = await play(); hls(r.url, '1080');
  assert.equal((await f.request(`/playback?connectionId=${f.id}&itemId=${MOVIE}&kind=movie&qualityId=4k`)).status, 400);
  state.media = stream();
  const options = await f.request(`/playback/options?connectionId=${f.id}&itemId=${MOVIE}&kind=movie`);
  assert.equal(options.status, 200, options.raw);
  assert.deepEqual(options.data.qualities.map(q => q.id), ['auto', 'original', '1080p', '720p', '480p']);
  assert.deepEqual(options.data.subtitles, [{ id: 'jellyfin-subtitle-2', label: 'English', language: 'eng' }]);
  assert.ok(!options.raw.includes(TOKEN) && !options.raw.includes(HOST));
  assert.equal((await f.request(`/playback?connectionId=${f.id}&itemId=${SHOW}&kind=series`)).status, 400);
  assert.equal((await f.request(`/playback?connectionId=${f.id}&itemId=not-an-id&kind=movie`)).status, 400);
});

test('progress reports start, progress and stop with the playback session, and favorites follow toggles', async t => {
  const state = { media: stream({ Container: 'mkv' }) };
  const f = await connected(t, state);
  await f.request(`/playback?connectionId=${f.id}&itemId=${MOVIE}&kind=movie`);
  const session = new URL(f.resources.find(x => x.kind === 'video').url).searchParams.get('playSessionId');
  const item = { id: MOVIE, connectionId: f.id, type: 'movie', title: 'Synthetic Film', source: 'Den', providerType: 'jellyfin' };
  for (const [seconds, s] of [[10, 'playing'], [20, 'paused'], [40, 'stopped']]) {
    const r = await f.request('/library/progress', { item, seconds, duration: 6000, state: s });
    assert.deepEqual(r.data, { ok: true });
  }
  const reports = f.calls.filter(c => c.url.pathname.startsWith('/Sessions/Playing'));
  assert.deepEqual(reports.map(c => c.url.pathname), ['/Sessions/Playing', '/Sessions/Playing/Progress', '/Sessions/Playing/Stopped']);
  assert.deepEqual(reports.map(c => c.body.PositionTicks), [100_000_000, 200_000_000, 400_000_000]);
  assert.ok(reports.every(c => c.body.PlaySessionId === session && c.body.ItemId === MOVIE && c.body.MediaSourceId === 'f'.repeat(32)));
  assert.deepEqual(reports.slice(0, 2).map(c => c.body.IsPaused), [false, true]);
  await f.request('/library/favorites', { item });
  await f.request('/library/favorites', { item });
  assert.deepEqual(f.calls.filter(c => c.url.pathname.startsWith('/UserFavoriteItems/')).map(c => [c.method, c.url.pathname, c.url.searchParams.get('userId')]),
    [['POST', `/UserFavoriteItems/${MOVIE}`, USER], ['DELETE', `/UserFavoriteItems/${MOVIE}`, USER]]);
});

test('Quick Connect returns only the code, polls, then saves a token-only connection', async t => {
  const state = {};
  const f = await appFixture(t, jellyfin(state));
  const started = await f.request('/jellyfin/quickconnect', { url: HOST, name: 'Lounge' });
  assert.equal(started.status, 200, started.raw);
  assert.equal(started.data.code, '123456');
  assert.ok(!started.raw.includes('quick-secret-value'));
  assert.deepEqual((await f.request('/jellyfin/quickconnect/check', { id: started.data.id })).data, { pending: true });
  state.quick.authenticated = true;
  const done = await f.request('/jellyfin/quickconnect/check', { id: started.data.id });
  assert.equal(done.status, 200, done.raw);
  assert.equal(done.data.connection.type, 'jellyfin'); assert.equal(done.data.connection.name, 'Lounge');
  assert.ok(!done.raw.includes(TOKEN) && !done.raw.includes('quick-secret-value'));
  const saved = f.store.visibleConnection(f.owner.id, done.data.connection.id).config;
  assert.equal(saved.accessToken, TOKEN); assert.equal(saved.url, HOST); assert.match(saved.deviceId, /^[a-f0-9]{32}$/);
  const devices = new Set(f.calls.map(c => /DeviceId="([a-f0-9]+)"/.exec(c.headers.Authorization)[1]));
  assert.deepEqual([...devices], [saved.deviceId]);
  assert.equal((await f.request('/jellyfin/quickconnect/check', { id: started.data.id })).status, 410);
  assert.equal((await f.request('/jellyfin/quickconnect', { url: 'http://localhost:8096' })).status, 400);
});

test('household grants use the real Jellyfin type, not the requested kind', async t => {
  const f = await connected(t);
  const token = f.member([{ connectionId: f.id, kinds: ['movie'], sections: null, categories: null }]);
  assert.equal((await f.request(`/playback?connectionId=${f.id}&itemId=${MOVIE}&kind=movie`, undefined, 'GET', token)).status, 200);
  assert.equal((await f.request(`/playback?connectionId=${f.id}&itemId=${EP1}&kind=movie`, undefined, 'GET', token)).status, 403);
  assert.equal((await f.request(`/catalog?connectionId=${f.id}&kind=series`, undefined, 'GET', token)).status, 403);
  assert.deepEqual((await f.request(`/catalog?connectionId=${f.id}`, undefined, 'GET', token)).data.items.map(i => i.id), ['jellyfin:resume', 'jellyfin:movies', 'jellyfin:favorites', 'jellyfin:collections']);
});

test('collections open as folders of their films and series', async t => {
  const f = await connected(t);
  const boxes = (await f.request(`/catalog?connectionId=${f.id}&parentId=jellyfin:collections`)).data.items;
  assert.deepEqual(boxes.map(i => [i.id, i.title, i.type]), [[`jellyfin:collection:${BOXSET}`, 'Synthetic Collection', 'folder']]);
  assert.match(boxes[0].poster, /^\/api\/media\/a_/);
  const inside = (await f.request(`/catalog?connectionId=${f.id}&parentId=${encodeURIComponent(boxes[0].id)}`)).data.items;
  assert.deepEqual(inside.map(i => i.title), ['Synthetic Film', 'Synthetic Show'], 'films and series only');
});

test('file info describes the first media source without the server address, token or folders', async t => {
  const state = { media: stream({ Path: '/srv/media/Synthetic Film (2024)/Synthetic.Film.2024.mp4', Size: 2_000_000_000 }) };
  const f = await connected(t, state);
  const r = await f.request(`/details/file-info?connectionId=${f.id}&itemId=${MOVIE}&kind=movie`);
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.data.name, 'Synthetic.Film.2024.mp4');
  assert.equal(r.data.container, 'MP4'); assert.equal(r.data.bitrate, 6000); assert.equal(r.data.size, 2_000_000_000); assert.equal(r.data.duration, 6000);
  assert.deepEqual(r.data.subtitles, [{ language: 'English', format: 'SRT' }]);
  assert.deepEqual(r.data.badges, ['HD']);
  assert.ok(!r.raw.includes(TOKEN) && !r.raw.includes(HOST) && !r.raw.includes('/srv/'));
});
