import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const load = path => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString('base64');
const live = await import(load('../src/live-tv.ts'));

const T = 1800000000;
const programmes = [
  { start: T, end: T + 1800, title: 'First' },
  { start: T + 1800, end: T + 3600, title: 'Second' },
  { start: T + 3600, end: T + 5400, title: 'Third' },
];

test('on air finds the current programme, the ones after it and progress through it', () => {
  const { current, next } = live.onAir(programmes, T + 900);
  assert.equal(current.title, 'First');
  assert.deepEqual(next.map(p => p.title), ['Second', 'Third']);
  assert.equal(live.progressAt(current, T + 900), 50);
  assert.equal(live.minutesLeft(current, T + 900), 15);
  assert.deepEqual(live.onAir(undefined, T), { current: undefined, next: [] });
  const gap = live.onAir([programmes[0], programmes[2]], T + 2000);
  assert.equal(gap.current, undefined);
  assert.deepEqual(gap.next.map(p => p.title), ['Third']);
});

test('guide cells are clipped to the window and placed as percentages', () => {
  const window = live.guideWindow(T + 2000, 1);
  assert.deepEqual([window.start, window.end, window.ticks], [T + 1800, T + 5400, [T + 1800, T + 3600]]);
  const cells = live.guideCells([{ start: T + 900, end: T + 2700, title: 'Earlier' }, ...programmes.slice(1), { start: T + 5400, end: T + 7200, title: 'Later' }], window.start, window.end);
  assert.deepEqual(cells.map(c => [c.programme.title, c.left, c.width, c.clipped]), [['Earlier', 0, 25, true], ['Second', 0, 50, false], ['Third', 50, 50, false]]);
});

test('Xtream EPG and Channels DVR airings become sorted programmes', () => {
  const epg = live.epgProgrammes([
    { title: 'Late', start: new Date((T + 1800) * 1000).toISOString(), end: new Date((T + 3600) * 1000).toISOString(), description: '' },
    { title: 'Broken', start: 'not a date', end: 'never' },
    { title: 'Early', start: new Date(T * 1000).toISOString(), end: new Date((T + 1800) * 1000).toISOString(), description: 'News' },
  ]);
  assert.deepEqual(epg, [{ start: T, end: T + 1800, title: 'Early', description: 'News' }, { start: T + 1800, end: T + 3600, title: 'Late', description: undefined }]);
  const dvr = live.dvrProgrammes({ id: 'live:9.1', number: '9.1', name: 'Local', airings: [{ start: T, end: T + 1800, title: 'Now', summary: 'Sum' }], next: { start: T + 1800, end: T + 3600, title: 'Next' } });
  assert.deepEqual(dvr.map(p => [p.title, p.description]), [['Now', 'Sum'], ['Next', undefined]]);
});

test('categories: all, saved, whole sources, then IPTV groups bundled by name without empty ones', () => {
  const sources = [{ id: 'freetv', type: 'freetv', name: 'Free TV' }, { id: 'x', type: 'xtream', name: 'Provider' }, { id: 'm', type: 'm3u', name: 'Playlist' }, { id: 'dvr', type: 'channels', name: 'Channels DVR' }];
  const results = {
    freetv: { total: 7 }, dvr: { total: 0 },
    x: { total: 30, categories: [{ id: 'live:1', name: 'News', count: 18 }, { id: 'live:2', name: 'Empty', count: 0 }] },
    m: { total: 6, categories: [{ id: 'News', name: 'news ', count: 2 }, { id: 'Sport', name: 'Sport', count: 4 }] },
  };
  const list = live.liveCategories(sources, results, 2);
  assert.deepEqual(list.map(c => [c.key, c.name, c.count]), [
    ['all', 'All channels', 43], ['favourites', 'Favourites', 2], ['source:freetv', 'Free TV', 7], ['group:news', 'News', 20], ['group:sport', 'Sport', 4],
  ]);
  assert.deepEqual(list[3].sources, [{ connectionId: 'x', id: 'live:1' }, { connectionId: 'm', id: 'News' }]);
  assert.deepEqual(live.liveCategories(sources, { freetv: { total: 7 } }, 0).map(c => [c.key, c.count]), [['all', undefined], ['source:freetv', 7], ['source:dvr', undefined]]);
});

test('group stars need every bundled source; favourites keep saved live channels from live sources once', () => {
  const stars = [{ connectionId: 'x', kind: 'category', id: 'live:1', title: 'News' }];
  assert.equal(live.groupStarred(stars, [{ connectionId: 'x', id: 'live:1' }]), true);
  assert.equal(live.groupStarred(stars, [{ connectionId: 'x', id: 'live:1' }, { connectionId: 'm', id: 'News' }]), false);
  const channel = { id: '7', type: 'live', title: 'One', source: 'P', connectionId: 'x' };
  const saved = [channel, { ...channel }, { ...channel, id: '8', connectionId: 'gone' }, { ...channel, id: '9', type: 'movie' }];
  assert.deepEqual(live.favouriteChannels(saved, [{ id: 'x', type: 'xtream' }]), [channel]);
});

test('recording rows: progress, runtime and recorded date', () => {
  const item = { id: 'file:1', type: 'episode', title: 'E', source: 'DVR', duration: 3000, resumeSeconds: 600 };
  assert.equal(live.recordingProgress(item), 20);
  assert.equal(live.recordingProgress(item, { seconds: 1500, duration: 3000 }), 50);
  assert.equal(live.recordingProgress({ ...item, watched: true }), 100);
  assert.equal(live.recordingProgress({ ...item, duration: 0, resumeSeconds: 0 }), 0);
  assert.deepEqual([live.runtime(2880), live.runtime(4500), live.runtime(3600), live.runtime(0)], ['48 min', '1 h 15 min', '1 h', '']);
  const now = new Date(2026, 10, 30, 20, 0);
  assert.match(live.recordedWhen(new Date(2026, 10, 30, 18, 0).toISOString(), now), /^Today, /);
  assert.match(live.recordedWhen(new Date(2026, 10, 29, 21, 0).toISOString(), now), /^Yesterday, /);
  assert.doesNotMatch(live.recordedWhen(new Date(2026, 10, 25, 21, 0).toISOString(), now), /^(Today|Yesterday)/);
  assert.equal(live.recordedWhen(undefined, now), '');
});
