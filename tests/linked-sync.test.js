import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../src/linked-sync.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const { ServerClock, LinkFollower, expectedPosition, stateChanged, screenKind, LOOSE_SECONDS } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

const state = (position, at, phase = 'playing', rate = 1) => ({ phase, position, rate, at });
const local = (position, change = {}) => ({ phase: 'playing', position, rate: 1, duration: 3600, live: false, locked: false, smooth: false, ...change });

function simulate({ start = 0, delay = 0.3, minutes = 1, skew = 0, smooth = false, stall, leader = () => null }) {
  const follower = new LinkFollower(), actions = [], drifts = [];
  let lead = state(100, 0), position = 100 + start, rate = 1, phase = 'playing', frozen = 0;
  follower.follow(lead);
  for (let now = 0; now < minutes * 60_000; now += 250) {
    const next = leader(now, lead);
    if (next) { lead = next; follower.follow(lead); }
    else if (now % 2000 === 0) { lead = { ...lead, position: expectedPosition(lead, now), at: now }; follower.follow(lead); }
    const busy = stall && now >= stall[0] && now < stall[1];
    if (now >= frozen && !busy && phase === 'playing') position += 0.25 * rate * (1 + skew);
    const action = follower.next(local(position, { phase: busy ? 'busy' : phase, rate, smooth }), now + 250);
    if (action) {
      actions.push({ now, ...action });
      if (action.command === 'pause') phase = 'paused';
      if (action.command === 'rate') { rate = action.value; if (!smooth) frozen = now + delay * 1000; }
      if (action.command === 'seek-to') { position = action.value; frozen = now + 250 + delay * 1000; if (action.play) phase = 'playing'; }
    }
    drifts.push({ now, drift: position - expectedPosition(lead, now + 250) });
  }
  return { actions, drifts, follower, phase, position };
}
const worst = (drifts, from) => Math.max(...drifts.filter(entry => entry.now >= from).map(entry => Math.abs(entry.drift)));

test('position is carried forward from the leader’s report', () => {
  assert.equal(expectedPosition(state(10, 1000), 3000), 12);
  assert.equal(expectedPosition(state(10, 1000, 'playing', 1.5), 3000), 13);
  assert.equal(expectedPosition(state(10, 1000, 'paused'), 9000), 10);
  assert.equal(stateChanged(state(10, 1000), state(12, 3000)), false);
  assert.equal(stateChanged(state(10, 1000), state(12.4, 3000)), true);
  assert.equal(stateChanged(state(10, 1000), state(12, 3000, 'paused')), true);
});

test('the clock offset comes from the quickest exchange', () => {
  const clock = new ServerClock();
  assert.equal(clock.ready, false);
  clock.add(1000, 1400, 6350); clock.add(2000, 2020, 7012); clock.add(3000, 3500, 8020); clock.add(4000, 3000, 1);
  assert.equal(clock.offset, 5002);
  assert.equal(clock.uncertainty, 10);
});

test('a late start is caught up with a few seeks and then left alone', () => {
  const { actions, drifts } = simulate({ start: -6, delay: 0.4 });
  assert.ok(actions.length <= 4, JSON.stringify(actions));
  assert.ok(worst(drifts, 15_000) <= LOOSE_SECONDS, String(worst(drifts, 15_000)));
});

test('a screen that always lands wrong does not end in a seek loop', () => {
  const follower = new LinkFollower(), at = [];
  for (let now = 0; now < 600_000; now += 250) {
    if (now % 2000 === 0) follower.follow(state(100 + now / 1000, now));
    if (follower.next(local(100 + now / 1000 - 1 - Math.random()), now)) at.push(now);
  }
  assert.ok(at.length <= 16, String(at.length));
  assert.ok(at.slice(1).every((time, index) => time - at[index] >= 2000));
});

test('buffering is left in peace and caught up afterwards', () => {
  const { actions, drifts } = simulate({ stall: [20_000, 27_000] });
  assert.ok(!actions.some(action => action.now >= 20_000 && action.now < 27_000));
  assert.ok(worst(drifts, 45_000) <= LOOSE_SECONDS);
});

test('one slow seek does not make the next ones overshoot', () => {
  const follower = new LinkFollower();
  const land = (at, drift) => { follower.follow(state(100, at)); follower.next(local(100 + drift + 1.6), at + 1600); };
  follower.follow(state(100, 0)); follower.next(local(0, { phase: 'paused' }), 0); land(0, -0.1);
  assert.ok(Math.abs(follower.lead - 0.25) < 0.01);
  follower.follow(state(500, 10_000)); follower.next(local(0, { phase: 'paused' }), 10_000);
  follower.next(local(498.6), 11_600);
  assert.ok(Math.abs(follower.lead - 0.25) < 0.01, String(follower.lead));
});

test('pause, seek and speed of the leader are followed at once', () => {
  const paused = simulate({ minutes: 0.5, leader: (now, lead) => now === 10_000 ? state(expectedPosition(lead, now), now, 'paused') : null });
  assert.equal(paused.actions.find(action => action.command === 'pause').now, 10_000);
  assert.ok(Math.abs(paused.drifts.at(-1).drift) <= 0.05);
  const moved = simulate({ minutes: 0.5, leader: now => now === 10_000 ? state(900, now) : null });
  assert.ok(worst(moved.drifts, 20_000) <= LOOSE_SECONDS);
  const faster = simulate({ minutes: 0.5, leader: (now, lead) => now === 10_000 ? state(expectedPosition(lead, now), now, 'playing', 1.5) : null });
  assert.deepEqual(faster.actions.find(action => action.command === 'rate'), { now: 10_000, command: 'rate', value: 1.5 });
  assert.ok(worst(faster.drifts, 25_000) <= LOOSE_SECONDS);
});

test('a player with a cheap speed control drifts back by at most five percent', () => {
  const { actions, drifts } = simulate({ start: -0.6, smooth: true, skew: 0.0005 });
  assert.ok(actions.every(action => action.command === 'rate' && Math.abs(action.value - 1) < 0.051), JSON.stringify(actions));
  assert.ok(worst(drifts, 40_000) <= 0.06, String(worst(drifts, 40_000)));
});

test('a leader that loads for long is waited for; live, locked and finished screens are left alone', () => {
  const follower = new LinkFollower();
  follower.follow(state(50, 0, 'waiting'));
  assert.equal(follower.next(local(50.5), 1000), null);
  follower.follow(state(50, 1400, 'waiting'));
  assert.deepEqual(follower.next(local(51.6), 1600), { command: 'pause' });
  follower.follow(state(50, 5000));
  const back = follower.next(local(51.6, { phase: 'paused' }), 5000);
  assert.equal(back.command, 'seek-to'); assert.equal(back.play, true);
  for (const change of [{ live: true }, { locked: true }, { phase: 'busy' }]) assert.equal(new LinkFollower().next(local(0, change), 1), null);
  const end = new LinkFollower(); end.follow(state(3599.8, 0));
  assert.equal(end.next(local(3600, { phase: 'ended' }), 0), null);
});

test('screens are recognised, also an iPad that says it is a Mac', () => {
  assert.equal(screenKind('Mozilla/5.0 (X11; Linux x86_64) Chrome/148 Tesla/2026.33', 5), 'front');
  assert.equal(screenKind('Mozilla/5.0 (X11; Linux x86_64) Chrome/148 Tesla/2026.33', 5, true), 'rear');
  assert.equal(screenKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605', 5), 'ipad');
  assert.equal(screenKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605', 0), 'computer');
  assert.equal(screenKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', 5), 'iphone');
});
