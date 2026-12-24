import { describe, expect, it } from 'vitest';
import { MediaClock, presentationDelaySeconds } from '../src/clock.js';

describe('MediaClock', () => {
  it('uses monotonic milliseconds provisionally and an audio anchor later', () => {
    const clock = new MediaClock();
    clock.start(10, 1000);
    expect(clock.now(1500)).toBeCloseTo(10.5);
    clock.anchorAudio(11, 20);
    expect(clock.now(9999, 20.25)).toBeCloseTo(11.25);
    clock.setRate(2, 9999, 20.25);
    expect(clock.now(9999, 20.75)).toBeCloseTo(12.25);
  });
  it('implements the signed offset convention physically', () => {
    expect(presentationDelaySeconds('video', 350)).toBe(0.35);
    expect(presentationDelaySeconds('audio', 350)).toBe(0);
    expect(presentationDelaySeconds('video', -350)).toBe(0);
    expect(presentationDelaySeconds('audio', -350)).toBe(0.35);
  });
});
