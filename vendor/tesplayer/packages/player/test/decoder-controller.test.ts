import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BoundedVideoDecoderController,
  type BoundedVideoDecoderControllerOptions,
  type DecoderControllerError,
  type OwnedVideoFrame,
  type VideoDecoderLike,
} from '../src/decoder-controller.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, resolve, reject };
}

function chunk(timestamp: number): EncodedVideoChunk {
  return { timestamp } as EncodedVideoChunk;
}

class IndependentFrameLedger {
  created = 0;
  closed = 0;
  duplicateCloses = 0;
  readonly closesById = new Map<number, number>();

  create(timestamp: number): VideoFrame {
    const id = ++this.created;
    let closed = false;
    const frame = {
      timestamp,
      displayWidth: 640,
      displayHeight: 360,
      close: (): void => {
        const calls = (this.closesById.get(id) ?? 0) + 1;
        this.closesById.set(id, calls);
        if (closed) {
          this.duplicateCloses++;
          return;
        }
        closed = true;
        this.closed++;
      },
    };
    return frame as unknown as VideoFrame;
  }
}

class FakeVideoDecoder implements VideoDecoderLike {
  decodeQueueSize = 0;
  state: CodecState = 'unconfigured';
  readonly submittedTimestamps: number[] = [];
  configureCalls = 0;
  flushCalls = 0;
  closeCalls = 0;
  flushResult: Promise<void> = Promise.resolve();
  configureFailure: Error | undefined;
  decodeFailure: Error | undefined;
  lastConfig: VideoDecoderConfig | null = null;

  constructor(readonly init: VideoDecoderInit) {}

  configure(config: VideoDecoderConfig): unknown {
    this.lastConfig = config;
    this.configureCalls++;
    if (this.configureFailure !== undefined) throw this.configureFailure;
    this.state = 'configured';
    return undefined;
  }

  decode(value: EncodedVideoChunk): unknown {
    if (this.decodeFailure !== undefined) throw this.decodeFailure;
    this.submittedTimestamps.push(value.timestamp);
    this.decodeQueueSize = 0;
    return undefined;
  }

  flush(): Promise<void> {
    this.flushCalls++;
    return this.flushResult;
  }

  close(): void {
    this.closeCalls++;
    this.state = 'closed';
  }

  output(frame: VideoFrame): void {
    this.init.output(frame);
  }

  error(error: DOMException): void {
    this.init.error(error);
  }
}

interface Harness {
  readonly controller: BoundedVideoDecoderController;
  readonly decoder: FakeVideoDecoder;
  readonly frames: IndependentFrameLedger;
  readonly delivered: OwnedVideoFrame[];
  readonly terminal: DecoderControllerError[];
}

function createHarness(
  overrides: Partial<BoundedVideoDecoderControllerOptions> = {},
): Harness {
  const frames = new IndependentFrameLedger();
  const delivered: OwnedVideoFrame[] = [];
  const terminal: DecoderControllerError[] = [];
  let decoder!: FakeVideoDecoder;
  const options = {
    createDecoder: (init: VideoDecoderInit) => {
      decoder = new FakeVideoDecoder(init);
      return decoder;
    },
    onFrame: (frame: OwnedVideoFrame) => {
      delivered.push(frame);
    },
    onTerminal: (error: DecoderControllerError) => {
      terminal.push(error);
    },
    maxAcceptedSubmissions: 2,
    maxFrameHandles: 2,
    reconciliationTimeoutMs: 10_000,
    flushTimeoutMs: 100,
    ...overrides,
  } as BoundedVideoDecoderControllerOptions;
  const controller = new BoundedVideoDecoderController(options);
  return { controller, decoder, frames, delivered, terminal };
}

const decoderConfig = { codec: 'vp8', codedWidth: 640, codedHeight: 360 };

afterEach(() => {
  vi.useRealTimers();
});

describe('BoundedVideoDecoderController fake-decoder contract', () => {
  it('bounds accepted work when decodeQueueSize is legally zero before output', async () => {
    const harness = createHarness();
    await harness.controller.configure(decoderConfig);

    await harness.controller.submit(chunk(1));
    await harness.controller.submit(chunk(2));
    let thirdSettled = false;
    const third = harness.controller.submit(chunk(3)).then(() => {
      thirdSettled = true;
    });
    await Promise.resolve();

    expect(harness.decoder.decodeQueueSize).toBe(0);
    expect(harness.decoder.submittedTimestamps).toEqual([1, 2]);
    expect(thirdSettled).toBe(false);
    expect(harness.controller.snapshot.acceptedSubmissions).toBe(2);
    expect(harness.controller.snapshot.peakAcceptedSubmissions).toBe(2);

    harness.decoder.output(harness.frames.create(1));
    await third;
    expect(harness.decoder.submittedTimestamps).toEqual([1, 2, 3]);
    expect(harness.controller.snapshot.peakAcceptedSubmissions).toBe(2);

    harness.decoder.output(harness.frames.create(2));
    harness.decoder.output(harness.frames.create(3));
    for (const frame of harness.delivered) frame.close();
    harness.controller.close();

    expect(harness.frames.created).toBe(3);
    expect(harness.frames.closed).toBe(3);
    expect(harness.frames.duplicateCloses).toBe(0);
    expect(harness.decoder.closeCalls).toBe(1);
  });

  it.each([
    { budget: 1, expectedDelivered: 0, expectedDropped: 3 },
    { budget: 2, expectedDelivered: 1, expectedDropped: 2 },
  ])(
    'reserves callback capacity for slow consumers at frame budget $budget',
    async ({ budget, expectedDelivered, expectedDropped }) => {
      const harness = createHarness({
        maxAcceptedSubmissions: 3,
        maxFrameHandles: budget,
      });
      await harness.controller.configure(decoderConfig);
      await harness.controller.submit(chunk(1));
      await harness.controller.submit(chunk(2));
      await harness.controller.submit(chunk(3));

      harness.decoder.output(harness.frames.create(1));
      harness.decoder.output(harness.frames.create(2));
      harness.decoder.output(harness.frames.create(3));

      expect(harness.delivered).toHaveLength(expectedDelivered);
      expect(harness.controller.snapshot.droppedFrames).toBe(expectedDropped);
      expect(harness.controller.snapshot.peakLiveFrameHandles).toBeLessThanOrEqual(
        budget,
      );
      expect(harness.frames.closed).toBe(expectedDropped);

      harness.controller.close();
      harness.controller.close();
      for (const frame of harness.delivered) frame.close();
      expect(harness.frames.closed).toBe(harness.frames.created);
      expect(harness.frames.duplicateCloses).toBe(0);
      expect(harness.decoder.closeCalls).toBe(1);
    },
  );

  it('reconciles one matching output, not mismatched or extra burst output, and bulk-reconciles only after flush', async () => {
    const harness = createHarness({
      maxAcceptedSubmissions: 3,
      maxFrameHandles: 3,
      onFrame: (frame) => {
        frame.close();
      },
    });
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(10));
    await harness.controller.submit(chunk(20));

    harness.decoder.output(harness.frames.create(999));
    harness.decoder.output(harness.frames.create(10));
    harness.decoder.output(harness.frames.create(10));

    expect(harness.controller.snapshot.acceptedSubmissions).toBe(1);
    expect(harness.controller.snapshot.reconciledByOutput).toBe(1);
    expect(harness.controller.snapshot.matchedOutputFrames).toBe(1);
    expect(harness.controller.snapshot.unmatchedOutputFrames).toBe(2);

    await harness.controller.flush();
    expect(harness.decoder.flushCalls).toBe(1);
    expect(harness.controller.snapshot.acceptedSubmissions).toBe(0);
    expect(harness.controller.snapshot.reconciledByFlush).toBe(1);
    harness.controller.close();
    expect(harness.frames.closed).toBe(harness.frames.created);
  });

  it('fails deterministically rather than spinning or flushing through delta work', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      maxAcceptedSubmissions: 1,
      reconciliationTimeoutMs: 20,
    });
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(1));
    const waiting = harness.controller.submit(chunk(2));
    const waitingRejection = expect(waiting).rejects.toMatchObject({
      code: 'RECONCILIATION_TIMEOUT',
    });

    await vi.advanceTimersByTimeAsync(20);
    await waitingRejection;
    expect(harness.decoder.submittedTimestamps).toEqual([1]);
    expect(harness.decoder.flushCalls).toBe(0);
    expect(harness.decoder.closeCalls).toBe(1);
    expect(harness.controller.snapshot.cancelledSubmissions).toBe(1);
    expect(harness.terminal).toHaveLength(1);
  });

  it('closes retained frames and settles producer waiters on abort without new work', async () => {
    const harness = createHarness({ maxAcceptedSubmissions: 1 });
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(1));
    harness.decoder.output(harness.frames.create(1));
    await harness.controller.submit(chunk(2));
    const waiting = harness.controller.submit(chunk(3));

    harness.controller.abort(new Error('generation replaced'));
    await expect(waiting).rejects.toMatchObject({ code: 'ABORTED' });
    await expect(harness.controller.submit(chunk(4))).rejects.toMatchObject({
      code: 'ABORTED',
    });
    await expect(harness.controller.configure(decoderConfig)).rejects.toMatchObject({
      code: 'ABORTED',
    });

    expect(harness.decoder.submittedTimestamps).toEqual([1, 2]);
    expect(harness.frames.closed).toBe(harness.frames.created);
    expect(harness.frames.duplicateCloses).toBe(0);
    expect(harness.decoder.closeCalls).toBe(1);
    expect(harness.terminal).toHaveLength(1);
  });

  it('fails and releases exact ownership when the consumer throws', async () => {
    const harness = createHarness({
      onFrame: () => {
        throw new Error('presentation queue rejected');
      },
    });
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(7));
    harness.decoder.output(harness.frames.create(7));

    expect(harness.controller.snapshot.terminalCode).toBe('CONSUMER_FAILED');
    expect(harness.frames.created).toBe(1);
    expect(harness.frames.closed).toBe(1);
    expect(harness.frames.duplicateCloses).toBe(0);
    expect(harness.decoder.closeCalls).toBe(1);
    expect(harness.terminal).toHaveLength(1);
  });

  it('handles decoder callback errors and repeat close with one decoder/frame close', async () => {
    const harness = createHarness();
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(4));
    harness.decoder.output(harness.frames.create(4));
    harness.decoder.error(new DOMException('native decoder failed', 'EncodingError'));
    harness.decoder.output(harness.frames.create(99));
    harness.controller.close();
    harness.controller.abort();

    expect(harness.controller.snapshot.terminalCode).toBe('DECODER_ERROR');
    expect(harness.frames.closed).toBe(2);
    expect(harness.frames.duplicateCloses).toBe(0);
    expect(harness.decoder.closeCalls).toBe(1);
    expect(harness.terminal).toHaveLength(1);
  });

  it('bounds a hung configure call and sinks its late rejection', async () => {
    vi.useFakeTimers();
    const harness = createHarness({ configureTimeoutMs: 20 });
    const configuringDeferred = deferred<undefined>();
    harness.decoder.configure = () => configuringDeferred.promise;

    const configuring = harness.controller.configure(decoderConfig);
    const configuringRejection = expect(configuring).rejects.toMatchObject({
      code: 'CONFIGURE_TIMEOUT',
    });
    await vi.advanceTimersByTimeAsync(20);
    await configuringRejection;
    expect(harness.decoder.closeCalls).toBe(1);
    configuringDeferred.reject(new Error('late configure rejection'));
    await Promise.resolve();
  });

  it('turns configure and decode throws into terminal failures and forbids later work', async () => {
    const configureHarness = createHarness();
    configureHarness.decoder.configureFailure = new Error('bad config');
    await expect(
      configureHarness.controller.configure(decoderConfig),
    ).rejects.toMatchObject({
      code: 'CONFIGURE_FAILED',
    });
    expect(configureHarness.decoder.closeCalls).toBe(1);

    const decodeHarness = createHarness();
    await decodeHarness.controller.configure(decoderConfig);
    decodeHarness.decoder.decodeFailure = new Error('decode rejected input');
    await expect(decodeHarness.controller.submit(chunk(1))).rejects.toMatchObject({
      code: 'DECODE_FAILED',
    });
    expect(decodeHarness.decoder.closeCalls).toBe(1);
    expect(decodeHarness.controller.snapshot.cancelledSubmissions).toBe(1);
    await expect(decodeHarness.controller.submit(chunk(2))).rejects.toMatchObject({
      code: 'DECODE_FAILED',
    });
  });

  it('handles nonstandard rejecting configure/decode promises without unhandled work', async () => {
    const configureHarness = createHarness();
    configureHarness.decoder.configure = () =>
      Promise.reject(new Error('async configure fail'));
    await expect(
      configureHarness.controller.configure(decoderConfig),
    ).rejects.toMatchObject({
      code: 'CONFIGURE_FAILED',
    });

    const decodeHarness = createHarness();
    await decodeHarness.controller.configure(decoderConfig);
    decodeHarness.decoder.decode = () => Promise.reject(new Error('async decode fail'));
    await expect(decodeHarness.controller.submit(chunk(1))).rejects.toMatchObject({
      code: 'DECODE_FAILED',
    });
    expect(configureHarness.decoder.closeCalls).toBe(1);
    expect(decodeHarness.decoder.closeCalls).toBe(1);
  });

  it('fails a rejecting flush without releasing accepted credits as successful', async () => {
    const harness = createHarness();
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(1));
    harness.decoder.flushResult = Promise.reject(new Error('flush rejected'));

    await expect(harness.controller.flush()).rejects.toMatchObject({
      code: 'FLUSH_FAILED',
    });
    expect(harness.controller.snapshot.reconciledByFlush).toBe(0);
    expect(harness.controller.snapshot.cancelledSubmissions).toBe(1);
    expect(harness.decoder.closeCalls).toBe(1);
  });

  it('bounds a hung flush, sinks its late rejection, and does not self-await on close', async () => {
    vi.useFakeTimers();
    const harness = createHarness({ flushTimeoutMs: 20 });
    const flushDeferred = deferred<undefined>();
    harness.decoder.flushResult = flushDeferred.promise;
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(1));

    const flushing = harness.controller.flush();
    const flushingRejection = expect(flushing).rejects.toMatchObject({
      code: 'FLUSH_TIMEOUT',
    });
    await vi.advanceTimersByTimeAsync(20);
    await flushingRejection;
    expect(harness.controller.snapshot.reconciledByFlush).toBe(0);
    expect(harness.controller.snapshot.cancelledSubmissions).toBe(1);
    expect(harness.decoder.closeCalls).toBe(1);

    flushDeferred.reject(new Error('late native rejection'));
    await Promise.resolve();
    await Promise.resolve();

    const closeHarness = createHarness();
    const secondFlush = deferred<undefined>();
    closeHarness.decoder.flushResult = secondFlush.promise;
    await closeHarness.controller.configure(decoderConfig);
    const closePending = closeHarness.controller.flush();
    const closeRejection = expect(closePending).rejects.toMatchObject({ code: 'CLOSED' });
    closeHarness.controller.close();
    await closeRejection;
    expect(closeHarness.decoder.closeCalls).toBe(1);
    secondFlush.reject(new Error('late after close'));
    await Promise.resolve();
  });

  it('delivers output emitted by flush before successful zero-output reconciliation', async () => {
    const harness = createHarness({
      maxAcceptedSubmissions: 2,
      onFrame: (frame) => {
        frame.close();
      },
    });
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(1));
    await harness.controller.submit(chunk(2));
    harness.decoder.flushResult = Promise.resolve().then(() => {
      harness.decoder.output(harness.frames.create(2));
    });

    await harness.controller.flush();
    expect(harness.controller.snapshot.reconciledByOutput).toBe(1);
    expect(harness.controller.snapshot.reconciledByFlush).toBe(1);
    expect(harness.controller.snapshot.deliveredFrames).toBe(1);
    harness.controller.close();
    expect(harness.frames.closed).toBe(harness.frames.created);
  });

  it('bounds concurrent admission waiters and permits a caller-local waiter abort', async () => {
    const harness = createHarness({
      maxAcceptedSubmissions: 1,
      maxAdmissionWaiters: 1,
    });
    await harness.controller.configure(decoderConfig);
    await harness.controller.submit(chunk(1));
    const signal = new AbortController();
    const waiting = harness.controller.submit(chunk(2), signal.signal);
    await expect(harness.controller.submit(chunk(3))).rejects.toMatchObject({
      code: 'ADMISSION_OVERFLOW',
    });

    signal.abort();
    await expect(waiting).rejects.toMatchObject({ code: 'ABORTED' });
    expect(harness.controller.state).toBe('configured');
    harness.decoder.output(harness.frames.create(1));
    for (const frame of harness.delivered) frame.close();
    harness.controller.close();
  });

  it('closes a malformed decoder candidate before reporting unavailable API', () => {
    let closes = 0;
    expect(
      () =>
        new BoundedVideoDecoderController({
          createDecoder: (() => ({
            close: (): void => {
              closes++;
            },
          })) as unknown as (init: VideoDecoderInit) => VideoDecoderLike,
          onFrame: () => undefined,
          maxAcceptedSubmissions: 1,
          maxFrameHandles: 1,
          reconciliationTimeoutMs: 10,
          flushTimeoutMs: 10,
        }),
    ).toThrow(expect.objectContaining({ code: 'API_UNAVAILABLE' }));
    expect(closes).toBe(1);
  });
});
