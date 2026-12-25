import test from 'node:test';
import assert from 'node:assert/strict';
import { createLinkedScreens, mayWatch, shareableItem } from '../server/linked-screens.js';
import { validateParental } from '../server/parental.js';
import { appFixture } from './helpers/app-fixture.js';

const film = { id: 'film-1', connectionId: 'c1', title: 'Secret Film', type: 'movie', source: 'Films', contentRating: 'R' };
const playing = (position = 0, rate = 1) => ({ phase: 'playing', position, rate });
const tab = n => String(n).padStart(32, '0');
function setup(limits) {
  let at = 1_000_000;
  const profiles = new Map(), rules = new Map(), sent = [];
  const links = createLinkedScreens({ now: () => at, limits, profileOf: screen => profiles.get(screen.sessionId) ?? null, rulesOf: id => rules.get(id), send: (sessionId, data) => sent.push({ sessionId, data }) });
  const screen = (session, { user = 'u1', profile = 'p1', kind = 'computer', tabId = 1 } = {}) => { profiles.set(session, profile); return links.screenFor({ sessionId: session, userId: user, profileId: profile }, { tab: tab(tabId), kind }); };
  return { links, screen, profiles, rules, sent, wait: ms => { at += ms; }, to: session => sent.filter(entry => entry.sessionId === session).map(entry => entry.data) };
}

test('screens of one account join a star; names are readable and numbered', () => {
  const f = setup();
  const front = f.screen('s1', { kind: 'front' }), a = f.screen('s2', { kind: 'ipad' }), b = f.screen('s3', { kind: 'ipad' });
  const { room } = f.links.share(front, film, undefined, playing(5));
  assert.deepEqual(f.links.here(a, false).offers, [{ id: room.id, name: 'Front screen', live: false, title: 'Secret Film' }]);
  assert.equal(f.links.join(a, room.id).room.item.id, 'film-1');
  const view = f.links.join(b, room.id).room;
  assert.deepEqual(view.screens.map(s => [s.name, s.leader, s.you]), [['Front screen', true, false], ['iPad', false, false], ['iPad 2', false, true]]);
  assert.equal(view.leader, 'Front screen');
  assert.ok(!JSON.stringify(view).includes('s1'));
});

test('another account gets no offer, cannot join, and learns nothing', () => {
  const f = setup();
  const { room } = f.links.share(f.screen('s1'), film, undefined, playing());
  const stranger = f.screen('x1', { user: 'u2', profile: 'q1' });
  const here = f.links.here(stranger, false);
  assert.deepEqual([here.offers, here.screens], [[], []]);
  assert.throws(() => f.links.join(stranger, room.id), { status: 404 });
  assert.equal(f.links.beat(stranger, { room: room.id, status: 'ok' }).room, null);
  assert.throws(() => f.links.control(stranger, 'pause'), { status: 404 });
  assert.deepEqual(f.to('x1'), []);
});

test('a limited profile gets a plain refusal and never the title', () => {
  const f = setup();
  f.rules.set('kids', validateParental({ kids: true }));
  const leader = f.screen('s1'), kid = f.screen('s2', { profile: 'kids', kind: 'ipad' });
  const { room } = f.links.share(leader, film, undefined, playing());
  assert.equal(f.links.here(kid, false).offers[0].title, null);
  assert.throws(() => f.links.join(kid, room.id), error => error.status === 403 && !error.message.includes('Secret'));
  assert.throws(() => f.links.invite(leader, f.links.here(leader, true).screens[0].id), { status: 403 });
  assert.ok(!JSON.stringify(f.to('s2')).includes('Secret'));
  assert.equal(mayWatch(validateParental({ maxAge: 12 }), { type: 'movie', title: 'Unrated' }), false);
  assert.equal(mayWatch(validateParental({ maxAge: 12 }), { type: 'movie', title: 'Rated', contentRating: 'PG' }), true);
});

test('the next title drops a follower that may not see it, and tells the others', () => {
  const f = setup();
  f.rules.set('teen', validateParental({ maxAge: 12 }));
  const leader = f.screen('s1'), teen = f.screen('s2', { profile: 'teen' }), adult = f.screen('s3');
  const { room } = f.links.share(leader, { ...film, title: 'Fine', contentRating: 'PG' }, undefined, playing());
  f.links.join(teen, room.id); f.links.join(adult, room.id);
  f.sent.length = 0;
  f.links.beat(leader, { room: room.id, state: playing(), item: film });
  assert.equal(f.to('s2').find(data => data.ended).ended.reason, 'refused');
  assert.ok(!JSON.stringify(f.to('s2')).includes('Secret'));
  assert.equal(f.to('s3').find(data => data.room).room.item.title, 'Secret Film');
  assert.equal(f.links.beat(teen, { room: room.id, status: 'ok' }).ended.reason, 'refused');
});

test('controls reach the leader once, in order, and old ones are forgotten', () => {
  const f = setup();
  const leader = f.screen('s1'), other = f.screen('s2');
  const { room } = f.links.share(leader, film, undefined, playing());
  f.links.join(other, room.id);
  f.links.control(other, 'pause'); f.links.control(other, 'seek-to', 40);
  assert.deepEqual(f.to('s1').filter(data => data.controls).flatMap(data => data.controls.map(c => [c.n, c.command, c.value])), [[1, 'pause', undefined], [2, 'seek-to', 40]]);
  assert.deepEqual(f.links.beat(leader, { room: room.id, ack: 1, state: playing(2) }).controls.map(c => c.n), [2]);
  f.wait(9000);
  assert.deepEqual(f.links.beat(leader, { room: room.id, ack: 1, state: playing(2) }).controls, []);
  for (let n = 0; n < 50; n += 1) f.links.control(other, 'play');
  assert.equal(f.links.beat(leader, { room: room.id, ack: 0, state: playing(2) }).controls.length, 8);
});

test('leader loss after 20 seconds ends the room; a short gap does not', () => {
  const f = setup();
  const leader = f.screen('s1', { kind: 'front' }), other = f.screen('s2');
  const { room } = f.links.share(leader, film, undefined, playing());
  f.links.join(other, room.id);
  f.wait(15_000);
  assert.equal(f.links.beat(f.screen('s2'), { room: room.id, status: 'ok' }).room.id, room.id);
  assert.equal(f.links.beat(f.screen('s1', { kind: 'front' }), { room: room.id, state: playing(15) }).room.id, room.id);
  f.wait(21_000); f.links.prune();
  assert.deepEqual(f.to('s2').at(-2).ended, { room: room.id, reason: 'lost', leader: 'Front screen' });
  assert.equal(f.links.size().rooms, 0);
  f.wait(60_000); f.links.prune();
  assert.deepEqual(f.links.size(), { screens: 0, rooms: 0 });
});

test('a follower that was quiet too long rejoins by itself', () => {
  const f = setup();
  const leader = f.screen('s1'), other = f.screen('s2');
  const { room } = f.links.share(leader, film, undefined, playing());
  f.links.join(other, room.id);
  for (let n = 0; n < 5; n += 1) { f.wait(10_000); f.links.beat(f.screen('s1'), { room: room.id, state: playing() }); f.links.prune(); }
  assert.equal(f.links.beat(f.screen('s1'), { room: room.id, state: playing() }).room.screens.length, 1);
  assert.equal(f.links.beat(f.screen('s2'), { room: room.id, status: 'ok' }).room.screens.length, 2);
});

test('limits: eight followers, bounded screens, one room per leader', () => {
  const f = setup({ screensPerUser: 40 });
  const { room } = f.links.share(f.screen('s0'), film, undefined, playing());
  for (let n = 1; n <= 8; n += 1) f.links.join(f.screen(`s${n}`), room.id);
  assert.throws(() => f.links.join(f.screen('s9'), room.id), { status: 429 });
  const g = setup();
  for (let n = 0; n < 60; n += 1) { g.wait(1); g.screen('one', { tabId: n }); g.screen(`many-${n}`, { user: 'u3' }); }
  assert.deepEqual(g.links.size(), { screens: 20, rooms: 0 });
  g.links.share(g.screen('one', { tabId: 59 }), film, undefined, playing());
  g.links.share(g.screen('one', { tabId: 59 }), film, undefined, playing());
  assert.equal(g.links.size().rooms, 1);
});

test('a leader time from the future or long ago is not trusted', () => {
  const f = setup();
  const leader = f.screen('s1');
  assert.equal(f.links.share(leader, film, undefined, { ...playing(), at: 9_999_999 }).room.state.at, 1_000_000);
  assert.equal(f.links.share(leader, film, undefined, { ...playing(), at: 5 }).room.state.at, 997_000);
});

test('only plain facts about the title are shared, never tickets or stream addresses', () => {
  const clean = shareableItem({ ...film, poster: '/api/media/a_ticket', backdrop: 'https://image.tmdb.org/t/p/w1280/x.jpg', description: 'long', externalUrl: 'https://x.test' });
  assert.deepEqual(Object.keys(clean).sort(), ['backdrop', 'connectionId', 'id', 'source', 'title', 'type']);
  assert.throws(() => shareableItem({ ...film, playbackUrl: '/api/media/m_secret' }), { status: 400 });
  assert.throws(() => shareableItem({ ...film, playbackUrl: 'https://tv.test/user/pass/1.ts' }), { status: 400 });
  assert.throws(() => shareableItem({ ...film, providerType: 'remote-media' }), { status: 400 });
  assert.equal(shareableItem({ ...film, playbackUrl: '/api/radio/stream/abc-1' }).playbackUrl, '/api/radio/stream/abc-1');
});

async function live(t) {
  const f = await appFixture(t, () => ({}));
  const session = name => { const token = `fixture-${name}-session-000000000000000000`; f.store.createSession(f.owner.id, token, { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0) Safari/604' }); return token; };
  const call = (path, body, token, tabId = 1, kind = 'computer') => f.request(`/linked-screens/${path}`, { tab: tab(tabId), kind, ...body }, 'POST', token);
  const item = { id: 'x', title: 'Home Video', type: 'video', source: 'Films' };
  const state = { phase: 'playing', position: 3, rate: 1 };
  return { ...f, session, call, item, state };
}

test('over HTTP: share, join, and sign out ends membership at once', async t => {
  const f = await live(t), second = f.session('second');
  const shared = await f.call('share', { item: f.item, state: f.state });
  assert.equal(shared.status, 200, shared.raw);
  const room = shared.data.room.id;
  assert.equal((await f.call('here', { watching: false }, second)).data.offers[0].title, 'Home Video');
  assert.equal((await f.call('join', { room }, second)).data.room.role, 'follower');
  assert.equal((await f.call('control', { command: 'pause' }, second)).status, 200);
  assert.deepEqual((await f.call('beat', { room, state: f.state, ack: 0 })).data.controls.map(c => c.command), ['pause']);
  assert.equal((await f.request('/auth/logout', {}, 'POST', second)).status, 200);
  assert.equal((await f.call('beat', { room, state: f.state })).data.room.screens.length, 1);
  assert.equal((await f.call('beat', { room, status: 'ok' }, second)).status, 401);
});

test('over HTTP: revoking the leader in Settings tells the followers; a member account sees nothing', async t => {
  const f = await live(t), second = f.session('second'), stranger = f.member([]);
  const room = (await f.call('share', { item: f.item, state: f.state }, second)).data.room.id;
  await f.call('join', { room });
  assert.deepEqual((await f.call('here', { watching: false }, stranger)).data.offers, []);
  assert.equal((await f.call('join', { room }, stranger)).status, 404);
  const browsers = (await f.request('/browsers')).data.browsers;
  assert.equal((await f.request(`/browsers/${browsers.find(b => !b.current).id}`, {}, 'DELETE')).status, 200);
  const beat = await f.call('beat', { room, status: 'ok' });
  assert.equal(beat.data.room, null);
  assert.equal(beat.data.ended.reason, 'stopped');
});

test('over HTTP: input is checked, other origins are refused, a remote cannot take part', async t => {
  const f = await live(t);
  for (const [path, body] of [['here', { watching: 'yes' }], ['share', { item: f.item }], ['share', { item: f.item, state: { ...f.state, position: -1 } }], ['share', { item: f.item, state: { ...f.state, rate: 99 } }],
    ['share', { item: { ...f.item, type: 'series' }, state: f.state }], ['share', { item: f.item, state: f.state, sourceId: '../x' }], ['control', { command: 'load' }], ['control', { command: 'seek-to', value: 1e9 }], ['control', { command: 'rate', value: 3 }]])
    assert.equal((await f.call(path, body)).status, 400, `${path} ${JSON.stringify(body)}`);
  assert.equal((await f.call('here', { watching: false, tab: 'x' })).status, 400);
  assert.equal((await f.call('here', { watching: false, kind: 'constructor' })).status, 400);
  assert.equal((await f.call('join', { room: { a: 1 } })).status, 404);
  const evil = await fetch(`${f.base}/api/linked-screens/here`, { method: 'POST', headers: { cookie: 'aperture_session=fixture-owner-token-000000000000000000', origin: 'https://evil.test', 'content-type': 'application/json' }, body: JSON.stringify({ tab: tab(1), kind: 'computer', watching: false }) });
  assert.equal(evil.status, 403);
  const owner = await f.request('/remote/screen', {});
  const phone = f.session('phone');
  assert.equal((await f.request('/remote/connect', { screenId: owner.data.roomId }, 'POST', phone)).status, 200);
  assert.equal((await f.call('here', { watching: false }, phone)).status, 403);
});

test('events arrive on the stream a screen already has open', async t => {
  const f = await live(t), second = f.session('second');
  const { roomId } = (await f.request('/remote/screen', {})).data;
  const stream = await fetch(`${f.base}/api/remote/events?roomId=${roomId}`, { headers: { cookie: 'aperture_session=fixture-owner-token-000000000000000000' } });
  const reader = stream.body.getReader(), decoder = new TextDecoder();
  let text = '';
  const until = async pattern => { while (!pattern.test(text)) text += decoder.decode((await reader.read()).value); };
  await until(/event: ready/);
  await f.call('here', { watching: false });
  await f.call('share', { item: f.item, state: f.state }, second);
  await until(/event: linked\ndata: .*"offers":\[\{.*Home Video/);
  await reader.cancel();
});

test('changing the profile on the sharing screen ends the room before a limited screen can see or join it', () => {
  const f = setup();
  f.rules.set('kids', validateParental({ kids: true }));
  const adult = f.screen('s1'), kid = f.screen('s2', { profile: 'kids', kind: 'ipad' }), other = f.screen('s3');
  const { room } = f.links.share(adult, film, undefined, playing());
  f.links.join(other, room.id);
  assert.equal(f.screen('s1', { profile: 'kids' }), adult);
  assert.deepEqual(f.links.here(kid, false).offers, []);
  assert.throws(() => f.links.join(kid, room.id), { status: 404 });
  assert.equal(f.links.here(other, true).ended.reason, 'stopped');
  assert.equal(f.links.size().rooms, 0);
  assert.ok(!JSON.stringify(f.to('s2')).includes('Secret'));
});
