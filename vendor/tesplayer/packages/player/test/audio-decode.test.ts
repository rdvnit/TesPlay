import { describe, expect, it } from 'vitest';
import { stretchAudio } from '../src/audio-decode.js';
import type { DecodedAudioChunk } from '../src/worker-audio-decoder.js';

const sampleRate = 48_000;

async function* tone(starts: number[]): AsyncGenerator<DecodedAudioChunk> {
  for (const timestampSeconds of starts) {
    await Promise.resolve();
    yield {
      timestampSeconds,
      durationSeconds: 0.1,
      sampleRate,
      channels: [Float32Array.from({ length: 4_800 }, (_, i) => Math.sin(i / 10))],
    };
  }
}

async function collect(starts: number[], rate: number) {
  const output: DecodedAudioChunk[] = [];
  for await (const chunk of stretchAudio(tone(starts), rate)) output.push(chunk);
  return output;
}

describe('stretchAudio', () => {
  it.each([0.75, 1.5, 2])('lays pieces end to end at %s times speed', async (rate) => {
    const starts = Array.from({ length: 20 }, (_, index) => 5 + index / 10);
    const output = await collect(starts, rate);
    let at = 5;
    for (const chunk of output) {
      expect(chunk.timestampSeconds).toBeCloseTo(at, 6);
      at += chunk.durationSeconds * rate;
    }
    expect(at).toBeCloseTo(7, 2);
  });

  it('starts again at the new time after a gap', async () => {
    const output = await collect([0, 0.1, 0.2, 9, 9.1, 9.2], 1.5);
    const jump = output.find((chunk) => chunk.timestampSeconds >= 1);
    expect(jump?.timestampSeconds).toBe(9);
  });
});
