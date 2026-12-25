import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { cleanSkips, chapterSkips, plexSkips, segmentSkips, withinTime } from '../server/skips.js';
import { appFixture } from './helpers/app-fixture.js';

const source = readFileSync(new URL('../src/skip-segments.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { activeSkip, beforeCredits } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

const T = 10_000_000, HOST = 'http://10.20.30.41:8096', USER = 'e'.repeat(32), FILM = 'a'.repeat(32);
const on = { showSkipButtons: true, sponsorSegments: 'off' };
const at = (segments, position, preferences = on, context = {}) => activeSkip(segments, position, preferences, { duration: 1000, hasNext: true, ...context });

test('Plex markers become seconds, in JSON and XML shapes, and broken ones are dropped', () => {
  assert.deepEqual(plexSkips({ duration: 1200000, Marker: [
    { type: 'credits', startTimeOffset: 1100000, endTimeOffset: 1200400, final: true }, { type: 'intro', startTimeOffset: 30500, endTimeOffset: 90000 },
    { type: 'commercial', startTimeOffset: 1, endTimeOffset: 5000 }, { type: 'intro', startTimeOffset: 9000, endTimeOffset: 9000 }, { type: 'credits' }, null, 'x',
  ] }), [{ kind: 'intro', start: 30.5, end: 90 }, { kind: 'credits', start: 1100, end: 1200 }]);
  assert.deepEqual(plexSkips({ duration: '100000', Marker: { type: 'intro', startTimeOffset: '0', endTimeOffset: '20000' } }), [{ kind: 'intro', start: 0, end: 20 }]);
  assert.deepEqual(plexSkips({}), []);
  assert.deepEqual(plexSkips(undefined), []);
  assert.deepEqual(cleanSkips([{ kind: 'intro', start: 200, end: 210 }, { kind: 'intro', start: 10, end: 900 }, { kind: 'intro', start: -1, end: 9 }, { kind: 'intro', start: 0, end: Infinity }], 100), []);
});

test('Jellyfin segments and Emby chapters become the same shape', () => {
  assert.deepEqual(segmentSkips({ Items: [{ Type: 'Outro', StartTicks: 90 * T, EndTicks: 100 * T }, { Type: 'Intro', StartTicks: 0, EndTicks: 20 * T }, { Type: 'Recap', StartTicks: 0, EndTicks: T }, { Type: 'constructor' }] }, 100),
    [{ kind: 'intro', start: 0, end: 20 }, { kind: 'credits', start: 90, end: 100 }]);
  for (const data of [null, '', {}, { Items: 'no' }]) assert.deepEqual(segmentSkips(data, 100), []);
  const chapters = [{ MarkerType: 'Chapter', StartPositionTicks: 0 }, { MarkerType: 'IntroStart', StartPositionTicks: 5 * T }, { MarkerType: 'IntroEnd', StartPositionTicks: 25 * T }, { MarkerType: 'CreditsStart', StartPositionTicks: 80 * T }];
  assert.deepEqual(chapterSkips(chapters, 100), [{ kind: 'intro', start: 5, end: 25 }, { kind: 'credits', start: 80, end: 100 }]);
  assert.deepEqual(chapterSkips(chapters, NaN), [{ kind: 'intro', start: 5, end: 25 }]);
  assert.deepEqual(chapterSkips(chapters.slice(0, 2), 100), []);
  assert.deepEqual(chapterSkips(undefined, 100), []);
});

test('a slow or failing lookup answers nothing and is cancelled', async () => {
  let signal;
  assert.equal(await withinTime(value => { signal = value; return new Promise(() => {}); }, 20), null);
  assert.equal(signal.aborted, true);
  assert.equal(await withinTime(async () => { throw new Error('no'); }), null);
  assert.equal(await withinTime(async () => 'yes'), 'yes');
});

async function server(t, type, { chapters, segments = () => ({ Items: [] }) } = {}) {
  const calls = [];
  const f = await appFixture(t, async (url, options) => {
    calls.push(url);
    if (url.pathname === '/Users/AuthenticateByName') return { AccessToken: 'secret-token', User: { Id: USER }, ServerId: 's' };
    if (url.pathname === '/Items') return { Items: [{ Id: FILM, Name: 'Film', Type: 'Movie', RunTimeTicks: 100 * T, UserData: {}, ...(url.searchParams.get('fields')?.includes('Chapters') ? { Chapters: chapters } : {}),
      MediaSources: [{ Id: 'source', Container: 'mkv', MediaStreams: [{ Type: 'Video', Codec: 'h264', Index: 0 }] }] }] };
    if (url.pathname === `/MediaSegments/${FILM}`) return segments(options);
    throw new Error(`Unexpected ${url.pathname}`);
  });
  const created = await f.request('/connections', { type, name: 'Den', config: { url: HOST, username: 'viewer', password: 'right' } });
  assert.equal(created.status, 201, created.raw);
  return { calls, play: () => f.request(`/playback?connectionId=${created.data.connection.id}&itemId=${FILM}&kind=movie`) };
}

test('Jellyfin and Silo playback carry the media segments', async t => {
  for (const type of ['jellyfin', 'silo']) {
    const f = await server(t, type, { segments: () => ({ Items: [{ Type: 'Intro', StartTicks: 5 * T, EndTicks: 20 * T }] }) });
    const play = await f.play();
    assert.equal(play.status, 200, play.raw);
    assert.deepEqual(play.data.skips, [{ kind: 'intro', start: 5, end: 20 }]);
    assert.deepEqual(f.calls.find(url => url.pathname.startsWith('/MediaSegments/')).searchParams.getAll('includeSegmentTypes'), ['Intro', 'Outro']);
  }
});

test('Plex playback asks for markers with the title and plays on when they are unusable', async t => {
  let Marker = [{ type: 'intro', startTimeOffset: 5000, endTimeOffset: 20000 }];
  const asked = [];
  const f = await appFixture(t, async url => { asked.push(url); return { MediaContainer: { Metadata: [{ ratingKey: '42', type: 'movie', title: 'Film', duration: 100000, Marker, Media: [{ container: 'mkv', videoCodec: 'h264', audioCodec: 'aac', Part: [{ id: '50', key: '/library/parts/50/file.mkv' }] }] }] } }; });
  const connection = f.store.saveConnection(f.owner.id, { type: 'plex', name: 'Plex', config: { url: 'https://plex.example', token: 'secret' } });
  const play = () => f.request(`/playback?connectionId=${connection.id}&itemId=42&kind=movie`);
  const good = await play();
  assert.deepEqual(good.data.skips, [{ kind: 'intro', start: 5, end: 20 }], good.raw);
  assert.equal(asked.at(-1).searchParams.get('includeMarkers'), '1');
  Marker = 'broken';
  const bad = await play();
  assert.equal(bad.status, 200, bad.raw); assert.deepEqual(bad.data.skips, []);
});

test('Emby playback reads chapters and asks for no media segments', async t => {
  const f = await server(t, 'emby', { chapters: [{ MarkerType: 'CreditsStart', StartPositionTicks: 80 * T }] });
  const play = await f.play();
  assert.deepEqual(play.data.skips, [{ kind: 'credits', start: 80, end: 100 }], play.raw);
  assert.ok(!f.calls.some(url => url.pathname.startsWith('/MediaSegments/')));
});

test('playback starts without skips when the segment lookup fails or hangs', async t => {
  const failing = await (await server(t, 'jellyfin', { segments: () => { throw new Error('Provider returned HTTP 404.'); } })).play();
  assert.equal(failing.status, 200, failing.raw); assert.deepEqual(failing.data.skips, []);
  const hanging = await server(t, 'jellyfin', { segments: () => new Promise(() => {}) });
  const began = Date.now(), play = await hanging.play();
  assert.equal(play.status, 200, play.raw); assert.deepEqual(play.data.skips, []); assert.ok(play.data.url);
  assert.ok(Date.now() - began < 3500);
});

test('an intro offers a skip to its end and stops just before it', () => {
  const intro = [{ kind: 'intro', start: 10, end: 60 }];
  assert.equal(at(intro, 9.9), null);
  assert.deepEqual(at(intro, 10), { key: 'intro:10', kind: 'intro', action: 'seek', to: 60, auto: false });
  assert.equal(at(intro, 59.5), null);
  assert.equal(at(intro, 20, { ...on, showSkipButtons: false }), null);
});

test('closing credits offer the next episode, other credits offer a skip only when something follows', () => {
  const closing = [{ kind: 'credits', start: 900, end: 995 }], middle = [{ kind: 'credits', start: 800, end: 900 }];
  assert.equal(at(closing, 900).action, 'next');
  assert.equal(at(closing, 998).action, 'next');
  assert.equal(at(closing, 950, on, { hasNext: false }), null);
  assert.equal(at(closing, 950, on, { duration: 0 }), null);
  assert.equal(at(closing, 950, { ...on, showSkipButtons: false }), null);
  for (const hasNext of [true, false]) assert.deepEqual([at(middle, 850, on, { hasNext }).action, at(middle, 850, on, { hasNext }).to], ['seek', 900]);
  assert.equal(at(middle, 950), null);
  assert.equal(at([{ kind: 'credits', start: 800, end: 900 }, { kind: 'credits', start: 905, end: 1000 }], 850).action, 'next');
  const scene = [{ kind: 'credits', start: 950, end: 1000 }, { kind: 'credits', start: 800, end: 850 }];
  assert.equal(at(scene, 820).to, 850);
  assert.equal(at(scene, 960).action, 'next');
});

test('the last minute rule waits only while known credits are still ahead', () => {
  const credits = [{ kind: 'credits', start: 980, end: 1000 }];
  assert.equal(beforeCredits(credits, 950, on), true);
  assert.equal(beforeCredits(credits, 985, on), false);
  assert.equal(beforeCredits([], 950, on), false);
  assert.equal(beforeCredits(credits, 950, { ...on, showSkipButtons: false }), false);
});

test('sponsor segments follow their own preference and skip by themselves once', () => {
  const sponsor = [{ kind: 'sponsor', start: 100, end: 130 }, { kind: 'sponsor', start: 120, end: 160 }];
  const set = sponsorSegments => ({ showSkipButtons: false, sponsorSegments });
  assert.equal(at(sponsor, 110, set('off')), null);
  assert.deepEqual(at(sponsor, 110, set('button')), { key: 'sponsor:100', kind: 'sponsor', action: 'seek', to: 160, auto: false });
  assert.equal(at(sponsor, 110, set('auto')).auto, true);
  assert.equal(at(sponsor, 110, set('auto'), { skipped: new Set(['sponsor:100']) }).auto, false);
});
