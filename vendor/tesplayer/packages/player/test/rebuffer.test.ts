import { DEFAULT_PLAYER_POLICY } from '@canvas-stream-player/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasPlayerEngine } from '../src/engine.js';
import { PacketBuffer } from '../src/packet-buffer.js';

afterEach(() => {
  vi.useRealTimers();
});

function fixture() {
  const engine = new CanvasPlayerEngine({
    canvas: {
      getContext: () => ({ fillRect: () => undefined }),
    } as unknown as HTMLCanvasElement,
    capabilities: {} as never,
    policy: { ...DEFAULT_PLAYER_POLICY, softStallMs: 5_000 },
    services: { now: () => performance.now() } as never,
  });
  const internal = engine as unknown as {
    operation: { source: { buffers: unknown; retryingSince: number | null } };
    waitForBuffer(operation: unknown, position: number, seconds: number): Promise<void>;
  };
  const video = new PacketBuffer(0, {
    aheadSeconds: 40,
    behindSeconds: 30,
    maxBytes: 1_000_000,
  });
  internal.operation.source.buffers = {
    controller: new AbortController(),
    video,
    audio: null,
  };
  const add = (timestamp: number) =>
    video.push(
      { data: new Uint8Array(1), type: 'key', timestamp, duration: 1 },
      new AbortController().signal,
    );
  return { engine, internal, video, add };
}

describe('waiting after a stall', () => {
  it('continues only when enough seconds have arrived', async () => {
    vi.useFakeTimers();
    const { internal, add } = fixture();
    let ready = false;
    const waiting = internal.waitForBuffer(internal.operation, 0, 3).then(() => {
      ready = true;
    });
    await add(0);
    await add(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(ready).toBe(false);
    await add(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(ready).toBe(true);
    await waiting;
  });

  it('does not wait for more media at the end of a file', async () => {
    vi.useFakeTimers();
    const { internal, video, add } = fixture();
    await add(0);
    video.finish();
    await expect(
      internal.waitForBuffer(internal.operation, 0.5, 3),
    ).resolves.toBeUndefined();
  });

  it('gives up when nothing arrives, but not while a download is reconnecting', async () => {
    vi.useFakeTimers();
    const { internal } = fixture();
    let failure: unknown = null;
    internal.operation.source.retryingSince = 1;
    const waiting = internal
      .waitForBuffer(internal.operation, 0, 3)
      .catch((error: unknown) => {
        failure = error;
      });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(failure).toBeNull();
    internal.operation.source.retryingSince = null;
    await vi.advanceTimersByTimeAsync(6_000);
    await waiting;
    expect(failure).toMatchObject({ code: 'DEMUX_FAILED' });
  });
});
