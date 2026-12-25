import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const load = path => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString('base64');
const rows = await import(load('../src/home-rows.ts'));
const theme = await import(load('../src/design/theme.ts'));

const connections = [{ id: 'plex', type: 'plex' }, { id: 'iptv', type: 'xtream' }, { id: 'freetv', type: 'freetv' }];
const item = (id, extra = {}) => ({ id, title: id, type: 'movie', source: 'Plex', connectionId: 'plex', ...extra });

test('hero copy uses only stated facts and shows the show name as title art for episodes', () => {
  assert.deepEqual(rows.heroCopy(item('m', { year: '2025', duration: 6720, genres: ['Drama'], contentRating: '12', quality: 'HD', directors: ['Ines Varga'], cast: ['Mara Lind', 'Tomas Reyes'] })), {
    title: 'm', subtitle: undefined, meta: ['Movie', '2025', '1h 52m', 'Drama'], tags: ['12', 'HD'],
    credits: [{ label: 'Director', names: 'Ines Varga' }, { label: 'Starring', names: 'Mara Lind, Tomas Reyes' }],
  });
  const episode = rows.heroCopy(item('e', { type: 'episode', title: 'The Return', subtitle: 'Highlands', seasonNumber: 2, episodeNumber: 4 }));
  assert.equal(episode.title, 'Highlands'); assert.equal(episode.subtitle, 'S2 · E4 · The Return');
  assert.deepEqual(rows.heroCopy(item('bare', { type: 'video' })), { title: 'bare', subtitle: undefined, meta: ['Video'], tags: [], credits: [] });
});

test('runtime and time left read like the canvas', () => {
  assert.equal(rows.runtime(6720), '1h 52m'); assert.equal(rows.runtime(3600), '1h'); assert.equal(rows.runtime(2880), '48m'); assert.equal(rows.runtime(), '');
  assert.equal(rows.timeLeft({ item: item('e', { type: 'episode', seasonNumber: 2, episodeNumber: 4 }), seconds: 1500, duration: 2580, updatedAt: '' }), 'S2 · E4 · 18 min left');
  assert.equal(rows.timeLeft({ item: item('m'), seconds: 1000, duration: 4840, updatedAt: '' }), 'Movie · 1h 4m left');
});

test('continue watching keeps unfinished titles, newest first', () => {
  const p = (id, seconds, duration, updatedAt) => ({ item: item(id), seconds, duration, updatedAt });
  assert.deepEqual(rows.continueWatching([p('old', 50, 100, '2026-01-01'), p('done', 99, 100, '2026-03-01'), p('new', 30, 100, '2026-02-01'), p('unstarted', 2, 100, '2026-04-01')]).map(x => x.item.id), ['new', 'old']);
});

test('recently added uses provider dates only, deduplicated and newest first', () => {
  const shelves = [
    { id: 'a', connectionId: 'plex', title: 'A', items: [item('one', { addedAt: '2026-01-01' }), item('ep', { type: 'episode', addedAt: '2026-05-01' }), item('nodate')] },
    { id: 'b', connectionId: 'plex', title: 'B', items: [item('two', { type: 'series', addedAt: '2026-03-01' }), item('one', { addedAt: '2026-01-01' })] },
  ];
  assert.deepEqual(rows.recentlyAdded(shelves).map(i => i.id), ['two', 'one']);
  assert.deepEqual(rows.recentlyAdded([]), []);
});

test('live now lists recent then saved live channels from IPTV, never Free TV or removed connections', () => {
  const live = (id, connectionId = 'iptv') => item(id, { type: 'live', connectionId });
  const library = {
    progress: [{ item: live('older'), seconds: 1, duration: 0, updatedAt: '2026-01-01' }, { item: live('newer'), seconds: 1, duration: 0, updatedAt: '2026-02-01' },
      { item: live('free', 'freetv'), seconds: 1, duration: 0, updatedAt: '2026-03-01' }, { item: item('film'), seconds: 1, duration: 9, updatedAt: '2026-03-01' }],
    favorites: [live('saved'), live('newer'), live('gone', 'removed')],
  };
  assert.deepEqual(rows.liveNow(library, connections).map(i => i.id), ['newer', 'older', 'saved']);
  const channelUse = { 'iptv:live:saved': { plays: 4, seconds: 60 }, 'iptv:live:older': { plays: 4, seconds: 600 } };
  assert.deepEqual(rows.liveNow({ ...library, channelUse }, connections).map(i => i.id), ['older', 'saved', 'newer']);
  assert.deepEqual(rows.liveNow({ progress: [], favorites: [] }, connections), []);
});

test('Free TV shelves feed the Free TV row and leave the library rows', () => {
  const shelves = [{ id: 'f', connectionId: 'freetv', title: 'Free TV', items: [item('dw', { type: 'live', connectionId: 'freetv' })] },
    { id: 'p', connectionId: 'plex', title: 'Plex', items: [item('m')] }, { id: 'empty', connectionId: 'plex', title: 'Empty', items: [] }];
  assert.deepEqual(rows.freeTvItems(shelves, connections).map(i => i.id), ['dw']);
  assert.deepEqual(rows.libraryShelves(shelves, connections).map(s => s.id), ['p']);
});

test('appearance defaults to dark, survives broken storage and follows the system when automatic', () => {
  assert.equal(theme.readThemeChoice({ getItem: () => null }), 'dark');
  assert.equal(theme.readThemeChoice({ getItem: () => 'light' }), 'light');
  assert.equal(theme.readThemeChoice({ getItem: () => 'purple' }), 'dark');
  assert.equal(theme.readThemeChoice({ getItem: () => { throw new Error('denied'); } }), 'dark');
  assert.equal(theme.resolveTheme('auto', true), 'light'); assert.equal(theme.resolveTheme('auto', false), 'dark'); assert.equal(theme.resolveTheme('light', false), 'light');
  assert.equal(theme.profileAccent('#30D158'), '#30D158');
  assert.equal(theme.profileAccent('#5269ae'), '#0A84FF');
  assert.equal(theme.profileAccent('#bd7056'), '#FF9F0A');
  assert.equal(theme.profileAccent('#658a73'), '#30D158');
  assert.equal(theme.profileAccent('#808080'), '#64D2FF');
  assert.equal(theme.profileAccent('purple'), '#64D2FF');
  assert.equal(rows.categoryName('ALL | APPLE TV+'), 'APPLE TV+');
  assert.equal(rows.categoryName('[NL] Films'), 'Films');
  assert.equal(rows.categoryName('Drama'), 'Drama');
  assert.equal(theme.tintFromAverage(128, 128, 128), 'hsl(0 0% 16%)');
  assert.equal(theme.tintFromAverage(200, 120, 60), 'hsl(26 25% 16%)');
  assert.equal(theme.tintFromAverage(-5, 300, 0), 'hsl(120 28% 16%)');
});

test('episode tiles say which show, season and episode they are', () => {
  const episode = item('e', { type: 'episode', title: 'The Return', subtitle: 'Highlands', seasonNumber: 2, episodeNumber: 4 });
  assert.equal(rows.artTitle(episode), 'Highlands'); assert.equal(rows.episodeCaption(episode), 'S2 · E4 · The Return');
  assert.equal(rows.episodeCaption({ ...episode, subtitle: undefined }), ''); assert.equal(rows.episodeCaption(item('m')), '');
});
