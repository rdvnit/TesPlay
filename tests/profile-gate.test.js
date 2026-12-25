import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appFixture } from './helpers/app-fixture.js';
import { hashPassword } from '../server/security.js';

const CODE = '2468', password = 'a sufficiently long password';
const jelly = n => String(n).padStart(32, '0');
const titles = {
  [jelly(1)]: { Id: jelly(1), Name: 'Family film', Type: 'Movie', OfficialRating: 'G' },
  [jelly(2)]: { Id: jelly(2), Name: 'Grown up film', Type: 'Movie', OfficialRating: 'R' },
  [jelly(3)]: { Id: jelly(3), Name: 'Unrated film', Type: 'Movie' },
  [jelly(4)]: { Id: jelly(4), Name: 'Cartoon', Type: 'Series', OfficialRating: 'TV-Y' },
  [jelly(5)]: { Id: jelly(5), Name: 'First cartoon', Type: 'Episode', SeriesId: jelly(4), SeriesName: 'Cartoon', ParentIndexNumber: 1, IndexNumber: 1 },
  [jelly(6)]: { Id: jelly(6), Name: 'Crime', Type: 'Series', OfficialRating: 'TV-MA' },
  [jelly(7)]: { Id: jelly(7), Name: 'Pilot', Type: 'Episode', SeriesId: jelly(6), SeriesName: 'Crime', ParentIndexNumber: 1, IndexNumber: 1 },
};
const source = { MediaSources: [{ Id: 'file', Container: 'mp4', MediaStreams: [{ Type: 'Video', Codec: 'h264', Index: 0 }, { Type: 'Audio', Codec: 'aac', Index: 1 }] }] };
function upstream(url) {
  if (url.hostname === 'jelly.example.test') {
    const shows = /\/Shows\/(\w+)\/Episodes$/.exec(url.pathname);
    if (shows) return { Items: Object.values(titles).filter(x => x.SeriesId === shows[1]) };
    if (/\/Items$/.test(url.pathname)) {
      const id = url.searchParams.get('ids'), types = url.searchParams.get('includeItemTypes')?.split(',');
      const items = Object.values(titles).filter(x => id ? x.Id === id : !types || types.includes(x.Type)).map(x => ({ ...x, ...source }));
      return { Items: items, TotalRecordCount: items.length };
    }
    return {};
  }
  return {
    get_live_categories: [{ category_id: '1', category_name: 'News' }, { category_id: '2', category_name: 'Adults 18+' }],
    get_live_streams: [{ stream_id: 10, name: 'City News', category_id: '1' }, { stream_id: 11, name: 'Late Channel', category_id: '2', tv_archive: 1, tv_archive_duration: 3 }],
    get_short_epg: { epg_listings: [] },
  }[url.searchParams.get('action')] ?? [];
}

async function setup(t, answer = upstream) {
  const f = await appFixture(t, answer);
  f.store.db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(await hashPassword(password), f.owner.id);
  const parent = (await f.request('/profiles')).data.activeProfileId;
  // Profiles are ordered by creation time in milliseconds.
  const add = async name => (await new Promise(resolve => setTimeout(resolve, 3)), await f.request('/profiles', { name, color: '#ff9f0a' })).data.profiles.find(p => p.name === name).id;
  const kids = await add('Kids'), other = await add('Other');
  assert.equal((await f.request('/account/household-code', { code: CODE }, 'PUT')).status, 200);
  const rules = (id, value) => f.request(`/profiles/${id}`, { ...value, code: CODE }, 'PATCH').then(r => assert.equal(r.status, 200));
  await rules(kids, { kids: true });
  let count = 0;
  const session = profileId => {
    const token = `fixture-extra-${++count}-token-000000000000000000`;
    f.store.createSession(f.owner.id, token, { profileId });
    return (path, body, method) => method === 'HEAD' ? fetch(`${f.base}/api${path}`, { method, headers: { cookie: `aperture_session=${token}` } }) : f.request(path, body, method, token);
  };
  const browser = () => {
    const cookies = new Map();
    return async (path, body, method = body ? 'POST' : 'GET') => {
      const response = await fetch(`${f.base}/api${path}`, { method, headers: { cookie: [...cookies].map(pair => pair.join('=')).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      for (const header of response.headers.getSetCookie()) { const [name, value] = header.split(';', 1)[0].split('='); cookies.set(name, value); }
      return { status: response.status, data: await response.json() };
    };
  };
  const signIn = async () => { const client = browser(); assert.equal((await client('/auth/login', { username: 'owner', password })).status, 200); return client; };
  const active = async client => (await client('/auth/status')).data.activeProfileId;
  return { ...f, parent, kids, other, rules, session, browser, signIn, active };
}
async function challenge(screen, options = {}) {
  const { id, verificationUrl } = (await screen('/auth/qr/init', options)).data;
  return { id, token: new URLSearchParams(new URL(verificationUrl).hash.slice(1)).get('token') };
}

test('a phone needs the household code to connect to a screen on a locked profile', async t => {
  const f = await setup(t);
  await f.rules(f.parent, { locked: true });
  const screen = f.session(f.parent), phone = f.session(f.kids), adult = f.session(f.other);
  const screenId = (await screen('/remote/screen', {})).data.roomId;
  for (const client of [phone, adult]) {
    for (let i = 0; i < 7; i++) {
      const refused = await client('/remote/connect', { screenId });
      assert.deepEqual([refused.status, refused.data.code], [403, 'household_code'], 'asking is not a wrong code');
    }
    assert.equal((await client('/remote/connect', { screenId, householdCode: '0000' })).status, 403);
  }
  assert.equal(await f.active(phone), f.kids);
  const connected = await adult('/remote/connect', { screenId, householdCode: CODE });
  assert.deepEqual([connected.status, connected.data.activeProfileId], [200, f.parent]);
  assert.equal((await adult(`/profiles/${f.parent}/select`, {})).status, 403, 'the attached phone cannot keep the locked profile');
  assert.equal((await adult('/remote/disconnect', {})).data.activeProfileId, f.other);
});

test('a pairing code shown on the screen replaces the household code, but not for a kids profile', async t => {
  const f = await setup(t);
  await f.rules(f.parent, { locked: true });
  const screen = f.session(f.parent), phone = f.session(f.kids), adult = f.session(f.other);
  for (const [path, secret] of [['/remote/join', false], ['/auth/remote/redeem', true]]) {
    const pair = async () => { const { code, token } = (await screen('/remote/pair', {})).data; return { code, ...(secret ? { token } : {}) }; };
    const body = await pair();
    assert.equal((await phone(path, body)).data.code, 'household_code');
    assert.equal(await f.active(phone), f.kids);
    assert.equal((await phone(path, { ...body, householdCode: CODE })).data.activeProfileId, f.parent, 'the pairing code survives the question');
    assert.equal((await phone('/remote/disconnect', {})).data.activeProfileId, f.kids);
    assert.equal((await adult(path, await pair())).data.activeProfileId, f.parent);
    assert.equal((await adult('/remote/screen', {})).status, 200);
    assert.equal(await f.active(adult), f.other, 'a phone that becomes a screen opens its own profile');
  }
});

test('a phone that controlled a kids screen stays on the kids profile', async t => {
  const f = await setup(t);
  const screen = f.session(f.kids), phone = f.session(f.other);
  const screenId = (await screen('/remote/screen', {})).data.roomId;
  assert.equal((await phone('/remote/connect', { screenId })).status, 200);
  assert.equal((await phone('/remote/disconnect', {})).data.activeProfileId, f.kids);
  const { code, token } = (await screen('/remote/pair', {})).data, guest = f.browser();
  assert.equal((await guest('/auth/remote/redeem', { code, token })).data.scope, 'remote');
  assert.equal((await guest('/library/state')).status, 200);
  assert.equal((await guest('/setup-codes', {})).status, 403);
});

test('wrong household codes share one limit across routes', async t => {
  const f = await setup(t);
  await f.rules(f.parent, { locked: true });
  const screen = f.session(f.parent), phone = f.session(f.other);
  const screenId = (await screen('/remote/screen', {})).data.roomId;
  for (let i = 0; i < 3; i++) assert.equal((await phone('/remote/connect', { screenId, householdCode: '0000' })).status, 403);
  for (let i = 0; i < 2; i++) assert.equal((await phone(`/profiles/${f.parent}/select`, { code: '0000' })).status, 403);
  assert.equal((await phone('/remote/connect', { screenId, householdCode: CODE })).status, 429);
});

test('a sign-in approved from a kids profile opens on that kids profile', async t => {
  const f = await setup(t), approved = async (phone, options) => {
    const screen = f.browser(), qr = await challenge(screen, options);
    assert.equal((await phone('/auth/qr/approve', qr)).status, 200);
    return { screen, auth: (await screen('/auth/qr/poll', { id: qr.id })).data.auth };
  };
  assert.equal((await approved(f.session(f.kids))).auth.activeProfileId, f.kids);
  assert.equal((await approved(f.session(f.other))).auth.activeProfileId, f.other);
  await f.rules(f.other, { locked: true });
  assert.equal((await approved(f.session(f.other))).auth.activeProfileId, f.parent, 'a locked profile is not handed over');
});

test('a kids profile reaches only listed routes, however the address is written', async t => {
  const f = await setup(t), kid = f.session(f.kids);
  for (const [path, body, method] of [
    ['/Connections', { type: 'm3u', name: 'x', config: { content: '#EXTM3U\n' } }], ['/connections/', {}], ['//connections', {}], ['/%63onnections', {}], ['/CONNECTIONS/x/config'], ['/connections/x/config', undefined, 'HEAD'],
    ['/connections/x', {}, 'DELETE'], ['/setup-codes', {}], ['/Setup-Codes/', {}], ['/setup-codes/ABCD1234'], ['/browsers/x', {}, 'DELETE'], ['/account/password', {}], ['/Accounts'],
    ['/settings', { preferences: { autoPlayNext: false } }, 'PATCH'], ['/processing/policy', {}, 'PATCH'], ['/free-tv', { enabled: false }, 'PUT'], ['/remote/screen/open', {}], ['/not/known/yet'],
  ]) assert.equal((await kid(path, body, method)).status, 403, `${method || (body ? 'POST' : 'GET')} ${path}`);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM connections').get().n, 0);
  assert.equal((await kid('/linked-screens/here', { tab: 'a'.repeat(32), kind: 'ipad', watching: false })).status, 200);
  assert.equal((await kid('/youtube/skips/not-an-id')).status, 400);
  assert.equal((await fetch(`${f.base}/api/health`)).status, 200, 'the gate ignores requests without a session');
});

async function sources(f) {
  const add = async (type, config) => { const r = await f.request('/connections', { type, name: type, config }); assert.equal(r.status, 201, r.raw); return r.data.connection.id; };
  return {
    iptv: await add('xtream', { url: 'https://iptv.example.test', username: 'u', password: 'p' }),
    jellyfin: await add('jellyfin', { url: 'https://jelly.example.test', accessToken: 'fixture-access-token', userId: jelly(99), authMode: 'token', apiKey: 'fixture-access-token' }),
  };
}

test('a kids profile plays what its lists show and nothing else', async t => {
  const f = await setup(t), { iptv, jellyfin } = await sources(f), kid = f.session(f.kids);
  const at = (path, connectionId, itemId, kind) => `${path}?${new URLSearchParams({ connectionId, itemId, kind })}`;
  const now = Math.floor(Date.now() / 1000), catchup = `catchup:11:${now - 7200}:${now - 3600}`;
  const channels = (await kid(`/catalog?connectionId=${iptv}&kind=live`)).data;
  assert.deepEqual(channels.items.map(x => x.title), ['City News']);
  const films = (await kid(`/catalog?connectionId=${jellyfin}&kind=movie`)).data.items, shows = (await kid(`/catalog?connectionId=${jellyfin}&kind=series`)).data.items;
  assert.deepEqual([films.map(x => x.title), shows.map(x => x.title)], [['Family film'], ['Cartoon']]);
  const episodes = (await kid(at('/Episodes', jellyfin, shows[0].id, 'series'))).data.items;
  assert.deepEqual(episodes.map(x => x.title), ['First cartoon'], 'an episode without a rating takes the one of its series');
  for (const item of [...channels.items, ...films, ...episodes]) {
    assert.equal((await kid(at('/playback', item.connectionId, item.id, item.type))).status, 200, item.title);
    assert.equal((await kid(at('/playback/options', item.connectionId, item.id, item.type))).status, 200, item.title);
    assert.equal((await kid('/library/progress', { item, seconds: 1, duration: 100, state: 'playing' })).status, 200, item.title);
    assert.equal((await kid('/library/favorites', { item })).status, 200, item.title);
  }
  const options = (await kid(at('/playback/options', jellyfin, jelly(5), 'episode'))).data;
  assert.equal(options.item.title, 'First cartoon');
  for (const [c, id, kind] of [[iptv, '11', 'live'], [iptv, catchup, 'video'], [jellyfin, jelly(2), 'movie'], [jellyfin, jelly(3), 'movie'], [jellyfin, jelly(7), 'episode'], [jellyfin, jelly(6), 'series']]) {
    for (const path of ['/playback', '/PLAYBACK/', '/playback/options', '/details/file-info', '/episodes']) assert.equal((await kid(at(path, c, id, kind))).status, 403, `${path} ${id}`);
    const item = { id, connectionId: c, type: kind, title: 'Family film', contentRating: 'G', source: 'x' };
    for (const [path, body] of [['/library/progress', { item, seconds: 1, duration: 100 }], ['/library/favorites', { item }], ['/library/queue', { action: 'add', item }]])
      assert.equal((await kid(path, body)).status, 403, `${path} ${id}`);
    if (kind !== 'series') assert.equal((await f.request(at('/playback/options', c, id, kind))).status, 200, 'other profiles are not limited');
  }
  assert.equal((await kid(`/epg?connectionId=${iptv}&itemId=11`)).status, 403);
  assert.equal((await kid(`/catalog?connectionId=${jellyfin}&parentId=${jelly(6)}`)).status, 403);
});

test('a remote cannot load a title the kids profile may not watch', async t => {
  const f = await setup(t), { iptv } = await sources(f), screen = f.session(f.kids), phone = f.session(f.kids);
  const roomId = (await screen('/remote/screen', {})).data.roomId, stop = new AbortController();
  const token = 'fixture-extra-1-token-000000000000000000';
  const events = await fetch(`${f.base}/api/remote/events?roomId=${roomId}`, { headers: { cookie: `aperture_session=${token}` }, signal: stop.signal });
  await events.body.getReader().read(); t.after(() => stop.abort());
  assert.equal((await phone('/remote/connect', { screenId: roomId })).status, 200);
  const load = id => phone('/remote/command', { roomId, command: 'load', item: { id, connectionId: iptv, type: 'live', title: 'City News', source: 'x' } });
  assert.equal((await load('11')).status, 403);
  assert.equal((await load('10')).status, 200);
  const state = { phase: 'playing', positionSeconds: 0, durationSeconds: 0, seekableStartSeconds: 0, seekableEndSeconds: 0, volume: 1, playbackRate: 1, muted: false, isLive: false, needsAudioUnlock: false, fullscreen: false, subtitlesAvailable: true, subtitlesEnabled: false };
  const item = { id: jelly(1), connectionId: iptv, type: 'movie', title: 'Family film', source: 'x' };
  assert.equal((await screen('/remote/state', { roomId, item, state })).status, 200);
  assert.equal((await phone(`/remote/state?roomId=${roomId}`)).data.state.item.title, 'Family film', 'the remote still shows what is playing');
});

test('a kids profile keeps its normal use', async t => {
  const f = await setup(t), kid = f.session(f.kids);
  for (const [path, body, method] of [
    ['/auth/status'], ['/profiles'], ['/settings'], ['/connections'], ['/connection-capabilities'], ['/library/state'], ['/player/preferences'], ['/processing/screen'], ['/browsers'], ['/free-tv'], ['/remote/screens'],
    ['/remote/screen', {}], ['/remote/pair', {}], ['/processing/screen', { route: 'browser' }, 'PATCH'], ['/account/household-code/check', { code: CODE }],
    [`/profiles/${f.kids}/select`, {}], ['/library/state', undefined, 'HEAD'], ['/Library/State/'],
  ]) assert.equal((await kid(path, body, method)).status, 200, path);
  assert.equal((await kid('/profiles', { name: 'New', color: '#ff9f0a' })).status, 403);
  assert.ok((await kid('/profiles', { name: 'New', color: '#ff9f0a', code: CODE })).data.profiles.some(p => p.name === 'New'));
  assert.equal((await kid(`/profiles/${f.other}/select`, { code: CODE })).data.activeProfileId ?? await f.active(kid), f.other);
  const leaving = f.session(f.kids);
  assert.equal((await leaving('/auth/logout', {})).status, 200);
});

test('a new sign-in opens on the first profile that is not locked', async t => {
  const f = await setup(t);
  assert.equal(await f.active(await f.signIn()), f.parent);
  await f.rules(f.parent, { locked: true });
  assert.equal(await f.active(await f.signIn()), f.kids);
  const session = f.session(f.other);
  assert.equal((await f.request(`/profiles/${f.other}`, {}, 'DELETE')).status, 200);
  assert.equal(await f.active(session), f.kids, 'a deleted profile follows the same rule');
});

test('with every profile locked a sign-in waits for a profile and its code', async t => {
  const f = await setup(t);
  for (const id of [f.parent, f.kids, f.other]) await f.rules(id, { locked: true });
  const client = await f.signIn(), auth = (await client('/auth/status')).data;
  assert.deepEqual([auth.activeProfileId, auth.profiles.length], [null, 3]);
  assert.equal((await client('/profiles')).status, 200);
  for (const [path, body] of [['/library/state'], ['/remote/screen', {}], ['/remote/pair', {}], ['/setup-codes', {}], ['/profiles', { name: 'New', color: '#ff9f0a' }]])
    assert.equal((await client(path, body)).status, 409, path);
  assert.equal((await client(`/profiles/${f.parent}/select`, {})).data.code, 'household_code');
  assert.equal(await f.active(client), null);
  assert.equal((await client(`/profiles/${f.parent}/select`, { code: CODE })).status, 200);
  assert.equal(await f.active(client), f.parent);
  assert.equal((await client('/library/state')).status, 200);
});

test('a car screen with every profile locked keeps the approving phone until a profile is chosen', async t => {
  const f = await setup(t);
  for (const id of [f.parent, f.kids, f.other]) await f.rules(id, { locked: true });
  const phone = f.session(f.parent), screen = f.browser(), qr = await challenge(screen, { remoteScreen: true });
  assert.equal((await phone('/auth/qr/approve', qr)).status, 200);
  const polled = await screen('/auth/qr/poll', { id: qr.id });
  assert.deepEqual([polled.status, polled.data.auth.activeProfileId], [200, null]);
  assert.equal((await phone('/auth/status')).data.deviceMode, 'browser');
  assert.equal((await screen(`/profiles/${f.other}/select`, { code: CODE })).status, 200);
  const { roomId } = (await screen('/remote/screen', {})).data, attached = (await phone('/auth/status')).data;
  assert.deepEqual([attached.deviceMode, attached.remoteRoomId, attached.activeProfileId], ['remote', roomId, f.other]);
  assert.equal((await screen(`/remote/state?roomId=${roomId}`)).data.paired, true);
  assert.equal((await phone('/remote/disconnect', {})).data.activeProfileId, f.parent);
});

test('each source type takes the label from its own catalogue', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'tesplay-labels-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'Adult'));
  await writeFile(join(root, 'Adult', 'clip.mp4'), 'x'); await writeFile(join(root, 'clip.mp4'), 'x');
  const plex = { 1: { type: 'movie', title: 'Family', contentRating: 'G' }, 2: { type: 'movie', title: 'Grown up', contentRating: 'R' }, 3: { type: 'show', title: 'Crime', contentRating: 'TV-MA' },
    4: { type: 'season', title: 'Season 1', parentRatingKey: '3' }, 5: { type: 'episode', title: 'Pilot', grandparentRatingKey: '3', parentRatingKey: '4' } };
  const f = await setup(t, url => {
    if (url.hostname === 'www.googleapis.com') return { items: [{ id: url.searchParams.get('id'), snippet: { title: url.searchParams.get('id') === 'aaaaaaaaaaa' ? 'Garden tour' : 'xxx tour', channelTitle: 'Tours' } }] };
    if (url.hostname === 'dvr.example.test') {
      if (url.pathname === '/api/v1/channels') return [{ number: '5', name: 'News', source_name: 'Antenna' }, { number: '6', name: 'Adult Late', source_name: 'Antenna' }];
      if (url.pathname.startsWith('/devices/ANY/guide')) return [5, 6].map(n => ({ Channel: { Number: String(n), Name: n === 5 ? 'News' : 'Adult Late' }, Airings: [{ Time: Math.floor(Date.now() / 1000) - 60, Duration: 7200, Title: 'Now' }] }));
      return [];
    }
    if (url.pathname === '/library/sections') return { MediaContainer: { Directory: [{ key: '1', type: 'movie', title: 'Films' }, { key: '2', type: 'movie', title: 'Adult' }] } };
    const x = plex[/^\/library\/metadata\/(\d+)$/.exec(url.pathname)?.[1]];
    if (x) return { MediaContainer: { Metadata: [{ ratingKey: /(\d+)$/.exec(url.pathname)[1], librarySectionID: '1', Media: [{ container: 'mp4', videoCodec: 'h264', audioCodec: 'aac', Part: [{ id: '9', key: '/library/parts/9/file.mp4' }] }], ...x }] } };
    return { MediaContainer: {} };
  });
  await f.rules(f.other, { hideAdult: true, maxAge: 12 });
  const make = async (type, config) => { const r = await f.request('/connections', { type, name: type, config }); assert.equal(r.status, 201, r.raw); return r.data.connection.id; };
  const teen = f.session(f.other), opaque = value => Buffer.from(value).toString('base64url');
  const status = async (path, connectionId, itemId, kind) => (await teen(`${path}?${new URLSearchParams({ connectionId, [path === '/catalog' ? 'parentId' : 'itemId']: itemId, kind })}`)).status;
  const p = await make('plex', { url: 'https://plex.example.test', token: 'fixture-plex-token' });
  assert.equal(await status('/playback', p, '1', 'movie'), 200);
  for (const [id, kind] of [['2', 'movie'], ['5', 'episode'], ['2', 'episode']]) assert.equal(await status('/playback', p, id, kind), 403, id);
  assert.equal(await status('/catalog', p, opaque('/library/sections/1/all'), 'all'), 200);
  for (const path of ['/library/sections/2/all', '/library/metadata/3/children', '/library/metadata/4/children']) assert.equal(await status('/catalog', p, opaque(path), 'all'), 403, path);
  const m = await make('m3u', { content: '#EXTM3U\n#EXTINF:-1 group-title="News",City\nhttps://cdn.example.test/a.m3u8\n#EXTINF:-1 group-title="XXX",Late\nhttps://cdn.example.test/b.m3u8\n' });
  const all = (await f.request(`/catalog?connectionId=${m}`)).data.items;
  assert.deepEqual(await Promise.all(all.map(x => status('/playback', m, x.id, 'live'))), [200, 403]);
  const local = await make('local', { rootPath: root });
  assert.deepEqual([await status('/playback', local, opaque('clip.mp4'), 'video'), await status('/playback', local, opaque('Adult/clip.mp4'), 'video')], [200, 403]);
  assert.deepEqual((await teen(`/catalog?connectionId=${local}&recursive=1&q=clip`)).data.items.map(x => x.id), [opaque('clip.mp4')]);
  const y = await make('youtube', { authMode: 'apiKey', apiKey: 'fixture' });
  assert.equal(await status('/playback/options', y, 'aaaaaaaaaaa', 'video'), 200);
  assert.equal(await status('/playback', y, 'bbbbbbbbbbb', 'video'), 403);
  const c = await make('channels', { url: 'https://dvr.example.test' });
  assert.deepEqual([await status('/playback', c, 'live:5', 'live'), await status('/playback', c, 'live:6', 'live')], [200, 403]);
  assert.deepEqual((await teen(`/channels/${c}/now`)).data.channels.map(x => x.name), ['News']);
  assert.deepEqual([(await teen(`/channels/${c}/airing?channel=5`)).status, (await teen(`/channels/${c}/airing?channel=6`)).status], [200, 403]);
  assert.equal((await teen('/youtube/resolve/aaaaaaaaaaa')).status, 403);
  assert.equal((await teen(`/catalog?connectionId=freetv`)).data.items.length > 0, true);
  const free = (await teen('/catalog?connectionId=freetv')).data.items[0];
  assert.equal(await status('/playback', 'freetv', free.id, 'live'), 200);
});

test('Stremio and Drive titles follow the profile rules too', async t => {
  const manifest = { id: 'org.fixture', version: '1.0.0', name: 'Fixture', resources: ['catalog', 'meta', 'stream'], types: ['movie'], catalogs: [{ type: 'movie', id: 'top', name: 'Top' }] };
  const names = { tt1000001: 'Garden film', tt1000002: 'XXX film' }, files = { fileA: 'Garden.mp4', fileB: 'xxx.mp4' };
  const f = await setup(t, url => {
    if (url.pathname.endsWith('manifest.json')) return manifest;
    if (url.pathname.startsWith('/drive/v3/files/')) { const id = url.pathname.split('/').pop(); return { id, name: files[id], mimeType: 'video/mp4', parents: ['root'], capabilities: { canDownload: true } }; }
    const id = /(tt\d+)\.json$/.exec(url.pathname)?.[1];
    if (url.pathname.startsWith('/meta/') && id) return { meta: { id, type: 'movie', name: names[id] } };
    return url.pathname.startsWith('/stream/') ? { streams: [{ name: 'Direct', url: 'https://cdn.example.test/film.mp4' }] } : {};
  });
  await f.rules(f.other, { hideAdult: true });
  const teen = f.session(f.other), kid = f.session(f.kids);
  const added = await f.request('/stremio/addon', { url: 'https://addon.example.test/manifest.json' });
  assert.equal(added.status, 201, added.raw);
  const drive = f.store.saveConnection(f.owner.id, { type: 'drive', name: 'Drive', config: { accessToken: 'fixture', refreshToken: 'fixture', expiresAt: Date.now() + 3600_000 } }).id;
  const status = async (client, connectionId, itemId, kind) => (await client(`/playback/options?${new URLSearchParams({ connectionId, itemId, kind })}`)).status;
  const film = id => Buffer.from(JSON.stringify(['movie', id, null])).toString('base64url'), stremio = added.data.connection.id;
  assert.deepEqual([await status(teen, stremio, film('tt1000001'), 'movie'), await status(teen, stremio, film('tt1000002'), 'movie'), await status(kid, stremio, film('tt1000001'), 'movie')], [200, 403, 403]);
  assert.deepEqual([await status(teen, drive, 'fileA', 'video'), await status(teen, drive, 'fileB', 'video')], [200, 403]);
});
