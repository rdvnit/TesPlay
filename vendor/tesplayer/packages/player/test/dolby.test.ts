import type { Ac3Module } from '@mediabunny/ac3/wasm';
import { describe, expect, it, vi } from 'vitest';
import type { DecodedPcmData } from '../src/audio-worker-host.js';
import { DolbyDecoder, dolbyLayout, isDolbyCodec, mixToStereo } from '../src/dolby.js';

const ac3 = (mode: number, mixBits: number, lfe: number): Uint8Array => {
  const tail = (mode << 13) | (lfe << (12 - mixBits));
  return Uint8Array.of(0x0b, 0x77, 0, 0, 0, 8 << 3, tail >> 8, tail & 0xff);
};
const eac3 = (mode: number, lfe: number): Uint8Array =>
  Uint8Array.of(0x0b, 0x77, 0, 0, (3 << 4) | (mode << 1) | lfe, 16 << 3, 0, 0);

describe('Dolby decoding', () => {
  it('recognises AC-3 and E-AC-3 only', () => {
    expect(['ac-3', 'ec-3', 'ac3', 'eac3'].every(isDolbyCodec)).toBe(true);
    expect(['mp4a.40.2', 'dtsc', 'mlpa'].some(isDolbyCodec)).toBe(false);
  });

  it.each([
    ['AC-3 5.1', ac3(7, 4, 1), 6],
    ['E-AC-3 5.1', eac3(7, 1), 6],
    ['E-AC-3 7.1', eac3(7, 1), 8],
  ])('keeps the centre on both sides and drops the LFE in %s', (_name, frame, count) => {
    const layout = dolbyLayout(frame, count);
    expect(layout).toHaveLength(count);
    expect(layout[2]?.[0]).toBeCloseTo(Math.SQRT1_2);
    expect(layout[2]?.[1]).toBeCloseTo(Math.SQRT1_2);
    expect(layout[3]).toEqual([0, 0]);
  });

  it('reads layouts without a centre, without an LFE and in mono', () => {
    expect(dolbyLayout(eac3(6, 1), 5)[2]).toEqual([0, 0]);
    expect(dolbyLayout(eac3(7, 0), 5)[3]?.[1]).toBe(0);
    expect(dolbyLayout(ac3(2, 2, 0), 2)).toEqual([
      [1, 0],
      [0, 1],
    ]);
    const [left, right] = mixToStereo([Float32Array.of(1)], dolbyLayout(eac3(1, 0), 1));
    expect(left[0]).toBeCloseTo(Math.SQRT1_2);
    expect(right[0]).toBe(left[0]);
  });

  it('rounds off loud peaks instead of clipping them', () => {
    const layout = dolbyLayout(eac3(7, 1), 6);
    const mix = (level: number): number =>
      mixToStereo(
        layout.map(() => Float32Array.of(level)),
        layout,
      )[0][0] ?? 0;
    expect(mix(1)).toBeLessThanOrEqual(1);
    expect(mix(-1)).toBeGreaterThanOrEqual(-1);
    expect(mix(0.2)).toBeCloseTo(0.2 * (1 + Math.SQRT2));
  });

  it('fills a damaged frame with silence, and gives up when nothing decodes', async () => {
    const module = {
      HEAPU8: new Uint8Array(64),
      _init_decoder: () => 1,
      _configure_decode_packet: () => 8,
      _decode_packet: () => -1,
    } as unknown as Ac3Module;
    const output = vi.fn<(data: DecodedPcmData) => void>();
    const error = vi.fn();
    const config = { codec: 'ac-3', sampleRate: 48_000, numberOfChannels: 6 };
    const decoder = new DolbyDecoder(Promise.resolve(module), config, output, error);
    const packet = { data: ac3(7, 4, 1), timestamp: 1, duration: 0.032, type: 'key' } as const;
    decoder.decode(packet);
    await decoder.flush();
    expect(output.mock.calls[0]?.[0].numberOfFrames).toBe(1536);
    expect(error).not.toHaveBeenCalled();
    for (let index = 0; index < 40; index++) decoder.decode(packet);
    await decoder.flush().catch(() => undefined);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
