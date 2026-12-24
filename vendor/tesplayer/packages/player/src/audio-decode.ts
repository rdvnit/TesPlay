import { abortError } from './errors.js';
import type { BufferedPacket } from './packet-buffer.js';
import { TimeStretcher } from './time-stretch.js';
import {
  AudioWorkerError,
  canDecodeAudioInWorker,
  decodeAudioInWorker,
  type DecodedAudioChunk,
} from './worker-audio-decoder.js';

export type AudioDecodeFunction = (
  read: (position: number) => AsyncIterable<BufferedPacket>,
  start: number,
  config: AudioDecoderConfig,
  signal: AbortSignal,
) => AsyncIterable<DecodedAudioChunk>;

const MAX_PENDING = 8;

function copyChunk(data: AudioData): DecodedAudioChunk {
  const channels = Array.from({ length: data.numberOfChannels }, (_, planeIndex) => {
    const plane = new Float32Array(data.numberOfFrames);
    data.copyTo(plane, { planeIndex, format: 'f32-planar' });
    return plane;
  });
  return {
    timestampSeconds: data.timestamp / 1_000_000,
    durationSeconds: data.numberOfFrames / data.sampleRate,
    sampleRate: data.sampleRate,
    channels,
  };
}

export async function* decodeAudioOnPage(
  packets: AsyncIterable<BufferedPacket>,
  config: AudioDecoderConfig,
  signal: AbortSignal,
): AsyncGenerator<DecodedAudioChunk> {
  const output: DecodedAudioChunk[] = [];
  let failure: Error | null = null;
  const decoder = new AudioDecoder({
    output: (data) => {
      try {
        output.push(copyChunk(data));
      } finally {
        data.close();
      }
    },
    error: (error) => {
      failure = error;
    },
  });
  const check = (): void => {
    if (signal.aborted) throw abortError();
    if (failure !== null) throw failure;
  };
  try {
    decoder.configure(config);
    for await (const packet of packets) {
      check();
      decoder.decode(
        new EncodedAudioChunk({
          type: packet.type,
          timestamp: Math.round(packet.timestamp * 1_000_000),
          duration: Math.round(packet.duration * 1_000_000),
          data: packet.data,
        }),
      );
      while (decoder.decodeQueueSize > MAX_PENDING) {
        await new Promise((resolve) => setTimeout(resolve, 4));
        check();
      }
      while (output.length > 0) {
        const chunk = output.shift();
        if (chunk) yield chunk;
        check();
      }
    }
    await decoder.flush();
    check();
    yield* output.splice(0);
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
}

export const decodeAudio: AudioDecodeFunction = async function* (
  read,
  start,
  config,
  signal,
) {
  let position = start;
  if (await canDecodeAudioInWorker(config))
    try {
      for await (const chunk of decodeAudioInWorker(read(start), config, { signal })) {
        yield chunk;
        position = chunk.timestampSeconds + chunk.durationSeconds;
      }
      return;
    } catch (error) {
      if (!(error instanceof AudioWorkerError)) throw error;
    }
  for await (const chunk of decodeAudioOnPage(read(position), config, signal))
    if (chunk.timestampSeconds + chunk.durationSeconds / 2 > position || position === start)
      yield chunk;
};

const MAX_TIMESTAMP_DRIFT_SECONDS = 0.05;

export async function* stretchAudio(
  chunks: AsyncIterable<DecodedAudioChunk>,
  rate: number,
): AsyncGenerator<DecodedAudioChunk> {
  if (rate === 1) {
    yield* chunks;
    return;
  }
  let stretcher: TimeStretcher | null = null;
  let sampleRate = 0;
  let channelCount = 0;
  let expected = 0;
  let position = 0;
  const wrap = (channels: Float32Array[]): DecodedAudioChunk | null => {
    const frames = channels[0]?.length ?? 0;
    if (frames === 0) return null;
    const durationSeconds = frames / sampleRate;
    const chunk = { timestampSeconds: position, durationSeconds, sampleRate, channels };
    position += durationSeconds * rate;
    return chunk;
  };
  for await (const chunk of chunks) {
    const continuous =
      stretcher !== null &&
      chunk.sampleRate === sampleRate &&
      chunk.channels.length === channelCount &&
      Math.abs(chunk.timestampSeconds - expected) < MAX_TIMESTAMP_DRIFT_SECONDS;
    if (!continuous) {
      const rest = stretcher && wrap(stretcher.flush());
      if (rest) yield rest;
      ({ sampleRate } = chunk);
      channelCount = chunk.channels.length;
      position = chunk.timestampSeconds;
      stretcher = new TimeStretcher({ sampleRate, channels: channelCount, rate });
    }
    expected = chunk.timestampSeconds + chunk.durationSeconds;
    const stretched = stretcher && wrap(stretcher.push(chunk.channels));
    if (stretched) yield stretched;
  }
  const rest = stretcher && wrap(stretcher.flush());
  if (rest) yield rest;
}
