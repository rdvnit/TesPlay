import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function moduleUrl(path) {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  }).outputText;
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
}
const { parseMatroskaHeader, ClusterScanner, ScannerPool, EmbeddedCueStore, EmbeddedSubtitles, blockText } = await import(moduleUrl('../src/matroska-subtitles.ts'));

const idBytes = id => { const out = []; let v = id; while (v) { out.unshift(v & 0xff); v = Math.floor(v / 256); } return out; };
const sizeBytes = n => { for (let len = 1; len <= 8; len++) if (n < 2 ** (7 * len) - 1) { const out = []; let v = n; for (let i = 0; i < len; i++) { out.unshift(v & 0xff); v = Math.floor(v / 256); } out[0] |= 0x80 >> (len - 1); return out; } };
const el = (id, ...parts) => { const body = Buffer.concat(parts.map(p => Buffer.isBuffer(p) ? p : Buffer.from(p))); return Buffer.concat([Buffer.from(idBytes(id)), Buffer.from(sizeBytes(body.length)), body]); };
const uint = (id, v) => { const out = []; do { out.unshift(v & 0xff); v = Math.floor(v / 256); } while (v); return el(id, out); };
const str = (id, v) => el(id, Buffer.from(v));
const unknownCluster = (...parts) => Buffer.concat([Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), ...parts]);
const block = (id, track, rel, payload) => el(id, Buffer.from([0x80 | track, (rel >> 8) & 0xff, rel & 0xff, 0x80]), Buffer.from(payload));

function file() {
  const tracks = el(0x1654ae6b,
    el(0xae, uint(0xd7, 1), uint(0x83, 1), str(0x86, 'V_MPEG4/ISO/AVC')),
    el(0xae, uint(0xd7, 2), uint(0x83, 0x11), str(0x86, 'S_TEXT/UTF8'), str(0x22b59c, 'eng'), uint(0x88, 1)),
    el(0xae, uint(0xd7, 3), uint(0x83, 0x11), str(0x86, 'S_TEXT/ASS'), str(0x22b59c, 'eng'), str(0x536e, 'English [CC]'), uint(0x88, 0)),
    el(0xae, uint(0xd7, 4), uint(0x83, 0x11), str(0x86, 'S_HDMV/PGS'), str(0x22b59c, 'spa')),
    el(0xae, uint(0xd7, 5), uint(0x83, 0x11), str(0x86, 'S_TEXT/UTF8'), str(0x22b59c, 'ger'), uint(0x55aa, 1)));
  const video = Buffer.alloc(40000, 0x1f);
  video.set([0x1f, 0x43, 0xb6, 0x75], 1000);
  const cluster1 = el(0x1f43b675, uint(0xe7, 10000),
    block(0xa3, 1, 0, video),
    el(0xa0, block(0xa1, 2, 500, '<i>Hello</i> there'), uint(0x9b, 2000)),
    el(0xa0, block(0xa1, 3, 600, '0,0,Default,,0,0,0,,{\\an8}Line one\\NLine, two'), uint(0x9b, 1500)),
    block(0xa3, 1, 40, video));
  const cluster2 = unknownCluster(uint(0xe7, 20000), block(0xa3, 1, 0, video), el(0xa0, block(0xa1, 2, 0, 'Second'), uint(0x9b, 1000)));
  const segment = Buffer.concat([Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    el(0x1549a966, uint(0x2ad7b1, 1000000)), tracks, el(0x1254c367, Buffer.alloc(300)), cluster1, cluster2]);
  return { bytes: Buffer.concat([el(0x1a45dfa3, str(0x4282, 'matroska')), segment]), clusterStart: 0 };
}

test('header lists text subtitle tracks with language, name and flags', () => {
  const { bytes } = file();
  const header = parseMatroskaHeader(new Uint8Array(bytes));
  assert.equal(header.timestampScale, 1000000);
  assert.deepEqual(header.tracks.map(t => [t.number, t.codec, t.language, t.name, t.default, t.forced, t.hearingImpaired]), [
    [2, 'srt', 'eng', null, true, false, false], [3, 'ass', 'eng', 'English [CC]', false, false, true], [5, 'srt', 'ger', null, true, true, false]]);
  assert.equal(parseMatroskaHeader(new Uint8Array([0, 0, 1, 0xba])), null);
});

function scan(bytes, chunkSize, from = 0) {
  const header = parseMatroskaHeader(new Uint8Array(bytes));
  const store = new EmbeddedCueStore(header);
  const scanner = new ClusterScanner(n => header.tracks.some(t => t.number === n), header.timestampScale, store.add);
  for (let i = from; i < bytes.length; i += chunkSize) scanner.push(new Uint8Array(bytes.subarray(i, i + chunkSize)));
  scanner.push(new Uint8Array(0));
  return store;
}

test('subtitle blocks are read from cluster bytes in any chunk size', () => {
  const { bytes } = file();
  for (const size of [1, 7, 333, 4096, 1 << 20]) {
    const store = scan(bytes, size);
    const english = store.cuesFor(2).map(c => [c.startSeconds, c.endSeconds, c.text]);
    assert.deepEqual(english.slice(0, 1), [[10.5, 12.5, 'Hello there']], `chunk ${size}`);
    assert.deepEqual(store.cuesFor(3).map(c => c.text), ['Line one\nLine, two'], `chunk ${size}`);
  }
  const tail = Buffer.concat([bytes, Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x81, 0xe7, 0x81, 0x00])]);
  assert.deepEqual(scan(tail, 500).cuesFor(2).map(c => [c.startSeconds, c.text]), [[10.5, 'Hello there'], [20, 'Second']]);
});

test('a response that starts mid-file resynchronises at the next real cluster', () => {
  const { bytes } = file();
  assert.equal(scan(bytes, 1000, 100).cuesFor(2)[0].text, 'Hello there');
  const late = Buffer.concat([bytes, Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x81, 0xe7, 0x81, 0x00])]);
  assert.deepEqual(scan(late, 999, 900).cuesFor(2).map(c => c.text), ['Second']);
});

function scanResponses(bytes, ranges, chunkSize = 777) {
  const header = parseMatroskaHeader(new Uint8Array(bytes));
  const store = new EmbeddedCueStore(header);
  const pool = new ScannerPool(n => header.tracks.some(t => t.number === n), header.timestampScale, store.add);
  for (const [start, end] of ranges) {
    const push = pool.open(start);
    for (let i = start; i < end; i += chunkSize) push(new Uint8Array(bytes.subarray(i, Math.min(end, i + chunkSize))));
  }
  return store;
}

test('a response that carries on where the last one stopped keeps the subtitles in between', () => {
  const { bytes } = file();
  const late = Buffer.concat([bytes, Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x81, 0xe7, 0x81, 0x00])]);
  const cue = late.indexOf(Buffer.from('<i>Hello</i>'));
  const stop = cue - 20000;
  for (const restart of [stop, stop - 4096, stop + 50]) {
    const texts = scanResponses(late, [[0, stop], [restart, late.length]]).cuesFor(2).map(c => c.text);
    assert.deepEqual(texts, ['Hello there', 'Second'], `restart at ${restart - stop}`);
  }
  assert.deepEqual(scanResponses(late, [[0, cue + 3], [cue + 3, late.length]]).cuesFor(2).map(c => c.text), ['Hello there', 'Second']);
  assert.deepEqual(scanResponses(late, [[0, 600], [900, late.length]]).cuesFor(2).map(c => c.text), ['Hello there', 'Second']);
  assert.deepEqual(scanResponses(late, [[0, 100], [900, late.length]]).cuesFor(2).map(c => c.text), ['Second']);
});

test('an older response stops feeding a scan once a newer one carries it on', () => {
  const { bytes } = file();
  const header = parseMatroskaHeader(new Uint8Array(bytes));
  const seen = [];
  const pool = new ScannerPool(n => n === 2, header.timestampScale, (track, start) => seen.push(start));
  const cue = bytes.indexOf(Buffer.from('<i>Hello</i>'));
  const first = pool.open(0);
  first(new Uint8Array(bytes.subarray(0, cue - 100)));
  const second = pool.open(cue - 100);
  first(new Uint8Array(bytes.subarray(cue - 100)));
  second(new Uint8Array(bytes.subarray(cue - 100)));
  second(new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0x81, 0xe7, 0x81, 0x00]));
  assert.deepEqual(seen, [10.5, 20]);
});

test('block text drops markup and ASS drawing commands', () => {
  assert.equal(blockText('<font color="red">Hi</font>\r\n  you ', 'srt'), 'Hi\nyou');
  assert.equal(blockText('1,0,Sign,,0,0,0,,{\\p1}m 0 0 l 10 10', 'ass'), '');
  assert.equal(blockText('1,0,Default,,0,0,0,,Hard\\hspace', 'ass'), 'Hard space');
});

test('subtitles are picked up from the player\'s own downloads, and other files are left alone', async () => {
  const { bytes } = file();
  const ready = [], embedded = new EmbeddedSubtitles(store => ready.push(store));
  const body = new ReadableStream({ start(controller) { for (let i = 0; i < bytes.length; i += 500) controller.enqueue(new Uint8Array(bytes.subarray(i, i + 500))); controller.close(); } });
  const watched = embedded.watch(new Response(body, { status: 206, headers: { 'Content-Range': `bytes 0-${bytes.length - 1}/${bytes.length}` } }));
  assert.deepEqual(Buffer.from(await watched.arrayBuffer()), bytes);
  assert.equal(ready.length, 1);
  assert.deepEqual(ready[0].cuesFor(2).map(c => c.text), ['Hello there']);
  embedded.dispose();
  const other = new EmbeddedSubtitles(() => assert.fail('not a Matroska file')), push = other.observe(0);
  push(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]));
  const response = new Response('x');
  assert.equal(other.watch(response), response);
});
