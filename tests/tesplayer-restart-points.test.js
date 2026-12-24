import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasPlayerEngine } from '../vendor/tesplayer/packages/player/dist/engine.js';

const nal = (...types) => Uint8Array.from(types.flatMap((type) => [0, 0, 0, 1, type, 1]));
const idr = nal(9, 0x67, 0x68, 6, 0x65), recovery = nal(9, 6, 0x41), delta = nal(9, 0x41);
const read = async (packets, start, config = { codec: 'avc1.640028' }) => {
  const keys = packets.filter((packet) => packet.type === 'key');
  const sink = {
    getKeyPacket: async (time) => keys.findLast((packet) => packet.timestamp <= time) ?? null,
    getFirstKeyPacket: async () => keys[0] ?? null,
    async *packets(first) { yield* packets.slice(packets.indexOf(first)); },
  };
  const engine = new CanvasPlayerEngine({ canvas: { width: 1, height: 1, getContext: () => ({ save() {}, fillRect() {}, restore() {} }) }, capabilities: {}, services: { now: () => 0 }, dependencies: { createPacketSink: () => sink } });
  engine.normalizeMediaTimestamp = (_kind, timestamp) => timestamp;
  const out = [];
  for await (const packet of engine.readPackets('video', { getDecoderConfig: async () => config }, start, 0, start, {})) out.push(`${packet.type}@${packet.timestamp}`);
  return out;
};
const at = (timestamp, type, data) => ({ timestamp, type, data, duration: 1 });
const stream = [at(0, 'key', idr), at(1, 'delta', delta), at(2, 'key', recovery), at(3, 'delta', delta), at(4, 'key', idr)];

test('playback never starts on a recovery point without parameter sets', async () => {
  assert.deepEqual(await read(stream, 3), ['key@0', 'delta@1', 'delta@2', 'delta@3', 'key@4']);
  assert.deepEqual(await read(stream, 4), ['key@4']);
});

test('streams without a better restart point keep the one they have', async () => {
  assert.deepEqual(await read(stream.slice(1, 4), 3), ['key@2', 'delta@3']);
});

test('streams that carry parameter sets in the decoder description are left alone', async () => {
  assert.deepEqual(await read(stream, 3, { codec: 'avc1.640028', description: new Uint8Array(1) }), ['key@2', 'delta@3', 'key@4']);
});
