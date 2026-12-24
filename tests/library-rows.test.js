import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = ts.transpileModule(readFileSync(new URL('../src/library-rows.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const rows = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const connections = [{ id: 'plex', type: 'plex' }, { id: 'yt', type: 'youtube' }, { id: 'drive', type: 'drive' }, { id: 'iptv', type: 'xtream' }];
const item = (id, extra = {}) => ({ id, title: id, type: 'movie', source: 'Plex', connectionId: 'plex', ...extra });
const entry = (it, seconds, duration, updatedAt) => ({ item: it, seconds, duration, updatedAt });

test('My List splits by kind and keeps unknown kinds in their own group', () => {
  const groups = rows.splitByKind([
    item('m'), item('s', { type: 'series' }), item('e', { type: 'episode' }), item('c', { type: 'live', connectionId: 'iptv' }),
    item('v', { type: 'video', connectionId: 'yt', source: 'YouTube' }), item('d', { type: 'video', connectionId: 'drive' }), item('f', { type: 'folder', seriesId: 'x' }),
  ], connections);
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.map(i => i.id)])),
    { movie: ['m'], show: ['s', 'e', 'f'], live: ['c'], youtube: ['v'], other: ['d'] });
});

test('history sorts newest first before cutting the batch and groups by day', () => {
  const now = new Date(2026, 10, 30, 12);
  const at = (days, hour = 9) => new Date(2026, 10, 30 - days, hour).toISOString();
  const progress = [entry(item('old'), 1, 10, at(5)), entry(item('today'), 1, 10, at(0)), entry(item('yesterday'), 1, 10, at(1)), entry(item('today2'), 1, 10, at(0, 11))];
  const groups = rows.historyByDay(progress, 3, now);
  assert.deepEqual(groups.map(g => [g.label, g.entries.map(e => e.item.id)]), [['Today', ['today2', 'today']], ['Yesterday', ['yesterday']]]);
  assert.equal(rows.historyByDay(progress, 20, now).length, 3);
  assert.equal(rows.progressState(entry(item('a'), 970, 1000, '')), 'Watched');
  assert.equal(rows.progressState(entry(item('a'), 600, 1680, '')), '18 min left');
  assert.equal(rows.progressState(entry(item('a'), 0, 0, '')), '');
});

test('library Continue Watching follows the mode and the chosen sources, never YouTube', () => {
  const progress = [
    entry(item('movie'), 100, 1000, '2026-01-02'), entry(item('drive', { type: 'video', connectionId: 'drive' }), 100, 1000, '2026-01-03'),
    entry(item('yt', { type: 'video', connectionId: 'yt' }), 100, 1000, '2026-01-04'), entry(item('ep', { type: 'episode' }), 100, 1000, '2026-01-05'),
    entry(item('done'), 990, 1000, '2026-01-06'),
  ];
  const sources = new Set(['plex', 'drive']);
  assert.deepEqual(rows.libraryContinue(progress, 'movies', sources).map(p => p.item.id), ['drive', 'movie']);
  assert.deepEqual(rows.libraryContinue(progress, 'series', sources).map(p => p.item.id), ['ep']);
  assert.deepEqual(rows.libraryContinue(progress, 'movies', new Set(['drive'])).map(p => p.item.id), ['drive']);
});

test('hero features and genre rows use only loaded titles', () => {
  const shelves = [{ items: [item('a', { backdrop: 'a.jpg', addedAt: '2026-01-01', genres: ['Drama'] }), item('b', { poster: 'b.jpg', addedAt: '2026-02-01', genres: ['Drama', 'Crime'] }), item('c', { genres: ['Drama'] }), item('s', { type: 'series', backdrop: 's.jpg' })] },
    { items: [item('a', { backdrop: 'a.jpg' }), item('d', { categoryLabel: 'Drama' })] }];
  assert.deepEqual(rows.libraryFeatures(shelves, 'movies').map(i => i.id), ['a', 'b']);
  assert.deepEqual(rows.libraryFeatures(shelves, 'series').map(i => i.id), ['s']);
  assert.deepEqual(rows.genreRows(shelves).map(r => [r.genre, r.items.map(i => i.id)]), [['Drama', ['a', 'b', 'c', 'd']]]);
  assert.deepEqual(rows.genreRows(shelves, 2, 5), []);
});

test('other versions match type, title and year across libraries', () => {
  const film = item('1', { title: 'The Quiet Coast', year: '2025' });
  const found = rows.otherVersions(film, [film, item('2', { title: 'Quiet Coast', year: '2025', connectionId: 'jf' }), item('3', { title: 'The Quiet Coast', year: '1990', connectionId: 'jf' }),
    item('4', { title: 'The Quiet Coast', type: 'series', connectionId: 'jf' }), item('5', { title: 'The Quiet Coast', connectionId: 'iptv' }), item('5', { title: 'The Quiet Coast', connectionId: 'iptv' })]);
  assert.deepEqual(found.map(i => i.id), ['2', '5']);
});

test('search buckets put the closest title on top and separate channels and YouTube', () => {
  const result = rows.searchBuckets([item('Coast Lines', { type: 'series' }), item('The Coast'), item('ch', { type: 'live', connectionId: 'iptv' }), item('v', { type: 'video', connectionId: 'yt' }), item('d', { type: 'video', connectionId: 'drive' })], 'coast', connections);
  assert.equal(result.top.id, 'The Coast');
  assert.deepEqual([result.titles, result.live, result.videos, result.other].map(list => list.map(i => i.id)), [['Coast Lines'], ['ch'], ['v'], ['d']]);
  assert.equal(rows.searchBuckets([], 'x').top, undefined);
});
