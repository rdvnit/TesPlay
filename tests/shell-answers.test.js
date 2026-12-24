import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const compile = (path, edit = code => code) => 'data:text/javascript;base64,' + Buffer.from(edit(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText)).toString('base64');
const url = compile('../src/shell-answers.ts', code => code.replace('./account-preferences', compile('../src/account-preferences.ts')));
const saved = new Map();
globalThis.localStorage = { getItem: key => saved.get(key) ?? null };
const { readShellAnswers, takeShellAnswers } = await import(url);
const signedIn = { user: { id: 'account' }, activeProfileId: 'one', profiles: [] };
const early = (auth, extra = {}) => ({
  '/auth/status': Promise.resolve(auth && Response.json(auth)), '/connections': Promise.resolve(Response.json({ connections: [{ id: 'c' }] })),
  '/library/state': Promise.resolve(Response.json({ favorites: [], progress: [] })), '/settings': Promise.resolve(Response.json({ preferences: { autoPlayNext: false } })), ...extra,
});

test('the first screen gets the shell answers once and the used requests are not reused', async t => {
  t.after(() => { delete globalThis.window; });
  globalThis.window = { tesplayEarly: early(signedIn) };
  await readShellAnswers();
  assert.deepEqual(takeShellAnswers(), { auth: signedIn, connections: [{ id: 'c' }], library: { favorites: [], progress: [] }, preferences: { autoPlayNext: false } });
  assert.deepEqual(Object.keys(window.tesplayEarly), ['/settings']);
  assert.equal((await (await window.tesplayEarly['/settings']).json()).preferences.autoPlayNext, false);
  assert.equal(takeShellAnswers(), null);
});

test('settings wait for the server when an older Shorts choice still has to move to the account', async t => {
  t.after(() => { delete globalThis.window; saved.clear(); });
  saved.set('tesplay.youtube.showShorts.v1', 'false');
  globalThis.window = { tesplayEarly: early(signedIn) };
  await readShellAnswers();
  assert.equal(takeShellAnswers().preferences, undefined);
});

test('a slow library answer does not hold back the first screen and stays available', async t => {
  t.after(() => { delete globalThis.window; });
  globalThis.window = { tesplayEarly: early(signedIn, { '/library/state': new Promise(() => {}) }) };
  await readShellAnswers();
  const answers = takeShellAnswers();
  assert.equal(answers.connections.length, 1); assert.equal(answers.library, undefined);
  assert.ok('/library/state' in window.tesplayEarly);
});

test('a signed-out visitor gets no account data from the shell', async t => {
  t.after(() => { delete globalThis.window; });
  globalThis.window = { tesplayEarly: early({ user: null, activeProfileId: null, profiles: [] }) };
  await readShellAnswers();
  assert.deepEqual(Object.keys(takeShellAnswers()), ['auth']);
});

test('failed, discarded or old shell answers are ignored', async t => {
  let now = 1000; t.mock.method(performance, 'now', () => now);
  t.after(() => { delete globalThis.window; });
  await readShellAnswers(); assert.equal(takeShellAnswers(), null);
  globalThis.window = { tesplayEarly: early(null) };
  await readShellAnswers(); assert.equal(takeShellAnswers(), null);
  globalThis.window = { tesplayEarly: early(signedIn, { '/library/state': Promise.resolve(null), '/connections': Promise.resolve(new Response('<html>')) }) };
  await readShellAnswers();
  const partial = takeShellAnswers();
  assert.equal(partial.library, undefined); assert.equal(partial.connections, undefined);
  assert.ok('/library/state' in window.tesplayEarly);
  globalThis.window = { tesplayEarly: early(signedIn) };
  const reading = readShellAnswers(); delete window.tesplayEarly;
  await reading; assert.equal(takeShellAnswers(), null, 'A profile change discards them');
  globalThis.window = { tesplayEarly: early(signedIn) };
  await readShellAnswers(); now = 16_000; assert.equal(takeShellAnswers(), null);
});
