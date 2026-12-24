import { abortError, isAbortError } from './errors.js';

export interface BufferedPacket {
  readonly data: Uint8Array;
  readonly type: 'key' | 'delta';
  readonly timestamp: number;
  readonly duration: number;
}

export interface PacketBufferLimits {
  readonly aheadSeconds: number;
  readonly behindSeconds: number;
  readonly maxBytes: number;
}

const MIN_AHEAD_SECONDS = 1;
const SKIP_SECONDS = 12;
const START_TOLERANCE_SECONDS = 0.1;

function ownBytes(data: Uint8Array): Uint8Array {
  return data.byteLength === data.buffer.byteLength ? data : data.slice();
}

export class PacketBuffer {
  private packets: BufferedPacket[] = [];
  private firstIndex = 0;
  private bytes = 0;
  private playhead: number;
  private endSeconds: number | null = null;
  private failure: Error | null = null;
  private finished = false;
  private closed = false;
  private readonly waiters = new Set<() => void>();
  peer: PacketBuffer | null = null;

  constructor(
    start: number,
    private readonly limits: PacketBufferLimits,
  ) {
    this.playhead = start;
  }

  get byteLength(): number {
    return this.bytes;
  }

  get ended(): boolean {
    return this.finished;
  }

  get error(): Error | null {
    return this.failure;
  }

  get start(): number | null {
    return this.packets[0]?.timestamp ?? null;
  }

  get end(): number | null {
    return this.endSeconds;
  }

  aheadOf(position: number): number {
    return this.endSeconds === null ? 0 : Math.max(0, this.endSeconds - position);
  }

  covers(position: number): boolean {
    const start = this.start;
    return (
      !this.closed &&
      start !== null &&
      this.endSeconds !== null &&
      start <= position + START_TOLERANCE_SECONDS &&
      (position < this.endSeconds || this.finished)
    );
  }

  hasRoom(): boolean {
    const ahead = this.aheadOf(this.playhead);
    if (ahead < MIN_AHEAD_SECONDS) return true;
    if (ahead >= this.limits.aheadSeconds) return false;
    if (
      this.peer !== null &&
      !this.peer.finished &&
      this.peer.failure === null &&
      ahead > this.peer.aheadOf(this.playhead) + 5
    )
      return false;
    return this.bytes < this.limits.maxBytes;
  }

  async push(packet: BufferedPacket, signal: AbortSignal): Promise<void> {
    while (!this.closed && !this.hasRoom()) await this.changed(signal);
    if (this.closed || signal.aborted) throw abortError();
    const duration = Number.isFinite(packet.duration) ? Math.max(0, packet.duration) : 0;
    const data = ownBytes(packet.data);
    this.packets.push({
      data,
      type: packet.type,
      timestamp: packet.timestamp,
      duration,
    });
    this.bytes += data.byteLength;
    this.endSeconds = Math.max(
      this.endSeconds ?? packet.timestamp,
      packet.timestamp + duration,
    );
    this.evict();
    this.notify();
  }

  setPlayhead(position: number): void {
    this.playhead = position;
    this.evict();
    this.notify();
  }

  finish(): void {
    this.finished = true;
    this.notify();
  }

  fail(error: unknown): void {
    if (this.closed || this.finished) return;
    this.failure = error instanceof Error ? error : new Error('Media read failed');
    this.notify();
  }

  close(): void {
    this.closed = true;
    this.packets = [];
    this.bytes = 0;
    this.notify();
  }

  async *read(position: number, signal: AbortSignal): AsyncGenerator<BufferedPacket> {
    let index = this.firstIndex + this.startOffset(position);
    for (;;) {
      if (signal.aborted) throw abortError();
      const packet = this.packets[index - this.firstIndex];
      if (packet !== undefined) {
        index++;
        yield packet;
        continue;
      }
      if (this.closed) throw abortError();
      if (index < this.firstIndex) {
        index = this.firstIndex + this.startOffset(this.playhead);
        continue;
      }
      if (this.finished) return;
      if (this.failure !== null) throw this.failure;
      await this.changed(signal);
    }
  }

  changed(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const settle = (): void => {
        this.waiters.delete(settle);
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = (): void => {
        this.waiters.delete(settle);
        reject(abortError());
      };
      this.waiters.add(settle);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
    const peer = this.peer;
    if (peer !== null) for (const waiter of [...peer.waiters]) waiter();
  }

  private startOffset(position: number): number {
    let offset = 0;
    for (let index = 0; index < this.packets.length; index++) {
      const packet = this.packets[index];
      if (packet?.type !== 'key') continue;
      if (packet.timestamp > position) break;
      offset = index;
    }
    return offset;
  }

  private evict(): void {
    this.dropBefore(this.playhead - this.limits.behindSeconds);
    if (this.bytes < this.limits.maxBytes) return;
    this.dropBefore(this.playhead - Math.min(SKIP_SECONDS, this.limits.behindSeconds));
    if (this.bytes < this.limits.maxBytes) return;
    if (this.aheadOf(this.playhead) < SKIP_SECONDS) this.dropBefore(this.playhead);
  }

  private dropBefore(position: number): void {
    const count = this.startOffset(position);
    if (count === 0) return;
    for (const packet of this.packets.splice(0, count))
      this.bytes -= packet.data.byteLength;
    this.firstIndex += count;
  }
}

export async function pumpPackets(
  buffer: PacketBuffer,
  packets: AsyncIterable<BufferedPacket>,
  signal: AbortSignal,
): Promise<void> {
  try {
    for await (const packet of packets) await buffer.push(packet, signal);
    buffer.finish();
  } catch (error) {
    if (signal.aborted || isAbortError(error)) return;
    buffer.fail(error);
  }
}
