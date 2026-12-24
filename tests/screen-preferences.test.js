import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const load = path => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString('base64');
const prefs = await import(load('../src/screen-preferences.ts'));
const memory = () => { const values = new Map(); return { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), values }; };
const tesla = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0 Safari/537.36 Tesla/2025.20';

test('screen preferences default sensibly and ignore broken or foreign values', () => {
  const storage = memory();
  assert.deepEqual(prefs.readScreenPreferences(storage), prefs.defaultScreenPreferences);
  storage.setItem(prefs.SCREEN_PREFERENCES_KEY, '{"showStats":"yes","playNextEpisode":false,"other":1}');
  assert.deepEqual(prefs.readScreenPreferences(storage), { ...prefs.defaultScreenPreferences, playNextEpisode: false });
  storage.setItem(prefs.SCREEN_PREFERENCES_KEY, 'not json');
  assert.deepEqual(prefs.readScreenPreferences(storage), prefs.defaultScreenPreferences);
});

test('writes merge, persist and keep a stable snapshot until changed', () => {
  const storage = memory();
  prefs.writeScreenPreferences({ showStats: true }, storage);
  const saved = prefs.writeScreenPreferences({ playNextEpisode: false }, storage);
  assert.equal(saved.showStats, true);
  assert.equal(saved.playNextEpisode, false);
  assert.equal(prefs.readScreenPreferences(storage), prefs.readScreenPreferences(storage), 'useSyncExternalStore needs the same object');
  assert.deepEqual(JSON.parse(storage.values.get(prefs.SCREEN_PREFERENCES_KEY)), saved);
});

test('the passenger notice shows once per session in a car browser while both switches are on', () => {
  const session = memory(), on = prefs.defaultScreenPreferences;
  assert.equal(prefs.passengerNoticeDue('Mozilla/5.0 Chrome/136.0', on, session), false, 'desktop browsers never see it');
  assert.equal(prefs.passengerNoticeDue(tesla, { ...on, showPassengerReminder: false }, session), false);
  assert.equal(prefs.passengerNoticeDue(tesla, { ...on, keepPlayingForPassengers: false }, session), false);
  assert.equal(prefs.passengerNoticeDue(tesla, on, session), true);
  prefs.markPassengerNoticeShown(session);
  assert.equal(prefs.passengerNoticeDue(tesla, on, session), false);
});

test('choices outside the list fall back to the default', () => {
  const values = new Map([[prefs.SCREEN_PREFERENCES_KEY, JSON.stringify({ skipSeconds: 7, subtitleSize: 150, subtitleColor: 'pink' })]]);
  const read = prefs.readScreenPreferences({ getItem: key => values.get(key) ?? null, setItem() {} });
  assert.equal(read.skipSeconds, 10);
  assert.equal(read.subtitleSize, 150);
  assert.equal(read.subtitleColor, 'white');
});
