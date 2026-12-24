import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/store.js';
import { privateHostAllowed, requestRemote } from '../server/media.js';
import { appFixture } from './helpers/app-fixture.js';

const allowed = (url, hosts) => privateHostAllowed(new URL(url), hosts);
const PLEX = 'https://192-168-1-20.fixture.plex.direct:32400';

const upstream = (url) => url.pathname.endsWith('player_api.php')
  ? url.searchParams.get('action') ? [{ category_id: '1', category_name: 'News', stream_id: 7, name: 'Seven', stream_icon: `${url.origin}/7.png` }] : { user_info: { auth: 1 } }
  : url.pathname === '/library/sections' ? { MediaContainer: { Directory: [] } } : '#EXTM3U\n#EXTINF:-1,One\nhttp://10.0.0.5:9000/one.ts\n';

async function household(t, respond = upstream, options) {
  const used = [];
  const f = await appFixture(t, (url, opts) => { used.push({ url: url.href, hosts: opts.allowedPrivateHosts || [] }); return respond(url, opts); }, options);
  const token = f.member([]), user = f.store.findUser('member');
  const grant = (on) => f.request(`/accounts/${user.id}`, { homeNetwork: on }, 'PATCH');
  return { ...f, used, token, user, grant };
}
const xtream = (url, extra = {}) => ({ type: 'xtream', name: 'IPTV', config: { url, username: 'u', password: 'p', ...extra } });

test('a private permission covers one host and port, or a whole host for the owner', async () => {
  assert.equal(allowed('http://10.0.0.5:8080/a', ['10.0.0.5:8080']), true);
  assert.equal(allowed('https://10.0.0.5:8080/a', ['10.0.0.5:8080']), true);
  assert.equal(allowed('http://10.0.0.5:9090/a', ['10.0.0.5:8080']), false);
  assert.equal(allowed('http://10.0.0.5/a', ['10.0.0.5:80']), true);
  assert.equal(allowed('https://10.0.0.5/a', ['10.0.0.5:80']), false);
  assert.equal(allowed('http://[fd00::5]:8080/a', ['[fd00::5]:8080']), true);
  assert.equal(allowed('http://[fd00::5]:9090/a', ['[fd00::5]:8080']), false);
  assert.equal(allowed('http://[fd00::5]:9090/a', ['fd00::5']), true);
  assert.equal(allowed('http://10.0.0.5:9090/a', ['10.0.0.5']), true);
  assert.equal(allowed('http://10.0.0.5/a'), false);
  for (const port of [80, 9090])
    await assert.rejects(requestRemote(`http://10.0.0.5:${port}/`, { allowedPrivateHosts: ['10.0.0.5:8080'] }), /restricted network destination\. The server owner can allow/);
});

test('member sources saved before the upgrade keep their exact private address with nobody acting', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'tesplay-home-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let store = createStore({ dataDir });
  store.createOwner({ name: 'Owner', username: 'owner', email: 'owner@example.test', passwordHash: 'x' });
  const member = store.createMember({ name: 'M', username: 'member', email: 'm@example.test', passwordHash: 'x', grants: [], independent: true });
  const plex = store.saveConnection(member.id, { type: 'plex', name: 'Plex', config: { url: PLEX, token: 't' } });
  const iptv = store.saveConnection(member.id, { type: 'xtream', name: 'IPTV', config: { url: 'http://10.0.0.5', guideUrl: 'http://10.0.0.6:81/guide.xml', username: 'u', password: 'p' } });
  store.saveConnection(member.id, { type: 'm3u', name: 'Broken', config: { url: 'not an address' } });
  const locked = store.saveConnection(member.id, { type: 'xtream', name: 'Locked', config: { url: 'http://10.0.0.7:82', username: 'u', password: 'p' } });
  const sealed = store.db.prepare('SELECT encrypted_config FROM connections WHERE id=?').get(locked.id).encrypted_config;
  store.db.prepare("UPDATE connections SET encrypted_config='damaged' WHERE id=?").run(locked.id);
  store.db.exec("DELETE FROM schema_migrations WHERE name='member-home-network'; DELETE FROM user_settings");
  const reopen = () => { store.close(); store = createStore({ dataDir }); };
  t.after(() => store.close());
  const hosts = (id) => store.visibleConnection(member.id, id).privateHosts;

  reopen();
  assert.equal(store.homeNetwork(member.id), false);
  assert.deepEqual(hosts(plex.id), ['192-168-1-20.fixture.plex.direct:32400']);
  assert.deepEqual(hosts(iptv.id), ['10.0.0.5:80', '10.0.0.6:81']);
  store.db.prepare('UPDATE connections SET encrypted_config=? WHERE id=?').run(sealed, locked.id);
  const later = store.saveConnection(member.id, { type: 'plex', name: 'Later', config: { url: 'https://nas.example:32400', token: 't' } });
  reopen();
  assert.deepEqual(hosts(locked.id), ['10.0.0.7:82'], 'a source that could not be read is approved once it can be');
  assert.deepEqual(hosts(later.id), [], 'a source added after the upgrade is not approved by a restart');

  store.saveConnection(member.id, { id: plex.id, name: 'Renamed' });
  assert.deepEqual(hosts(plex.id), ['192-168-1-20.fixture.plex.direct:32400']);
  store.saveConnection(member.id, { id: iptv.id, config: { url: 'http://10.0.0.5:8080' } });
  assert.deepEqual(hosts(iptv.id), ['10.0.0.6:81']);
  store.saveConnection(member.id, { id: iptv.id, config: { url: 'http://10.0.0.5' } });
  assert.deepEqual(hosts(iptv.id), ['10.0.0.6:81'], 'a changed address loses its approval for good');
});

test('an approved member source still works in the running app and shows no permission details', async (t) => {
  const f = await household(t);
  const saved = f.store.saveConnection(f.user.id, { type: 'plex', name: 'Plex', config: { url: PLEX, token: 't' } });
  f.store.setUserSetting(f.user.id, 'homeNetworkSources', { [saved.id]: ['192-168-1-20.fixture.plex.direct:32400'] });
  assert.equal((await f.request(`/connections/${saved.id}/test`, {}, 'POST', f.token)).status, 200);
  assert.deepEqual(f.used.at(-1).hosts, ['192-168-1-20.fixture.plex.direct:32400']);
  for (const path of ['/connections', `/connections/${saved.id}/config`, '/accounts'])
    assert.doesNotMatch((await f.request(path, undefined, 'GET', path === '/accounts' ? undefined : f.token)).raw, /privateHosts|homeNetworkSources|plex\.direct/);
});

test('a new private address needs the owner to allow it, while the owner and shared sources work', async (t) => {
  const f = await household(t);
  for (const body of [xtream('http://10.0.0.5:8080'), xtream('http://[fd00::5]'), xtream('http://8.8.8.8', { guideUrl: 'http://192.168.1.4/guide.xml' })]) {
    const refused = await f.request('/connections', body, 'POST', f.token);
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /Ask the server owner to turn on home network addresses/);
  }
  await f.request('/connections/categories/preview', xtream('http://10.0.0.5:8080'), 'POST', f.token);
  assert.deepEqual(f.used.at(-1).hosts, []);
  const named = await f.request('/connections', { ...xtream('http://nas.example:8080'), privateHosts: ['nas.example'], config: { ...xtream('http://nas.example:8080').config, privateHosts: ['nas.example'], homeNetworkSources: ['nas.example:8080'] } }, 'POST', f.token);
  assert.equal(named.status, 201);
  await f.request(`/connections/${named.data.connection.id}/test`, {}, 'POST', f.token);
  assert.deepEqual(f.used.at(-1).hosts, [], 'a client cannot name its own permission');

  const own = await f.request('/connections', xtream('http://10.0.0.5:8080'));
  assert.equal(own.status, 201);
  await f.request(`/connections/${own.data.connection.id}/test`, {});
  assert.deepEqual(f.used.at(-1).hosts, ['10.0.0.5'], 'the owner keeps every port on the host');
  await f.request(`/accounts/${f.user.id}`, { grants: [{ connectionId: own.data.connection.id, kinds: ['live'] }] }, 'PATCH');
  f.resources.length = 0;
  const played = await f.request(`/playback?connectionId=${own.data.connection.id}&itemId=7&kind=live&route=browser`, undefined, 'GET', f.token);
  assert.equal(played.status, 200, played.raw);
  assert.deepEqual(f.resources.at(-1).allowedPrivateHosts, ['10.0.0.5']);
  assert.doesNotMatch((await f.request('/connections', undefined, 'GET', f.token)).raw, /privateHosts|10\.0\.0\.5/);
});

test('the owner switches home network addresses on and off for a member', async (t) => {
  const f = await household(t);
  const listed = async () => (await f.request('/accounts')).data.accounts.find((a) => a.id === f.user.id).homeNetwork;
  assert.equal(await listed(), false);
  assert.equal((await f.grant('yes')).status, 400);
  assert.equal((await f.request(`/accounts/${f.user.id}`, { homeNetwork: true }, 'PATCH', f.token)).status, 403);
  assert.equal(await listed(), false);
  assert.equal((await f.grant(true)).status, 200);
  assert.equal(await listed(), true);
  const saved = await f.request('/connections', xtream('http://10.0.0.5:8080'), 'POST', f.token);
  assert.equal(saved.status, 201);
  const check = () => f.request(`/connections/${saved.data.connection.id}/test`, {}, 'POST', f.token);
  await check(); assert.deepEqual(f.used.at(-1).hosts, ['10.0.0.5:8080']);
  await f.grant(false);
  await check(); assert.deepEqual(f.used.at(-1).hosts, []);
  assert.equal((await f.request(`/connections/${saved.data.connection.id}`, { name: 'Renamed' }, 'PUT', f.token)).status, 200);
});

test('media links follow the current permission, including links sealed before the upgrade', async (t) => {
  const seen = [];
  const f = await household(t, upstream, { dependencies: { requestRemote: async (url, opts) => {
    seen.push(opts.allowedPrivateHosts);
    return requestRemote(url, { ...opts, allowedPrivateHosts: [] });
  } } });
  const saved = f.store.saveConnection(f.user.id, xtream('http://10.0.0.5:8080'));
  const profileId = f.store.profiles(f.user.id)[0].id;
  const old = `/media/a_${f.store.sealMedia(['http://10.0.0.5:8080/7.png', f.user.id, profileId, saved.id, 0, 0, ['10.0.0.5'], 0])}`;
  const open = () => f.request(old, undefined, 'GET', f.token);
  const refused = await open();
  assert.deepEqual(seen.pop(), [], 'the host stored in the link is not trusted');
  assert.equal(refused.status, 200);
  assert.match(refused.raw, /^<svg/, 'a refused picture shows the placeholder');
  await f.grant(true);
  await open();
  assert.deepEqual(seen.pop(), ['10.0.0.5:8080']);
});

test('a guide opened for the owner is never handed to a member who names the same private address', async (t) => {
  const opened = [];
  const f = await household(t, upstream, { dependencies: { requestRemote: async (url, opts) => { opened.push(opts.allowedPrivateHosts); throw Object.assign(new Error('offline'), { status: 502 }); } } });
  const source = xtream('http://nas.example:8080', { guideUrl: 'http://nas.example:81/guide.xml' });
  const mine = f.store.saveConnection(f.user.id, source), own = f.store.saveConnection(f.owner.id, source);
  const epg = (id, token) => f.request(`/epg?connectionId=${id}&itemId=7`, undefined, 'GET', token);
  await epg(mine.id, f.token);
  assert.deepEqual(opened.splice(0), [[], []]);
  await epg(own.id);
  assert.deepEqual(opened.splice(0), [['nas.example'], ['nas.example']], 'the owner is not held back by the earlier attempt');
});

test('Plex sign-in picks a public address first for a member without home network access', async (t) => {
  const connections = [
    { uri: PLEX, address: '192.168.1.20', local: true, relay: false, protocol: 'https' },
    { uri: 'https://relay.fixture.plex.direct:8443', address: '8.8.4.20', local: false, relay: true, protocol: 'https' },
  ];
  const answer = ({ pathname }) => pathname === '/api/v2/pins' ? { id: 5, code: 'code' } : pathname.startsWith('/api/v2/pins/') ? { authToken: 'account' }
    : [{ name: 'Home', provides: 'server', clientIdentifier: 'home', accessToken: 'server', connections }];
  const f = await household(t, upstream, { dependencies: { remoteData: async (url) => JSON.stringify(answer(new URL(url))) } });
  const signIn = async (token, userId) => {
    await f.request('/plex/pin', {}, 'POST', token);
    const { data, raw } = await f.request('/plex/pin/check', { id: 5, code: 'code' }, 'POST', token);
    assert.ok(data.connection, raw);
    return f.store.getConnection(userId, data.connection.id).config.url;
  };
  assert.equal(await signIn(f.token, f.user.id), connections[1].uri);
  assert.equal(await signIn(undefined, f.owner.id), connections[0].uri);
  await f.grant(true);
  assert.equal(await signIn(f.token, f.user.id), connections[0].uri);
});

test('a new server address needs its password or token again and never inherits a saved one', async (t) => {
  const f = await household(t);
  const put = (id, config) => f.request(`/connections/${id}`, { config }, 'PUT');
  const read = (id) => f.store.getConnection(f.owner.id, id).config;
  const cases = {
    xtream: { config: { url: 'http://8.8.4.1:8080/a', username: 'u', password: 'old' }, entry: 'password' },
    jellyfin: { config: { url: 'http://8.8.4.1:8080/a', username: 'u', password: '', accessToken: 'old', userId: 'x' }, entry: 'password' },
    emby: { config: { url: 'http://8.8.4.1:8080/a', username: 'u', password: 'old' }, entry: 'password' },
    silo: { config: { url: 'http://8.8.4.1:8080/a', username: 'u', accessToken: 'old', userId: 'x' }, entry: 'password' },
    plex: { config: { url: 'http://8.8.4.1:8080/a', token: 'old', serverId: 'old', userToken: 'account', profileTokens: { p: { token: 'old' } } }, entry: 'token' },
  };
  for (const [type, { config, entry }] of Object.entries(cases)) {
    const { id } = f.store.saveConnection(f.owner.id, { type, name: type, config });
    const before = read(id);
    for (const url of ['https://8.8.4.1:8080/a', 'http://8.8.4.2:8080/a', 'http://8.8.4.1:8081/a'])
      for (const blank of [{}, { [entry]: '' }]) {
        assert.throws(() => f.ctx.saveConnection({ user: f.owner }, { id, config: { url, ...blank } }),
          { status: 400, message: /address changed\. Enter the (password|Plex token) again/ }, `${type} ${url}`);
      }
    assert.equal((await put(id, { url: 'http://8.8.4.2:8080', [entry]: '' })).status, 400);
    assert.deepEqual(read(id), before, `${type} is left as it was`);
    assert.equal((await put(id, { url: 'http://8.8.4.1:8080/b' })).status, 200, `${type} may change its path`);
    assert.equal((await put(id, { url: 'http://8.8.4.2:8080', [entry]: 'new' })).status, 200);
    const { userToken, ...saved } = read(id);
    assert.equal(saved[entry], 'new');
    assert.doesNotMatch(JSON.stringify(saved), /old/, type);
  }
  const iptv = f.store.saveConnection(f.owner.id, xtream('http://8.8.4.1'));
  assert.equal((await put(iptv.id, { guideUrl: 'http://8.8.4.9/guide.xml' })).status, 200);
  assert.equal(read(iptv.id).password, 'p');
});
