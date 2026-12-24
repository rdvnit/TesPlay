import { afterEach, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { CanvasPlayerEngine } from '../dist/engine.js';

afterEach(() => vi.useRealTimers());

function fixture() {
  const context = {
    state: 'running',
    currentTime: 0,
    destination: {},
    createGain: () => ({ connect() {}, disconnect() {}, gain: { setValueAtTime() {} } }),
    createBufferSource: () => ({
      playbackRate: { value: 1 },
      connect() {},
      disconnect() {},
      start() {},
      stop() {},
    }),
  };
  const player = new CanvasPlayerEngine({
    canvas: {
      width: 1,
      height: 1,
      getContext: () => ({ save() {}, fillRect() {}, restore() {} }),
    },
    capabilities: {},
    audioContext: context,
    services: { now: () => Date.now() },
  });
  player.session = { isLive: false, route: 'secure-proxy', streamKind: 'hls-vod-ts' };
  player.request = { autoplay: true };
  const pipeline = {
    audioTrack: {},
    videoTrack: null,
    timelineOrigin: 0,
    duration: 300,
    seekableStart: 0,
    seekableEnd: 300,
  };
  player.operation.pipeline = pipeline;
  player.openPipeline = async () => pipeline;
  player.inspectTracks = async () => pipeline;
  player.runAudio = (_track, _start, operation) =>
    new Promise((resolve) =>
      operation.controller.signal.addEventListener('abort', resolve, { once: true }),
    );
  Object.assign(player.state, {
    phase: 'ready',
    positionSeconds: 12,
    durationSeconds: 300,
    seekableStartSeconds: 0,
    seekableEndSeconds: 300,
  });
  return { player, context };
}

it('a minute-long pause and a slow audio restart keep the saved playhead until sound is ready', async () => {
  vi.useFakeTimers();
  const { player, context } = fixture();
  try {
    await player.dispatch({ type: 'play' });
    player.scheduleAudioBuffer({ duration: 1 }, 12, 12, player.operation);
    context.currentTime = 0.5;
    const paused = player.getSnapshot().positionSeconds;
    await player.dispatch({ type: 'pause' });
    context.currentTime += 60;
    await vi.advanceTimersByTimeAsync(60_000);
    assert.equal(player.getSnapshot().positionSeconds, paused);
    await player.dispatch({ type: 'play' });
    context.currentTime += 5;
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(
      player.getSnapshot().positionSeconds,
      paused,
      'waiting for the reopened stream must not advance history',
    );
    player.scheduleAudioBuffer({ duration: 1 }, paused, paused, player.operation);
    context.currentTime += 0.5;
    assert.ok(Math.abs(player.getSnapshot().positionSeconds - (paused + 0.49)) < 0.02);
    assert.equal(player.getSnapshot().diagnostics.stallCount, 0);
  } finally {
    await player.destroy();
  }
});

it('an audio underrun holds the playhead at the end of buffered sound', async () => {
  vi.useFakeTimers();
  const { player, context } = fixture();
  try {
    await player.dispatch({ type: 'play' });
    player.scheduleAudioBuffer({ duration: 0.2 }, 12, 12, player.operation);
    context.currentTime = 5;
    assert.ok(Math.abs(player.getSnapshot().positionSeconds - 12.2) < 0.001);
    await player.dispatch({ type: 'pause' });
    assert.ok(
      Math.abs(player.getSnapshot().positionSeconds - 12.2) < 0.001,
      'pausing during buffering must save the last audible place',
    );
  } finally {
    await player.destroy();
  }
});

it('a waiting video frame follows an audio reanchor instead of its old deadline', async () => {
  vi.useFakeTimers();
  const { player, context } = fixture();
  try {
    await player.dispatch({ type: 'play' });
    player.scheduleAudioBuffer({ duration: 0.5 }, 12, 12, player.operation);
    let presented = false;
    const frame = player.waitUntilVideoDue(12.4, 12, player.operation).then((due) => {
      presented = true;
      return due;
    });
    context.currentTime = 1;
    player.scheduleAudioBuffer({ duration: 0.5 }, 12.3, 12, player.operation);
    await vi.advanceTimersByTimeAsync(25);
    assert.equal(presented, false);
    context.currentTime = 1.12;
    await vi.advanceTimersByTimeAsync(100);
    assert.ok(Math.abs((await frame) - 1.11) < 0.001);
  } finally {
    await player.destroy();
  }
});

it('video waits for delayed first audio, and a paused generation cancels the wait', async () => {
  vi.useFakeTimers();
  const { player, context } = fixture();
  try {
    await player.dispatch({ type: 'play' });
    const waiting = player.waitUntilVideoDue(12, 12, player.operation);
    const result = waiting.then(
      () => 'presented',
      (error) => error.name,
    );
    context.currentTime = 5;
    await vi.advanceTimersByTimeAsync(5_000);
    await player.dispatch({ type: 'pause' });
    assert.equal(await result, 'AbortError');
  } finally {
    await player.destroy();
  }
});
