import type {
  AudioWorkerReply,
  AudioWorkerRequest,
  EncodedAudioPacket,
} from './worker-audio-decoder.js';

export interface DecodedPcmData {
  readonly numberOfFrames: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly timestamp: number;
  copyTo(target: Float32Array, options: { planeIndex: number; format: 'f32-planar' }): void;
  close(): void;
}

export interface PacketAudioDecoder {
  readonly decodeQueueSize: number;
  decode(packet: EncodedAudioPacket): void;
  flush(): Promise<void>;
  close(): void;
}

export interface AudioDecoderBackend {
  supports(config: AudioDecoderConfig): Promise<boolean>;
  create(
    config: AudioDecoderConfig,
    output: (data: DecodedPcmData) => void,
    error: (error: unknown) => void,
  ): PacketAudioDecoder;
}

const CHUNK_SECONDS = 0.1;
const IDLE_MS = 40;
const GAP_SECONDS = 0.05;

let decoder: PacketAudioDecoder | undefined;
let maxChunkOutputs = 1;
let packetTimestamps: number[] = [];
let nextTimestamp: number | undefined;
let pending: DecodedPcmData[] = [];
let pendingFrames = 0;
let pendingTimestamp = 0;
let unreleasedPackets = 0;
let outputs = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function reply(message: AudioWorkerReply, transfer: Transferable[] = []): void {
  postMessage(message, { transfer });
}

function fail(error: unknown): void {
  reply({
    type: 'error',
    message: error instanceof Error ? error.message : String(error),
  });
}

function emit(finishedPackets: number): void {
  const packets = Math.min(finishedPackets, unreleasedPackets);
  unreleasedPackets -= packets;
  outputs = 0;
  const first = pending[0];
  if (!first) {
    if (packets) reply({ type: 'credit', packets });
    return;
  }
  const { sampleRate, numberOfChannels } = first;
  const channels = Array.from(
    { length: numberOfChannels },
    () => new Float32Array(pendingFrames),
  );
  let offset = 0;
  for (const data of pending) {
    channels.forEach((channel, planeIndex) => {
      data.copyTo(channel.subarray(offset, offset + data.numberOfFrames), {
        planeIndex,
        format: 'f32-planar',
      });
    });
    offset += data.numberOfFrames;
    data.close();
  }
  const chunk = {
    timestampSeconds: Math.round(pendingTimestamp * sampleRate) / sampleRate,
    durationSeconds: pendingFrames / sampleRate,
    sampleRate,
    channels,
  };
  pending = [];
  pendingFrames = 0;
  reply(
    { type: 'chunk', chunk, packets },
    channels.map((channel) => channel.buffer),
  );
}

function watchIdle(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (decoder?.decodeQueueSize) watchIdle();
    else {
      packetTimestamps = [];
      emit(unreleasedPackets);
    }
  }, IDLE_MS);
}

function receive(data: DecodedPcmData): void {
  const { numberOfFrames, sampleRate, numberOfChannels } = data;
  const duration = numberOfFrames / sampleRate;
  const expected = nextTimestamp;
  const packetTimestamp = packetTimestamps.shift() ?? expected ?? data.timestamp / 1e6;
  const continuous =
    expected !== undefined &&
    Math.abs(packetTimestamp - expected) <= Math.max(GAP_SECONDS, duration);
  const timestamp = continuous ? expected : packetTimestamp;
  nextTimestamp = timestamp + duration;
  const first = pending[0];
  if (
    first &&
    (!continuous ||
      first.sampleRate !== sampleRate ||
      first.numberOfChannels !== numberOfChannels)
  )
    emit(outputs);
  outputs++;
  if (numberOfFrames === 0) data.close();
  else {
    if (!pending.length) pendingTimestamp = timestamp;
    pending.push(data);
    pendingFrames += numberOfFrames;
    if (pendingFrames >= CHUNK_SECONDS * sampleRate || pending.length >= maxChunkOutputs)
      emit(outputs);
  }
  watchIdle();
}

async function flush(active: PacketAudioDecoder): Promise<void> {
  await active.flush();
  clearTimeout(idleTimer);
  emit(unreleasedPackets);
  active.close();
  reply({ type: 'end' });
}

export function serveAudioDecoding(backend: AudioDecoderBackend): void {
  addEventListener('message', (event: MessageEvent<AudioWorkerRequest>) => {
    const request = event.data;
    if (request.type === 'probe')
      backend.supports(request.config).then(
        (supported) => {
          reply({ type: 'support', supported });
        },
        () => {
          reply({ type: 'support', supported: false });
        },
      );
    else if (request.type === 'configure') {
      maxChunkOutputs = Math.max(1, Math.floor(request.maxInFlight / 2));
      decoder = backend.create(request.config, receive, fail);
      reply({ type: 'ready' });
    } else if (request.type === 'decode') {
      packetTimestamps.push(request.packet.timestamp);
      unreleasedPackets++;
      decoder?.decode(request.packet);
      watchIdle();
    } else if (decoder) flush(decoder).catch(fail);
  });
}
