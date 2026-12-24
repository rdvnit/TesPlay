import type {
  ClientCapabilities,
  PlaybackSession,
  PlayerEngineServices,
  PlayerEvent,
  PlayerLoadRequest,
} from '@canvas-stream-player/contracts';
import { DEFAULT_PLAYER_POLICY } from '@canvas-stream-player/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasPlayerEngine } from '../src/engine.js';
import type {
  EnginePipeline,
  PlayerEngineDependencies,
  VideoDecoderLike,
} from '../src/engine.js';
import type { EngineFault } from '../src/errors.js';
import { Mp2Decoder, type Mp2WorkerLike } from '../src/mp2.js';

function canvas(): HTMLCanvasElement {
  const context = {
    save: () => undefined,
    restore: () => undefined,
    fillRect: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
    drawImage: () => undefined,
    fillStyle: '#000',
  };
  return {
    width: 640,
    height: 360,
    clientWidth: 640,
    clientHeight: 360,
    getContext: () => context,
  } as unknown as HTMLCanvasElement;
}

const capabilities = {
  measuredAt: '2026-09-28T00:00:00.000Z',
  synthetic: true,
  userAgent: 'review-probe',
  platform: 'review-probe',
  screen: { width: 640, height: 360, colorDepth: 24, devicePixelRatio: 1 },
  touchPoints: 0,
  hardwareConcurrency: 1,
  webglRenderer: null,
  canvas2d: true,
  webAudio: false,
  audioContextState: 'unsupported',
  webCodecs: { videoDecoder: false, audioDecoder: false },
  mediaSession: false,
  fullscreen: false,
  codecs: [],
} satisfies ClientCapabilities;

function session(id: string): PlaybackSession {
  return {
    id,
    resolutionId: `resolution-${id}`,
    state: 'ready',
    route: 'direct',
    streamKind: 'direct-file',
    isLive: false,
    protection: 'clear',
    createdAt: '2026-09-28T00:00:00.000Z',
    expiresAt: '2026-09-29T00:00:00.000Z',
    endpoints: [
      {
        resourceId: `resource-${id}`,
        role: 'muxed',
        accessUrl: `https://media.test/${id}`,
        route: 'direct',
        mimeType: 'video/mp4',
        rangeSupported: true,
        expiresAt: '2026-09-29T00:00:00.000Z',
      },
    ],
    tracks: [],
    qualities: [],
    subtitles: [],
    restriction: null,
    generationId: `generation-${id}`,
  };
}

function request(value: PlaybackSession, autoplay = false): PlayerLoadRequest {
  return {
    session: value,
    resumePositionSeconds: 0,
    autoplay,
    startAtLiveEdge: false,
    preferredQualityId: null,
    preferredAudioTrackId: null,
    preferredSubtitleTrackId: null,
    signedAvOffsetMs: 0,
  };
}

function emptyPipeline(input: { dispose(): void }): EnginePipeline {
  return {
    inputs: [input],
    videoTrack: null,
    audioTrack: null,
    timelineOrigin: 0,
    duration: 10,
    seekableStart: 0,
    seekableEnd: 10,
    liveRefreshSeconds: null,
    actualQualityId: null,
    actualAudioTrackId: null,
  };
}

function services(overrides: Partial<PlayerEngineServices> = {}): PlayerEngineServices {
  return {
    now: () => performance.now(),
    reportDiagnostic: () => Promise.resolve(),
    requestCompatibility: () => Promise.reject(new Error('compatibility unavailable')),
    ...overrides,
  };
}

function engine(
  dependencies: PlayerEngineDependencies,
  serviceOverrides: Partial<PlayerEngineServices> = {},
  timeoutMs = 20,
): CanvasPlayerEngine {
  return new CanvasPlayerEngine({
    canvas: canvas(),
    capabilities,
    policy: {
      ...DEFAULT_PLAYER_POLICY,
      startupTimeoutMs: {
        ...DEFAULT_PLAYER_POLICY.startupTimeoutMs,
        direct: timeoutMs,
      },
      maxVideoFrames: 2,
    },
    services: services(serviceOverrides),
    dependencies: {
      ...dependencies,
      inspectPipeline:
        dependencies.inspectPipeline ??
        ((pipeline) =>
          Promise.resolve({
            duration: pipeline.duration,
            seekableStart: pipeline.seekableStart,
            seekableEnd: pipeline.seekableEnd,
          })),
    },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ef4a744 independent review counterexamples', () => {
  it('does not let a timed-out stale selection restore A over ready B', async () => {
    const inputA = { dispose: vi.fn() };
    const inputB = { dispose: vi.fn() };
    const selectable = session('A');
    selectable.qualities.push({
      id: 'q',
      label: 'quality',
      width: 640,
      height: 360,
      bandwidth: 1,
      averageBandwidth: 1,
      videoCodec: 'avc1',
      audioCodec: null,
      frameRate: 25,
    });
    let capturedGeneration: string | undefined;
    const player = engine(
      {
        openPipeline: ({ session: current, registerInput }) => {
          const input = current.id === 'A' ? inputA : inputB;
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
      },
      {
        requestSelection: (_sessionId, selection) => {
          capturedGeneration = selection.expectedGenerationId;
          return new Promise(() => undefined);
        },
      },
    );
    try {
      await player.load(request(selectable));
      const selecting = player.dispatch({ type: 'select-quality', qualityId: 'q' });
      void selecting.catch(() => undefined);
      await Promise.resolve();
      await player.load(request(session('B')));
      expect(capturedGeneration).toBe('generation-A');
      const authoritativeB = player.getSnapshot();
      await expect(selecting).rejects.toMatchObject<Partial<EngineFault>>({
        code: 'STALE_OPERATION',
      });
      expect(player.getSnapshot()).toEqual(authoritativeB);
    } finally {
      await player.destroy();
    }
  });

  it('does not let stale audio-unlock timeout mutate or notify against B', async () => {
    let state: AudioContextState = 'suspended';
    class HungAudioContext {
      get state(): AudioContextState {
        return state;
      }
      currentTime = 0;
      destination = {} as AudioDestinationNode;
      resume = () => new Promise<void>(() => undefined);
      close = () => Promise.resolve();
      createGain(): GainNode {
        return {
          connect: () => undefined,
          disconnect: () => undefined,
          gain: { setValueAtTime: () => undefined },
        } as unknown as GainNode;
      }
    }
    vi.stubGlobal('AudioContext', HungAudioContext);
    const input = { dispose: vi.fn() };
    const events: PlayerEvent[] = [];
    const player = engine({
      openPipeline: ({ registerInput }) => {
        registerInput(input);
        return Promise.resolve(emptyPipeline(input));
      },
    });
    player.subscribe((event) => events.push(event));
    try {
      const unlocking = player.unlockAudio();
      void unlocking.catch(() => undefined);
      await Promise.resolve();
      state = 'running';
      await player.load(request(session('B')));
      const authoritativeB = player.getSnapshot();
      const eventCount = events.length;
      await expect(unlocking).rejects.toMatchObject<Partial<EngineFault>>({
        code: 'STALE_OPERATION',
      });
      expect(player.getSnapshot()).toEqual(authoritativeB);
      expect(events.slice(eventCount)).toEqual([]);
    } finally {
      await player.destroy();
    }
  });

  it('keeps fatal A cleanup/reporting from crossing a reentrant B load', async () => {
    const events: PlayerEvent[] = [];
    const reports: Parameters<PlayerEngineServices['reportDiagnostic']>[0][] = [];
    let loadB: Promise<void> | null = null;
    let eventCountAtBStart = -1;
    const inputB = { dispose: vi.fn() };
    const inputA = {
      dispose: vi.fn(() => {
        eventCountAtBStart = events.length;
        loadB = player.load(request(session('B')));
      }),
    };
    const player = engine(
      {
        openPipeline: ({ session: current, registerInput }) => {
          if (current.id === 'A') {
            registerInput(inputA);
            return Promise.reject(new Error('fatal A open failure'));
          }
          registerInput(inputB);
          return Promise.resolve(emptyPipeline(inputB));
        },
      },
      {
        reportDiagnostic: (event) => {
          reports.push(event);
          return Promise.resolve();
        },
      },
      100,
    );
    player.subscribe((event) => events.push(event));
    try {
      await expect(player.load(request(session('A')))).rejects.toMatchObject<
        Partial<EngineFault>
      >({ code: 'STALE_OPERATION' });
      expect(loadB).not.toBeNull();
      await Promise.resolve(loadB);
      expect(player.getSnapshot()).toMatchObject({
        phase: 'ready',
        sessionId: 'B',
        diagnostics: { lastError: null },
      });
      expect(
        events.slice(eventCountAtBStart).filter((event) => event.type === 'error'),
      ).toEqual([]);
      expect(
        reports.filter((event) => event.sessionId === 'B' && event.category === 'error'),
      ).toEqual([]);
    } finally {
      await player.destroy();
    }
  });

  it('keeps the absolute load deadline while route demotion ignores abort', async () => {
    const input = { dispose: vi.fn() };
    const player = engine(
      {
        openPipeline: ({ registerInput }) => {
          registerInput(input);
          return Promise.reject(new Error('open failed'));
        },
      },
      {
        requestRouteDemotion: () => new Promise(() => undefined),
      },
    );
    try {
      const outcome = await Promise.race([
        player.load(request(session('A'))).then(
          () => 'resolved',
          (error: unknown) =>
            typeof error === 'object' && error !== null && 'code' in error
              ? String(error.code)
              : 'rejected',
        ),
        sleep(80).then(() => 'pending'),
      ]);
      expect(outcome).not.toBe('pending');
    } finally {
      await player.destroy();
    }
  });

  it('bounds accepted decoder work even after decodeQueueSize falls before output', async () => {
    class EncodedVideoChunkStub {
      readonly timestamp: number;
      readonly type: EncodedVideoChunkType;
      constructor(init: EncodedVideoChunkInit) {
        this.timestamp = init.timestamp;
        this.type = init.type;
      }
    }
    vi.stubGlobal('EncodedVideoChunk', EncodedVideoChunkStub);
    let submitted = 0;
    let closeCalls = 0;
    const flush = new Promise<void>(() => undefined);
    const fakeDecoder: VideoDecoderLike = {
      decodeQueueSize: 0,
      state: 'configured',
      configure: () => undefined,
      decode: () => {
        submitted++;
      },
      flush: () => flush,
      close: () => {
        closeCalls++;
      },
    };
    const packets = Array.from({ length: 50 }, (_, index) => ({
      type: index === 0 ? ('key' as const) : ('delta' as const),
      timestamp: index / 25,
      duration: 1 / 25,
      data: new Uint8Array([index]),
    }));
    const packetSink = {
      getKeyPacket: () => Promise.resolve(packets[0]),
      getFirstKeyPacket: () => Promise.resolve(packets[0]),
      async *packets() {
        await Promise.resolve();
        yield* packets;
      },
    };
    const videoTrack = {
      getDecoderConfig: () =>
        Promise.resolve({ codec: 'avc1.42E01E', codedWidth: 640, codedHeight: 360 }),
    };
    const input = { dispose: vi.fn() };
    const pipeline: EnginePipeline = {
      inputs: [input],
      videoTrack: videoTrack as EnginePipeline['videoTrack'],
      audioTrack: null,
      timelineOrigin: 0,
      duration: 2,
      seekableStart: 0,
      seekableEnd: 2,
      liveRefreshSeconds: null,
      actualQualityId: null,
      actualAudioTrackId: null,
    };
    const player = engine(
      {
        openPipeline: ({ registerInput }) => {
          registerInput(input);
          return Promise.resolve(pipeline);
        },
        createVideoDecoder: () => fakeDecoder,
        createPacketSink: () => packetSink as never,
      },
      {},
      100,
    );
    try {
      await player.load(request(session('video'), true));
      await sleep(20);
      expect(submitted).toBeLessThanOrEqual(DEFAULT_PLAYER_POLICY.maxVideoFrames);
      expect(player.getSnapshot().diagnostics.videoQueueDepth).toBeGreaterThanOrEqual(
        submitted,
      );
    } finally {
      await player.destroy();
    }
    expect(closeCalls).toBeGreaterThan(0);
  });

  it('force-terminates after cooperative MP2 free rejects', async () => {
    let terminations = 0;
    const worker: Mp2WorkerLike = {
      ready: Promise.resolve(),
      decodeFrame: () => new Promise(() => undefined),
      reset: () => Promise.resolve(),
      free: () => Promise.reject(new Error('cooperative free rejected')),
      terminate: () => {
        terminations++;
      },
    };
    const decoder = new Mp2Decoder(() => worker);
    await expect(decoder.dispose()).rejects.toThrow('cooperative free rejected');
    decoder.forceTerminate();
    expect(terminations).toBe(1);
  });
});
