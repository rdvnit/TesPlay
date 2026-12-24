import type { Ac3Module } from '@mediabunny/ac3/wasm';
import type { DecodedPcmData, PacketAudioDecoder } from './audio-worker-host.js';
import type { EncodedAudioPacket } from './worker-audio-decoder.js';

const MAX_CONSECUTIVE_FAILURES = 30;
const FRAME_SAMPLES = 1536;
const SURROUND = Math.SQRT1_2;
const PEAK_KNEE = 0.8;

const LEFT = [1, 0] as const;
const RIGHT = [0, 1] as const;
const CENTER = [SURROUND, SURROUND] as const;
const BACK_LEFT = [SURROUND, 0] as const;
const BACK_RIGHT = [0, SURROUND] as const;
const BACK_CENTER = [0.5, 0.5] as const;
const LFE = [0, 0] as const;

type Gains = readonly [number, number];

const LAYOUTS: readonly (readonly Gains[])[] = [
  [LEFT, RIGHT],
  [CENTER],
  [LEFT, RIGHT],
  [LEFT, RIGHT, CENTER],
  [LEFT, RIGHT, BACK_CENTER],
  [LEFT, RIGHT, CENTER, BACK_CENTER],
  [LEFT, RIGHT, BACK_LEFT, BACK_RIGHT],
  [LEFT, RIGHT, CENTER, BACK_LEFT, BACK_RIGHT],
];
const LAYOUT_7_1: readonly Gains[] = [
  LEFT,
  RIGHT,
  CENTER,
  LFE,
  BACK_LEFT,
  BACK_RIGHT,
  BACK_LEFT,
  BACK_RIGHT,
];

export function isDolbyCodec(codec: string): boolean {
  return /^(?:ac-?3|e-?ac-?3|ec-3)$/iu.test(codec);
}

export function dolbyLayout(frame: Uint8Array, channels: number): readonly Gains[] {
  if (channels === 8) return LAYOUT_7_1;
  const bits = (offset: number, count: number): number => {
    let value = 0;
    for (let bit = offset; bit < offset + count; bit++)
      value = value * 2 + (((frame[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1);
    return value;
  };
  let mode: number;
  let lfe: number;
  if (bits(40, 5) > 10) {
    mode = bits(36, 3);
    lfe = bits(39, 1);
  } else {
    mode = bits(48, 3);
    let offset = 51;
    if (mode & 1 && mode !== 1) offset += 2;
    if (mode & 4) offset += 2;
    if (mode === 2) offset += 2;
    lfe = bits(offset, 1);
  }
  const front = LAYOUTS[mode] ?? [];
  if (!lfe) return front;
  const beforeLfe = mode === 1 ? 1 : mode & 1 ? 3 : 2;
  return [...front.slice(0, beforeLfe), LFE, ...front.slice(beforeLfe)];
}

export function mixToStereo(
  planes: readonly Float32Array[],
  layout: readonly Gains[],
): [Float32Array, Float32Array] {
  const frames = planes[0]?.length ?? 0;
  const mixed: [Float32Array, Float32Array] = [
    new Float32Array(frames),
    new Float32Array(frames),
  ];
  planes.forEach((plane, index) => {
    const gains = layout[index] ?? LFE;
    mixed.forEach((output, side) => {
      const gain = gains[side] ?? 0;
      if (gain === 0) return;
      for (let sample = 0; sample < frames; sample++)
        output[sample] = (output[sample] ?? 0) + (plane[sample] ?? 0) * gain;
    });
  });
  for (const output of mixed)
    for (let sample = 0; sample < frames; sample++) {
      const value = output[sample] ?? 0;
      const over = Math.abs(value) - PEAK_KNEE;
      if (over > 0)
        output[sample] =
          Math.sign(value) *
          (PEAK_KNEE + (1 - PEAK_KNEE) * Math.tanh(over / (1 - PEAK_KNEE)));
    }
  return mixed;
}

export class DolbyDecoder implements PacketAudioDecoder {
  decodeQueueSize = 0;
  private queue: Promise<void>;
  private module: Ac3Module | undefined;
  private context = 0;
  private failures = 0;
  private failed = false;
  private sampleRate: number;

  constructor(
    loading: Promise<Ac3Module>,
    config: AudioDecoderConfig,
    private readonly output: (data: DecodedPcmData) => void,
    private readonly error: (error: unknown) => void,
  ) {
    this.sampleRate = config.sampleRate;
    this.queue = loading.then((module) => {
      this.module = module;
      this.context = module._init_decoder(/^ac-?3$/iu.test(config.codec) ? 0 : 1);
      if (this.context === 0) throw new Error('Dolby decoder could not start');
    });
    this.queue.catch(this.fail);
  }

  decode(packet: EncodedAudioPacket): void {
    this.decodeQueueSize++;
    this.queue = this.queue.then(() => {
      this.decodeQueueSize--;
      const module = this.module;
      if (module && !this.failed) this.decodeNow(module, packet);
    });
    this.queue.catch(this.fail);
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  close(): void {
    if (this.context) this.module?._close_decoder(this.context);
    this.context = 0;
  }

  private readonly fail = (error: unknown): void => {
    if (this.failed) return;
    this.failed = true;
    this.error(error);
  };

  private decodeNow(module: Ac3Module, packet: EncodedAudioPacket): void {
    const { context } = this;
    const input = module._configure_decode_packet(context, packet.data.length);
    if (input === 0) throw new Error('Dolby decoder ran out of memory');
    module.HEAPU8.set(packet.data, input);
    const result = module._decode_packet(context, 0n);
    if (result < 0) {
      if (++this.failures > MAX_CONSECUTIVE_FAILURES)
        throw new Error(`Dolby decode failed (${String(result)})`);
      this.emit(
        [new Float32Array(FRAME_SAMPLES), new Float32Array(FRAME_SAMPLES)],
        packet.timestamp,
      );
      return;
    }
    this.failures = 0;
    this.sampleRate = module._get_decoded_sample_rate(context);
    const channels = module._get_decoded_channels(context);
    const frames = module._get_decoded_sample_count(context);
    const planes = Array.from(
      { length: channels },
      (_, plane) =>
        new Float32Array(
          module.HEAPU8.buffer,
          module._get_decoded_plane_ptr(context, plane),
          frames,
        ),
    );
    this.emit(mixToStereo(planes, dolbyLayout(packet.data, channels)), packet.timestamp);
  }

  private emit(channels: [Float32Array, Float32Array], timestamp: number): void {
    this.output({
      numberOfFrames: channels[0].length,
      numberOfChannels: channels.length,
      sampleRate: this.sampleRate,
      timestamp: timestamp * 1e6,
      copyTo(target, { planeIndex }) {
        const plane = channels[planeIndex];
        if (plane) target.set(plane);
      },
      close: () => undefined,
    });
  }
}
