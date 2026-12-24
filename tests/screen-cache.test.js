import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const load = path => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString('base64');
const { clearScreens, recall, scopeScreens, screenKey, screenWriter } = await import(load('../src/screen-cache.ts'));
const connection = { id: 'c1', type: 'xtream', name: 'IPTV' };
const key = screenKey('movies', connection);

test('a remembered screen is gone after a profile, parental or account change and after an explicit clear', () => {
  scopeScreens('user:profile-a');
  screenWriter().keep(key, ['a']);
  scopeScreens('user:profile-a');
  assert.deepEqual(recall(key), ['a']);
  scopeScreens('user:profile-a:kids');
  assert.equal(recall(key), undefined);
  screenWriter().keep(key, ['kids']);
  scopeScreens('');
  scopeScreens('user:profile-a:kids');
  assert.equal(recall(key), undefined);
  screenWriter().keep(key, ['again']);
  clearScreens();
  assert.equal(recall(key), undefined);
});

test('an answer that was requested before the profile changed never reaches the next profile', () => {
  scopeScreens('first');
  const late = screenWriter();
  scopeScreens('second');
  late.keep(key, ['only for the first profile']);
  assert.equal(recall(key), undefined);
  const current = screenWriter();
  current.keep(key, ['second']);
  late.refused(key, { status: 403 });
  assert.deepEqual(recall(key), ['second']);
});

test('a connection with other access, categories or settings has its own entry', () => {
  scopeScreens('keys');
  screenWriter().keep(key, ['all']);
  assert.equal(recall(screenKey('movies', { ...connection, loadedCategories: ['movie:1'] })), undefined);
  assert.equal(recall(screenKey('movies', { ...connection, access: { kinds: ['live'] } })), undefined);
  assert.equal(recall(screenKey('series', connection)), undefined);
  assert.notEqual(screenKey('live', connection, 'a', 'b'), screenKey('live', connection, 'ab'));
});

test('an unchanged answer keeps the rows on screen, a changed one replaces them and a refusal removes them', () => {
  scopeScreens('fresh');
  const cache = screenWriter(), first = [{ id: '1' }];
  assert.equal(cache.keep(key, first), first);
  assert.equal(cache.keep(key, [{ id: '1' }]), first);
  const next = [{ id: '2' }];
  assert.equal(cache.keep(key, next), next);
  assert.equal(recall(key), next);
  assert.equal(cache.refused(key, { status: 502 }), false);
  assert.equal(recall(key), next);
  assert.equal(cache.refused(key, { status: 403 }), true);
  assert.equal(recall(key), undefined);
});

test('only the latest screens are remembered', () => {
  scopeScreens('bounded');
  const cache = screenWriter();
  for (let i = 0; i < 100; i++) cache.keep(`screen ${i}`, i);
  assert.equal(recall('screen 19'), undefined);
  assert.equal(recall('screen 20'), 20);
  assert.equal(recall('screen 99'), 99);
});
