import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTesPlayerEngine } from '@canvas-stream-player/player';
import { DEFAULT_PLAYER_POLICY } from '@canvas-stream-player/contracts';

const file = readFileSync(new URL('./fixtures/two-audio.m4a', import.meta.url));
const representationId = 'mr1_' + 'a'.repeat(43);
const canvas = { width: 1, height: 1, getContext: () => ({ save() {}, fillRect() {}, clearRect() {}, restore() {} }) };
const endpoint = { resourceId: 'picture', role: 'muxed', accessUrl: 'http://localhost/api/media/a', route: 'secure-proxy', mimeType: null, rangeSupported: true, representation: 'mediabunny-track-number-per-type-v1', representationId };
const track = number => ({ id: `t${number}`, kind: 'audio', codec: 'aac', language: null, label: `T${number}`, default: number === 1, forced: false, selector: { kind: 'file-track', resourceId: 'picture', trackKind: 'audio', trackNumber: number, representation: endpoint.representation, representationId } });
const session = { id: 's', generationId: 'g', route: 'secure-proxy', streamKind: 'direct-file', isLive: false, protection: 'clear', endpoints: [endpoint], tracks: [track(1), track(2)], qualities: [], subtitles: [], selectedAudioTrackId: 't1', selectedQualityId: null };
const engine = (fetch, services = {}) => createTesPlayerEngine({ canvas, capabilities: {}, policy: DEFAULT_PLAYER_POLICY, dependencies: { fetch }, services: { now: () => performance.now(), reportDiagnostic: async () => {}, ...services } });

test('a jump outside the buffer stops the old range downloads and leaves whole-file streams alone', async () => {
  let status = 206;
  const player = engine(async (_url, init) => new Response(new ReadableStream({ start(controller) { init.signal.addEventListener('abort', () => controller.error(init.signal.reason)); } }), { status, headers: { 'x-csp-representation-id': representationId } }));
  const { source } = player.operation;
  source.buffers = { controller: new AbortController(), video: null, audio: null };
  const ask = () => player.policyFetch(endpoint, endpoint.accessUrl, { signal: new AbortController().signal }, session, source);
  const old = await ask();
  status = 200;
  const whole = await ask();
  player.supersedeDownloads(source);
  const failure = await old.body.getReader().read().then(() => null, error => error);
  assert.equal(failure.name, 'AbortError');
  assert.equal(player.canResumeDownload(failure, source), false);
  assert.equal(player.canResumeDownload(new TypeError('network'), source), true);
  assert.equal(await Promise.race([whole.body.getReader().read().then(() => 'ended', () => 'failed'), new Promise(resolve => setTimeout(resolve, 20, 'open'))]), 'open');
  status = 206;
  assert.equal((await ask()).status, 206);
  await player.destroy();
});

test('choosing another audio track of the same file keeps the file open; another address opens it again', async t => {
  const old = globalThis.AudioDecoder;
  globalThis.AudioDecoder = { isConfigSupported: async config => ({ supported: true, config }) };
  t.after(() => { globalThis.AudioDecoder = old; });
  let opened = 0, address = endpoint.accessUrl;
  const player = engine(async (_url, init) => {
    const from = Number(/bytes=(\d+)-/.exec(new Headers(init.headers).get('range'))[1]);
    if (!from) opened++;
    return new Response(file.subarray(from), { status: 206, headers: { 'Content-Range': `bytes ${from}-${file.length - 1}/${file.length}`, 'x-csp-representation-id': representationId } });
  }, { requestSelection: async (_id, selection) => ({ ...session, generationId: selection.audioTrackId, selectedAudioTrackId: selection.audioTrackId, endpoints: [{ ...endpoint, accessUrl: address }] }) });
  await player.load({ session, resumePositionSeconds: null, autoplay: false, startAtLiveEdge: false, preferredQualityId: null, preferredAudioTrackId: 't1', preferredSubtitleTrackId: null, signedAvOffsetMs: 0 });
  assert.equal(opened, 1);
  await player.dispatch({ type: 'select-audio-track', trackId: 't2' });
  assert.equal(player.getSnapshot().selectedAudioTrackId, 't2');
  assert.equal(player.operation.pipeline.audioTrack.number, 2);
  assert.equal(player.getSnapshot().phase, 'paused');
  assert.equal(opened, 1);
  address = 'http://localhost/api/media/b';
  await player.dispatch({ type: 'select-audio-track', trackId: 't1' });
  assert.equal(player.getSnapshot().selectedAudioTrackId, 't1');
  assert.equal(opened, 2);
  await player.destroy();
});

test('after a jump the sound of a file is read once its picture has reached the target', async () => {
  const player = engine(async () => new Response(''));
  let wake, ended = false, end = null;
  const video = { get ended() { return ended; }, error: null, get end() { return end; }, changed: () => new Promise(resolve => { wake = resolve; }) };
  const step = value => { end = value; wake(); return new Promise(resolve => setTimeout(resolve)); };
  const asked = [], sound = (async function* () { asked.push('sound'); yield 1; })();
  const first = player.packetsAfterPicture(sound, video, 10, new AbortController().signal).next();
  await step(8.5);
  assert.deepEqual(asked, []);
  await step(10.1);
  assert.equal((await first).value, 1);
  ended = true; end = null;
  const rest = player.packetsAfterPicture((async function* () { yield 2; })(), video, 10, new AbortController().signal);
  assert.equal((await rest.next()).value, 2);
  await player.destroy();
});

test('a file waits for half a second of picture and sound before it starts, longer at a higher speed', async () => {
  const player = engine(async () => new Response(''));
  const buffer = () => { let wake; return { ended: false, error: null, ahead: 0, aheadOf() { return this.ahead; }, changed: () => new Promise(resolve => { wake = resolve; }), set(value) { Object.assign(this, value); wake?.(); return new Promise(resolve => setTimeout(resolve)); } }; };
  const video = buffer(), audio = buffer(), { operation } = player;
  operation.source.buffers = { controller: new AbortController(), video, audio };
  let started = false;
  const first = player.smoothStart(operation, 0).then(() => { started = true; });
  await video.set({ ahead: 0.6 });
  await audio.set({ ahead: 0.3 });
  assert.equal(started, false);
  await audio.set({ ahead: 0.5 });
  await first;
  player.state.playbackRate = 2; started = false;
  const fast = player.smoothStart(operation, 0).then(() => { started = true; });
  await audio.set({ ahead: 1 });
  assert.equal(started, false);
  await video.set({ ended: true });
  await fast;
  operation.source.buffers = null;
  await player.destroy();
});
