import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoundedAsyncQueue, waitForDelay } from '../src/queue.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('bounded scheduling primitives', () => {
  it('never exceeds configured live queue occupancy', async () => {
    const depths: number[] = [];
    const queue = new BoundedAsyncQueue<number>(
      2,
      () => undefined,
      (depth) => {
        depths.push(depth);
      },
    );
    const signal = new AbortController().signal;
    await queue.push(1, signal);
    await queue.push(2, signal);
    let thirdResolved = false;
    const third = queue.push(3, signal).then(() => {
      thirdResolved = true;
    });
    await Promise.resolve();
    expect(thirdResolved).toBe(false);
    expect(queue.depth).toBe(2);
    expect(await queue.shift(signal)).toBe(1);
    await third;
    expect(queue.depth).toBe(2);
    expect(Math.max(...depths)).toBe(2);
    queue.close();
    expect(queue.depth).toBe(0);
    expect(depths.at(-1)).toBe(0);
  });

  it('removes abort listeners after every normally resolved wait', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const waits = Array.from({ length: 100 }, () => waitForDelay(5, controller.signal));
    await vi.advanceTimersByTimeAsync(5);
    await Promise.all(waits);
    expect(add).toHaveBeenCalledTimes(100);
    expect(remove).toHaveBeenCalledTimes(100);
  });
});
