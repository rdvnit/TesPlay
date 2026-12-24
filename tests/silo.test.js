import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConnection } from '../server/connection-routes.js';
import { appFixture } from './helpers/app-fixture.js';

const HOST = 'http://10.20.30.40:8096';
const USER = '46'.repeat(16), TOKEN = 'silo-secret-access-token', SESSION = '7b27d233-28c7-5847-83ac-e53b6bd62943';
const FILM = '02c44413-6b3a-6f4e-8bfc-f21e44431c2f', SOURCE = '03' + '0'.repeat(29) + '1';
const film = { Id: FILM, Name: 'Synthetic Silo Film', Type: 'Movie', ProductionYear: 2020, UserData: { PlaybackPositionTicks: 0 } };
const source = { Id: SOURCE, Container: 'mkv', Bitrate: 6200000, MediaStreams: [{ Type: 'Video', Codec: 'hevc', Height: 1080, Index: 0 },
  { Type: 'Audio', Codec: 'ac3', Index: 1, IsDefault: true, Language: 'en', DisplayTitle: 'English - AC3' }, { Type: 'Audio', Codec: 'aac', Index: 2, Language: 'nl', DisplayTitle: 'Dutch - AAC' },
  { Type: 'Subtitle', Codec: 'subrip', IsTextSubtitleStream: true, Index: 3, Language: 'en', DisplayTitle: 'English' }] };

function silo(state) {
  return async (url, options) => {
    assert.equal(url.origin, HOST);
    assert.match(options.headers.Authorization, /^MediaBrowser Client="TesPlay"/);
    const p = url.pathname;
    if (p === '/Users/AuthenticateByName') return { AccessToken: TOKEN, User: { Id: USER }, ServerId: 'silo-1' };
    assert.ok(options.headers.Authorization.includes(`Token="${TOKEN}"`));
    state.calls.push({ call: `${options.method || 'GET'} ${p}`, body: options.body ? JSON.parse(options.body) : undefined });
    if (p === '/Items') return { Items: [{ ...film, ...(url.searchParams.get('fields')?.includes('MediaSources') ? { MediaSources: [source] } : {}) }], TotalRecordCount: 1 };
    if (p === `/Items/${FILM}/PlaybackInfo`) return { PlaySessionId: state.session ?? SESSION, MediaSources: [source] };
    if (p.startsWith('/Sessions/Playing')) return '';
    if (p.startsWith('/UserFavoriteItems/')) { if (state.favoritesDown) throw new Error('HTTP 500'); return ''; }
    throw new Error(`Unexpected synthetic request ${p}`);
  };
}

test('Silo connects through its Jellyfin port, plays the original file, and converts only when allowed', async t => {
  assert.equal(validateConnection({ type: 'silo', config: { url: HOST } }).type, 'silo');
  assert.throws(() => validateConnection({ type: 'silo', config: {} }), /Silo server address/);
  const state = { calls: [] };
  const f = await appFixture(t, silo(state));
  const created = await f.request('/connections', { type: 'silo', name: 'Attic', config: { url: HOST, username: 'viewer#Kids', password: 'right' } });
  assert.equal(created.status, 201, created.raw);
  const id = created.data.connection.id;
  const movies = await f.request(`/catalog?connectionId=${id}&kind=movie`);
  assert.deepEqual(movies.data.items.map(i => [i.id, i.title, i.providerType]), [[FILM, 'Synthetic Silo Film', 'silo']]);

  const options = await f.request(`/playback/options?connectionId=${id}&itemId=${FILM}&kind=movie`);
  assert.deepEqual([options.data.directPlay, options.data.qualities], [true, []]);
  assert.deepEqual(options.data.audio.map(a => [a.id, a.label]), [['jellyfin-audio-1', 'English - AC3'], ['jellyfin-audio-2', 'Dutch - AAC']]);
  f.resources.length = 0;
  const play = await f.request(`/playback?connectionId=${id}&itemId=${FILM}&kind=movie&audioTrackId=jellyfin-audio-2`);
  assert.equal(play.status, 200, play.raw);
  assert.deepEqual([play.data.provider, play.data.type, play.data.directPlay, play.data.selectedAudioTrackId], ['silo', 'video', true, 'jellyfin-audio-2']);
  assert.ok(!play.raw.includes(TOKEN));
  const file = new URL(f.resources.find(x => x.kind === 'video').url);
  assert.deepEqual([file.pathname, file.searchParams.get('static')], [`/Videos/${FILM}/stream`, 'true']);
  assert.ok(f.resources.some(x => x.kind === 'subtitle' && x.url.endsWith(`/Videos/${FILM}/${SOURCE}/Subtitles/3/0/Stream.vtt`)));
  assert.ok(!state.calls.some(x => x.call.includes('PlaybackInfo')), 'direct play starts no conversion');

  assert.equal((await f.request('/settings', { preferences: { plexDirectPlay: false } }, 'PATCH')).status, 200);
  f.resources.length = 0;
  const converted = await f.request(`/playback?connectionId=${id}&itemId=${FILM}&kind=movie&audioTrackId=jellyfin-audio-2&qualityId=720p`);
  assert.deepEqual([converted.data.type, converted.data.directPlay], ['hls', false], converted.raw);
  assert.match(converted.data.message, /^Silo is converting/);
  const info = state.calls.find(x => x.call === `POST /Items/${FILM}/PlaybackInfo`).body;
  assert.deepEqual([info.AudioStreamIndex, info.MaxStreamingBitrate, info.MediaSourceId], [2, 4000000, SOURCE]);
  const hls = new URL(f.resources.find(x => x.kind === 'hls').url);
  assert.deepEqual([hls.origin, hls.pathname, hls.searchParams.get('playSessionId')], [HOST, `/Videos/${FILM}/master.m3u8`, SESSION]);
  await f.request('/library/progress', { item: movies.data.items[0], seconds: 12, duration: 60, state: 'playing' });
  assert.equal(state.calls.find(x => x.call === 'POST /Sessions/Playing').body.PlaySessionId, SESSION);
  state.session = '../../evil';
  assert.equal((await f.request(`/playback?connectionId=${id}&itemId=${FILM}&kind=movie&transcode=1`)).status, 502);
  assert.equal((await f.request(`/playback?connectionId=${id}&itemId=${FILM}&kind=movie&audioTrackId=jellyfin-audio-9`)).status, 400);

  state.favoritesDown = true;
  const favorite = await f.request('/library/favorites', { item: movies.data.items[0] });
  assert.match(favorite.data.jellyfinSyncError, /Silo could not update/);
  assert.equal((await f.request('/silo/quickconnect', {})).status, 404);
});
