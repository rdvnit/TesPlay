import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const load = path => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString('base64');
const phone = await import(load('../src/phone-connect.ts'));

test('setup codes follow the server alphabet and display in two groups', () => {
  assert.equal(phone.normalizeCode(' 7kq4-mx2p '), '7KQ4MX2P');
  assert.equal(phone.normalizeCode('7KQ4MX2'), null);
  assert.equal(phone.normalizeCode('7KQ4MX2O'), null, 'O is not in the alphabet');
  assert.equal(phone.normalizeCode(null), null);
  assert.equal(phone.formatCode('7KQ4MX2P'), '7KQ4 MX2P');
});

test('form values become the allow-listed config and an optional name', () => {
  assert.deepEqual(phone.buildSubmission('xtream', { url: ' http://line.example.tv:8080 ', username: 'sam', password: 'pw', name: '' }),
    { config: { url: 'http://line.example.tv:8080', username: 'sam', password: 'pw' } });
  assert.deepEqual(phone.buildSubmission('channels', { url: 'http://dvr:8089', name: 'Garage DVR' }),
    { config: { url: 'http://dvr:8089' }, name: 'Garage DVR' });
  assert.deepEqual(phone.buildSubmission('jellyfin', { url: 'https://media.example.com', username: 'sam' }),
    { config: { url: 'https://media.example.com', username: 'sam' } }, 'Jellyfin password is optional');
});

test('bad input is caught on the phone before it burns a code attempt', () => {
  assert.deepEqual(phone.buildSubmission('xtream', { url: 'http://x', username: 'sam' }), { error: 'Enter the password.' });
  assert.deepEqual(phone.buildSubmission('m3u', { url: 'ftp://example.com/list.m3u' }), { error: 'Enter an address that starts with http:// or https://.' });
  assert.deepEqual(phone.buildSubmission('m3u', { url: 'example.com/list.m3u' }), { error: 'Enter an address that starts with http:// or https://.' });
  assert.match(phone.buildSubmission('m3u', { url: 'https://x/' + 'a'.repeat(2050) }).error, /too long/);
});

test('password change follows the server rules before spending an attempt', () => {
  const ok = 'a long new password';
  assert.equal(phone.passwordProblem('', ok, ok), 'Enter your current password.');
  assert.match(phone.passwordProblem('old', 'short', 'short'), /at least 12/);
  assert.match(phone.passwordProblem('old', 'x'.repeat(257), 'x'.repeat(257)), /at most 256/);
  assert.match(phone.passwordProblem(ok, ok, ok), /differs/);
  assert.match(phone.passwordProblem('old', ok, ok + '!'), /match/);
  assert.equal(phone.passwordProblem('old', ok, ok), null);
  assert.equal(phone.passwordProblem('old', 'x'.repeat(12), 'x'.repeat(12)), null, '12 characters is enough');
});

test('terminal server answers map to refusal screens', () => {
  assert.equal(phone.refusalFor(410), 'gone');
  assert.equal(phone.refusalFor(403), 'owner');
  assert.equal(phone.refusalFor(429), 'limited');
  assert.equal(phone.refusalFor(400), null);
  assert.equal(phone.refusalFor(undefined), null);
  assert.equal(phone.hostOf('https://media.example.com:8920/web'), 'media.example.com:8920');
  assert.equal(phone.hostOf('nope'), '');
});
