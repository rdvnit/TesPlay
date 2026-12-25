import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const code = ts.transpileModule(readFileSync(new URL('../src/media-source.ts', import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const { MAX_RESTARTS, createMediaSource, isCarScreen, mediaInfo, quietWav } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const settle = () => new Promise(resolve => setImmediate(resolve));
const info = { title: 'Harbor Lines', artist: 'S1 · E2 · Low Tide', artwork: ['http://tesplay.test/a.jpg'] };

function fixture({ refuse = false, session = {}, car = false } = {}) {
  let now = 0, timers = [], pauseListener = () => {};
  const f = { plays: 0, pauses: 0, written: 0, created: 0, refuse, handlers: {}, position: undefined, actions: [] };
  f.audio = {
    paused: true, loop: false,
    async play() { f.plays++; f.atPlay = { title: f.session?.metadata?.title, state: f.session?.playbackState, handlers: Object.keys(f.handlers).filter(name => f.handlers[name]).sort() }; if (f.refuse) throw new Error('NotAllowedError'); this.paused = false; },
    pause() { if (!this.paused) { f.pauses++; this.paused = true; pauseListener(); } },
    addEventListener(name, listener) { assert.equal(name, 'pause'); pauseListener = listener; },
  };
  f.session = session && { metadata: null, playbackState: 'none', setActionHandler: (name, run) => { f.handlers[name] = run; }, setPositionState: state => { f.position = state; }, ...session };
  f.source = createMediaSource({
    createAudio: () => { f.created++; return f.audio; }, session: () => f.session, createMetadata: init => { f.written++; return init; }, inCar: () => car, smallPicture: async () => 'data:image/jpeg;base64,AA', now: () => now,
    later: (run, ms) => { const timer = { run, at: now + ms }; timers.push(timer); return timer; },
    cancel: timer => { timers = timers.filter(other => other !== timer); },
  });
  f.waiting = () => timers.length;
  f.advance = async ms => { now += ms; const due = timers.filter(timer => timer.at <= now); timers = timers.filter(timer => timer.at > now); due.forEach(timer => timer.run()); await settle(); };
  f.show = () => f.source.show(info, { play: () => f.actions.push('play'), pause: () => f.actions.push('pause') });
  return f;
}

test('the loop is ten seconds of 16-bit sound below -80 dBFS that is not digital silence', () => {
  const view = new DataView(quietWav());
  const rate = view.getUint32(24, true), samples = view.getUint32(40, true) / 2;
  assert.equal(samples / rate, 10);
  let peak = 0;
  for (let i = 0; i < samples; i++) peak = Math.max(peak, Math.abs(view.getInt16(44 + i * 2, true)));
  assert.ok(peak > 0 && 20 * Math.log10(peak / 32768) < -80);
});

test('artwork addresses are absolute, unique and skip what cannot be read', () => {
  assert.deepEqual(mediaInfo('T', 'A', ['/api/art/1', undefined, 'https://img.test/b.jpg', '/api/art/1', 'http://['], 'http://tesplay.test/?view=home').artwork, ['http://tesplay.test/api/art/1', 'https://img.test/b.jpg']);
});

test('a tap unlocks the loop once and leaves it paused until the player plays', async () => {
  const f = fixture();
  f.source.prime(); f.source.prime();
  await settle();
  assert.equal(f.plays, 1);
  assert.equal(f.audio.paused, true);
  assert.equal(f.audio.loop, true);
  assert.equal(f.waiting(), 0, 'its own pause is not fought');
  assert.equal(f.session.playbackState, 'none');
});

test('it follows the player and clears everything on close', async () => {
  const f = fixture();
  f.source.setPlaying(true);
  assert.equal(f.created, 0, 'nothing happens while the setting is off');
  f.show();
  assert.equal(f.session.playbackState, 'paused');
  f.source.setPlaying(true); await settle();
  assert.equal(f.audio.paused, false);
  assert.equal(f.session.playbackState, 'playing');
  assert.deepEqual(f.session.metadata.artwork, [{ src: info.artwork[0] }]);
  f.show();
  assert.equal(f.session.playbackState, 'playing', 'the next title keeps the state');
  f.source.setPosition({ duration: 100, position: 140, rate: 1.5 });
  assert.deepEqual(f.position, { duration: 100, position: 100, playbackRate: 1.5 });
  f.source.setPosition(null);
  assert.equal(f.position, undefined, 'live has no position');
  f.handlers.play(); f.handlers.pause(); f.handlers.stop();
  assert.deepEqual(f.actions, ['play', 'pause', 'pause']);
  f.source.setPlaying(false);
  assert.equal(f.audio.paused, true);
  assert.equal(f.session.playbackState, 'paused');
  assert.equal(f.waiting(), 0);
  f.source.setPlaying(true); await settle();
  f.source.close();
  assert.equal(f.audio.paused, true);
  assert.equal(f.session.metadata, null);
  assert.equal(f.session.playbackState, 'none');
  assert.deepEqual(f.handlers, { play: null, pause: null, stop: null, nexttrack: null, previoustrack: null, seekforward: null, seekbackward: null });
});

test('while the browser plays the video itself the loop stays off but the controls stay', async () => {
  const f = fixture();
  f.show(); f.source.setPlaying(true, false); await settle();
  assert.equal(f.created, 0);
  assert.equal(f.session.playbackState, 'playing');
});

test('a pause by the browser never reaches the player, and restarts are limited', async () => {
  const f = fixture();
  f.show(); f.source.setPlaying(true); await settle();
  for (let i = 0; i < 20; i++) { f.audio.pause(); await f.advance(20000); }
  assert.equal(f.plays, 1 + MAX_RESTARTS);
  assert.deepEqual(f.actions, []);
  assert.equal(f.session.playbackState, 'playing');
  f.source.prime(); await settle();
  assert.equal(f.audio.paused, false, 'the next tap starts it again');
  await f.advance(61000);
  f.audio.pause(); await f.advance(1000);
  assert.equal(f.audio.paused, false, 'a steady minute restores the restarts');
});

test('refused playback and a broken media session are swallowed', async () => {
  const f = fixture({ refuse: true });
  f.source.prime(); await settle();
  f.show(); f.source.setPlaying(true); await settle();
  for (let i = 0; i < 20; i++) await f.advance(20000);
  assert.equal(f.plays, 2 + MAX_RESTARTS);
  const fail = () => { throw new Error('unsupported'); };
  const broken = fixture({ session: { setActionHandler: fail, setPositionState: fail } });
  broken.show(); broken.source.setPlaying(true); broken.source.setPosition({ duration: 1, position: 0, rate: 1 }); broken.source.close();
  const missing = fixture({ session: null });
  missing.show(); missing.source.setPlaying(true); await settle(); missing.source.close();
  assert.equal(missing.audio.paused, true);
});

test('in the car opening a title starts the loop once with the title already set', async () => {
  const f = fixture({ car: true });
  f.source.prime();
  assert.equal(f.plays, 0, 'a tap that opens nothing leaves the car alone');
  f.source.open(info); f.source.prime(); f.show(); f.source.setPlaying(true); await settle();
  assert.equal(f.plays, 1);
  assert.deepEqual(f.atPlay, { title: info.title, state: 'playing', handlers: ['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward', 'stop'] });
  assert.equal(f.pauses, 0, 'the car never sees an empty, paused entry');
  assert.equal(f.written, 1, 'the same details are not sent twice');
  await f.advance(3000);
  assert.deepEqual(f.session.metadata.artwork, [{ src: 'data:image/jpeg;base64,AA', sizes: '512x512', type: 'image/jpeg' }]);
  f.source.close();
  assert.equal(f.audio.paused, true);
});

test('the square button of the car pauses and resumes while the loop keeps the card alive', async () => {
  const f = fixture({ car: true });
  f.source.open(info); f.show(); await settle();
  f.handlers.pause();
  assert.deepEqual(f.actions, [], 'a pause sent by the car as the sound starts is ignored');
  await f.advance(5000);
  f.handlers.stop(); f.source.setPlaying(false);
  assert.equal(f.audio.paused, false);
  assert.equal(f.session.playbackState, 'paused');
  f.handlers.pause();
  assert.deepEqual(f.actions, ['pause'], 'a repeat of the same press is ignored');
  await f.advance(1000);
  f.handlers.stop(); f.source.setPlaying(true);
  assert.deepEqual(f.actions, ['pause', 'play']);
  await f.advance(1000);
  f.source.setPlaying(false);
  f.handlers.pause();
  assert.deepEqual(f.actions, ['pause', 'play'], 'a pause made in the app is not undone by the car');
  f.audio.pause(); await f.advance(5000);
  assert.equal(f.audio.paused, true, 'another source may take over while paused');
  f.source.setPlaying(true); await settle();
  assert.equal(f.audio.paused, false);
  f.source.setPlaying(false, false);
  assert.equal(f.audio.paused, true, 'an error lets go of the card');
});

test('next, previous and skip reach the player, and a repeat of the same press is ignored in the car', async () => {
  const f = fixture({ car: true }), log = [];
  const actions = { play() {}, pause() {}, next: () => log.push('next'), previous: () => log.push('previous'), forward: seconds => log.push(['forward', seconds]), back: seconds => log.push(['back', seconds]) };
  f.source.open(info); f.source.show(info, actions); await settle();
  f.handlers.nexttrack({ action: 'nexttrack' }); f.handlers.nexttrack({ action: 'nexttrack' });
  assert.deepEqual(log, ['next']);
  assert.match(f.source.report(), /last button nexttrack/);
  await f.advance(300); f.handlers.previoustrack({});
  await f.advance(300); f.handlers.seekforward({ seekOffset: 30 });
  await f.advance(300); f.handlers.seekbackward({});
  assert.deepEqual(log, ['next', 'previous', ['forward', 30], ['back', undefined]]);
  f.source.show(info, { play() {}, pause() {} });
  assert.equal(f.handlers.nexttrack, null, 'a live channel without a neighbour offers no next');
  const live = fixture({ car: true });
  live.source.open(info, true);
  assert.equal(live.handlers.nexttrack, null);
  assert.equal(live.handlers.seekforward, null);
});

test('the car is recognised with and without Tesla in the browser name', () => {
  assert.equal(isCarScreen('Mozilla/5.0 (X11; GNU/Linux) Chrome/130.0 Safari/537.36 Tesla/2026.26'), true);
  assert.equal(isCarScreen('Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36'), true);
  assert.equal(isCarScreen('Mozilla/5.0 (Linux; Android 14) Chrome/140.0 Mobile Safari/537.36'), false);
  assert.equal(isCarScreen('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari/604.1'), false);
});
