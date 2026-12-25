export type LinkedPhase = 'playing' | 'paused' | 'waiting' | 'ended';
export type LinkedState = { phase: LinkedPhase; position: number; rate: number; at: number };
export type LinkedReading = {
  phase: 'playing' | 'paused' | 'busy' | 'ended';
  position: number; rate: number; duration: number | null;
  live: boolean; locked: boolean; smooth: boolean;
};
export type LinkedAction = { command: 'play' | 'pause' } | { command: 'seek-to'; value: number; play?: boolean } | { command: 'rate'; value: number };

export const FINE_SECONDS = 0.05;
export const LOOSE_SECONDS = 0.15;
const NUDGE_FROM = 0.04, NUDGE_UNTIL = 0.015, NUDGE_MOST = 0.05, SMOOTH_SEEK = 1.5;
const SETTLE_MS = 1500, FIRST_COOLDOWN_MS = 2000, LAST_COOLDOWN_MS = 60_000, WAIT_MS = 1500, STEADY_MS = 20_000;
const SAMPLES = 3, FINE_TRIES = 3, LONGEST_LEAD = 3;

export function expectedPosition(state: LinkedState, now: number) {
  return state.phase === 'playing' ? state.position + Math.max(0, now - state.at) / 1000 * state.rate : state.position;
}

export function stateChanged(before: LinkedState | null, after: LinkedState, tolerance = 0.25) {
  if (!before || before.phase !== after.phase || before.rate !== after.rate) return true;
  return Math.abs(expectedPosition(before, after.at) - after.position) > tolerance;
}

export class ServerClock {
  private samples: { offset: number; trip: number; at: number }[] = [];
  add(sent: number, received: number, server: number) {
    if (!Number.isFinite(server) || received < sent) return;
    this.samples.push({ offset: server - (sent + received) / 2, trip: received - sent, at: received });
    this.samples = this.samples.filter(sample => received - sample.at < 120_000).slice(-12);
  }
  private get best() { return this.samples.reduce<{ offset: number; trip: number } | null>((best, sample) => !best || sample.trip <= best.trip ? sample : best, null); }
  get ready() { return this.samples.length > 0; }
  get offset() { return this.best?.offset ?? 0; }
  get uncertainty() { return (this.best?.trip ?? Infinity) / 2; }
}

export class LinkFollower {
  lead = 0.15;
  drift: number | null = null;
  private state: LinkedState | null = null;
  private actedAt = -Infinity;
  private cooldown = FIRST_COOLDOWN_MS;
  private fine = FINE_TRIES;
  private off = 0;
  private learning = false;
  private leads: number[] = [];
  private steadyFrom: number | null = null;
  private waitingFrom = 0;

  follow(state: LinkedState) {
    if (state.phase === 'waiting' && this.state?.phase !== 'waiting') this.waitingFrom = state.at;
    if (stateChanged(this.state, state)) {
      this.actedAt = -Infinity; this.cooldown = FIRST_COOLDOWN_MS; this.fine = FINE_TRIES; this.off = 0; this.learning = false; this.steadyFrom = null;
    }
    this.state = state;
  }

  private seek(target: number, now: number, play = false): LinkedAction {
    this.actedAt = now; this.off = 0; this.learning = true; this.steadyFrom = null;
    return { command: 'seek-to', value: Math.max(0, target), ...(play ? { play } : {}) };
  }

  next(local: LinkedReading, now: number): LinkedAction | null {
    const state = this.state;
    this.drift = null;
    if (!state || local.live || local.locked) return null;
    if (local.phase === 'busy') { this.off = 0; return null; }
    const since = now - this.actedAt;
    if (state.phase === 'ended') return null;
    if (state.phase === 'waiting') return local.phase === 'playing' && now - this.waitingFrom > WAIT_MS ? { command: 'pause' } : null;
    if (state.phase === 'paused') {
      if (local.phase === 'playing') { this.actedAt = now; this.learning = false; return { command: 'pause' }; }
      this.drift = local.position - state.position;
      if (Math.abs(this.drift) <= FINE_SECONDS || since < 1000 || this.fine <= 0) return null;
      this.fine -= 1;
      const action = this.seek(state.position, now);
      this.learning = false;
      return action;
    }
    const target = expectedPosition(state, now);
    if (local.duration && target >= local.duration - 0.5) return null;
    if (local.phase !== 'playing') return since < 1000 ? null : this.seek(target + this.lead * state.rate, now, true);
    this.drift = local.position - target;
    const rateOff = local.smooth ? Math.abs(local.rate / state.rate - 1) > NUDGE_MOST + 0.01 : local.rate !== state.rate;
    if (rateOff) { this.actedAt = now; return { command: 'rate', value: state.rate }; }
    if (since < SETTLE_MS) return null;
    if (this.learning) {
      this.learning = false;
      this.leads = [...this.leads, Math.max(0, this.lead - this.drift / state.rate)].slice(-3);
      this.lead = Math.min(LONGEST_LEAD, ...this.leads);
    }
    const size = Math.abs(this.drift);
    if (local.smooth && size < SMOOTH_SEEK) {
      const nudged = local.rate !== state.rate;
      if (size < (nudged ? NUDGE_UNTIL : NUDGE_FROM)) return nudged ? { command: 'rate', value: state.rate } : null;
      const value = Number((state.rate * (1 - Math.sign(this.drift) * Math.max(0.01, Math.min(NUDGE_MOST, size / 4)))).toFixed(2));
      return value === local.rate ? null : { command: 'rate', value };
    }
    if (size <= (this.fine > 0 ? FINE_SECONDS : LOOSE_SECONDS)) {
      this.off = 0; this.fine = 0;
      this.steadyFrom ??= now;
      if (now - this.steadyFrom > STEADY_MS) this.cooldown = FIRST_COOLDOWN_MS;
      return null;
    }
    this.off += 1;
    if (this.off < SAMPLES || since < this.cooldown) return null;
    if (this.fine > 0) this.fine -= 1;
    else this.cooldown = Math.min(LAST_COOLDOWN_MS, this.cooldown * 2);
    return this.seek(target + this.lead * state.rate, now);
  }
}

export type ScreenKind = 'front' | 'rear' | 'ipad' | 'iphone' | 'android' | 'computer';
export function screenKind(userAgent: string, touchPoints = 0, rear = false): ScreenKind {
  if (rear) return 'rear';
  if (/\b(?:Tesla|QtCarBrowser)\b/i.test(userAgent)) return 'front';
  if (/iPad/i.test(userAgent) || (/Macintosh/i.test(userAgent) && touchPoints > 1)) return 'ipad';
  if (/iPhone|iPod/i.test(userAgent)) return 'iphone';
  return /Android/i.test(userAgent) ? 'android' : 'computer';
}
