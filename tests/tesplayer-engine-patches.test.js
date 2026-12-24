import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CanvasPlayerEngine } from '../vendor/tesplayer/packages/player/dist/engine.js';

const canvas = () => ({ width: 1, height: 1, getContext: () => ({ save() {}, fillRect() {}, restore() {} }) });
const engine = (options = {}) => new CanvasPlayerEngine({ canvas: canvas(), capabilities: {}, services: { now: () => performance.now() }, ...options });
const source = readFileSync(new URL('../vendor/tesplayer/packages/player/dist/engine.js', import.meta.url), 'utf8');

test('a live session ends at stream end only with endLiveAtStreamEnd (server-repackaged VOD)', () => {
  assert.equal(engine().endLiveAtStreamEnd, false);
  assert.equal(engine({ endLiveAtStreamEnd: true }).endLiveAtStreamEnd, true);
  assert.match(source, /if \(!this\.state\.isLive \|\| this\.endLiveAtStreamEnd\)\s*this\.finishNaturalEnd\(operation\)/, 'decode end finishes the session');
});

test('a refused codec is named in diagnostics before the host is asked for compatibility', () => {
  assert.match(source, /this\.state\.diagnostics\.videoCodec = codec;\s*await this\.requestCompatibility\(\s*'full'/);
  assert.match(source, /this\.state\.diagnostics\.audioCodec = codec;\s*await this\.requestCompatibility\(\s*'audio-only'/);
});
