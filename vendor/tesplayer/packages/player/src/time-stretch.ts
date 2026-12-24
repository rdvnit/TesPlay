const HOP_SECONDS = 0.02;
const SEARCH_SECONDS = 0.01;
const COARSE_SAMPLE_RATE = 6000;

export interface TimeStretcherOptions {
  sampleRate: number;
  channels: number;
  rate: number;
}

export class TimeStretcher {
  readonly rate: number;
  private readonly channels: number;
  private readonly hop: number;
  private readonly search: number;
  private readonly decimation: number;
  private readonly margin: number;
  private readonly capacity: number;
  private readonly buffers: Float32Array[];
  private readonly coarseTemplate: Float32Array[];
  private readonly coarseRegion: Float32Array[];
  private readonly fadeIn: Float32Array;
  private readonly gainOut: Float32Array;
  private readonly gainIn: Float32Array;
  private bufferStart = 0;
  private inputFrames = 0;
  private outputFrames = 0;
  private hops = 0;
  private continuation = 0;
  private similarity = 0;

  constructor(options: TimeStretcherOptions) {
    const { sampleRate, channels, rate } = options;
    if (
      !(sampleRate > 0 && Number.isFinite(sampleRate)) ||
      !(Number.isInteger(channels) && channels > 0) ||
      !(rate > 0 && Number.isFinite(rate))
    )
      throw new RangeError('Invalid time stretch options');
    this.rate = rate;
    this.channels = channels;
    this.hop = Math.max(1, Math.round(sampleRate * HOP_SECONDS));
    this.search = Math.round(sampleRate * SEARCH_SECONDS);
    this.decimation = Math.min(
      this.hop,
      Math.max(1, Math.floor(sampleRate / COARSE_SAMPLE_RATE)),
    );
    this.margin = this.search + Math.max(2, Math.ceil(rate)) * this.hop + 1;
    this.capacity = 4 * this.margin;
    const allocate = (length: number): Float32Array[] =>
      Array.from({ length: channels }, () => new Float32Array(length));
    const stretching = rate !== 1;
    this.buffers = allocate(stretching ? this.capacity : 0);
    this.coarseTemplate = allocate(
      stretching ? Math.floor(this.hop / this.decimation) : 0,
    );
    this.coarseRegion = allocate(
      stretching ? Math.ceil((this.hop + 2 * this.search) / this.decimation) : 0,
    );
    this.fadeIn = Float32Array.from(
      { length: this.hop },
      (_, index) => 0.5 - 0.5 * Math.cos((Math.PI * index) / this.hop),
    );
    this.gainOut = new Float32Array(this.hop);
    this.gainIn = new Float32Array(this.hop);
  }

  get bufferedInputFrames(): number {
    return this.inputFrames - this.outputFrames * this.rate;
  }

  push(input: Float32Array[]): Float32Array[] {
    const frames = input[0]?.length ?? 0;
    if (
      input.length !== this.channels ||
      input.some((channel) => channel.length !== frames)
    )
      throw new RangeError('Audio does not match the configured channels');
    if (this.rate === 1) {
      this.inputFrames += frames;
      this.outputFrames += frames;
      return input.map((channel) => channel.slice());
    }
    const total = this.inputFrames + frames;
    let hops = this.hops;
    while (this.requiredFrames(hops) <= total) hops += 1;
    const output = this.createOutput((hops - this.hops) * this.hop);
    let written = 0;
    for (let offset = 0; offset < frames;) {
      this.discardConsumed();
      const count = Math.min(
        frames - offset,
        this.capacity - (this.inputFrames - this.bufferStart),
      );
      const end = this.inputFrames - this.bufferStart;
      for (let channel = 0; channel < this.channels; channel += 1)
        this.buffers[channel]!.set(input[channel]!.subarray(offset, offset + count), end);
      this.inputFrames += count;
      offset += count;
      while (this.requiredFrames(this.hops) <= this.inputFrames) {
        this.renderHop(output, written, this.hop);
        written += this.hop;
      }
    }
    return output;
  }

  flush(): Float32Array[] {
    const frames =
      this.rate === 1
        ? 0
        : Math.max(0, Math.round(this.inputFrames / this.rate) - this.outputFrames);
    const output = this.createOutput(frames);
    if (frames > 0) {
      this.discardConsumed();
      const end = this.inputFrames - this.bufferStart;
      for (const buffer of this.buffers)
        for (let index = 0; index < this.margin; index += 1)
          buffer[end + index] = buffer[Math.max(0, end - 1 - index)]!;
      for (let written = 0; written < frames; written += this.hop)
        this.renderHop(output, written, Math.min(this.hop, frames - written));
    }
    this.reset();
    return output;
  }

  reset(): void {
    this.bufferStart = 0;
    this.inputFrames = 0;
    this.outputFrames = 0;
    this.hops = 0;
    this.continuation = 0;
  }

  private createOutput(frames: number): Float32Array[] {
    return Array.from({ length: this.channels }, () => new Float32Array(frames));
  }

  private nominalFrame(hops: number): number {
    return Math.round(hops * this.hop * this.rate);
  }

  private requiredFrames(hops: number): number {
    return (
      this.search +
      Math.max(
        2 * this.hop,
        this.nominalFrame(hops) + this.hop,
        this.nominalFrame(hops + 1),
      )
    );
  }

  private discardConsumed(): void {
    const start = Math.max(0, this.nominalFrame(this.hops) - this.margin);
    if (start === this.bufferStart) return;
    for (const buffer of this.buffers)
      buffer.copyWithin(0, start - this.bufferStart, this.inputFrames - this.bufferStart);
    this.bufferStart = start;
  }

  private renderHop(output: Float32Array[], offset: number, frames: number): void {
    const previous = this.continuation - this.bufferStart;
    const next = this.findSegment(previous);
    const similarity = Math.min(1, Math.max(0, this.similarity));
    for (let index = 0; index < frames; index += 1) {
      const fadeIn = this.fadeIn[index]!;
      const fadeOut = 1 - fadeIn;
      const gain = 1 / Math.sqrt(1 - 2 * (1 - similarity) * fadeIn * fadeOut);
      this.gainIn[index] = fadeIn * gain;
      this.gainOut[index] = fadeOut * gain;
    }
    for (let channel = 0; channel < this.channels; channel += 1) {
      const buffer = this.buffers[channel]!;
      const target = output[channel]!;
      for (let index = 0; index < frames; index += 1)
        target[offset + index] =
          buffer[previous + index]! * this.gainOut[index]! +
          buffer[next + index]! * this.gainIn[index]!;
    }
    this.continuation = next + this.bufferStart + this.hop;
    this.hops += 1;
    this.outputFrames += frames;
  }

  private findSegment(previous: number): number {
    const center = Math.max(0, this.nominalFrame(this.hops + 1) - this.hop);
    const low = Math.max(0, center - this.search) - this.bufferStart;
    const high = center + this.search - this.bufferStart;
    const { decimation } = this;
    const length = Math.floor(this.hop / decimation);
    const lags = Math.floor((high - low) / decimation) + 1;
    for (let channel = 0; channel < this.channels; channel += 1) {
      const buffer = this.buffers[channel]!;
      this.decimate(buffer, previous, this.coarseTemplate[channel]!, length);
      this.decimate(buffer, low, this.coarseRegion[channel]!, length + lags - 1);
    }
    const coarse =
      low +
      decimation *
        this.findBestLag(
          this.coarseTemplate,
          0,
          this.coarseRegion,
          0,
          length,
          lags,
          Math.min(lags - 1, Math.round((center - this.bufferStart - low) / decimation)),
        );
    const fineLow = Math.max(low, coarse - decimation);
    const fineHigh = Math.min(high, coarse + decimation);
    return (
      fineLow +
      this.findBestLag(
        this.buffers,
        previous,
        this.buffers,
        fineLow,
        this.hop,
        fineHigh - fineLow + 1,
        coarse - fineLow,
      )
    );
  }

  private decimate(
    source: Float32Array,
    offset: number,
    target: Float32Array,
    length: number,
  ): void {
    let position = offset;
    for (let index = 0; index < length; index += 1) {
      let sum = 0;
      for (let step = 0; step < this.decimation; step += 1) sum += source[position++]!;
      target[index] = sum;
    }
  }

  private findBestLag(
    templates: Float32Array[],
    templateOffset: number,
    regions: Float32Array[],
    regionOffset: number,
    length: number,
    lags: number,
    fallback: number,
  ): number {
    let templateEnergy = 0;
    let energy = 0;
    for (let channel = 0; channel < this.channels; channel += 1) {
      const template = templates[channel]!;
      const region = regions[channel]!;
      for (let index = 0; index < length; index += 1) {
        templateEnergy += template[templateOffset + index]! ** 2;
        energy += region[regionOffset + index]! ** 2;
      }
    }
    let best = fallback;
    let bestScore = 0;
    for (let lag = 0; lag < lags; lag += 1) {
      const start = regionOffset + lag;
      let correlation = 0;
      for (let channel = 0; channel < this.channels; channel += 1) {
        const template = templates[channel]!;
        const region = regions[channel]!;
        for (let index = 0; index < length; index += 1)
          correlation += template[templateOffset + index]! * region[start + index]!;
      }
      const score = energy > 0 ? correlation / Math.sqrt(energy) : 0;
      if (score > bestScore) {
        best = lag;
        bestScore = score;
      }
      if (lag + 1 < lags)
        for (let channel = 0; channel < this.channels; channel += 1) {
          const region = regions[channel]!;
          energy += region[start + length]! ** 2 - region[start]! ** 2;
        }
    }
    this.similarity = templateEnergy > 0 ? bestScore / Math.sqrt(templateEnergy) : 0;
    return best;
  }
}
