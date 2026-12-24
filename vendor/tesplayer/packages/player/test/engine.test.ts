import type {
  ClientCapabilities,
  PlaybackSession,
  PlayerEngineServices,
  PlayerEvent,
  PlayerLoadRequest,
} from '@canvas-stream-player/contracts';
import { DEFAULT_PLAYER_POLICY } from '@canvas-stream-player/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import { CanvasPlayerEngine } from '../src/engine.js';
import type {
  EnginePipeline,
  PlayerEngineDependencies,
  VideoDecoderLike,
} from '../src/engine.js';
import { EngineFault } from '../src/errors.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function canvas(): HTMLCanvasElement {
  const context = {
    save: () => undefined,
    restore: () => undefined,
    fillRect: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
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
  userAgent: 'unit-test',
  platform: 'unit-test',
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

function session(
  id: string,
  protection: PlaybackSession['protection'] = 'clear',
): PlaybackSession {
  return {
    id,
    resolutionId: `resolution-${id}`,
    state: 'ready',
    route: 'direct',
    streamKind: 'direct-file',
    isLive: false,
    protection,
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

function request(value: PlaybackSession): PlayerLoadRequest {
  return {
    session: value,
    resumePositionSeconds: 0,
    autoplay: false,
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

function services(): PlayerEngineServices {
  return {
    now: () => 1000,
    reportDiagnostic: () => Promise.resolve(),
    requestCompatibility: () => Promise.reject(new Error('compatibility unavailable')),
  };
}

function engineWith(
  dependencies: PlayerEngineDependencies,
  serviceOverrides: Partial<PlayerEngineServices> = {},
  audioContext?: AudioContext,
): CanvasPlayerEngine {
  const base = services();
  return new CanvasPlayerEngine({
    canvas: canvas(),
    capabilities,
    services: { ...base, ...serviceOverrides },
    ...(audioContext ? { audioContext } : {}),
    dependencies: {
      ...dependencies,
      inspectPipeline: (pipeline) =>
        Promise.resolve({
          duration: pipeline.duration,
          seekableStart: pipeline.seekableStart,
          seekableEnd: pipeline.seekableEnd,
        }),
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('CanvasPlayerEngine operation ownership', () => {
  it.each([0, 1, 2])(
    'bounds repeated direct-probe demotions at %s attempts',
    async (limit) => {
      const direct = session('cors-demotion-limit');
      const demote = vi.fn().mockResolvedValue(direct);
      const player = new CanvasPlayerEngine({
        canvas: canvas(),
        capabilities,
        policy: { ...DEFAULT_PLAYER_POLICY, maxRouteDemotions: limit },
        services: { ...services(), requestRouteDemotion: demote },
        dependencies: {
          fetch: vi.fn().mockRejectedValue(new TypeError('CORS rejected')),
        },
      });
      await expect(player.load(request(direct))).rejects.toMatchObject({
        code: 'RECOVERY_EXHAUSTED',
      });
      expect(demote).toHaveBeenCalledTimes(limit);
      expect(player.getSnapshot()).toMatchObject({
        phase: 'error',
        diagnostics: { routeDemotionCount: limit },
      });
      await player.destroy();
    },
  );

  it('continues refreshing the live window after pause reopens the input', async () => {
    vi.useFakeTimers();
    const metadata: ReturnType<typeof vi.spyOn>[] = [];
    const player = engineWith(
      {
        openPipeline: ({ registerInput }) => {
          const input = new Input({
            source: new BufferSource(new Uint8Array([0])),
            formats: ALL_FORMATS,
          });
          metadata.push(vi.spyOn(input, 'getDurationFromMetadata').mockResolvedValue(11));
          registerInput(input);
          const pipeline = emptyPipeline(input);
          pipeline.audioTrack = {
            getLiveRefreshInterval: () => Promise.resolve(1),
          } as unknown as NonNullable<EnginePipeline['audioTrack']>;
          return Promise.resolve(pipeline);
        },
      },
      {},
      { state: 'running', currentTime: 0 } as AudioContext,
    );
    (player as unknown as { runAudio(): Promise<void> }).runAudio = () =>
      Promise.resolve();
    const live = session('live-resume');
    live.isLive = true;
    live.streamKind = 'hls-live-ts';
    const load = request(live);
    load.autoplay = true;
    await player.load(load);
    await player.dispatch({ type: 'pause' });
    await player.dispatch({ type: 'play' });
    await vi.advanceTimersByTimeAsync(1100);
    expect(metadata).toHaveLength(2);
    expect(metadata[1]).toHaveBeenCalledTimes(1);
    expect(player.getSnapshot().seekableEndSeconds).toBe(11);
    await player.destroy();
  });

  it('redraws paused rotation and aspect changes from a copy of the last frame', async () => {
    const drawing = () => ({
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(),
      fillStyle: '#000',
    });
    const visible = drawing();
    const cached = drawing();
    const buffer = { width: 0, height: 0, getContext: () => cached };
    const surface = {
      width: 640,
      height: 360,
      clientWidth: 640,
      clientHeight: 360,
      getContext: () => visible,
      ownerDocument: { createElement: () => buffer },
    } as unknown as HTMLCanvasElement;
    const engine = new CanvasPlayerEngine({
      canvas: surface,
      capabilities,
      services: services(),
      dependencies: {
        openPipeline: () => Promise.resolve(emptyPipeline({ dispose: vi.fn() })),
        inspectPipeline: () =>
          Promise.resolve({ duration: 10, seekableStart: 0, seekableEnd: 10 }),
      },
    });
    await engine.load(request(session('paused-layout')));
    await engine.dispatch({ type: 'seek', positionSeconds: 2 });
    const frame = {
      displayWidth: 640,
      displayHeight: 360,
      draw: (context: CanvasRenderingContext2D) => {
        context.drawImage({} as CanvasImageSource, 0, 0);
      },
      close: vi.fn(),
    };
    (engine as unknown as { drawSample(sample: typeof frame): void }).drawSample(frame);
    const originalPaints = visible.drawImage.mock.calls.length;
    await engine.dispatch({ type: 'set-rotation', degrees: 90 });
    expect(visible.drawImage.mock.calls.length).toBe(originalPaints + 1);
    expect(engine.getSnapshot()).toMatchObject({
      phase: 'paused',
      positionSeconds: 2,
      rotationDegrees: 90,
    });
    await engine.dispatch({ type: 'set-aspect-mode', mode: 'fill' });
    expect(visible.drawImage.mock.calls.length).toBe(originalPaints + 2);
    expect(buffer.width * buffer.height).toBeLessThanOrEqual(8_294_400);
    await engine.destroy();
    expect(buffer).toMatchObject({ width: 0, height: 0 });
  });

  it('keeps B authoritative when A resolves last and A outer aborts later', async () => {
    const a = deferred<EnginePipeline>();
    const b = deferred<EnginePipeline>();
    let disposeA = 0;
    let disposeB = 0;
    const inputA = { dispose: () => disposeA++ };
    const inputB = { dispose: () => disposeB++ };
    const dependencies: PlayerEngineDependencies = {
      openPipeline: ({ session: current, registerInput }) => {
        const input = current.id === 'A' ? inputA : inputB;
        registerInput(input);
        return current.id === 'A' ? a.promise : b.promise;
      },
    };
    const events: PlayerEvent[] = [];
    const engine = engineWith(dependencies);
    engine.subscribe((event) => events.push(event));
    const outerA = new AbortController();
    const loadA = engine.load(request(session('A')), outerA.signal);
    await Promise.resolve();
    const loadB = engine.load(request(session('B')));
    b.resolve(emptyPipeline(inputB));
    await loadB;
    a.resolve(emptyPipeline(inputA));
    await expect(loadA).rejects.toMatchObject<Partial<EngineFault>>({
      code: 'STALE_OPERATION',
    });
    outerA.abort();
    expect(engine.getSnapshot()).toMatchObject({ phase: 'ready', sessionId: 'B' });
    expect(disposeA).toBe(1);
    expect(disposeB).toBe(0);
    expect(events.filter((event) => event.type === 'error')).toHaveLength(0);
    await engine.destroy();
    expect(disposeB).toBe(1);
  });

  it('isolates an ordinary late rejection from stale load A after B is ready', async () => {
    const a = deferred<EnginePipeline>();
    const b = deferred<EnginePipeline>();
    const inputA = { dispose: vi.fn() };
    const inputB = { dispose: vi.fn() };
    const events: PlayerEvent[] = [];
    const engine = engineWith({
      openPipeline: ({ session: current, registerInput }) => {
        registerInput(current.id === 'A' ? inputA : inputB);
        return current.id === 'A' ? a.promise : b.promise;
      },
    });
    engine.subscribe((event) => events.push(event));
    try {
      const loadA = engine.load(request(session('A')));
      const outcomeA = loadA.then(
        () => ({ code: 'RESOLVED' }),
        (error: unknown) => ({
          code:
            typeof error === 'object' && error !== null && 'code' in error
              ? error.code
              : 'UNCLASSIFIED',
        }),
      );
      await Promise.resolve();
      const loadB = engine.load(request(session('B')));
      b.resolve(emptyPipeline(inputB));
      await loadB;
      const authoritativeB = engine.getSnapshot();
      const eventCount = events.length;
      a.reject(new Error('ordinary stale dependency failure'));
      const outcome = await outcomeA;
      expect({
        outcome,
        snapshot: engine.getSnapshot(),
        events: events.slice(eventCount),
        disposedB: inputB.dispose.mock.calls.length,
      }).toEqual({
        outcome: { code: 'STALE_OPERATION' },
        snapshot: authoritativeB,
        events: [],
        disposedB: 0,
      });
    } finally {
      await engine.destroy();
    }
  });

  it('isolates stale selection and subtitle rejections from competing commands', async () => {
    const selection = deferred<PlaybackSession>();
    const subtitleA = deferred<Response>();
    const events: PlayerEvent[] = [];
    const selectable = session('competing');
    selectable.qualities.push(
      {
        id: 'q',
        label: 'quality',
        width: 640,
        height: 360,
        bandwidth: 1,
        averageBandwidth: 1,
        videoCodec: 'avc1',
        audioCodec: null,
        frameRate: 25,
      },
      {
        id: 'q2',
        label: 'quality 2',
        width: 1280,
        height: 720,
        bandwidth: 2,
        averageBandwidth: 2,
        videoCodec: 'avc1',
        audioCodec: null,
        frameRate: 25,
      },
    );
    selectable.subtitles.push(
      {
        id: 'a',
        label: 'A',
        language: 'eng',
        format: 'webvtt',
        origin: 'external',
        deliveryFormat: 'webvtt',
        url: '/a.vtt',
        default: false,
        forced: false,
      },
      {
        id: 'b',
        label: 'B',
        language: 'eng',
        format: 'webvtt',
        origin: 'external',
        deliveryFormat: 'webvtt',
        url: '/b.vtt',
        default: false,
        forced: false,
      },
    );
    const engine = engineWith(
      {
        fetch: vi.fn<typeof fetch>((resource) => {
          const url =
            typeof resource === 'string'
              ? resource
              : resource instanceof URL
                ? resource.href
                : resource.url;
          return url.endsWith('/a.vtt')
            ? subtitleA.promise
            : Promise.resolve(
                new Response('WEBVTT\n\nb\n00:00:00.000 --> 00:00:01.000\nB'),
              );
        }),
        openPipeline: ({ registerInput }) => {
          const operationInput = { dispose: vi.fn() };
          registerInput(operationInput);
          return Promise.resolve(emptyPipeline(operationInput));
        },
      },
      {
        requestSelection: (_sessionId, requested) =>
          requested.qualityId === 'q2' ? Promise.resolve(selectable) : selection.promise,
      },
    );
    engine.subscribe((event) => events.push(event));
    try {
      await engine.load(request(selectable));
      const selecting = engine.dispatch({ type: 'select-quality', qualityId: 'q' });
      await Promise.resolve();
      await engine.dispatch({ type: 'select-quality', qualityId: 'q2' });
      const afterCompetingCommand = engine.getSnapshot();
      const eventCount = events.length;
      selection.reject(new Error('late selection failure'));
      await expect(selecting).rejects.toMatchObject<Partial<EngineFault>>({
        code: 'STALE_OPERATION',
      });
      expect(engine.getSnapshot()).toEqual(afterCompetingCommand);
      expect(events.slice(eventCount)).toEqual([]);

      const selectA = engine.dispatch({ type: 'select-subtitle-track', trackId: 'a' });
      await Promise.resolve();
      await engine.dispatch({ type: 'select-subtitle-track', trackId: 'b' });
      const afterSubtitleB = engine.getSnapshot();
      const subtitleEventCount = events.length;
      subtitleA.reject(new Error('late subtitle failure'));
      await expect(selectA).rejects.toMatchObject<Partial<EngineFault>>({
        code: 'STALE_OPERATION',
      });
      expect(engine.getSnapshot()).toEqual(afterSubtitleB);
      expect(events.slice(subtitleEventCount)).toEqual([]);
    } finally {
      await engine.destroy();
    }
  });

  it('isolates stale route-demotion and compatibility rejections from replacement loads', async () => {
    const demotion = deferred<PlaybackSession>();
    const compatibility = deferred<PlaybackSession>();
    const demoteCalled = deferred<undefined>();
    const compatibilityCalled = deferred<undefined>();
    const inputs = new Map<string, { dispose: ReturnType<typeof vi.fn> }>();
    const events: PlayerEvent[] = [];
    const engine = engineWith(
      {
        openPipeline: ({ session: current, registerInput }) => {
          const input = { dispose: vi.fn() };
          inputs.set(current.id, input);
          registerInput(input);
          return current.id === 'demote-A'
            ? Promise.reject(new Error('open failure requiring demotion'))
            : Promise.resolve(emptyPipeline(input));
        },
      },
      {
        requestRouteDemotion: () => {
          demoteCalled.resolve(undefined);
          return demotion.promise;
        },
        requestCompatibility: () => {
          compatibilityCalled.resolve(undefined);
          return compatibility.promise;
        },
      },
    );
    engine.subscribe((event) => events.push(event));
    try {
      const loadDemoteA = engine.load(request(session('demote-A')));
      await demoteCalled.promise;
      await engine.load(request(session('demote-B')));
      const demoteB = engine.getSnapshot();
      const demoteEventCount = events.length;
      demotion.reject(new Error('late demotion failure'));
      await expect(loadDemoteA).rejects.toMatchObject<Partial<EngineFault>>({
        code: 'STALE_OPERATION',
      });
      expect(engine.getSnapshot()).toEqual(demoteB);
      expect(events.slice(demoteEventCount)).toEqual([]);
      expect(inputs.get('demote-B')?.dispose).not.toHaveBeenCalled();

      const flv = session('compat-A');
      flv.streamKind = 'flv';
      const loadCompatA = engine.load(request(flv));
      await compatibilityCalled.promise;
      await engine.load(request(session('compat-B')));
      const compatB = engine.getSnapshot();
      const compatEventCount = events.length;
      compatibility.reject(new Error('late compatibility failure'));
      await expect(loadCompatA).rejects.toMatchObject<Partial<EngineFault>>({
        code: 'STALE_OPERATION',
      });
      expect(engine.getSnapshot()).toEqual(compatB);
      expect(events.slice(compatEventCount)).toEqual([]);
      expect(inputs.get('compat-B')?.dispose).not.toHaveBeenCalled();
    } finally {
      await engine.destroy();
    }
  });

  it('isolates stale audio-unlock rejection from a replacement load', async () => {
    const resume = deferred<undefined>();
    class DeferredAudioContext {
      state: AudioContextState = 'suspended';
      currentTime = 0;
      destination = {} as AudioDestinationNode;
      resume = vi.fn(() => resume.promise);
      close = vi.fn(() => Promise.resolve());
      createGain(): GainNode {
        return {
          connect: () => undefined,
          disconnect: () => undefined,
          gain: { setValueAtTime: () => undefined },
        } as unknown as GainNode;
      }
    }
    vi.stubGlobal('AudioContext', DeferredAudioContext);
    const input = { dispose: vi.fn() };
    const events: PlayerEvent[] = [];
    const engine = engineWith({
      openPipeline: ({ registerInput }) => {
        registerInput(input);
        return Promise.resolve(emptyPipeline(input));
      },
    });
    engine.subscribe((event) => events.push(event));
    try {
      const unlocking = engine.unlockAudio();
      await Promise.resolve();
      await engine.load(request(session('unlock-B')));
      const authoritativeB = engine.getSnapshot();
      const eventCount = events.length;
      resume.reject(new Error('late audio resume failure'));
      await expect(unlocking).rejects.toMatchObject<Partial<EngineFault>>({
        code: 'STALE_OPERATION',
      });
      expect(engine.getSnapshot()).toEqual(authoritativeB);
      expect(events.slice(eventCount)).toEqual([]);
      expect(input.dispose).not.toHaveBeenCalled();
    } finally {
      await engine.destroy();
    }
  });

  it('times out a selection without killing prior playback state', async () => {
    const input = { dispose: vi.fn() };
    const selectable = session('selection-timeout');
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
    const events: PlayerEvent[] = [];
    const engine = new CanvasPlayerEngine({
      canvas: canvas(),
      capabilities,
      policy: {
        ...DEFAULT_PLAYER_POLICY,
        startupTimeoutMs: { ...DEFAULT_PLAYER_POLICY.startupTimeoutMs, direct: 15 },
      },
      services: {
        ...services(),
        requestSelection: () => new Promise(() => undefined),
      },
      dependencies: {
        openPipeline: ({ registerInput }) => {
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
        inspectPipeline: (pipeline) =>
          Promise.resolve({
            duration: pipeline.duration,
            seekableStart: pipeline.seekableStart,
            seekableEnd: pipeline.seekableEnd,
          }),
      },
    });
    engine.subscribe((event) => events.push(event));
    try {
      await engine.load(request(selectable));
      const prior = engine.getSnapshot();
      const eventCount = events.length;
      await expect(
        engine.dispatch({ type: 'select-quality', qualityId: 'q' }),
      ).rejects.toMatchObject<Partial<EngineFault>>({ code: 'NETWORK_TIMEOUT' });
      expect(engine.getSnapshot()).toEqual(prior);
      expect(events.slice(eventCount).some((event) => event.type === 'error')).toBe(
        false,
      );
      expect(input.dispose).not.toHaveBeenCalled();
    } finally {
      await engine.destroy();
    }
  });

  it('applies the startup deadline across hung metadata inspection', async () => {
    const input = { dispose: vi.fn() };
    const engine = new CanvasPlayerEngine({
      canvas: canvas(),
      capabilities,
      policy: {
        ...DEFAULT_PLAYER_POLICY,
        startupTimeoutMs: { ...DEFAULT_PLAYER_POLICY.startupTimeoutMs, direct: 15 },
      },
      services: services(),
      dependencies: {
        openPipeline: ({ registerInput }) => {
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
        inspectPipeline: () => new Promise(() => undefined),
      },
    });
    await expect(engine.load(request(session('metadata-timeout')))).rejects.toMatchObject<
      Partial<EngineFault>
    >({ code: 'NETWORK_TIMEOUT' });
    expect(input.dispose).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot()).toMatchObject({
      phase: 'error',
      diagnostics: { lastError: { code: 'NETWORK_TIMEOUT' } },
    });
    await engine.destroy();
  });

  it('aborts and disposes a startup loser and enters typed timeout state', async () => {
    let disposals = 0;
    const pending = deferred<EnginePipeline>();
    const input = { dispose: () => disposals++ };
    const engine = new CanvasPlayerEngine({
      canvas: canvas(),
      capabilities,
      policy: {
        ...DEFAULT_PLAYER_POLICY,
        startupTimeoutMs: { ...DEFAULT_PLAYER_POLICY.startupTimeoutMs, direct: 15 },
      },
      services: services(),
      dependencies: {
        openPipeline: ({ registerInput }) => {
          registerInput(input);
          return pending.promise;
        },
        inspectPipeline: () =>
          Promise.resolve({
            duration: 1,
            seekableStart: 0,
            seekableEnd: 1,
          }),
      },
    });
    await expect(engine.load(request(session('timeout')))).rejects.toMatchObject<
      Partial<EngineFault>
    >({ code: 'NETWORK_TIMEOUT' });
    expect(disposals).toBe(1);
    expect(engine.getSnapshot()).toMatchObject({
      phase: 'error',
      diagnostics: { lastError: { code: 'NETWORK_TIMEOUT' } },
    });
    await engine.destroy();
  });

  it('does not resurrect selection after destroy when callback ignores abort', async () => {
    const replacement = deferred<PlaybackSession>();
    const input = { dispose: vi.fn() };
    const engine = engineWith(
      {
        openPipeline: ({ registerInput }) => {
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
      },
      {
        requestSelection: () => replacement.promise,
      },
    );
    const selectable = session('selectable');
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
    await engine.load(request(selectable));
    const selecting = engine.dispatch({ type: 'select-quality', qualityId: 'q' });
    await Promise.resolve();
    await engine.destroy();
    replacement.resolve(session('late'));
    await expect(selecting).rejects.toMatchObject<Partial<EngineFault>>({
      code: 'STALE_OPERATION',
    });
    expect(engine.getSnapshot().phase).toBe('destroyed');
    expect(input.dispose).toHaveBeenCalledTimes(1);
  });

  it('extracts exact embedded track 1 and 2 across seek/reopen and clears off', async () => {
    const embedded = session('embedded-subtitles');
    const pinned = `mr1_${'A'.repeat(43)}`;
    const endpoint = embedded.endpoints[0];
    if (endpoint === undefined) throw new Error('Embedded fixture endpoint is absent');
    embedded.endpoints[0] = {
      ...endpoint,
      representation: 'mediabunny-track-number-per-type-v1',
      representationId: pinned,
    };
    embedded.subtitles.push(
      {
        id: 'embedded-1',
        resourceId: endpoint.resourceId,
        label: 'Embedded English',
        language: 'eng',
        format: 'mov_text',
        origin: 'demuxed',
        deliveryFormat: 'webvtt',
        url: '/unextracted-1.vtt',
        default: true,
        forced: false,
        selector: {
          kind: 'file-track',
          resourceId: endpoint.resourceId,
          trackKind: 'subtitle',
          trackNumber: 1,
          representation: 'ffmpeg-subtitle-index-per-type-v1',
          representationId: pinned,
        },
      },
      {
        id: 'embedded-2',
        resourceId: endpoint.resourceId,
        label: 'Embedded German',
        language: 'deu',
        format: 'mov_text',
        origin: 'demuxed',
        deliveryFormat: 'webvtt',
        url: '/unextracted-2.vtt',
        default: false,
        forced: true,
        selector: {
          kind: 'file-track',
          resourceId: endpoint.resourceId,
          trackKind: 'subtitle',
          trackNumber: 2,
          representation: 'ffmpeg-subtitle-index-per-type-v1',
          representationId: pinned,
        },
      },
    );
    const requested: string[] = [];
    const fetchFn = vi.fn<typeof fetch>((resource) => {
      const url =
        typeof resource === 'string'
          ? resource
          : resource instanceof URL
            ? resource.href
            : resource.url;
      const text = url.endsWith('/embedded-1.vtt') ? 'TRACK ONE' : 'TRACK TWO';
      return Promise.resolve(
        new Response(`WEBVTT\n\ncue\n00:00:00.000 --> 00:00:10.000\n${text}`),
      );
    });
    const engine = engineWith(
      {
        fetch: fetchFn,
        openPipeline: ({ registerInput }) => {
          const input = { dispose: vi.fn() };
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
      },
      {
        requestCompatibility: (
          _sessionId,
          mode,
          _reason,
          _signal,
          _seek,
          _generation,
          subtitleTrackId,
        ) => {
          expect(mode).toBe('subtitle-extract');
          if (subtitleTrackId === undefined)
            throw new Error('exact subtitle id is required');
          requested.push(subtitleTrackId);
          return Promise.resolve({
            ...embedded,
            subtitles: embedded.subtitles.map((track) =>
              track.id === subtitleTrackId
                ? {
                    ...track,
                    origin: 'server-extracted' as const,
                    format: 'webvtt' as const,
                    url: `/embedded-${track.selector?.kind === 'file-track' ? String(track.selector.trackNumber) : 'invalid'}.vtt` as const,
                  }
                : track,
            ),
            selectedSubtitleTrackId: subtitleTrackId,
          });
        },
      },
    );

    await engine.load(request(embedded));
    await engine.dispatch({ type: 'select-subtitle-track', trackId: 'embedded-1' });
    expect(engine.getSnapshot()).toMatchObject({
      selectedSubtitleTrackId: 'embedded-1',
      activeSubtitleCues: [{ text: 'TRACK ONE' }],
    });
    await engine.dispatch({ type: 'seek', positionSeconds: 2 });
    expect(engine.getSnapshot().activeSubtitleCues.map((cue) => cue.text)).toEqual([
      'TRACK ONE',
    ]);

    await engine.dispatch({ type: 'select-subtitle-track', trackId: 'embedded-2' });
    expect(engine.getSnapshot()).toMatchObject({
      selectedSubtitleTrackId: 'embedded-2',
      activeSubtitleCues: [{ text: 'TRACK TWO' }],
    });
    expect(requested).toEqual(['embedded-1', 'embedded-2']);
    await engine.dispatch({ type: 'select-subtitle-track', trackId: null });
    expect(engine.getSnapshot()).toMatchObject({
      selectedSubtitleTrackId: null,
      activeSubtitleCues: [],
    });
    await expect(
      engine.dispatch({
        type: 'select-subtitle-track',
        trackId: 'missing-explicit-track',
      }),
    ).rejects.toMatchObject<Partial<EngineFault>>({ code: 'BAD_REQUEST' });
    expect(requested).toEqual(['embedded-1', 'embedded-2']);
    await engine.load({
      ...request(embedded),
      preferredSubtitleTrackId: 'embedded-2',
      resumePositionSeconds: 2,
    });
    expect(engine.getSnapshot()).toMatchObject({
      selectedSubtitleTrackId: 'embedded-2',
      activeSubtitleCues: [{ text: 'TRACK TWO' }],
    });
    expect(requested).toEqual(['embedded-1', 'embedded-2', 'embedded-2']);
    await engine.destroy();
  });

  it('keeps subtitle B/off authoritative when delayed A ignores cancellation', async () => {
    const a = deferred<Response>();
    const b = deferred<Response>();
    const input = { dispose: vi.fn() };
    const fetchFn = vi.fn<typeof fetch>((resource) => {
      const url =
        typeof resource === 'string'
          ? resource
          : resource instanceof URL
            ? resource.href
            : resource.url;
      return url.endsWith('/a.vtt') ? a.promise : b.promise;
    });
    const subtitleSession = session('subtitles');
    subtitleSession.subtitles.push(
      {
        id: 'a',
        label: 'A',
        language: 'eng',
        format: 'webvtt',
        origin: 'external',
        deliveryFormat: 'webvtt',
        url: '/a.vtt',
        default: false,
        forced: false,
      },
      {
        id: 'b',
        label: 'B',
        language: 'eng',
        format: 'webvtt',
        origin: 'external',
        deliveryFormat: 'webvtt',
        url: '/b.vtt',
        default: false,
        forced: false,
      },
    );
    const engine = engineWith({
      fetch: fetchFn,
      openPipeline: ({ registerInput }) => {
        registerInput(input);
        return Promise.resolve(emptyPipeline(input));
      },
    });
    await engine.load(request(subtitleSession));
    const selectA = engine.dispatch({ type: 'select-subtitle-track', trackId: 'a' });
    await Promise.resolve();
    const selectB = engine.dispatch({ type: 'select-subtitle-track', trackId: 'b' });
    b.resolve(new Response('WEBVTT\n\nb\n00:00:00.000 --> 00:00:01.000\nB'));
    await selectB;
    a.resolve(new Response('WEBVTT\n\na\n00:00:00.000 --> 00:00:01.000\nA'));
    await expect(selectA).rejects.toMatchObject<Partial<EngineFault>>({
      code: 'STALE_OPERATION',
    });
    expect(engine.getSnapshot().selectedSubtitleTrackId).toBe('b');

    const late = deferred<Response>();
    fetchFn.mockImplementationOnce(() => late.promise);
    const selectLateA = engine.dispatch({ type: 'select-subtitle-track', trackId: 'a' });
    await Promise.resolve();
    await engine.dispatch({ type: 'select-subtitle-track', trackId: null });
    late.resolve(new Response('WEBVTT\n\nlate\n00:00:00.000 --> 00:00:01.000\nLate'));
    await expect(selectLateA).rejects.toMatchObject<Partial<EngineFault>>({
      code: 'STALE_OPERATION',
    });
    expect(engine.getSnapshot()).toMatchObject({
      selectedSubtitleTrackId: null,
      activeSubtitleCues: [],
    });
    await engine.destroy();
  });

  it('rejects unsupported protection without compatibility fallback', async () => {
    const compatibility = vi.fn<PlayerEngineServices['requestCompatibility']>();
    const engine = engineWith(
      {
        openPipeline: () => Promise.reject(new Error('must not open')),
      },
      {
        requestCompatibility: compatibility,
      },
    );
    await expect(engine.load(request(session('drm', 'eme-drm')))).rejects.toMatchObject<
      Partial<EngineFault>
    >({ code: 'PROTECTION_UNSUPPORTED' });
    expect(engine.getSnapshot().diagnostics.lastError?.code).toBe(
      'PROTECTION_UNSUPPORTED',
    );
    expect(compatibility).not.toHaveBeenCalled();
    await engine.destroy();
  });
});

describe('CanvasPlayerEngine live subtitle startup', () => {
  it('settles initial live cues and owns refresh until disposal', async () => {
    vi.useFakeTimers();
    const media = session('live-captions');
    media.subtitles.push({
      id: 'captions',
      resourceId: 'captions',
      label: 'Live captions',
      language: 'en',
      format: 'webvtt',
      origin: 'hls-rendition',
      deliveryFormat: 'hls-webvtt',
      url: '/api/v1/media/sessions/live/resources/captions.m3u8',
      default: true,
      forced: false,
    });
    const engine = engineWith({
      openPipeline: () => Promise.resolve(emptyPipeline({ dispose: vi.fn() })),
      fetch: (input) =>
        Promise.resolve(
          new Response(
            (typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : input.url
            ).endsWith('.m3u8')
              ? '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\ncaption.vtt\n'
              : 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nLIVE CAPTION\n',
          ),
        ),
    });
    const settled = vi.fn<(ready: boolean) => void>();
    const loading = engine
      .load({ ...request(media), preferredSubtitleTrackId: 'captions' })
      .then(
        () => {
          settled(true);
        },
        () => {
          settled(false);
        },
      );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toHaveBeenCalledWith(true);
      expect(engine.getSnapshot()).toMatchObject({
        phase: 'ready',
        activeSubtitleCues: [{ text: 'LIVE CAPTION' }],
      });
    } finally {
      const closing = engine.destroy();
      await vi.runAllTimersAsync();
      await closing;
      await loading;
    }
  });
});

describe('CanvasPlayerEngine reentrancy and terminal lifecycle', () => {
  it('aborts the exact selection signal on a current timeout and preserves playback', async () => {
    vi.useFakeTimers();
    const selectable = session('selection-signal');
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
    const selectionSignal: { current: AbortSignal | null } = { current: null };
    const input = { dispose: vi.fn() };
    const engine = new CanvasPlayerEngine({
      canvas: canvas(),
      capabilities,
      policy: {
        ...DEFAULT_PLAYER_POLICY,
        startupTimeoutMs: { ...DEFAULT_PLAYER_POLICY.startupTimeoutMs, direct: 20 },
      },
      services: {
        ...services(),
        now: () => 0,
        requestSelection: (_sessionId, _selection, signal) => {
          selectionSignal.current = signal;
          return new Promise(() => undefined);
        },
      },
      dependencies: {
        openPipeline: ({ registerInput }) => {
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
        inspectPipeline: (pipeline) =>
          Promise.resolve({
            duration: pipeline.duration,
            seekableStart: pipeline.seekableStart,
            seekableEnd: pipeline.seekableEnd,
          }),
      },
    });
    await engine.load(request(selectable));
    const before = engine.getSnapshot();
    const selection = engine.dispatch({ type: 'select-quality', qualityId: 'q' });
    const outcome = selection.then(
      () => 'resolved',
      (error: unknown) =>
        typeof error === 'object' && error !== null && 'code' in error
          ? String(error.code)
          : 'rejected',
    );
    await vi.advanceTimersByTimeAsync(20);
    expect(await outcome).toBe('NETWORK_TIMEOUT');
    expect(selectionSignal.current?.aborted).toBe(true);
    expect(engine.getSnapshot()).toEqual(before);
    expect(input.dispose).not.toHaveBeenCalled();
    await engine.destroy();
  });

  it.each(['quality', 'audio', 'subtitle'] as const)(
    'aborts stale %s work without waiting for its deadline or changing B',
    async (kind) => {
      vi.useFakeTimers();
      const selectable = session(`stale-${kind}-A`);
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
      selectable.tracks.push({
        id: 'a',
        kind: 'audio',
        codec: 'mp4a.40.2',
        language: 'eng',
        label: 'Audio',
        default: true,
        forced: false,
        channels: 2,
        sampleRate: 48_000,
      });
      selectable.subtitles.push({
        id: 's',
        label: 'Subtitle',
        language: 'eng',
        format: 'webvtt',
        origin: 'external',
        deliveryFormat: 'webvtt',
        url: '/hung.vtt',
        default: false,
        forced: false,
      });
      const signal: { current: AbortSignal | null } = { current: null };
      const engine = new CanvasPlayerEngine({
        canvas: canvas(),
        capabilities,
        policy: {
          ...DEFAULT_PLAYER_POLICY,
          startupTimeoutMs: { ...DEFAULT_PLAYER_POLICY.startupTimeoutMs, direct: 20 },
        },
        services: {
          ...services(),
          now: () => 0,
          requestSelection: (_sessionId, _selection, currentSignal) => {
            signal.current = currentSignal;
            return new Promise(() => undefined);
          },
        },
        dependencies: {
          fetch: (_resource, init) => {
            signal.current = init?.signal ?? null;
            return new Promise(() => undefined);
          },
          openPipeline: ({ registerInput }) => {
            const input = { dispose: vi.fn() };
            registerInput(input);
            return Promise.resolve(emptyPipeline(input));
          },
          inspectPipeline: (pipeline) =>
            Promise.resolve({
              duration: pipeline.duration,
              seekableStart: pipeline.seekableStart,
              seekableEnd: pipeline.seekableEnd,
            }),
        },
      });
      await engine.load(request(selectable));
      const stale =
        kind === 'quality'
          ? engine.dispatch({ type: 'select-quality', qualityId: 'q' })
          : kind === 'audio'
            ? engine.dispatch({ type: 'select-audio-track', trackId: 'a' })
            : engine.dispatch({ type: 'select-subtitle-track', trackId: 's' });
      const outcome = stale.then(
        () => 'resolved',
        (error: unknown) =>
          typeof error === 'object' && error !== null && 'code' in error
            ? String(error.code)
            : 'rejected',
      );
      await Promise.resolve();
      await engine.load(request(session(`stale-${kind}-B`)));
      const authoritativeB = engine.getSnapshot();
      await vi.advanceTimersByTimeAsync(20);
      expect(await outcome).toBe('STALE_OPERATION');
      expect(signal.current?.aborted).toBe(true);
      expect(engine.getSnapshot()).toEqual(authoritativeB);
      await engine.destroy();
    },
  );

  it.each(['ready-listener', 'ready-report', 'playing-listener'] as const)(
    'stops A after synchronous %s reentry starts B',
    async (boundary) => {
      let loadB: Promise<void> | null = null;
      const openPipeline = vi.fn<NonNullable<PlayerEngineDependencies['openPipeline']>>(
        ({ registerInput }) => {
          const input = { dispose: vi.fn() };
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
      );
      const engine = engineWith(
        { openPipeline },
        boundary === 'ready-report'
          ? {
              reportDiagnostic: (event) => {
                if (event.category === 'lifecycle' && event.name === 'ready' && !loadB)
                  loadB = engine.load(request(session('reentrant-B')));
                return Promise.resolve();
              },
            }
          : {},
      );
      if (boundary !== 'ready-report')
        engine.subscribe((event) => {
          if (
            event.type === 'state' &&
            event.snapshot.sessionId === 'reentrant-A' &&
            event.snapshot.phase ===
              (boundary === 'playing-listener' ? 'playing' : 'ready') &&
            !loadB
          )
            loadB = engine.load(request(session('reentrant-B')));
        });
      const requestA = request(session('reentrant-A'));
      requestA.autoplay = boundary === 'playing-listener';
      await expect(engine.load(requestA)).rejects.toMatchObject<Partial<EngineFault>>({
        code: 'STALE_OPERATION',
      });
      expect(loadB).not.toBeNull();
      await Promise.resolve(loadB);
      expect(engine.getSnapshot()).toMatchObject({
        phase: 'ready',
        sessionId: 'reentrant-B',
      });
      await engine.destroy();
    },
  );

  it.each(['pause', 'stop', 'seek'] as const)(
    'does not resume stale %s continuation after a held operation drain',
    async (command) => {
      vi.useFakeTimers();
      const engine = engineWith({
        openPipeline: ({ registerInput }) => {
          const input = { dispose: vi.fn() };
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
      });
      const playing = request(session(`drain-${command}-A`));
      playing.autoplay = true;
      await engine.load(playing);
      const internal = engine as unknown as {
        operation: { tasks: Set<Promise<unknown>> };
        state: { phase: string };
      };
      internal.operation.tasks.add(new Promise(() => undefined));
      internal.state.phase = 'playing';
      const stale =
        command === 'pause'
          ? engine.dispatch({ type: 'pause' })
          : command === 'stop'
            ? engine.dispatch({ type: 'stop' })
            : engine.dispatch({ type: 'seek', positionSeconds: 4 });
      const outcome = stale.then(
        () => 'resolved',
        (error: unknown) =>
          typeof error === 'object' && error !== null && 'code' in error
            ? String(error.code)
            : 'rejected',
      );
      await Promise.resolve();
      await engine.load(request(session(`drain-${command}-B`)));
      const authoritativeB = engine.getSnapshot();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await outcome).toBe('STALE_OPERATION');
      expect(engine.getSnapshot()).toEqual(authoritativeB);
      await engine.destroy();
    },
  );

  it('emits cue and position state at 250ms independently of the stall watchdog', async () => {
    vi.useFakeTimers();
    let now = 0;
    const input = { dispose: vi.fn() };
    const engine = engineWith(
      {
        openPipeline: ({ registerInput }) => {
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
      },
      { now: () => now },
    );
    const events: PlayerEvent[] = [];
    engine.subscribe((event) => events.push(event));
    await engine.load(request(session('state-cadence')));
    const internal = engine as unknown as {
      operation: unknown;
      state: { phase: string };
      subtitleCues: {
        id: string;
        startSeconds: number;
        endSeconds: number;
        text: string;
      }[];
      clock: { start(mediaSeconds: number, monotonicMs: number): void };
      startStateTimer(operation: unknown): void;
    };
    internal.subtitleCues = [
      { id: 'quarter-second', startSeconds: 0.2, endSeconds: 0.8, text: 'Visible' },
    ];
    internal.clock.start(0, now);
    internal.state.phase = 'playing';
    internal.startStateTimer(internal.operation);
    const beforeTick = events.length;

    now = 250;
    await vi.advanceTimersByTimeAsync(250);

    const states = events.filter(
      (event): event is Extract<PlayerEvent, { type: 'state' }> => event.type === 'state',
    );
    expect(events.length).toBeGreaterThan(beforeTick);
    expect(states.at(-1)?.snapshot).toMatchObject({
      phase: 'playing',
      positionSeconds: 0.25,
      activeSubtitleCues: [{ id: 'quarter-second', text: 'Visible' }],
    });
    await engine.destroy();
  });

  it('restarts from the seekable start when play is dispatched after ended', async () => {
    const openPipeline = vi.fn<NonNullable<PlayerEngineDependencies['openPipeline']>>(
      ({ registerInput }) => {
        const input = { dispose: vi.fn() };
        registerInput(input);
        return Promise.resolve(emptyPipeline(input));
      },
    );
    const events: PlayerEvent[] = [];
    const engine = engineWith({ openPipeline });
    engine.subscribe((event) => events.push(event));
    const initial = request(session('replay-ended'));
    initial.autoplay = true;

    await engine.load(initial);
    expect(engine.getSnapshot().phase).toBe('ended');
    await engine.dispatch({ type: 'play' });
    await Promise.resolve();

    expect(openPipeline).toHaveBeenCalledTimes(1);
    expect(
      events.filter(
        (event) => event.type === 'ended' && event.sessionId === 'replay-ended',
      ),
    ).toHaveLength(2);
    expect(engine.getSnapshot()).toMatchObject({ phase: 'ended', positionSeconds: 0 });
    await engine.destroy();
  });

  it.each(['play', 'recover'] as const)(
    'bounds never-settling reopen work started by %s',
    async (command) => {
      vi.useFakeTimers();
      let opens = 0;
      const engine = new CanvasPlayerEngine({
        canvas: canvas(),
        capabilities,
        policy: {
          ...DEFAULT_PLAYER_POLICY,
          startupTimeoutMs: { ...DEFAULT_PLAYER_POLICY.startupTimeoutMs, direct: 20 },
        },
        services: { ...services(), now: () => 0 },
        dependencies: {
          openPipeline: ({ registerInput }) => {
            const input = { dispose: vi.fn() };
            registerInput(input);
            opens++;
            return opens === 1
              ? Promise.resolve(emptyPipeline(input))
              : new Promise(() => undefined);
          },
          inspectPipeline: (pipeline) =>
            Promise.resolve({
              duration: pipeline.duration,
              seekableStart: pipeline.seekableStart,
              seekableEnd: pipeline.seekableEnd,
            }),
        },
      });
      const initial = request(session(`bounded-${command}`));
      await engine.load(initial);
      const internal = engine as unknown as {
        operation: { pipeline: EnginePipeline | null };
        state: { phase: string };
      };
      if (command === 'play') internal.operation.pipeline = null;
      else internal.state.phase = 'playing';
      const pending =
        command === 'play'
          ? engine.dispatch({ type: 'play' })
          : engine.dispatch({ type: 'recover', hard: true, reason: 'bounded test' });
      const outcome = pending.then(
        () => 'resolved',
        (error: unknown) =>
          typeof error === 'object' && error !== null && 'code' in error
            ? String(error.code)
            : 'rejected',
      );
      await vi.advanceTimersByTimeAsync(20);
      expect(await outcome).toBe('NETWORK_TIMEOUT');
      expect(engine.getSnapshot()).toMatchObject({
        phase: 'error',
        diagnostics: { lastError: { code: 'NETWORK_TIMEOUT' } },
      });
      await engine.destroy();
    },
  );

  it('publishes one terminal result when a late ordinary failure follows fatal cleanup', async () => {
    const events: PlayerEvent[] = [];
    const reports: Parameters<PlayerEngineServices['reportDiagnostic']>[0][] = [];
    const engine = engineWith(
      {
        openPipeline: ({ registerInput }) => {
          const input = { dispose: vi.fn() };
          registerInput(input);
          return Promise.resolve(emptyPipeline(input));
        },
      },
      {
        reportDiagnostic: (event) => {
          reports.push(event);
          return Promise.resolve();
        },
      },
    );
    engine.subscribe((event) => events.push(event));
    await engine.load(request(session('late-fatal')));
    const internal = engine as unknown as {
      operation: unknown;
      handlePlaybackFailure(
        error: unknown,
        stage: string,
        operation: unknown,
      ): Promise<void>;
    };
    const operation = internal.operation;
    await internal.handlePlaybackFailure(
      new EngineFault('NETWORK_TIMEOUT', 'fatal timeout'),
      'decode',
      operation,
    );
    await internal.handlePlaybackFailure(
      new Error('late ordinary failure'),
      'decode',
      operation,
    );
    expect(events.filter((event) => event.type === 'error')).toHaveLength(1);
    expect(reports.filter((event) => event.category === 'error')).toHaveLength(1);
    expect(engine.getSnapshot()).toMatchObject({
      phase: 'error',
      diagnostics: { lastError: { code: 'NETWORK_TIMEOUT' } },
    });
    await engine.destroy();
  });

  it.each(['decoder-close', 'audio-onended', 'error-listener', 'fatal-report'] as const)(
    'keeps B isolated when %s synchronously reenters during fatal handling',
    async (boundary) => {
      const events: PlayerEvent[] = [];
      const reports: Parameters<PlayerEngineServices['reportDiagnostic']>[0][] = [];
      let loadB: Promise<void> | null = null;
      const engine = engineWith(
        {
          openPipeline: ({ registerInput }) => {
            const input = { dispose: vi.fn() };
            registerInput(input);
            return Promise.resolve(emptyPipeline(input));
          },
        },
        {
          reportDiagnostic: (event) => {
            reports.push(event);
            if (boundary === 'fatal-report' && event.category === 'error' && !loadB)
              loadB = engine.load(request(session('cleanup-B')));
            return Promise.resolve();
          },
        },
      );
      engine.subscribe((event) => {
        events.push(event);
        if (boundary === 'error-listener' && event.type === 'error' && !loadB)
          loadB = engine.load(request(session('cleanup-B')));
      });
      await engine.load(request(session('cleanup-A')));
      const internal = engine as unknown as {
        operation: {
          videoDecoders: Set<VideoDecoderLike>;
          audioNodes: Set<AudioBufferSourceNode>;
        };
        handlePlaybackFailure(
          error: unknown,
          stage: string,
          operation: unknown,
        ): Promise<void>;
      };
      if (boundary === 'decoder-close')
        internal.operation.videoDecoders.add({
          decodeQueueSize: 0,
          state: 'configured',
          configure: () => undefined,
          decode: () => undefined,
          flush: () => Promise.resolve(),
          close: () => {
            loadB ??= engine.load(request(session('cleanup-B')));
          },
        });
      if (boundary === 'audio-onended') {
        const onended = (): void => {
          loadB ??= engine.load(request(session('cleanup-B')));
        };
        const node = {
          stop: onended,
          disconnect: () => undefined,
          onended,
        } as unknown as AudioBufferSourceNode;
        internal.operation.audioNodes.add(node);
      }
      const operation = internal.operation;
      await internal.handlePlaybackFailure(
        new EngineFault('NETWORK_TIMEOUT', 'fatal cleanup timeout'),
        'decode',
        operation,
      );
      expect(loadB).not.toBeNull();
      await Promise.resolve(loadB);
      expect(engine.getSnapshot()).toMatchObject({
        phase: 'ready',
        sessionId: 'cleanup-B',
        diagnostics: { lastError: null },
      });
      expect(
        reports.filter(
          (event) => event.sessionId === 'cleanup-B' && event.category === 'error',
        ),
      ).toEqual([]);
      const firstB = events.findIndex(
        (event) => event.type === 'state' && event.snapshot.sessionId === 'cleanup-B',
      );
      expect(events.slice(firstB).filter((event) => event.type === 'error')).toEqual([]);
      await engine.destroy();
    },
  );

  it('forbids media commands after fatal state until a fresh load', async () => {
    const openPipeline = vi
      .fn<NonNullable<PlayerEngineDependencies['openPipeline']>>()
      .mockRejectedValueOnce(new Error('fatal open'))
      .mockImplementation(({ registerInput }) => {
        const input = { dispose: vi.fn() };
        registerInput(input);
        return Promise.resolve(emptyPipeline(input));
      });
    const engine = engineWith({ openPipeline });
    await expect(engine.load(request(session('fatal')))).rejects.toMatchObject<
      Partial<EngineFault>
    >({ code: 'DEMUX_FAILED' });
    const callsAfterFatal = openPipeline.mock.calls.length;
    await expect(engine.dispatch({ type: 'play' })).rejects.toMatchObject<
      Partial<EngineFault>
    >({ code: 'STALE_OPERATION' });
    await expect(
      engine.dispatch({ type: 'recover', hard: true, reason: 'post-terminal' }),
    ).rejects.toMatchObject<Partial<EngineFault>>({ code: 'STALE_OPERATION' });
    await expect(engine.unlockAudio()).rejects.toMatchObject<Partial<EngineFault>>({
      code: 'STALE_OPERATION',
    });
    expect(openPipeline).toHaveBeenCalledTimes(callsAfterFatal);
    await engine.load(request(session('fresh')));
    expect(engine.getSnapshot()).toMatchObject({ phase: 'ready', sessionId: 'fresh' });
    await engine.destroy();
  });

  it('sinks an eager dependency rejection when the operation is already aborted', async () => {
    const engine = engineWith({});
    const eager = deferred<undefined>();
    const internal = engine as unknown as {
      operation: { controller: AbortController };
      awaitOperation<T>(operation: unknown, dependency: Promise<T>): Promise<T>;
    };
    internal.operation.controller.abort();
    const waiting = internal.awaitOperation(internal.operation, eager.promise);
    const outcome = waiting.then(
      () => 'resolved',
      () => 'aborted',
    );
    eager.reject(new Error('late eager rejection'));
    expect(await outcome).toBe('aborted');
    await Promise.resolve();
    await engine.destroy();
  });
});

describe('CanvasPlayerEngine AudioContext ownership', () => {
  class FakeAudioContext {
    state: AudioContextState = 'suspended';
    currentTime = 0;
    destination = {} as AudioDestinationNode;
    close = vi.fn(() => {
      this.state = 'closed';
      return Promise.resolve();
    });
    resume = vi.fn(() => {
      this.state = 'running';
      return Promise.resolve();
    });
    createGain(): GainNode {
      return {
        connect: () => undefined,
        disconnect: () => undefined,
        gain: { setValueAtTime: () => undefined },
      } as unknown as GainNode;
    }
    createBufferSource(): AudioBufferSourceNode {
      return {
        buffer: null,
        playbackRate: { value: 1 },
        connect: () => undefined,
        disconnect: () => undefined,
        start: vi.fn(),
        stop: vi.fn(),
      } as unknown as AudioBufferSourceNode;
    }
  }

  it.each([-200, 0, 200])(
    'anchors video to delayed audible output while preserving the %s ms offset',
    async (offset) => {
      const audio = new FakeAudioContext();
      audio.state = 'running';
      audio.currentTime = 4;
      const player = new CanvasPlayerEngine({
        canvas: canvas(),
        audioContext: audio as unknown as AudioContext,
        capabilities,
        services: services(),
      });
      const internal = player as unknown as {
        operation: { basePresentationTime: number; nextAudioTime: number };
        state: { diagnostics: { signedAvOffsetMs: number } };
        scheduleAudioBuffer(
          buffer: AudioBuffer,
          timestamp: number,
          start: number,
          operation: unknown,
        ): void;
      };
      internal.state.diagnostics.signedAvOffsetMs = offset;
      const source = audio.createBufferSource();
      const start = vi.spyOn(source, 'start');
      vi.spyOn(audio, 'createBufferSource').mockReturnValue(source);
      internal.scheduleAudioBuffer(
        { duration: 0.2 } as AudioBuffer,
        10,
        10,
        internal.operation,
      );
      const scheduled = start.mock.calls[0]?.[0];
      expect(scheduled).toBeDefined();
      const videoDue =
        internal.operation.basePresentationTime + Math.max(0, offset) / 1000;
      expect(videoDue - (scheduled ?? 0)).toBeCloseTo(offset / 1000);
      expect(videoDue).toBeGreaterThanOrEqual(audio.currentTime - 0.2);
      await player.destroy();
    },
  );

  it('rebases video after an audio underrun without moving already queued audio', async () => {
    const audio = new FakeAudioContext();
    audio.state = 'running';
    audio.currentTime = 4;
    const player = new CanvasPlayerEngine({
      canvas: canvas(),
      audioContext: audio as unknown as AudioContext,
      capabilities,
      services: services(),
    });
    const internal = player as unknown as {
      operation: { basePresentationTime: number; nextAudioTime: number };
      scheduleAudioBuffer(
        buffer: AudioBuffer,
        timestamp: number,
        start: number,
        operation: unknown,
      ): void;
    };
    const starts: number[] = [];
    vi.spyOn(audio, 'createBufferSource').mockImplementation(
      () =>
        ({
          playbackRate: { value: 1 },
          connect: () => undefined,
          disconnect: () => undefined,
          stop: () => undefined,
          start: (at: number) => {
            starts.push(at);
          },
        }) as unknown as AudioBufferSourceNode,
    );
    const buffer = { duration: 0.2 } as AudioBuffer;
    internal.scheduleAudioBuffer(buffer, 10, 10, internal.operation);
    const initialBase = internal.operation.basePresentationTime;
    internal.scheduleAudioBuffer(buffer, 10.2, 10, internal.operation);
    expect(internal.operation.basePresentationTime).toBe(initialBase);
    expect(starts[1]).toBeCloseTo((starts[0] ?? 0) + 0.2);
    audio.currentTime = 8;
    internal.scheduleAudioBuffer(buffer, 11, 10, internal.operation);
    expect(internal.operation.basePresentationTime + 1).toBeCloseTo(starts[2] ?? 0);
    expect(internal.operation.basePresentationTime + 1).toBeGreaterThan(
      audio.currentTime,
    );
    await player.destroy();
  });

  it.each(['suspended', 'interrupted', 'closed', 'unavailable'] as const)(
    'keeps audio playback and its playhead stopped with %s output',
    async (state) => {
      let now = 1000;
      const audio = new FakeAudioContext();
      if (state !== 'unavailable') audio.state = state;
      const input = { dispose: vi.fn() };
      const pipeline = {
        ...emptyPipeline(input),
        audioTrack: {} as NonNullable<EnginePipeline['audioTrack']>,
        videoTrack: {} as NonNullable<EnginePipeline['videoTrack']>,
      };
      const createPacketSink =
        vi.fn<NonNullable<PlayerEngineDependencies['createPacketSink']>>();
      const events: PlayerEvent[] = [];
      const player = new CanvasPlayerEngine({
        canvas: canvas(),
        ...(state === 'unavailable'
          ? {}
          : { audioContext: audio as unknown as AudioContext }),
        capabilities,
        services: { ...services(), now: () => now },
        dependencies: {
          openPipeline: ({ registerInput }) => {
            registerInput(input);
            return Promise.resolve(pipeline);
          },
          inspectPipeline: () =>
            Promise.resolve({ duration: 10, seekableStart: 0, seekableEnd: 10 }),
          createPacketSink,
        },
      });
      player.subscribe((event) => events.push(event));
      const loading = request(session(`audio-gate-${state}`));
      loading.autoplay = true;
      loading.resumePositionSeconds = 2;
      await player.load(loading);
      now = 5000;
      await player.dispatch({ type: 'play' });
      expect(player.getSnapshot()).toMatchObject({
        phase: 'ready',
        positionSeconds: 2,
        audioUnlocked: false,
        diagnostics: {
          audioContextState: state === 'interrupted' ? 'suspended' : state,
        },
      });
      expect(
        events.filter((event) => event.type === 'audio-unlock-required'),
      ).toHaveLength(2);
      expect(createPacketSink).not.toHaveBeenCalled();
      expect(audio.resume).not.toHaveBeenCalled();
      await player.destroy();
    },
  );

  it.each(['suspended', 'interrupted'] as const)(
    'resumes %s audio output from an explicit unlock',
    async (state) => {
      const audio = new FakeAudioContext();
      audio.state = state;
      const player = new CanvasPlayerEngine({
        canvas: canvas(),
        audioContext: audio as unknown as AudioContext,
        capabilities,
        services: services(),
      });
      await player.unlockAudio();
      expect(audio.resume).toHaveBeenCalledOnce();
      expect(player.getSnapshot()).toMatchObject({
        audioUnlocked: true,
        diagnostics: { audioContextState: 'running' },
      });
      await player.destroy();
    },
  );

  it.each(['suspended', 'interrupted', 'running'] as const)(
    'uses progressing monotonic presentation time for silent video with %s audio output',
    async (state) => {
      let now = 2000;
      const audio = new FakeAudioContext();
      audio.state = state;
      audio.currentTime = 40;
      const playing = deferred<undefined>();
      const pipeline = {
        ...emptyPipeline({ dispose: vi.fn() }),
        videoTrack: {} as NonNullable<EnginePipeline['videoTrack']>,
      };
      const player = new CanvasPlayerEngine({
        canvas: canvas(),
        audioContext: audio as unknown as AudioContext,
        capabilities,
        services: { ...services(), now: () => now },
        dependencies: {
          openPipeline: () => Promise.resolve(pipeline),
          inspectPipeline: () =>
            Promise.resolve({ duration: 10, seekableStart: 0, seekableEnd: 10 }),
        },
      });
      const internal = player as unknown as {
        operation: { basePresentationTime: number };
        runVideo(): Promise<void>;
        presentationNow(): number;
      };
      internal.runVideo = () => playing.promise;
      const loading = request(session(`silent-video-${state}`));
      loading.autoplay = true;
      await player.load(loading);
      expect(internal.operation.basePresentationTime).toBe(2);
      now = 3000;
      expect(internal.presentationNow()).toBe(3);
      expect(player.getSnapshot()).toMatchObject({
        phase: 'playing',
        positionSeconds: 1,
      });
      playing.resolve(undefined);
      await player.destroy();
    },
  );

  it('uses the running audio clock when the pipeline has an audio track', async () => {
    const audio = new FakeAudioContext();
    audio.state = 'running';
    audio.currentTime = 40;
    const playing = deferred<undefined>();
    const pipeline = {
      ...emptyPipeline({ dispose: vi.fn() }),
      audioTrack: {} as NonNullable<EnginePipeline['audioTrack']>,
    };
    const player = new CanvasPlayerEngine({
      canvas: canvas(),
      audioContext: audio as unknown as AudioContext,
      capabilities,
      services: services(),
      dependencies: {
        openPipeline: () => Promise.resolve(pipeline),
        inspectPipeline: () =>
          Promise.resolve({ duration: 10, seekableStart: 0, seekableEnd: 10 }),
      },
    });
    const internal = player as unknown as {
      operation: { basePresentationTime: number };
      runAudio(): Promise<void>;
      presentationNow(): number;
    };
    internal.runAudio = () => playing.promise;
    const loading = request(session('audible-clock'));
    loading.autoplay = true;
    await player.load(loading);
    expect(internal.operation.basePresentationTime).toBe(40);
    audio.currentTime = 41;
    expect(internal.presentationNow()).toBe(41);
    playing.resolve(undefined);
    await player.destroy();
  });

  it('closes an owned context once and never closes an injected context', async () => {
    const owned = new FakeAudioContext();
    const AudioContextConstructor = vi.fn(function () {
      return owned;
    });
    vi.stubGlobal('AudioContext', AudioContextConstructor);
    const ownedEngine = engineWith({});
    await ownedEngine.unlockAudio();
    const firstDestroy = ownedEngine.destroy();
    const secondDestroy = ownedEngine.destroy();
    expect(secondDestroy).toBe(firstDestroy);
    await firstDestroy;
    expect(owned.close).toHaveBeenCalledTimes(1);

    const injected = new FakeAudioContext();
    const injectedEngine = new CanvasPlayerEngine({
      canvas: canvas(),
      audioContext: injected as unknown as AudioContext,
      capabilities,
      services: services(),
    });
    await injectedEngine.destroy();
    expect(injected.close).not.toHaveBeenCalled();
  });
});
