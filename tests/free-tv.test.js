import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appFixture } from './helpers/app-fixture.js';

const list = JSON.parse(readFileSync(new URL('../shared/free-tv.json', import.meta.url), 'utf8'));

test('the Free TV list records an official source page for every HTTPS HLS stream', () => {
  assert.ok(list.channels.length >= 6);
  assert.equal(new Set(list.channels.map(x => x.id)).size, list.channels.length);
  for (const x of list.channels) {
    assert.match(x.id, /^[a-z0-9-]{2,40}$/);
    assert.ok(x.name && x.region && x.source, x.id);
    assert.match(x.url, /^https:\/\/[^?#]+\.m3u8$/, x.id);
    assert.match(x.sourcePage, /^https:\/\//, x.id);
    assert.ok(x.logo === null || /^https:\/\//.test(x.logo), x.id);
  }
});

test('Free TV appears for every account, is read-only, plays through the proxy and follows the owner switch', async t => {
  const f = await appFixture(t, () => { throw new Error('Free TV must not call a provider API'); });
  const member = f.member([]);
  for (const token of [undefined, member]) {
    const { data } = await f.request('/connections', undefined, 'GET', token);
    assert.deepEqual(data.connections.filter(c => c.type === 'freetv').map(c => [c.id, c.builtIn, c.shared]), [['freetv', true, true]]);
    assert.ok(!JSON.stringify(data).includes('"config"'));
  }
  assert.equal((await f.request('/connections/freetv', { name: 'Mine' }, 'PUT')).status, 403);
  assert.equal((await f.request('/connections/freetv', {}, 'DELETE')).status, 403);
  assert.equal((await f.request('/connections/freetv/config')).status, 403);
  assert.equal((await f.request('/accounts', { name: 'Grant', username: 'grant', password: 'a-long-password-1', grants: [{ connectionId: 'freetv', kinds: ['live'] }] })).status, 400);

  const catalog = await f.request('/catalog?connectionId=freetv&kind=live', undefined, 'GET', member);
  assert.equal(catalog.status, 200, catalog.raw);
  assert.deepEqual(catalog.data.items.map(i => i.id), list.channels.map(x => x.id));
  assert.ok(catalog.data.items.every(i => i.type === 'live' && i.providerType === 'freetv' && (!i.poster || i.poster.startsWith('/api/media/a_'))));
  const first = list.channels[0];
  const played = await f.request(`/playback?connectionId=freetv&itemId=${first.id}&kind=live`, undefined, 'GET', member);
  assert.equal(played.status, 200, played.raw);
  assert.equal(played.data.type, 'hls'); assert.equal(played.data.isLive, true); assert.match(played.data.url, /^\/api\/media\/m_/);
  assert.ok(!played.raw.includes(new URL(first.url).host));
  assert.equal(f.resources.find(r => r.kind === 'hls').url, first.url);
  assert.equal((await f.request('/playback?connectionId=freetv&itemId=unknown&kind=live')).status, 404);
  const item = { id: first.id, connectionId: 'freetv', type: 'live', title: first.name, source: 'Free TV' };
  assert.equal((await f.request('/library/favorites', { item }, 'POST', member)).status, 200);
  assert.equal((await f.request('/library/state', undefined, 'GET', member)).data.favorites.length, 1);

  assert.equal((await f.request('/free-tv', { enabled: false }, 'PUT', member)).status, 403);
  assert.equal((await f.request('/free-tv', { enabled: 'no' }, 'PUT')).status, 400);
  assert.deepEqual((await f.request('/free-tv', { enabled: false }, 'PUT')).data, { enabled: false });
  assert.equal((await f.request('/free-tv')).data.enabled, false);
  assert.ok(!(await f.request('/connections', undefined, 'GET', member)).data.connections.some(c => c.id === 'freetv'));
  assert.equal((await f.request('/catalog?connectionId=freetv', undefined, 'GET', member)).status, 404);
  assert.equal((await f.request('/library/state', undefined, 'GET', member)).data.favorites.length, 0);
  assert.deepEqual((await f.request('/free-tv', { enabled: true }, 'PUT')).data, { enabled: true });
  assert.equal((await f.request('/catalog?connectionId=freetv')).status, 200);
});
