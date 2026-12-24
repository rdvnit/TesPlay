import { isDolbyCodec } from './dolby.js';

export interface DecodedAudioChunk {
  timestampSeconds: number;
  durationSeconds: number;
  sampleRate: number;
  channels: Float32Array[];
}

export interface EncodedAudioPacket {
  data: Uint8Array;
  timestamp: number;
  duration: number;
  type: 'key' | 'delta';
}

export interface WorkerAudioDecodeOptions {
  signal: AbortSignal;
  createWorker?: () => Worker;
  maxInFlight?: number;
  startTimeoutMs?: number;
}

export type AudioWorkerRequest =
  | { type: 'probe'; config: AudioDecoderConfig }
  | { type: 'configure'; config: AudioDecoderConfig; maxInFlight: number }
  | { type: 'decode'; packet: EncodedAudioPacket }
  | { type: 'flush' };

export type AudioWorkerReply =
  | { type: 'ready' }
  | { type: 'support'; supported: boolean }
  | { type: 'chunk'; chunk: DecodedAudioChunk; packets: number }
  | { type: 'credit'; packets: number }
  | { type: 'end' }
  | { type: 'error'; message: string };

export class AudioWorkerError extends Error {
  override readonly name = 'AudioWorkerError';
}

const DEFAULT_MAX_IN_FLIGHT = 32;
const START_TIMEOUT_MS = 5000;
const PROBE_TIMEOUT_MS = 2000;
const DOLBY_TIMEOUT_MS = 30_000;
const RAW_PCM_CODEC = /^(?:pcm-.*|ulaw|alaw)$/u;

interface WorkerLink {
  post(request: AudioWorkerRequest, transfer?: Transferable[]): void;
  stop(): void;
}

function createAudioWorker(): Worker {
  return new Worker(new URL('./audio-worker.js', import.meta.url), { type: 'module' });
}

function createDolbyWorker(): Worker {
  return new Worker(new URL('./dolby-worker.js', import.meta.url), { type: 'module' });
}

const spareWorkers = new Map<() => Worker, Worker>();

function takeWorker(create: () => Worker): Worker {
  const worker = spareWorkers.get(create) ?? create();
  const spare = create();
  spare.onerror = () => {
    if (spareWorkers.get(create) === spare) spareWorkers.delete(create);
  };
  spareWorkers.set(create, spare);
  return worker;
}

function startWorker(
  createWorker: () => Worker,
  awaited: { reply: AudioWorkerReply['type']; withinMs: number },
  onReply: (reply: AudioWorkerReply) => void,
  onFailure: (error: AudioWorkerError) => void,
): WorkerLink {
  let worker: Worker;
  try {
    worker = createWorker();
  } catch (error) {
    throw new AudioWorkerError('Audio worker could not be created', { cause: error });
  }
  const timer = setTimeout(() => {
    onFailure(new AudioWorkerError('Audio worker did not respond in time'));
  }, awaited.withinMs);
  worker.onmessage = (event: MessageEvent<AudioWorkerReply>): void => {
    if (event.data.type === 'error') {
      onFailure(new AudioWorkerError(event.data.message));
      return;
    }
    if (event.data.type === awaited.reply) clearTimeout(timer);
    onReply(event.data);
  };
  worker.onerror = (event): void => {
    event.preventDefault();
    onFailure(new AudioWorkerError(event.message || 'Audio worker failed'));
  };
  worker.onmessageerror = (): void => {
    onFailure(new AudioWorkerError('Audio worker sent an unreadable message'));
  };
  return {
    post: (request, transfer = []) => {
      worker.postMessage(request, transfer);
    },
    stop: () => {
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    },
  };
}

export async function* decodeAudioInWorker(
  packets: AsyncIterable<EncodedAudioPacket>,
  config: AudioDecoderConfig,
  options: WorkerAudioDecodeOptions,
): AsyncGenerator<DecodedAudioChunk> {
  const { signal, createWorker = () => takeWorker(createAudioWorker) } = options;
  const maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  const iterator = packets[Symbol.asyncIterator]();
  const decoded: { chunk: DecodedAudioChunk; packets: number }[] = [];
  const state: { inFlight: number; failure?: { error: unknown } } = { inFlight: 0 };
  let link: WorkerLink | undefined;
  let reading = false;
  let inputEnded = false;
  let decodingEnded = false;
  let closed = false;
  let wake = (): void => undefined;

  const close = (): void => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', abort);
    link?.stop();
    decoded.length = 0;
    iterator.return?.().catch(() => undefined);
  };
  const fail = (error: unknown): void => {
    if (closed) return;
    state.failure = { error };
    close();
    wake();
  };
  const abort = (): void => {
    fail(signal.reason);
  };
  const pull = (): void => {
    if (closed || reading || inputEnded || state.inFlight >= maxInFlight) return;
    reading = true;
    iterator
      .next()
      .then((result) => {
        reading = false;
        if (closed) return;
        if (result.done) {
          inputEnded = true;
          link?.post({ type: 'flush' });
          return;
        }
        const { timestamp, duration, type } = result.value;
        const data = result.value.data.slice();
        state.inFlight++;
        link?.post({ type: 'decode', packet: { data, timestamp, duration, type } }, [
          data.buffer,
        ]);
        pull();
      })
      .catch(fail);
  };

  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    link = startWorker(
      createWorker,
      { reply: 'ready', withinMs: options.startTimeoutMs ?? START_TIMEOUT_MS },
      (reply) => {
        if (reply.type === 'chunk') decoded.push(reply);
        else if (reply.type === 'credit') {
          state.inFlight -= reply.packets;
          pull();
        } else if (reply.type === 'end') decodingEnded = true;
        wake();
      },
      fail,
    );
    link.post({ type: 'configure', config, maxInFlight });
    pull();
    for (;;) {
      if (state.failure) throw state.failure.error;
      const next = decoded.shift();
      if (next) {
        yield next.chunk;
        state.inFlight -= next.packets;
        pull();
      } else if (decodingEnded) return;
      else
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    }
  } finally {
    close();
  }
}

const supportByConfig = new Map<string, Promise<boolean>>();
let workerUnavailable = false;

function probeWorker(
  config: AudioDecoderConfig,
  createWorker: () => Worker,
  withinMs: number,
  onUnavailable: () => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    let link: WorkerLink | undefined;
    const settle = (supported: boolean): void => {
      link?.stop();
      resolve(supported);
    };
    const unavailable = (): void => {
      onUnavailable();
      settle(false);
    };
    try {
      link = startWorker(
        createWorker,
        { reply: 'support', withinMs },
        (reply) => {
          if (reply.type === 'support') settle(reply.supported);
        },
        unavailable,
      );
      link.post({ type: 'probe', config });
    } catch {
      unavailable();
    }
  });
}

export async function canDecodeAudioInWorker(
  config: AudioDecoderConfig,
): Promise<boolean> {
  if (workerUnavailable || typeof Worker === 'undefined') return false;
  if (RAW_PCM_CODEC.test(config.codec)) return false;
  const key = `${config.codec}|${String(config.sampleRate)}|${String(config.numberOfChannels)}`;
  let support = supportByConfig.get(key);
  if (!support) {
    support = probeWorker(config, createAudioWorker, PROBE_TIMEOUT_MS, () => {
      workerUnavailable = true;
    });
    supportByConfig.set(key, support);
  }
  return support;
}

let dolbySupport: Promise<boolean> | undefined;

export async function canDecodeDolby(config: AudioDecoderConfig): Promise<boolean> {
  if (typeof Worker === 'undefined' || !isDolbyCodec(config.codec)) return false;
  dolbySupport ??= probeWorker(
    config,
    () => takeWorker(createDolbyWorker),
    DOLBY_TIMEOUT_MS,
    () => undefined,
  );
  const supported = await dolbySupport;
  if (!supported) dolbySupport = undefined;
  return supported;
}

export function decodeDolbyInWorker(
  packets: AsyncIterable<EncodedAudioPacket>,
  config: AudioDecoderConfig,
  signal: AbortSignal,
): AsyncGenerator<DecodedAudioChunk> {
  return decodeAudioInWorker(packets, config, {
    signal,
    createWorker: () => takeWorker(createDolbyWorker),
    startTimeoutMs: DOLBY_TIMEOUT_MS,
  });
}
