import type { PlayerSnapshot } from '@canvas-stream-player/contracts';

import { EngineFault } from './errors.js';
import { computeVideoLayout } from './geometry.js';

const MAX_CANVAS_PIXELS = 8_294_400;

type CanvasView = Pick<PlayerSnapshot, 'rotationDegrees' | 'aspectMode'>;

export interface CanvasSample {
  readonly displayWidth: number;
  readonly displayHeight: number;
  draw(
    context: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;
  close(): void;
}

interface Raster {
  readonly canvas: HTMLCanvasElement;
  readonly displayWidth: number;
  readonly displayHeight: number;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export class CanvasRenderer {
  private readonly context: CanvasRenderingContext2D;
  private held: CanvasSample | null = null;
  private raster: Raster | null = null;
  private view: CanvasView = { rotationDegrees: 0 };
  private observer: ResizeObserver | null = null;
  private clientWidth = 0;
  private clientHeight = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!context)
      throw new EngineFault('DEMUX_FAILED', 'Canvas 2D rendering is unavailable');
    this.context = context;
  }

  drawSample(sample: CanvasSample, view: CanvasView): void {
    try {
      this.view = view;
      if (this.observer === null) {
        this.measure();
        this.observe();
      }
      this.paint(sample, view, (context, x, y, width, height) => {
        sample.draw(context, x, y, width, height);
      });
    } catch (error) {
      sample.close();
      throw error;
    }
    const previous = this.held;
    this.held = sample;
    previous?.close();
    this.releaseRaster();
  }

  retainPicture(): void {
    const sample = this.held;
    if (sample === null) return;
    this.held = null;
    try {
      this.raster = this.copy(sample);
    } finally {
      sample.close();
    }
  }

  redrawPicture(view: CanvasView): void {
    this.view = view;
    this.retainPicture();
    const raster = this.raster;
    if (raster === null) return;
    this.measure();
    this.paint(raster, view, (context, x, y, width, height) => {
      context.drawImage(raster.canvas, x, y, width, height);
    });
  }

  clearPicture(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.held?.close();
    this.held = null;
    this.releaseRaster();
    this.context.fillStyle = '#000';
    this.context.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private releaseRaster(): void {
    if (this.raster === null) return;
    this.raster.canvas.width = 0;
    this.raster.canvas.height = 0;
    this.raster = null;
  }

  private copy(sample: CanvasSample): Raster | null {
    const { displayWidth, displayHeight } = sample;
    const document = (this.canvas as Partial<Pick<HTMLCanvasElement, 'ownerDocument'>>)
      .ownerDocument;
    const canvas = document?.createElement('canvas');
    const context = canvas?.getContext('2d', { alpha: false });
    if (!canvas || !context) return null;
    const scale = Math.min(
      1,
      4096 / displayWidth,
      4096 / displayHeight,
      Math.sqrt(MAX_CANVAS_PIXELS / (displayWidth * displayHeight)),
    );
    canvas.width = Math.max(1, Math.floor(displayWidth * scale));
    canvas.height = Math.max(1, Math.floor(displayHeight * scale));
    try {
      sample.draw(context, 0, 0, canvas.width, canvas.height);
    } catch {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    return { canvas, displayWidth, displayHeight };
  }

  private measure(): void {
    this.clientWidth = this.canvas.clientWidth;
    this.clientHeight = this.canvas.clientHeight;
  }

  private observe(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.observer = new ResizeObserver(() => {
      this.measure();
      if (this.raster !== null) this.redrawPicture(this.view);
    });
    this.observer.observe(this.canvas);
  }

  private paint(
    source: Pick<CanvasSample, 'displayWidth' | 'displayHeight'>,
    view: CanvasView,
    draw: CanvasSample['draw'],
  ): void {
    const dpr = clamp(globalThis.devicePixelRatio || 1, 1, 4);
    const cssWidth = Math.max(1, this.clientWidth || source.displayWidth);
    const cssHeight = Math.max(1, this.clientHeight || source.displayHeight);
    const scaleLimit = Math.min(
      dpr,
      Math.sqrt(MAX_CANVAS_PIXELS / (cssWidth * cssHeight)),
    );
    const width = Math.max(1, Math.round(cssWidth * scaleLimit));
    const height = Math.max(1, Math.round(cssHeight * scaleLimit));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const { drawWidth, drawHeight } = computeVideoLayout(
      source.displayWidth,
      source.displayHeight,
      width,
      height,
      view.rotationDegrees,
      view.aspectMode ?? 'fit',
    );
    const upright = view.rotationDegrees === 0;
    if (!upright || drawWidth < width || drawHeight < height) {
      this.context.fillStyle = '#000';
      this.context.fillRect(0, 0, width, height);
    }
    if (upright) {
      this.context.translate(width / 2, height / 2);
      try {
        draw(this.context, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
      } finally {
        this.context.translate(-width / 2, -height / 2);
      }
      return;
    }
    this.context.save();
    try {
      this.context.translate(width / 2, height / 2);
      this.context.rotate((view.rotationDegrees * Math.PI) / 180);
      draw(this.context, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    } finally {
      this.context.restore();
    }
  }
}
