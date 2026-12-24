import { afterEach, describe, expect, it, vi } from 'vitest';

import { CanvasRenderer } from '../src/canvas-renderer.js';

const context = () => ({
  save: vi.fn(),
  restore: vi.fn(),
  fillRect: vi.fn(),
  translate: vi.fn(),
  rotate: vi.fn(),
  drawImage: vi.fn(),
  fillStyle: '#000',
});

function surface(cssWidth = 640, cssHeight = 360, cache = true) {
  const visible = context();
  const cached = context();
  const buffer = { width: 0, height: 0, getContext: () => cached };
  const createElement = vi.fn(() => buffer);
  const canvas = {
    width: 640,
    height: 360,
    clientWidth: cssWidth,
    clientHeight: cssHeight,
    getContext: () => visible,
    ...(cache ? { ownerDocument: { createElement } } : {}),
  } as unknown as HTMLCanvasElement;
  return { canvas, visible, cached, buffer, createElement };
}

const sample = (displayWidth = 640, displayHeight = 360) => ({
  displayWidth,
  displayHeight,
  draw: vi.fn(),
  close: vi.fn(),
});

afterEach(() => vi.unstubAllGlobals());

describe('canvas presentation ownership', () => {
  it('rejects a surface without Canvas2D', () => {
    const canvas = { getContext: () => null } as unknown as HTMLCanvasElement;
    expect(() => new CanvasRenderer(canvas)).toThrow(
      'Canvas 2D rendering is unavailable',
    );
  });

  it('draws each frame once, on the visible canvas, and closes the one before it', () => {
    const { canvas, visible, cached, createElement } = surface();
    const renderer = new CanvasRenderer(canvas);
    const first = sample();
    const second = sample();
    renderer.drawSample(first, { rotationDegrees: 0 });
    expect(first.draw).toHaveBeenCalledExactlyOnceWith(visible, -320, -180, 640, 360);
    expect(first.close).not.toHaveBeenCalled();
    renderer.drawSample(second, { rotationDegrees: 0 });
    expect(first.draw).toHaveBeenCalledTimes(1);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.draw).toHaveBeenCalledTimes(1);
    expect(second.close).not.toHaveBeenCalled();
    expect(createElement).not.toHaveBeenCalled();
    expect(cached.drawImage).not.toHaveBeenCalled();
    expect(visible.fillRect).not.toHaveBeenCalled();
    expect(visible.save).not.toHaveBeenCalled();
    renderer.clearPicture();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it('copies and closes the held frame on retain, then redraws from the copy', () => {
    const { canvas, buffer, visible, cached } = surface();
    const renderer = new CanvasRenderer(canvas);
    const frame = sample();
    renderer.drawSample(frame, { rotationDegrees: 0 });
    renderer.retainPicture();
    renderer.retainPicture();
    expect(frame.draw).toHaveBeenCalledTimes(2);
    expect(frame.draw).toHaveBeenLastCalledWith(cached, 0, 0, 640, 360);
    expect(frame.close).toHaveBeenCalledTimes(1);
    renderer.redrawPicture({ rotationDegrees: 90, aspectMode: 'fill' });
    expect(visible.rotate).toHaveBeenLastCalledWith(Math.PI / 2);
    expect(visible.drawImage).toHaveBeenCalledTimes(1);
    renderer.redrawPicture({ rotationDegrees: 0 });
    expect(visible.drawImage).toHaveBeenLastCalledWith(buffer, -320, -180, 640, 360);
    expect(frame.draw).toHaveBeenCalledTimes(2);
    renderer.clearPicture();
    expect(buffer).toMatchObject({ width: 0, height: 0 });
    renderer.redrawPicture({ rotationDegrees: 0 });
    expect(visible.drawImage).toHaveBeenCalledTimes(2);
    expect(frame.close).toHaveBeenCalledTimes(1);
  });

  it('redraws without an earlier retain and drops the copy when a new frame arrives', () => {
    const { canvas, buffer, visible } = surface();
    const renderer = new CanvasRenderer(canvas);
    const frame = sample();
    renderer.drawSample(frame, { rotationDegrees: 0 });
    renderer.redrawPicture({ rotationDegrees: 180 });
    expect(visible.drawImage).toHaveBeenCalledTimes(1);
    expect(frame.close).toHaveBeenCalledTimes(1);
    renderer.drawSample(sample(), { rotationDegrees: 180 });
    expect(buffer).toMatchObject({ width: 0, height: 0 });
  });

  it('leaves the visible picture alone when the held frame was closed elsewhere', () => {
    const { canvas, visible, buffer } = surface();
    const renderer = new CanvasRenderer(canvas);
    const frame = sample();
    renderer.drawSample(frame, { rotationDegrees: 0 });
    frame.draw.mockImplementation(() => {
      throw new Error('Video frame is closed');
    });
    Object.assign(canvas, { clientWidth: 800 });
    renderer.redrawPicture({ rotationDegrees: 90 });
    expect(buffer).toMatchObject({ width: 0, height: 0 });
    expect(canvas.width).toBe(640);
    expect(visible.fillRect).not.toHaveBeenCalled();
    expect(visible.drawImage).not.toHaveBeenCalled();
  });

  it('closes a frame that fails to draw and keeps the previous one', () => {
    const { canvas, visible } = surface();
    const renderer = new CanvasRenderer(canvas);
    const good = sample();
    const bad = sample();
    bad.draw.mockImplementation(() => {
      throw new Error('broken');
    });
    renderer.drawSample(good, { rotationDegrees: 0 });
    expect(() => renderer.drawSample(bad, { rotationDegrees: 90 })).toThrow('broken');
    expect(bad.close).toHaveBeenCalledTimes(1);
    expect(good.close).not.toHaveBeenCalled();
    expect(visible.restore).toHaveBeenCalledTimes(visible.save.mock.calls.length);
    renderer.redrawPicture({ rotationDegrees: 0 });
    expect(visible.drawImage).toHaveBeenCalledTimes(1);
  });

  it('paints black behind a picture that does not cover the canvas', () => {
    const { canvas, visible } = surface(640, 480);
    const renderer = new CanvasRenderer(canvas);
    const fitted = sample();
    renderer.drawSample(fitted, { rotationDegrees: 0, aspectMode: 'fit' });
    expect(visible.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 640, 480);
    expect(fitted.draw).toHaveBeenCalledWith(visible, -320, -180, 640, 360);
    const filled = sample();
    renderer.drawSample(filled, { rotationDegrees: 0, aspectMode: 'fill' });
    expect(visible.fillRect).toHaveBeenCalledTimes(1);
    expect(filled.draw.mock.calls[0]?.[4]).toBe(480);
  });

  it('reads the layout only when the canvas is resized, and redraws a retained picture', () => {
    let resized = (): void => undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const { canvas, visible } = surface();
    const read = vi.fn(() => 640);
    Object.defineProperty(canvas, 'clientWidth', { get: read });
    const renderer = new CanvasRenderer(canvas);
    renderer.drawSample(sample(), { rotationDegrees: 0 });
    renderer.drawSample(sample(), { rotationDegrees: 0 });
    expect(read).toHaveBeenCalledTimes(1);
    read.mockReturnValue(800);
    resized();
    expect(visible.drawImage).not.toHaveBeenCalled();
    renderer.drawSample(sample(), { rotationDegrees: 0 });
    expect(canvas.width).toBe(800);
    renderer.retainPicture();
    read.mockReturnValue(1000);
    resized();
    expect(canvas.width).toBe(1000);
    expect(visible.drawImage).toHaveBeenCalledTimes(1);
    renderer.clearPicture();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('bounds large source rasters and high-DPR display surfaces separately', () => {
    vi.stubGlobal('devicePixelRatio', 4);
    const { canvas, buffer } = surface(10_000, 10_000);
    const renderer = new CanvasRenderer(canvas);
    renderer.drawSample(
      sample(8000, 6000),
      { rotationDegrees: 0, aspectMode: 'fit' },
    );
    renderer.retainPicture();
    expect(buffer.width).toBeGreaterThan(0);
    expect(buffer.width).toBeLessThanOrEqual(4096);
    expect(buffer.height).toBeLessThanOrEqual(4096);
    expect(buffer.width * buffer.height).toBeLessThanOrEqual(8_294_400);
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(8_294_400);
  });

  it('plays without a scratch canvas and still closes the held frame', () => {
    const { canvas, visible } = surface(640, 360, false);
    const renderer = new CanvasRenderer(canvas);
    const frame = sample();
    renderer.drawSample(frame, { rotationDegrees: 0 });
    renderer.redrawPicture({ rotationDegrees: 90 });
    expect(frame.draw).toHaveBeenCalledExactlyOnceWith(visible, -320, -180, 640, 360);
    expect(frame.close).toHaveBeenCalledTimes(1);
    renderer.clearPicture();
  });
});
