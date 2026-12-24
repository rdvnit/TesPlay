import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FramePacer } from '../src/frame-pacer.js';

function screen(hidden = false) {
  const frames = new Map<number, (time: number) => void>();
  let handle = 0;
  return {
    pacer: new FramePacer({
      requestFrame: (callback) => {
        frames.set(++handle, callback);
        return handle;
      },
      cancelFrame: (id) => frames.delete(id),
      hidden: () => hidden,
    }),
    frames,
    refresh(time: number) {
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(time);
    },
  };
}

const live = () => new AbortController().signal;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('frame pacing', () => {
  it('resolves on the next refresh and leaves nothing pending', async () => {
    const { pacer, frames, refresh } = screen();
    const signal = live();
    const remove = vi.spyOn(signal, 'removeEventListener');
    const waiting = pacer.next(signal);
    expect(frames.size).toBe(1);
    refresh(16);
    await waiting;
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('falls back to a timer when refreshes stop, cancelling the request', async () => {
    const { pacer, frames } = screen();
    const waiting = pacer.next(live());
    await vi.advanceTimersByTimeAsync(100);
    await waiting;
    expect(frames.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses only the timer on a hidden page or without requestAnimationFrame', async () => {
    const { pacer, frames } = screen(true);
    for (const candidate of [pacer, new FramePacer()]) {
      const waiting = candidate.next(live());
      expect(frames.size).toBe(0);
      await vi.advanceTimersByTimeAsync(100);
      await waiting;
    }
  });

  it('rejects on abort and leaves nothing pending', async () => {
    const { pacer, frames } = screen();
    const controller = new AbortController();
    const waiting = pacer.next(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(frames.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    await expect(pacer.next(controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(frames.size).toBe(0);
  });

  it('measures the refresh interval, ignoring a missed refresh', async () => {
    const { pacer, refresh } = screen();
    expect(pacer.refreshSeconds).toBeCloseTo(1 / 60);
    for (const time of [0, 8, 24, 32]) {
      const waiting = pacer.next(live());
      refresh(time);
      await waiting;
    }
    expect(pacer.refreshSeconds).toBe(0.008);
    const stalled = pacer.next(live());
    await vi.advanceTimersByTimeAsync(100);
    await stalled;
    expect(pacer.refreshSeconds).toBeCloseTo(1 / 60);
  });
});
