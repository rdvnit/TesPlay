import { describe, expect, it } from 'vitest';
import { computeVideoLayout } from '../src/geometry.js';

describe('video fit/fill geometry', () => {
  for (const target of [
    { name: 'landscape', width: 1600, height: 900 },
    { name: 'portrait', width: 900, height: 1600 },
  ]) {
    for (const rotation of [0, 90, 180, 270] as const) {
      it(`${target.name} ${String(rotation)}° fit stays contained`, () => {
        const layout = computeVideoLayout(
          1920,
          1080,
          target.width,
          target.height,
          rotation,
          'fit',
        );
        expect(layout.sourceWidthAfterRotation).toBeLessThanOrEqual(target.width + 0.001);
        expect(layout.sourceHeightAfterRotation).toBeLessThanOrEqual(
          target.height + 0.001,
        );
        expect(
          Math.abs(layout.sourceWidthAfterRotation - target.width) < 0.001 ||
            Math.abs(layout.sourceHeightAfterRotation - target.height) < 0.001,
        ).toBe(true);
      });

      it(`${target.name} ${String(rotation)}° fill covers the canvas`, () => {
        const layout = computeVideoLayout(
          1920,
          1080,
          target.width,
          target.height,
          rotation,
          'fill',
        );
        expect(layout.sourceWidthAfterRotation).toBeGreaterThanOrEqual(
          target.width - 0.001,
        );
        expect(layout.sourceHeightAfterRotation).toBeGreaterThanOrEqual(
          target.height - 0.001,
        );
        expect(
          Math.abs(layout.sourceWidthAfterRotation - target.width) < 0.001 ||
            Math.abs(layout.sourceHeightAfterRotation - target.height) < 0.001,
        ).toBe(true);
      });
    }
  }

  it('uses the rotated aspect rather than stretching a 90° frame', () => {
    const layout = computeVideoLayout(1920, 1080, 1600, 900, 90, 'fit');
    expect(layout.sourceWidthAfterRotation).toBeCloseTo(506.25, 2);
    expect(layout.sourceHeightAfterRotation).toBe(900);
    expect(layout.drawWidth).toBe(900);
    expect(layout.drawHeight).toBeCloseTo(506.25, 2);
  });
});
