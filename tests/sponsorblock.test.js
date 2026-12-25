import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import ts from 'typescript';
import { createApp } from '../server/index.js';
import { createSponsorBlock, sponsorSegments } from '../server/sponsorblock.js';

const ID = 'dQw4w9WgXcQ';
const part = (start, end, category = 'sponsor', extra = {}) => ({ segment: [start, end], category, actionType: 'skip', UUID: 'x', votes: 3, ...extra });
const answer = (body, statusCode = 200) => Object.assign(Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), { statusCode });
const entry = (segments, videoID = ID) => ({ videoID, segments });

test('only a short hash prefix leaves the server and the video is matched by its ID', async () => {
  const calls = [];
  const segments = createSponsorBlock({ request: async (url, options) => { calls.push({ url: new URL(url), options }); return answer([entry([part(1, 9)], 'aaaaaaaaaaa'), entry([part(30, 60)])]); } });
  assert.deepEqual(await segments(ID), [{ kind: 'sponsor', category: 'sponsor', start: 30, end: 60 }]);
  const { url, options } = calls[0];
  assert.equal(url.origin, 'https://sponsor.ajay.app');
  assert.equal(url.pathname, `/api/skipSegments/${createHash('sha256').update(ID).digest('hex').slice(0, 4)}`);
  assert.deepEqual(JSON.parse(url.searchParams.get('categories')), ['sponsor', 'selfpromo']);
  assert.deepEqual(JSON.parse(url.searchParams.get('actionTypes')), ['skip']);
  assert.deepEqual(options.allowedPrivateHosts, []);
  assert.ok(!JSON.stringify([url, options.headers]).includes(ID));
});

test('segments are sorted, merged, checked and limited', () => {
  assert.deepEqual(sponsorSegments([entry([
    part(100, 130), part(10, 20), part(15, 40, 'selfpromo'), part(12, 14), part(50, 50.5), part(80, 70), part(-3, 5), part('1', 9), part(null, 9),
    part(200, 220, 'interaction'), part(0, 300, 'sponsor', { actionType: 'mute' }), null, { category: 'sponsor', actionType: 'skip' },
  ])], ID), [{ kind: 'sponsor', category: 'sponsor', start: 10, end: 40 }, { kind: 'sponsor', category: 'sponsor', start: 100, end: 130 }]);
  assert.equal(sponsorSegments([entry(Array.from({ length: 400 }, (_, i) => part(i * 10, i * 10 + 5)))], ID).length, 100);
  assert.deepEqual(sponsorSegments([entry('bad')], ID), []);
  assert.deepEqual(sponsorSegments([], ID), []);
});

test('answers are kept for an hour, shared while in flight, and the oldest are dropped', async () => {
  let time = 0, calls = 0;
  const segments = createSponsorBlock({ now: () => time, request: async () => { calls++; return answer([entry([part(30, 60)])]); } });
  await Promise.all([segments(ID), segments(ID)]);
  assert.equal(calls, 1);
  time = 59 * 60_000; await segments(ID); assert.equal(calls, 1);
  time = 61 * 60_000; await segments(ID); assert.equal(calls, 2);
  for (let i = 0; i < 500; i++) await segments(String(i).padStart(11, 'a'));
  assert.equal(calls, 502);
  await segments(ID); assert.equal(calls, 503);
});

test('no segments is remembered, failures are forgotten soon', async () => {
  const run = async (reply, options = {}) => {
    let time = 0, calls = 0;
    const segments = createSponsorBlock({ now: () => time, request: async (...args) => { calls++; return reply(...args); }, ...options });
    assert.deepEqual(await segments(ID), []);
    time = 30_000; await segments(ID); assert.equal(calls, 1);
    time = 61_000; await segments(ID);
    return calls;
  };
  assert.equal(await run(() => answer('Not Found', 404)), 1);
  assert.equal(await run(() => answer('down', 503)), 2);
  assert.equal(await run(() => answer('<html>')), 2);
  assert.equal(await run(() => answer({ error: 'x' })), 2);
  assert.equal(await run(() => answer(' '.repeat(5 * 1024 * 1024) + '[]')), 2);
  assert.equal(await run(() => { throw new TypeError('offline'); }), 2);
  assert.equal(await run((_url, { signal }) => new Promise((_resolve, reject) => { const alive = setTimeout(() => {}, 5000); signal.addEventListener('abort', () => { clearTimeout(alive); reject(signal.reason); }); }), { timeout: 20 }), 2);
});

test('the route needs a sign-in and a valid video ID, and is limited', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'tesplay-sponsor-'));
  let calls = 0;
  const instance = await createApp({ dataDir, setupToken: 'fixture-owner-setup', quiet: true, providerDependencies: { sponsorRequest: async () => { calls++; return answer([entry([part(30, 60)])]); } } });
  const server = instance.app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); instance.close(); await rm(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`, get = (id, cookie = '') => fetch(`${base}/api/youtube/skips/${id}`, { headers: { cookie } });
  assert.equal((await get(ID)).status, 401);
  assert.equal(calls, 0);
  const password = 'test password for sponsors';
  const signIn = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).headers.get('set-cookie').split(';')[0];
  const owner = await signIn('/api/auth/setup', { name: 'Owner', email: 'owner@tesplay.test', password, setupToken: 'fixture-owner-setup' });
  await fetch(`${base}/api/accounts`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: owner }, body: JSON.stringify({ name: 'Passenger', email: 'passenger@tesplay.test', password, grants: [] }) });
  const member = await signIn('/api/auth/login', { email: 'passenger@tesplay.test', password });
  const bad = await get('not-an-id', member);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'Enter a valid YouTube video ID.');
  assert.equal(calls, 0);
  const good = await get(ID, member);
  assert.equal(good.status, 200);
  assert.deepEqual(await good.json(), { segments: [{ kind: 'sponsor', category: 'sponsor', start: 30, end: 60 }] });
  const statuses = await Promise.all(Array.from({ length: 30 }, () => get(ID, member).then(r => r.status)));
  assert.equal(statuses.filter(status => status === 429).length, 2);
  assert.equal(calls, 1);
});

test('the screen asks only for a YouTube video that is not live, when the choice is on, and never fails', async t => {
  const moduleUrl = (path, replacements = {}) => {
    let code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
    for (const [name, url] of Object.entries(replacements)) code = code.replaceAll(`'${name}'`, `'${url}'`);
    return 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
  };
  const { loadSponsorSegments, sponsorVideo } = await import(moduleUrl('../src/sponsor-segments.ts', { react: import.meta.resolve('react'), './api': moduleUrl('../src/api.ts') }));
  assert.equal(sponsorVideo({ youtubeId: ID }, false, 'off'), '');
  assert.equal(sponsorVideo({ youtubeId: ID }, false, 'button'), ID);
  assert.equal(sponsorVideo({ youtubeId: ID }, false, 'auto'), ID);
  assert.equal(sponsorVideo({ youtubeId: ID }, true, 'auto'), '');
  assert.equal(sponsorVideo({ youtubeId: ID, isLive: true }, false, 'auto'), '');
  assert.equal(sponsorVideo({}, false, 'auto'), '');
  const oldFetch = globalThis.fetch, oldLocation = globalThis.location;
  globalThis.location = { origin: 'https://tesplay.test', href: 'https://tesplay.test/' };
  t.after(() => { globalThis.fetch = oldFetch; if (oldLocation === undefined) delete globalThis.location; else globalThis.location = oldLocation; });
  const found = [{ kind: 'sponsor', category: 'sponsor', start: 30, end: 60 }], asked = [];
  globalThis.fetch = async url => { asked.push(String(url)); return Response.json({ segments: found }); };
  assert.deepEqual(await loadSponsorSegments(ID, new AbortController().signal), found);
  assert.deepEqual(asked, [`/api/youtube/skips/${ID}`]);
  globalThis.fetch = async () => Response.json({ error: 'No' }, { status: 429 });
  assert.deepEqual(await loadSponsorSegments(ID, new AbortController().signal), []);
  globalThis.fetch = async (_url, { signal }) => { signal.throwIfAborted(); return Response.json({ segments: found }); };
  assert.deepEqual(await loadSponsorSegments(ID, AbortSignal.abort()), []);
});
