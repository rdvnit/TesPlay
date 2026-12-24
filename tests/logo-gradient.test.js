import assert from "node:assert/strict";
import test from "node:test";
import { logoGradient } from "../src/design/logo-gradient.ts";

const pixels = (...groups) => groups.flatMap(([count, ...rgba]) => Array.from({ length: count }, () => rgba).flat());
const parts = (gradient) => gradient.match(/\d+(?=[ %])|\d+(?=deg)/g).map(Number);

test("a logo tile takes the logo's main colour", () => {
  const [, hue, , left, , strong, right] = parts(logoGradient(pixels([50, 0, 0, 0, 0], [30, 200, 30, 40, 255], [10, 255, 255, 255, 255])));
  assert.ok(hue > 345 || hue < 15, String(hue));
  assert.ok(strong > 40 && left < 15 && right < 15);
  assert.ok(Math.abs(parts(logoGradient(pixels([50, 0, 0, 0, 0], [40, 30, 90, 250, 255])))[1] - 225) < 15);
});

test("a white logo gets a neutral tile and a dark one a lighter tile", () => {
  assert.match(logoGradient(pixels([50, 0, 0, 0, 0], [50, 255, 255, 255, 255])), / 0% 11%.* 0% 10%/);
  assert.match(logoGradient(pixels([50, 0, 0, 0, 0], [50, 0, 0, 0, 255])), / 0% 42%.* 0% 32%/);
  assert.match(logoGradient(pixels([100, 0, 0, 0, 255])), / 11%/);
  assert.equal(logoGradient(pixels([10, 0, 0, 0, 0])), "");
});
