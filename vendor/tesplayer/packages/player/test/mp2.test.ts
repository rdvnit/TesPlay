import { describe, expect, it } from 'vitest';
import {
  detectMpegAudioLayer,
  inspectAlignedMpegAudioFrame,
  Mp2Decoder,
  type Mp2WorkerLike,
} from '../src/mp2.js';

function frame(header: readonly number[], length: number): Uint8Array {
  const value = new Uint8Array(length);
  value.set(header);
  return value;
}

const LAYER_II_FRAME = frame([0xff, 0xfd, 0x80, 0x00], 417);

interface DecoderInternals {
  readonly lifetimeState: 'active' | 'disposing' | 'terminated';
  readonly worker: Mp2WorkerLike | null;
}

function internals(decoder: Mp2Decoder): DecoderInternals {
  return decoder as unknown as DecoderInternals;
}

async function settlement(
  promise: Promise<unknown>,
): Promise<'resolved' | 'rejected' | 'pending'> {
  return Promise.race([
    promise.then(
      () => 'resolved' as const,
      () => 'rejected' as const,
    ),
    new Promise<'pending'>((resolve) => {
      setTimeout(() => {
        resolve('pending');
      }, 0);
    }),
  ]);
}

function pendingWorker(overrides: Partial<Mp2WorkerLike> = {}): Mp2WorkerLike {
  return {
    ready: new Promise<void>(() => undefined),
    decodeFrame: () => new Promise(() => undefined),
    reset: () => new Promise(() => undefined),
    free: () => new Promise(() => undefined),
    terminate: () => undefined,
    ...overrides,
  };
}

describe('MPEG audio frame validation', () => {
  it('accepts only aligned, length-valid Layer II frames', () => {
    expect(inspectAlignedMpegAudioFrame(LAYER_II_FRAME)).toMatchObject({
      layer: 2,
      frameLength: 417,
      sampleRate: 44_100,
      bitrateKbps: 128,
    });
    expect(detectMpegAudioLayer(LAYER_II_FRAME)).toBe(2);
    expect(detectMpegAudioLayer(frame([0xff, 0xfb, 0x90, 0x00], 417))).toBe(3);
    expect(
      detectMpegAudioLayer(Uint8Array.from([0x47, 0xff, 0xfd, 0x80, 0x00])),
    ).toBeNull();
    expect(detectMpegAudioLayer(Uint8Array.from([0xff, 0xfd, 0x80, 0x00]))).toBeNull();
  });
});

describe('MP2 worker lifetime', () => {
  it('does not begin deferred free after immediate force termination', async () => {
    let frees = 0;
    let terminations = 0;
    const worker = pendingWorker({
      free: () => {
        frees++;
        return new Promise(() => undefined);
      },
      terminate: () => {
        terminations++;
      },
    });
    const decoder = new Mp2Decoder(() => worker);
    const disposal = decoder.dispose();
    decoder.forceTerminate();
    await disposal;
    await Promise.resolve();
    expect({ frees, terminations }).toEqual({ frees: 0, terminations: 1 });
  });

  it('revokes new decode admission even if forced termination fails', async () => {
    let decodes = 0;
    const worker = pendingWorker({
      decodeFrame: () => {
        decodes++;
        return Promise.resolve({ channelData: [], samplesDecoded: 0, sampleRate: 44100 });
      },
      terminate: () => {
        throw new Error('termination failed');
      },
    });
    const decoder = new Mp2Decoder(() => worker);
    expect(() => {
      decoder.forceTerminate();
    }).toThrow();
    await expect(decoder.decode(LAYER_II_FRAME)).rejects.toThrow('MP2 decoder disposed');
    expect(decodes).toBe(0);
    expect(internals(decoder).worker).toBe(worker);
  });

  it('force-terminates with pending ready, decode, and free', async () => {
    let terminations = 0;
    const worker = pendingWorker({
      terminate: () => {
        terminations++;
      },
    });
    const decoder = new Mp2Decoder(() => worker);
    const readiness = decoder.ready();
    const decoding = decoder.decode(LAYER_II_FRAME);
    const disposing = decoder.dispose();

    await Promise.resolve();
    expect(internals(decoder).lifetimeState).toBe('disposing');
    expect(internals(decoder).worker).toBe(worker);
    decoder.forceTerminate();
    decoder.forceTerminate();

    expect(terminations).toBe(1);
    await expect(disposing).resolves.toBeUndefined();
    expect(await settlement(readiness)).toBe('pending');
    expect(await settlement(decoding)).toBe('pending');
    expect(internals(decoder)).toMatchObject({
      lifetimeState: 'terminated',
      worker: null,
    });
  });

  it('directly terminates when cooperative free rejects', async () => {
    let terminations = 0;
    const freeError = new Error('cooperative free rejected');
    const worker = pendingWorker({
      free: () => Promise.reject(freeError),
      terminate: () => {
        terminations++;
      },
    });
    const decoder = new Mp2Decoder(() => worker);

    await expect(decoder.dispose()).rejects.toBe(freeError);
    expect(terminations).toBe(1);
    expect(internals(decoder)).toMatchObject({
      lifetimeState: 'terminated',
      worker: null,
    });
    decoder.forceTerminate();
    await expect(decoder.dispose()).resolves.toBeUndefined();
    expect(terminations).toBe(1);
  });

  it('retains the worker when free and direct termination fail', async () => {
    let terminations = 0;
    const worker = pendingWorker({
      free: () => Promise.reject(new Error('cooperative free rejected')),
      terminate: () => {
        terminations++;
        if (terminations === 1) throw new Error('terminate failed');
      },
    });
    const decoder = new Mp2Decoder(() => worker);

    await expect(decoder.dispose()).rejects.toThrow(
      'MP2 cooperative and forced disposal failed',
    );
    expect(internals(decoder).lifetimeState).toBe('disposing');
    expect(internals(decoder).worker).toBe(worker);

    decoder.forceTerminate();
    expect(terminations).toBe(2);
    expect(internals(decoder)).toMatchObject({
      lifetimeState: 'terminated',
      worker: null,
    });
  });

  it('rejects a waiter when terminate throws, then retries', async () => {
    let terminations = 0;
    const worker = pendingWorker({
      terminate: () => {
        terminations++;
        if (terminations === 1) throw new Error('terminate failed');
      },
    });
    const decoder = new Mp2Decoder(() => worker);
    const disposing = decoder.dispose();
    await Promise.resolve();

    try {
      expect(() => {
        decoder.forceTerminate();
      }).toThrow('MP2 worker termination failed');
    } finally {
      await expect(disposing).rejects.toThrow('MP2 worker termination failed');
    }
    expect(internals(decoder).lifetimeState).toBe('disposing');
    expect(internals(decoder).worker).toBe(worker);

    decoder.forceTerminate();
    expect(terminations).toBe(2);
    expect(internals(decoder)).toMatchObject({
      lifetimeState: 'terminated',
      worker: null,
    });
    await expect(decoder.dispose()).resolves.toBeUndefined();
  });

  it('surfaces standalone terminate failure and retains authority for retry', () => {
    let terminations = 0;
    const worker = pendingWorker({
      terminate: () => {
        terminations++;
        if (terminations === 1) throw new Error('first termination failed');
      },
    });
    const decoder = new Mp2Decoder(() => worker);

    expect(() => {
      decoder.forceTerminate();
    }).toThrow('MP2 worker termination failed');
    expect(internals(decoder).lifetimeState).toBe('disposing');
    expect(internals(decoder).worker).toBe(worker);
    decoder.forceTerminate();
    expect(terminations).toBe(2);
    expect(internals(decoder)).toMatchObject({
      lifetimeState: 'terminated',
      worker: null,
    });
  });

  it('rejects absent force termination and detects its later removal', () => {
    const absent = pendingWorker();
    Reflect.deleteProperty(absent, 'terminate');
    expect(() => new Mp2Decoder(() => absent)).toThrow(
      'MP2 worker does not provide callable terminate()',
    );

    const worker = pendingWorker();
    const decoder = new Mp2Decoder(() => worker);
    Reflect.deleteProperty(worker, 'terminate');
    expect(() => {
      decoder.forceTerminate();
    }).toThrow('MP2 worker does not provide callable terminate()');
    expect(internals(decoder).lifetimeState).toBe('disposing');
    expect(internals(decoder).worker).toBe(worker);
  });

  it('shares concurrent disposal across dispose-then-force', async () => {
    let frees = 0;
    let terminations = 0;
    const worker = pendingWorker({
      free: () => {
        frees++;
        return new Promise(() => undefined);
      },
      terminate: () => {
        terminations++;
      },
    });
    const decoder = new Mp2Decoder(() => worker);
    const first = decoder.dispose();
    const second = decoder.dispose();
    await Promise.resolve();

    decoder.forceTerminate();
    decoder.forceTerminate();
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    await expect(decoder.dispose()).resolves.toBeUndefined();
    expect({ frees, terminations }).toEqual({ frees: 1, terminations: 1 });
  });

  it('remains idempotent when force termination precedes disposal', async () => {
    let frees = 0;
    let terminations = 0;
    const worker = pendingWorker({
      free: () => {
        frees++;
        return Promise.resolve();
      },
      terminate: () => {
        terminations++;
      },
    });
    const decoder = new Mp2Decoder(() => worker);

    decoder.forceTerminate();
    decoder.forceTerminate();
    await expect(Promise.all([decoder.dispose(), decoder.dispose()])).resolves.toEqual([
      undefined,
      undefined,
    ]);
    expect({ frees, terminations }).toEqual({ frees: 0, terminations: 1 });
  });

  it('confirms normal disposal after pinned free terminates', async () => {
    let frees = 0;
    let terminations = 0;
    const worker = pendingWorker({
      free: () => {
        frees++;
        worker.terminate?.();
        return Promise.resolve();
      },
      terminate: () => {
        terminations++;
      },
    });
    const decoder = new Mp2Decoder(() => worker);

    await expect(decoder.dispose()).resolves.toBeUndefined();
    await expect(decoder.dispose()).resolves.toBeUndefined();
    decoder.forceTerminate();
    expect({ frees, terminations }).toEqual({ frees: 1, terminations: 1 });
    expect(internals(decoder)).toMatchObject({
      lifetimeState: 'terminated',
      worker: null,
    });
  });

  it('frees a worker even when readiness rejects', async () => {
    let frees = 0;
    let terminations = 0;
    const worker = pendingWorker({
      ready: Promise.reject(new Error('init rejected')),
      free: () => {
        frees++;
        worker.terminate?.();
        return Promise.resolve();
      },
      terminate: () => {
        terminations++;
      },
    });
    const decoder = new Mp2Decoder(() => worker);

    await expect(decoder.ready()).rejects.toThrow('init rejected');
    await decoder.dispose();
    await decoder.dispose();
    expect({ frees, terminations }).toEqual({ frees: 1, terminations: 1 });
  });
});
