import { describe, expect, it } from 'vitest';
import { carriesSps } from '../src/avc.js';

const packet = (...types: number[]): Uint8Array =>
  Uint8Array.from(types.flatMap((type) => [0, 0, 0, 1, type, 9, 9]));

describe('carriesSps', () => {
  it('accepts a key frame that brings its parameter sets', () => {
    expect(carriesSps(packet(9, 0x67, 0x68, 6, 0x65))).toBe(true);
  });
  it('rejects a recovery point without parameter sets', () => {
    expect(carriesSps(packet(9, 6, 0x41))).toBe(false);
  });
  it('stops at the first slice', () => {
    expect(carriesSps(packet(0x41, 0x67))).toBe(false);
  });
  it('handles empty and truncated data', () => {
    expect(carriesSps(new Uint8Array())).toBe(false);
    expect(carriesSps(Uint8Array.from([0, 0, 1]))).toBe(false);
  });
});
