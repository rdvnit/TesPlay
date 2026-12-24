import type { EncodedPacket } from 'mediabunny';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  AudioWorkerError,
  decodeAudioInWorker,
  type DecodedAudioChunk,
  type EncodedAudioPacket,
} from '../src/worker-audio-decoder.js';

const RATE = 48_000;
const FRAMES = 1024;
const STEP = FRAMES / RATE;
const CONFIG: AudioDecoderConfig = {
  codec: 'mp4a.40.2',
  sampleRate: RATE,
  numberOfChannels: 2,
};

type Listener = (event: { data: unknown }) => void;

class FakeAudioData {
  closed = false;
  readonly numberOfFrames = FRAMES;
  constructor(
    readonly timestamp: number,
    readonly value: number,
    readonly sampleRate: number,
    readonly numberOfChannels = 2,
  ) {
    liveData.add(this);
  }
  copyTo(target: Float32Array, options: { planeIndex: number }): void {
    target.fill(this.value + options.planeIndex * 1000);
  }
  close(): void {
    liveData.delete(this);
  }
}

const liveData = new Set<FakeAudioData>();
let workers: FakeWorker[] = [];
let decodeError: Error | undefined;
let swallowEvery = 0;
let supported = true;

class FakeAudioDecoder {
  static isConfigSupported(): Promise<{ supported: boolean }> {
    return Promise.resolve({ supported });
  }
  decodeQueueSize = 0;
  private count = 0;
  private nextTimestamp: number | undefined;
  constructor(
    private readonly init: {
      output(data: FakeAudioData): void;
      error(error: Error): void;
    },
  ) {}
  configure(): void {}
  decode(chunk: { data: Uint8Array; timestamp: number }): void {
    this.decodeQueueSize++;
    queueMicrotask(() => {
      this.decodeQueueSize--;
      if (decodeError) {
        this.init.error(decodeError);
        return;
      }
      if (swallowEvery && ++this.count % swallowEvery === 0) return;
      const rate = chunk.data[1] ? RATE / 2 : RATE;
      const timestamp = this.nextTimestamp ?? Math.max(0, chunk.timestamp);
      this.nextTimestamp = timestamp + (FRAMES / rate) * 1e6;
      this.init.output(new FakeAudioData(timestamp, chunk.data[0] ?? 0, rate));
    });
  }
  async flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  close(): void {}
}

class FakeWorker {
  onmessage: Listener | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  chunkMessages = 0;
  private listener: Listener | undefined;
  private readonly loaded: Promise<void>;

  constructor() {
    workers.push(this);
    this.loaded = this.load();
  }

  protected async load(): Promise<void> {
    vi.resetModules();
    vi.stubGlobal('addEventListener', (_type: string, listener: Listener) => {
      this.listener = listener;
    });
    vi.stubGlobal(
      'postMessage',
      (message: { type: string }, options: { transfer: ArrayBuffer[] }) => {
        const data: unknown = structuredClone(message, options);
        if (message.type === 'chunk') this.chunkMessages++;
        setTimeout(() => {
          this.onmessage?.({ data });
        }, 0);
      },
    );
    await import('../src/audio-worker.js');
  }

  postMessage(message: unknown, transfer: ArrayBuffer[] = []): void {
    const data: unknown = structuredClone(message, { transfer });
    void this.loaded.then(() => {
      if (!this.terminated) this.listener?.({ data });
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

class SilentWorker extends FakeWorker {
  protected override load(): Promise<void> {
    return new Promise(() => undefined);
  }
}

const createWorker = (): Worker => new FakeWorker() as unknown as Worker;

function packet(index: number, timestamp = index * STEP, halfRate = 0): EncodedAudioPacket {
  return { data: Uint8Array.of(index, halfRate), timestamp, duration: STEP, type: 'key' };
}

function source(packets: readonly EncodedAudioPacket[], hangAtEnd = false) {
  const stats = { pulled: 0, returned: 0 };
  const iterable: AsyncIterable<EncodedAudioPacket> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const value = packets[stats.pulled];
        if (value) {
          stats.pulled++;
          return Promise.resolve({ value, done: false });
        }
        return hangAtEnd
          ? new Promise(() => undefined)
          : Promise.resolve({ value: undefined, done: true });
      },
      return: () => {
        stats.returned++;
        return Promise.resolve({ value: undefined, done: true });
      },
    }),
  };
  return { iterable, stats };
}

const sequence = (length: number): EncodedAudioPacket[] =>
  Array.from({ length }, (_, index) => packet(index));

async function collect(
  iterable: AsyncIterable<DecodedAudioChunk>,
): Promise<DecodedAudioChunk[]> {
  const chunks: DecodedAudioChunk[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

const totalFrames = (chunks: readonly DecodedAudioChunk[]): number =>
  chunks.reduce((sum, chunk) => sum + (chunk.channels[0]?.length ?? 0), 0);

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const unhandled: unknown[] = [];
const onUnhandled = (error: unknown): void => {
  unhandled.push(error);
};

beforeEach(() => {
  workers = [];
  liveData.clear();
  decodeError = undefined;
  swallowEvery = 0;
  supported = true;
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
  vi.stubGlobal('AudioDecoder', FakeAudioDecoder);
  vi.stubGlobal(
    'EncodedAudioChunk',
    class {
      constructor(init: object) {
        Object.assign(this, init);
      }
    },
  );
});

afterEach(async () => {
  vi.useRealTimers();
  await pause(60);
  process.off('unhandledRejection', onUnhandled);
  vi.unstubAllGlobals();
  expect(unhandled).toEqual([]);
});

describe('decodeAudioInWorker', () => {
  it('accepts mediabunny packets', () => {
    expectTypeOf<EncodedPacket>().toExtend<EncodedAudioPacket>();
  });

  it('coalesces frames, keeps their order and leaves the packets intact', async () => {
    const packets = sequence(23);
    const { iterable } = source(packets);
    const chunks = await collect(
      decodeAudioInWorker(iterable, CONFIG, {
        signal: new AbortController().signal,
        createWorker,
      }),
    );
    expect(chunks.map((chunk) => chunk.channels[0]?.length)).toEqual([
      5120, 5120, 5120, 5120, 3072,
    ]);
    chunks.forEach((chunk, index) => {
      expect(chunk.timestampSeconds).toBeCloseTo(index * 5 * STEP, 6);
      expect(chunk.durationSeconds).toBeCloseTo(
        (chunk.channels[0]?.length ?? 0) / RATE,
        9,
      );
    });
    const left = chunks.flatMap((chunk) => Array.from(chunk.channels[0] ?? []));
    const right = chunks.flatMap((chunk) => Array.from(chunk.channels[1] ?? []));
    expect(left.every((value, i) => value === Math.floor(i / FRAMES))).toBe(true);
    expect(right.every((value, i) => value === 1000 + Math.floor(i / FRAMES))).toBe(true);
    expect(packets.map((item) => Array.from(item.data))).toEqual(
      sequence(23).map((item) => Array.from(item.data)),
    );
    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminated).toBe(true);
    expect(liveData.size).toBe(0);
  });

  it('splits chunks at timestamp gaps and format changes', async () => {
    const { iterable } = source([
      packet(0),
      packet(1),
      packet(2, 10),
      packet(3, 10 + STEP),
      packet(4, 10 + 2 * STEP, 1),
    ]);
    const chunks = await collect(
      decodeAudioInWorker(iterable, CONFIG, {
        signal: new AbortController().signal,
        createWorker,
      }),
    );
    expect(
      chunks.map((chunk) => [
        Math.round(chunk.timestampSeconds * 1000),
        chunk.channels[0]?.length,
        chunk.sampleRate,
      ]),
    ).toEqual([
      [0, 2048, RATE],
      [10_000, 2048, RATE],
      [10_043, 1024, RATE / 2],
    ]);
  });

  it('follows packet timestamps that jump back and ignores small jitter', async () => {
    const { iterable } = source([
      packet(0, 5),
      packet(1, 5 + STEP + 0.004),
      packet(2, 1),
      packet(3, 1 + STEP - 0.004),
    ]);
    const chunks = await collect(
      decodeAudioInWorker(iterable, CONFIG, {
        signal: new AbortController().signal,
        createWorker,
      }),
    );
    expect(
      chunks.map((chunk) => [chunk.timestampSeconds, chunk.channels[0]?.length]),
    ).toEqual([
      [5, 2048],
      [1, 2048],
    ]);
  });

  it('keeps a negative first timestamp that the decoder clamps', async () => {
    const { iterable } = source([packet(0, -STEP), packet(1, 0), packet(2, STEP)]);
    const [chunk] = await collect(
      decodeAudioInWorker(iterable, CONFIG, {
        signal: new AbortController().signal,
        createWorker,
      }),
    );
    expect(chunk?.timestampSeconds).toBeCloseTo(-STEP, 6);
  });

  it('delivers a partial chunk promptly when the input is starved', async () => {
    const controller = new AbortController();
    const { iterable, stats } = source(sequence(2), true);
    const chunks = decodeAudioInWorker(iterable, CONFIG, {
      signal: controller.signal,
      createWorker,
    });
    const first = await chunks.next();
    expect((first.value as DecodedAudioChunk).channels[0]?.length).toBe(2 * FRAMES);
    const waiting = chunks.next();
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers[0]?.terminated).toBe(true);
    expect(stats.returned).toBe(1);
  });

  it('stops reading ahead until the consumer takes chunks', async () => {
    const { iterable, stats } = source(sequence(200));
    const chunks = decodeAudioInWorker(iterable, CONFIG, {
      signal: new AbortController().signal,
      createWorker,
      maxInFlight: 10,
    });
    await chunks.next();
    await pause(150);
    expect(stats.pulled).toBe(10);
    await chunks.next();
    await pause(150);
    expect(stats.pulled).toBe(15);
    await chunks.return(undefined);
    expect(workers[0]?.terminated).toBe(true);
    expect(stats.returned).toBe(1);
  });

  it('finishes with one packet in flight and with packets that decode to nothing', async () => {
    const single = await collect(
      decodeAudioInWorker(source(sequence(6)).iterable, CONFIG, {
        signal: new AbortController().signal,
        createWorker,
        maxInFlight: 1,
      }),
    );
    expect(totalFrames(single)).toBe(6 * FRAMES);
    swallowEvery = 2;
    const swallowed = await collect(
      decodeAudioInWorker(source(sequence(12)).iterable, CONFIG, {
        signal: new AbortController().signal,
        createWorker,
        maxInFlight: 2,
      }),
    );
    expect(totalFrames(swallowed)).toBe(6 * FRAMES);
  });

  it('terminates on abort while the consumer holds a chunk', async () => {
    const controller = new AbortController();
    const { iterable, stats } = source(sequence(100));
    const chunks = decodeAudioInWorker(iterable, CONFIG, {
      signal: controller.signal,
      createWorker,
    });
    await chunks.next();
    controller.abort();
    expect(workers[0]?.terminated).toBe(true);
    expect(stats.returned).toBe(1);
    await expect(chunks.next()).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('starts no worker when already aborted', async () => {
    const { iterable, stats } = source(sequence(1));
    await expect(
      collect(
        decodeAudioInWorker(iterable, CONFIG, { signal: AbortSignal.abort(), createWorker }),
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers).toHaveLength(0);
    expect(stats.returned).toBe(1);
  });

  it('passes a packet source error through unchanged', async () => {
    const failure = new Error('network');
    async function* broken(): AsyncGenerator<EncodedAudioPacket> {
      yield await Promise.resolve(packet(0));
      throw failure;
    }
    await expect(
      collect(
        decodeAudioInWorker(broken(), CONFIG, {
          signal: new AbortController().signal,
          createWorker,
        }),
      ),
    ).rejects.toBe(failure);
    expect(workers[0]?.terminated).toBe(true);
  });

  it('rejects with AudioWorkerError when decoding fails', async () => {
    decodeError = new Error('bad frame');
    await expect(
      collect(
        decodeAudioInWorker(source(sequence(3)).iterable, CONFIG, {
          signal: new AbortController().signal,
          createWorker,
        }),
      ),
    ).rejects.toMatchObject({ name: 'AudioWorkerError', message: 'bad frame' });
    expect(workers[0]?.terminated).toBe(true);
  });

  it('rejects when the worker crashes, cannot be created or never starts', async () => {
    const signal = new AbortController().signal;
    const crashing = collect(
      decodeAudioInWorker(source(sequence(3), true).iterable, CONFIG, {
        signal,
        createWorker: () => {
          const worker = new SilentWorker();
          setTimeout(() => {
            worker.onerror?.({ message: 'crash', preventDefault: () => undefined });
          }, 0);
          return worker as unknown as Worker;
        },
      }),
    );
    await expect(crashing).rejects.toBeInstanceOf(AudioWorkerError);
    expect(workers[0]?.terminated).toBe(true);

    const { iterable, stats } = source(sequence(1));
    await expect(
      collect(
        decodeAudioInWorker(iterable, CONFIG, {
          signal,
          createWorker: () => {
            throw new Error('blocked');
          },
        }),
      ),
    ).rejects.toBeInstanceOf(AudioWorkerError);
    expect(stats.returned).toBe(1);

    vi.useFakeTimers();
    const silent = expect(
      collect(
        decodeAudioInWorker(source(sequence(1), true).iterable, CONFIG, {
          signal,
          createWorker: () => new SilentWorker() as unknown as Worker,
        }),
      ),
    ).rejects.toBeInstanceOf(AudioWorkerError);
    await vi.advanceTimersByTimeAsync(5000);
    await silent;
    expect(workers.at(-1)?.terminated).toBe(true);
  });
});

describe('canDecodeAudioInWorker', () => {
  async function load() {
    vi.resetModules();
    return (await import('../src/worker-audio-decoder.js')).canDecodeAudioInWorker;
  }

  it('asks a worker once per configuration', async () => {
    const canDecode = await load();
    vi.stubGlobal('Worker', FakeWorker);
    expect(await canDecode(CONFIG)).toBe(true);
    expect(await canDecode(CONFIG)).toBe(true);
    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminated).toBe(true);
    supported = false;
    expect(await canDecode({ ...CONFIG, codec: 'ec-3' })).toBe(false);
  });

  it('is false without Worker, for raw PCM and without AudioDecoder in the worker', async () => {
    const canDecode = await load();
    vi.stubGlobal('Worker', undefined);
    expect(await canDecode(CONFIG)).toBe(false);
    vi.stubGlobal('Worker', FakeWorker);
    for (const codec of ['pcm-s16', 'pcm-f32be', 'ulaw', 'alaw'])
      expect(await canDecode({ ...CONFIG, codec })).toBe(false);
    expect(workers).toHaveLength(0);
    vi.stubGlobal('AudioDecoder', undefined);
    expect(await canDecode(CONFIG)).toBe(false);
  });

  it('remembers that the worker does not start', async () => {
    const canDecode = await load();
    vi.stubGlobal('Worker', SilentWorker);
    vi.useFakeTimers();
    const first = canDecode(CONFIG);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toBe(false);
    expect(workers[0]?.terminated).toBe(true);
    expect(await canDecode({ ...CONFIG, codec: 'opus' })).toBe(false);
    expect(workers).toHaveLength(1);
  });
});
