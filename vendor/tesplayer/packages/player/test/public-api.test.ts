import { describe, expect, it } from 'vitest';

import * as player from '../src/index.js';

describe('TesPlayer public API compatibility', () => {
  it('exports the TesPlayer factory without changing the existing factory identity', () => {
    expect(player.createTesPlayerEngine).toBeTypeOf('function');
    expect(player.createTesPlayerEngine).toBe(player.createPlayerEngine);
  });

  it('exports the TesPlayer engine class', () => {
    expect(player.TesPlayerEngine).toBeTypeOf('function');
  });
});
