import { describe, expect, it } from 'vitest';
import { TimeStretcher } from '../src/time-stretch.js';

const RATES = [0.25, 0.5, 0.75, 1.25, 1.5, 2];

function tone(
  frequency: number,
  sampleRate: number,
  seconds: number,
  amplitude = 0.5,
  delay = 0,
): Float32Array {
  return Float32Array.from(
    { length: Math.round(sampleRate * seconds) },
    (_, index) =>
      amplitude * Math.sin((2 * Math.PI * frequency * (index - delay)) / sampleRate),
  );
}

function noise(length: number, seed = 1): Float32Array {
  let state = seed;
  return Float32Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return state / 2 ** 32;
  });
}

function syllables(sampleRate: number, seconds: number): Float32Array {
  const grain = noise(sampleRate * seconds, 9);
  let phase = 0;
  return grain.map((value, index) => {
    const time = index / sampleRate;
    phase += (120 + 30 * Math.sin(2 * Math.PI * 0.7 * time)) / sampleRate;
    const envelope = Math.max(0, Math.sin(2 * Math.PI * 2 * time));
    let voice = 0;
    for (let harmonic = 1; harmonic <= 8; harmonic += 1)
      voice += Math.sin(2 * Math.PI * harmonic * phase) / harmonic;
    return envelope * (0.2 * voice + 0.02 * value);
  });
}

function join(parts: Float32Array[]): Float32Array {
  const joined = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

function stretch(
  input: Float32Array[],
  sampleRate: number,
  rate: number,
  chunkSizes: number[] = [1024],
  stretcher = new TimeStretcher({ sampleRate, channels: input.length, rate }),
): Float32Array[] {
  const parts = input.map((): Float32Array[] => []);
  const collect = (output: Float32Array[]): void =>
    output.forEach((channel, index) => parts[index]!.push(channel));
  for (let offset = 0, turn = 0; offset < input[0]!.length; turn += 1) {
    const end = offset + chunkSizes[turn % chunkSizes.length]!;
    collect(stretcher.push(input.map((channel) => channel.subarray(offset, end))));
    offset = end;
  }
  collect(stretcher.flush());
  return parts.map(join);
}

function frequencyOf(signal: Float32Array, sampleRate: number): number {
  let first = -1;
  let last = -1;
  let cycles = -1;
  for (let index = 1; index < signal.length; index += 1) {
    const before = signal[index - 1]!;
    const after = signal[index]!;
    if (before < 0 && after >= 0) {
      last = index - after / (after - before);
      if (first < 0) first = last;
      cycles += 1;
    }
  }
  return (cycles * sampleRate) / (last - first);
}

function decibels(signal: Float32Array): number {
  return (
    10 * Math.log10(signal.reduce((sum, value) => sum + value ** 2, 0) / signal.length)
  );
}

function largestJump(signal: Float32Array): number {
  let largest = 0;
  for (let index = 1; index < signal.length; index += 1)
    largest = Math.max(largest, Math.abs(signal[index]! - signal[index - 1]!));
  return largest;
}

describe('TimeStretcher', { timeout: 30_000 }, () => {
  it.each(RATES)(
    'keeps a 440 Hz tone at its pitch, level and smoothness at %sx',
    (rate) => {
      for (const sampleRate of [8000, 44100, 48000, 96000]) {
        const input = tone(440, sampleRate, 1.5);
        const [output] = stretch([input], sampleRate, rate);
        expect(output!.length).toBe(Math.round(input.length / rate));
        expect(Math.abs(frequencyOf(output!, sampleRate) / 440 - 1)).toBeLessThan(0.01);
        expect(Math.abs(decibels(output!) - decibels(input))).toBeLessThan(0.3);
        const body = output!.subarray(0, output!.length - Math.round(sampleRate * 0.1));
        expect(largestJump(body)).toBeLessThan(largestJump(input) * 1.02);
        expect(largestJump(output!)).toBeLessThan(largestJump(input) * 1.5);
        const window = Math.round(sampleRate * 0.05);
        for (let start = 0; start + window <= output!.length; start += window)
          expect(
            Math.abs(decibels(output!.subarray(start, start + window)) - decibels(input)),
          ).toBeLessThan(0.5);
      }
    },
  );

  it.each(RATES)('keeps the level of noise and of speech-like sound at %sx', (rate) => {
    for (const input of [noise(48000 * 4), syllables(48000, 4)]) {
      const [output] = stretch([input], 48000, rate);
      expect(Math.abs(decibels(output!) - decibels(input))).toBeLessThan(1);
    }
  });

  it.each(RATES)('adds no jumps to speech-like sound at %sx', (rate) => {
    const input = syllables(48000, 4);
    expect(largestJump(stretch([input], 48000, rate)[0]!)).toBeLessThan(
      largestJump(input) * 1.2,
    );
  });

  it.each([...RATES, 1.1])('does not drift over five minutes at %sx', (rate) => {
    const sampleRate = 8000;
    const stretcher = new TimeStretcher({ sampleRate, channels: 1, rate });
    const chunk = tone(200, sampleRate, 0.1);
    let consumed = 0;
    let produced = 0;
    let smallest = Infinity;
    let largest = 0;
    let largestError = 0;
    for (let index = 0; index < 3000; index += 1) {
      produced += stretcher.push([chunk])[0]!.length;
      consumed += chunk.length;
      const buffered = consumed - produced * rate;
      smallest = Math.min(smallest, buffered);
      largest = Math.max(largest, buffered);
      largestError = Math.max(
        largestError,
        Math.abs(stretcher.bufferedInputFrames - buffered),
      );
    }
    expect(largestError).toBeLessThan(0.001);
    expect(smallest).toBeGreaterThanOrEqual(0);
    expect(largest / sampleRate).toBeLessThanOrEqual(
      0.01 + 0.02 * Math.max(1, rate) + 0.001,
    );
    produced += stretcher.flush()[0]!.length;
    expect(produced).toBe(Math.round(consumed / rate));
  });

  it.each(RATES)('places each event at its media time at %sx', (rate) => {
    const sampleRate = 48000;
    const input = new Float32Array(sampleRate * 20);
    const events = [1, 7.3, 13.9, 19];
    for (const event of events)
      input.set(tone(1000, sampleRate, 0.1), Math.round(event * sampleRate));
    const [output] = stretch([input], sampleRate, rate);
    for (const event of events) {
      const from = Math.round(((event - 0.4) / rate) * sampleRate);
      const onset = output!.subarray(from).findIndex((value) => Math.abs(value) > 0.05);
      const mediaTime = ((from + onset) / sampleRate) * rate;
      expect(Math.abs(mediaTime - event)).toBeLessThan(0.035);
    }
  });

  it.each(RATES)('gives the same samples for every chunk size at %sx', (rate) => {
    const input = [syllables(16000, 1), noise(16000, 3)];
    const expected = stretch(input, 16000, rate, [16000]);
    for (const sizes of [[1], [7, 480, 1, 3000], [1024], [4096]])
      expect(stretch(input, 16000, rate, sizes)).toEqual(expected);
  });

  it.each(RATES)('keeps channels aligned at %sx', (rate) => {
    const sampleRate = 48000;
    const input = Array.from({ length: 8 }, (_, channel) =>
      noise(sampleRate + 64).subarray(channel * 3, channel * 3 + sampleRate),
    );
    const output = stretch(input, sampleRate, rate);
    const reference = output[0]!;
    for (let channel = 1; channel < 8; channel += 1) {
      const other = output[channel]!;
      const correlation = (lag: number): number => {
        let sum = 0;
        for (let index = 32; index < reference.length - 32; index += 1)
          sum += reference[index]! * other[index - lag]!;
        return sum;
      };
      const lags = Array.from({ length: 49 }, (_, index) => index - 24);
      const best = lags.reduce((a, b) => (correlation(b) > correlation(a) ? b : a));
      expect(best).toBe(channel * 3);
    }
  });

  it('keeps opposite-phase stereo opposite', () => {
    const left = syllables(48000, 1);
    const [outputLeft, outputRight] = stretch([left, left.map((v) => -v)], 48000, 1.5);
    expect(outputRight!.every((value, index) => value + outputLeft![index]! === 0)).toBe(
      true,
    );
    expect(Math.abs(decibels(outputLeft!) - decibels(left))).toBeLessThan(1);
  });

  it('keeps silence silent and leaves its input alone', () => {
    for (const rate of [...RATES, 1]) {
      expect(
        stretch([new Float32Array(9600)], 48000, rate)[0]!.every((v) => v === 0),
      ).toBe(true);
      const input = noise(9600);
      stretch([input], 48000, rate);
      expect(input).toEqual(noise(9600));
    }
  });

  it('passes rate 1 through exactly in fresh arrays', () => {
    const stretcher = new TimeStretcher({ sampleRate: 48000, channels: 2, rate: 1 });
    const input = [noise(777), noise(777, 2)];
    const output = stretcher.push(input);
    expect(output).toEqual(input);
    expect(output[0]!.buffer).not.toBe(input[0]!.buffer);
    expect(stretcher.bufferedInputFrames).toBe(0);
    expect(stretcher.flush().map((channel) => channel.length)).toEqual([0, 0]);
  });

  it('starts clean after flush and reset', () => {
    const input = [syllables(48000, 1)];
    const stretcher = new TimeStretcher({ sampleRate: 48000, channels: 1, rate: 1.5 });
    expect(stretcher.flush()[0]!.length).toBe(0);
    expect(stretcher.push([new Float32Array(10)])[0]!.length).toBe(0);
    expect(stretcher.bufferedInputFrames).toBe(10);
    expect(stretcher.flush()[0]!.length).toBe(7);
    expect(stretcher.bufferedInputFrames).toBe(0);
    const expected = stretch(input, 48000, 1.5);
    expect(stretch(input, 48000, 1.5, [1024], stretcher)).toEqual(expected);
    stretcher.push([noise(5000)]);
    stretcher.reset();
    expect(stretcher.bufferedInputFrames).toBe(0);
    expect(stretch(input, 48000, 1.5, [1024], stretcher)).toEqual(expected);
  });

  it('rejects unusable options and mismatched input', () => {
    const options = { sampleRate: 48000, channels: 2, rate: 2 };
    for (const invalid of [
      { rate: 0 },
      { rate: NaN },
      { channels: 0 },
      { sampleRate: 0 },
    ])
      expect(() => new TimeStretcher({ ...options, ...invalid })).toThrow(RangeError);
    const stretcher = new TimeStretcher(options);
    expect(() => stretcher.push([new Float32Array(4)])).toThrow(RangeError);
    expect(() => stretcher.push([new Float32Array(4), new Float32Array(5)])).toThrow(
      RangeError,
    );
  });
});
