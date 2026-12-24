import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const load = (path) => import('data:text/javascript;base64,' + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText).toString('base64'));
const { failureStep, nativeFallbackUrl, sourceReachable } = await load('../src/native-fallback.ts');

const chrome = (type) => (/mpegurl/.test(type) ? '' : /^video\/mp4(;|$)/.test(type) && !/ac-3/.test(type) ? 'maybe' : '');
const safari = (type) => (/mpegurl|mp4/.test(type) ? 'maybe' : '');

test('a direct file the browser can play falls back to the same URL', () => {
  const file = { type: 'video', url: '/api/media/m_abc', streamKind: 'direct-file' };
  assert.equal(nativeFallbackUrl(file, { videoCodec: 'hvc1.1.6.L93.B0', audioCodec: 'mp4a.40.2' }, chrome), '/api/media/m_abc');
  assert.equal(nativeFallbackUrl(file, { videoCodec: 'avc1.64001f', audioCodec: 'ac-3' }, chrome), null, 'the browser cannot play AC-3 either');
  assert.equal(nativeFallbackUrl(file, {}, chrome), '/api/media/m_abc', 'unknown codecs ask about the container');
});

test('HLS falls back only where the browser plays HLS itself', () => {
  const hls = { type: 'hls', url: '/api/media/m_hls', streamKind: 'direct-file' };
  assert.equal(nativeFallbackUrl(hls, {}, chrome), null);
  assert.equal(nativeFallbackUrl(hls, {}, safari), '/api/media/m_hls');
});

test('separate audio, raw MPEG-TS and external sources never fall back', () => {
  assert.equal(nativeFallbackUrl({ type: 'video', url: '/v', audioUrl: '/a' }, {}, safari), null);
  assert.equal(nativeFallbackUrl({ type: 'video', url: '/v', streamKind: 'dual-input' }, {}, safari), null);
  assert.equal(nativeFallbackUrl({ type: 'video', url: '/v', streamKind: 'continuous-ts' }, {}, safari), null);
  assert.equal(nativeFallbackUrl({ type: 'external', url: '/v' }, {}, safari), null);
});

test('separate picture and sound fall back to the combined playlist where the browser plays HLS', () => {
  const youtube = { type: 'hls', url: '/v', audioUrl: '/a', fallbackUrl: '/both', streamKind: 'dual-input' };
  assert.equal(nativeFallbackUrl(youtube, {}, safari), '/both');
  assert.equal(nativeFallbackUrl(youtube, {}, chrome), null);
});

test('TesPlayer wires the fallback into its terminal error path and keeps the media ticket', () => {
  const player = readFileSync(new URL('../src/TesPlayer.tsx', import.meta.url), 'utf8');
  const handler = player.slice(player.indexOf('const error = (reason'), player.indexOf('const controller = new AbortController'));
  assert.ok(handler.indexOf('reroute(') < handler.indexOf('failureStep('), 'the server is tried first');
  assert.match(handler, /step === 'native'\) \{ void tryNative\(text, detail, stats\)/);
  assert.match(player, /codecRefused\.current = event\.mode === 'audio-only' \? 'sound' : 'picture'/);
  assert.match(player, /step === 'retry' && !refused/, 'a refused Direct Play file is not retried');
  assert.doesNotMatch(player.slice(player.indexOf('const tryNative'), player.indexOf('const nativeFailed')), /controller\.abort|\.abort\(/, 'switching must not abort the adapter, which releases the ticket');
  assert.match(player, /data-fallback=\{fallback \?\? undefined\}/);
});

test('every engine failure ends with the browser player once the retries are spent', () => {
  const step = (code, retries, more = {}) => failureStep({ code, retries, undecodable: false, playable: true, ...more });
  for (const code of ['DEMUX_FAILED', 'RECOVERY_EXHAUSTED', 'NETWORK_TIMEOUT', 'DECODE_FAILED']) {
    assert.equal(step(code, 0), 'retry');
    assert.equal(step(code, 1), 'retry');
    assert.equal(step(code, 2), 'native');
    assert.equal(step(code, 2, { playable: false }), 'error');
  }
  assert.equal(step('HLS_MANIFEST_INVALID', 0), 'native');
  assert.equal(step('DECODE_FAILED', 0, { undecodable: true }), 'native', 'a refused codec needs no retries');
  assert.equal(step(undefined, 0, { undecodable: true }), 'native', 'no WebCodecs');
  assert.equal(step('DECODE_FAILED', 0, { undecodable: true, playable: false }), 'retry');
  for (const code of ['UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'SESSION_EXPIRED', 'SOURCE_UNREACHABLE', 'DRM_UNSUPPORTED', 'AUDIO_LOCKED', undefined])
    assert.equal(step(code, 2), 'error', String(code));
});

test('the browser player is only offered a source that still answers', async () => {
  const base = 'http://tesplay.test/', signal = new AbortController().signal, calls = [];
  const answer = (status, type = 'basic') => async (url, init) => { calls.push([url.href, init]); return { ok: status >= 200 && status < 300, type }; };
  assert.equal(await sourceReachable('/api/media/m_a', base, signal, answer(206)), true);
  assert.equal(calls[0][0], 'http://tesplay.test/api/media/m_a');
  assert.equal(calls[0][1].headers.Range, 'bytes=0-0');
  for (const status of [401, 403, 404, 410, 502]) assert.equal(await sourceReachable('/api/media/m_a', base, signal, answer(status)), false, String(status));
  assert.equal(await sourceReachable('/api/media/m_a', base, signal, async () => { throw new Error('signed out'); }), false);
  assert.equal(await sourceReachable('https://cdn.test/a.mp4', base, signal, answer(0, 'opaque')), true, 'another site may refuse fetch and still play');
  assert.equal(calls.at(-1)[1].mode, 'no-cors');
  const hangs = (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const awake = setInterval(() => {}, 10);
  assert.equal(await sourceReachable('/api/media/m_a', base, signal, hangs, 20), false, 'a silent source times out');
  clearInterval(awake);
});
