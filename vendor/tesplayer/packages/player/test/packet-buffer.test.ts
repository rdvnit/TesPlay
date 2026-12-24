import { describe, expect, it } from 'vitest';
import { PacketBuffer, pumpPackets, type BufferedPacket } from '../src/packet-buffer.js';

const limits = { aheadSeconds: 40, behindSeconds: 30, maxBytes: 1_000_000 };

function* packets(from: number, to: number, size = 10): Generator<BufferedPacket> {
  for (let time = from; time < to; time++)
    yield {
      data: new Uint8Array(size),
      type: time % 2 === 0 ? 'key' : 'delta',
      timestamp: time,
      duration: 1,
    };
}

async function* stream(from: number, to: number, size?: number) {
  for (const packet of packets(from, to, size)) {
    await Promise.resolve();
    yield packet;
  }
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

async function take(source: AsyncGenerator<BufferedPacket>, count: number) {
  const times: number[] = [];
  for await (const packet of source) {
    times.push(packet.timestamp);
    if (times.length === count) break;
  }
  return times;
}

describe('PacketBuffer', () => {
  it('stops reading at the ahead limit and keeps the behind window', async () => {
    const controller = new AbortController();
    const buffer = new PacketBuffer(0, limits);
    const pump = pumpPackets(buffer, stream(0, 500), controller.signal);
    await settle();
    expect(buffer.end).toBe(40);
    buffer.setPlayhead(60);
    await settle();
    expect(buffer.start).toBe(30);
    expect(buffer.end).toBe(100);
    expect([buffer.covers(50), buffer.covers(70), buffer.covers(20)]).toEqual([
      true,
      true,
      false,
    ]);
    controller.abort();
    await pump;
  });

  it('reads from the key packet at or before the position', async () => {
    const { signal } = new AbortController();
    const buffer = new PacketBuffer(0, limits);
    await pumpPackets(buffer, stream(0, 20), signal);
    expect(await take(buffer.read(7, signal), 3)).toEqual([6, 7, 8]);
  });

  it('stays within its byte limit while playing on', async () => {
    const controller = new AbortController();
    const buffer = new PacketBuffer(0, { ...limits, maxBytes: 2_000 });
    const pump = pumpPackets(buffer, stream(0, 500, 100), controller.signal);
    for (let time = 0; time < 200; time++) {
      buffer.setPlayhead(time);
      await Promise.resolve();
      if (time % 20 === 0) await settle();
      expect(buffer.byteLength).toBeLessThanOrEqual(2_000);
      expect(buffer.covers(time)).toBe(true);
    }
    controller.abort();
    await pump;
  });

  it('plays out what arrived before reporting a failure', async () => {
    const { signal } = new AbortController();
    const buffer = new PacketBuffer(0, limits);
    await pumpPackets(
      buffer,
      (async function* () {
        yield* stream(0, 2);
        throw new Error('connection lost');
      })(),
      signal,
    );
    const seen: number[] = [];
    await expect(
      (async () => {
        for await (const packet of buffer.read(0, signal)) seen.push(packet.timestamp);
      })(),
    ).rejects.toThrow('connection lost');
    expect(seen).toEqual([0, 1]);
  });

  it('does not keep the larger network chunk alive', async () => {
    const { signal } = new AbortController();
    const buffer = new PacketBuffer(0, limits);
    const chunk = new Uint8Array(1_000);
    await buffer.push(
      { data: chunk.subarray(0, 10), type: 'key', timestamp: 0, duration: 1 },
      signal,
    );
    for await (const packet of buffer.read(0, signal)) {
      expect(packet.data.buffer.byteLength).toBe(10);
      break;
    }
  });
});
