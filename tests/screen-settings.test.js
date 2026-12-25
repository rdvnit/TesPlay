import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const load = path => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString('base64');
const layout = await import(load('../src/home-layout.ts'));
const memory = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k), data }; };

test('home rows follow the saved order and put new rows after their default neighbour', () => {
  const defaults = ['continue', 'live', 'recent', 'shelf:a', 'shelf:b', 'list'];
  assert.deepEqual(layout.orderRows(defaults, []), defaults);
  assert.deepEqual(layout.orderRows(defaults, ['list', 'continue', 'gone', 'live', 'list']), ['list', 'continue', 'live', 'recent', 'shelf:a', 'shelf:b']);
  assert.deepEqual(layout.orderRows(defaults, ['recent', 'continue']), ['recent', 'shelf:a', 'shelf:b', 'list', 'continue', 'live']);
  assert.deepEqual(layout.orderRows(['continue', 'live', 'recent'], ['recent', 'continue']), ['recent', 'continue', 'live']);
  assert.deepEqual(layout.orderRows(['continue', 'live'], ['live']), ['continue', 'live']);
});

test('moving a row swaps it with its neighbour and stops at the ends', () => {
  assert.deepEqual(layout.moveRow(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(layout.moveRow(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b']);
  assert.deepEqual(layout.moveRow(['a', 'b', 'c'], 'a', -1), ['a', 'b', 'c']);
  assert.deepEqual(layout.moveRow(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c']);
});

test('home layout is saved per profile and keeps rows that were not shown', () => {
  const storage = memory();
  layout.writeHomeLayout('u:p1', { order: ['live', 'continue', 'shelf:x'], hidden: ['shelf:x'] }, ['live', 'continue', 'shelf:x'], storage);
  assert.deepEqual(layout.readHomeLayout('u:p2', storage), { order: [], hidden: [] });
  const saved = layout.writeHomeLayout('u:p1', { order: ['continue', 'live'], hidden: ['live'] }, ['continue', 'live'], storage);
  assert.deepEqual(saved, { order: ['continue', 'live', 'shelf:x'], hidden: ['live', 'shelf:x'] });
  assert.deepEqual(layout.readHomeLayout('u:p1', storage), saved);
  layout.resetHomeLayout('u:p1', storage);
  assert.deepEqual(layout.readHomeLayout('u:p1', storage), { order: [], hidden: [] });
  storage.setItem('tesplay:home-layout:u:p3', '{"order":"x","hidden":[1,"a"]}');
  assert.deepEqual(layout.readHomeLayout('u:p3', storage), { order: [], hidden: ['a'] });
});

test('settings URLs open the matching sheet tab, old section links included', async () => {
  const { settingsTabFromUrl } = await import(load('../src/settings/tabs.ts'));
  assert.equal(settingsTabFromUrl('?view=home'), null);
  assert.equal(settingsTabFromUrl('?settings=sources'), 'sources');
  assert.equal(settingsTabFromUrl('?settings=root'), 'root');
  assert.equal(settingsTabFromUrl('?settings=nonsense'), 'playback');
  assert.equal(settingsTabFromUrl('?view=settings'), 'root');
  assert.equal(settingsTabFromUrl('?view=settings&section=connections'), 'sources');
  assert.equal(settingsTabFromUrl('?view=settings&section=browsers'), 'account');
  assert.equal(settingsTabFromUrl('?view=settings&section=content'), 'home');
  assert.equal(settingsTabFromUrl('?settings=accounts'), 'account');
  assert.equal(settingsTabFromUrl('?settings=server'), 'conversion');
  assert.equal(settingsTabFromUrl('?settings=toString'), 'playback');
});

test('the settings menu lists every page once and only the owner gets the server pages', async () => {
  const { ownerTab, settingsLabels, settingsMenu } = await import(load('../src/settings/tabs.ts'));
  assert.deepEqual(settingsMenu.flatMap(group => group.tabs).sort(), Object.keys(settingsLabels).sort());
  assert.deepEqual(Object.keys(settingsLabels).filter(ownerTab), ['household', 'conversion', 'services']);
  assert.equal(ownerTab('root'), false);
});
