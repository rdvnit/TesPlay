import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConnection } from '../server/connection-routes.js';
import { appFixture } from './helpers/app-fixture.js';

const HOST = 'http://10.20.30.30:8096';
const USER = 'e'.repeat(32), TOKEN = 'emby-secret-access-token';
const items = {
  101: { Id: '101', Name: 'Synthetic Emby Film', Type: 'Movie', ProductionYear: 2023, ImageTags: { Primary: 'p1' }, UserData: { PlaybackPositionTicks: 0 }, OfficialRating: 'PG-13' },
  202: { Id: '202', Name: 'Synthetic Emby Show', Type: 'Series', ImageTags: { Primary: 'p2' }, UserData: {} },
  203: { Id: '203', Name: 'Pilot', Type: 'Episode', SeriesId: '202', SeriesName: 'Synthetic Emby Show', ParentIndexNumber: 1, IndexNumber: 1, UserData: {} },
};
const source = { Id: 'mediasource_101', Container: 'mkv', MediaStreams: [{ Type: 'Video', Codec: 'hevc', Height: 1080, Index: 0 }, { Type: 'Audio', Codec: 'ac3', Index: 1, IsDefault: true },
  { Type: 'Subtitle', Codec: 'srt', IsTextSubtitleStream: true, Index: 2, Language: 'nld', DisplayTitle: 'Nederlands' }] };

function emby(state) {
  return async (url, options) => {
    assert.equal(url.origin, HOST);
    const auth = options.headers?.['X-Emby-Authorization'] || '';
    assert.match(auth, /^MediaBrowser Client="TesPlay", Device="TesPlay", DeviceId="[a-f0-9]{32}"/, `X-Emby-Authorization on ${url.pathname}`);
    const p = url.pathname, q = url.searchParams;
    if (p === '/Users/AuthenticateByName') return { AccessToken: TOKEN, User: { Id: USER }, ServerId: 'emby-1' };
    assert.equal(options.headers['X-Emby-Token'], TOKEN);
    state.calls.push(`${options.method || 'GET'} ${p}`);
    if (p === '/Items') {
      if (q.get('ids')) { const x = items[q.get('ids')]; return { Items: x ? [{ ...x, ...(q.get('fields')?.includes('MediaSources') ? { MediaSources: [source] } : {}) }] : [] }; }
      const types = (q.get('includeItemTypes') || '').split(',');
      const found = Object.values(items).filter(x => types.includes(x.Type));
      return { Items: found, TotalRecordCount: found.length };
    }
    if (p === '/Shows/202/Episodes') return { Items: [items[203]] };
    if (p.startsWith('/Sessions/Playing') || p.startsWith(`/Users/${USER}/FavoriteItems/`)) return '';
    throw new Error(`Unexpected synthetic request ${p}`);
  };
}

test('Emby connects with a username and password and plays the original file, or its own transcoder when allowed', async t => {
  assert.equal(validateConnection({ type: 'emby', config: { url: HOST } }).type, 'emby');
  assert.throws(() => validateConnection({ type: 'emby', config: {} }), /Emby server address/);
  const state = { calls: [] };
  const f = await appFixture(t, emby(state));
  const created = await f.request('/connections', { type: 'emby', name: 'Lounge', config: { url: HOST, username: 'viewer', password: 'right' } });
  assert.equal(created.status, 201, created.raw);
  const id = created.data.connection.id;
  const movies = await f.request(`/catalog?connectionId=${id}&kind=movie`);
  assert.deepEqual(movies.data.items.map(i => [i.id, i.title, i.providerType, i.contentRating]), [['101', 'Synthetic Emby Film', 'emby', 'PG-13']]);
  const episodes = await f.request(`/catalog?connectionId=${id}&parentId=202`);
  assert.deepEqual(episodes.data.items.map(i => i.title), ['Pilot']);
  f.resources.length = 0;
  const original = await f.request(`/playback?connectionId=${id}&itemId=101&kind=movie`);
  assert.deepEqual([original.data.type, original.data.directPlay], ['video', true], original.raw);
  const file = new URL(f.resources.find(x => x.kind === 'video').url);
  assert.deepEqual([file.pathname, file.searchParams.get('static')], ['/Videos/101/stream', 'true']);
  assert.equal((await f.request('/settings', { preferences: { plexDirectPlay: false } }, 'PATCH')).status, 200);
  f.resources.length = 0;
  const play = await f.request(`/playback?connectionId=${id}&itemId=101&kind=movie`);
  assert.equal(play.status, 200, play.raw);
  assert.equal(play.data.provider, 'emby'); assert.equal(play.data.type, 'hls');
  assert.match(play.data.message, /^Emby is converting/);
  assert.ok(!play.raw.includes(TOKEN));
  const hls = new URL(f.resources.find(x => x.kind === 'hls').url);
  assert.equal(hls.pathname, '/Videos/101/master.m3u8'); assert.equal(hls.searchParams.get('mediaSourceId'), 'mediasource_101');
  assert.ok(f.resources.some(x => x.kind === 'subtitle' && x.url.endsWith('/Videos/101/mediasource_101/Subtitles/2/Stream.vtt')));
  assert.equal(f.resources.find(x => x.kind === 'hls').headers['X-Emby-Token'], TOKEN);
  assert.ok(!f.resources.some(x => x.headers?.Authorization), 'Emby gets only X-Emby headers');
  const fav = await f.request('/library/favorites', { item: movies.data.items[0] });
  assert.equal(fav.status, 200, fav.raw);
  assert.ok(state.calls.includes(`POST /Users/${USER}/FavoriteItems/101`));
  assert.equal((await f.request(`/playback?connectionId=${id}&itemId=../etc&kind=movie`)).status, 400);
  assert.equal((await f.request('/emby/quickconnect', {})).status, 404, 'Emby has no Quick Connect');
});
