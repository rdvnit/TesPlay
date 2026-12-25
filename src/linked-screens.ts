import { api, ApiError, errorMessage } from './api';
import { expectedPosition, LinkFollower, ServerClock, stateChanged, type LinkedReading, type LinkedState, type ScreenKind } from './linked-sync';
import { itemKey, type MediaItem } from './types';

export type LinkedMember = { id: string; name: string; leader: boolean; you: boolean; status: 'ok' | 'catching-up' | 'tap' | 'held' | 'alone' };
export type LinkedRoom = { id: string; role: 'leader' | 'follower'; seq: number; version: number; live: boolean; leader: string; state: LinkedState; screens: LinkedMember[]; item?: MediaItem; sourceId?: string };
export type LinkedOffer = { id: string; name: string; title: string | null; subtitle?: string; live: boolean };
export type OpenScreen = { id: string; name: string; watching: boolean };
export type LinkedPort = { read: () => LinkedReading | null; send: (command: string, value?: number) => void };
export type LinkedView = { available: boolean; room: LinkedRoom | null; offers: LinkedOffer[]; screens: OpenScreen[]; asked: string[]; note: string; busy: boolean };
type Ended = { room: string; reason: 'stopped' | 'lost' | 'removed' | 'refused'; leader: string };
type Control = { n: number; command: string; value?: number };
type Reply = { now: number; room?: LinkedRoom | null; offers?: LinkedOffer[]; screens?: OpenScreen[]; invite?: string; ended?: Ended; controls?: Control[] };
type Push = Reply & { to: string; controlsFor?: string };
type Opener = (item: MediaItem, sourceId?: string) => void;

const TICK_MS = 250, LEADER_MS = 2000, FOLLOWER_MS = 5000, UNPUSHED_MS = 1000, PUSH_FRESH_MS = 6000, HERE_MS = 15_000, NOTE_MS = 8000;
const tab = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
const empty: LinkedView = { available: false, room: null, offers: [], screens: [], asked: [], note: '', busy: false };

class LinkedScreens {
  private view = empty;
  private listeners = new Set<() => void>();
  private kind: ScreenKind = 'computer';
  private open: Opener = () => {};
  private enabled = false;
  private port: (() => LinkedPort) | null = null;
  private held = false;
  private clock = new ServerClock();
  private follower = new LinkFollower();
  private playing: { item: MediaItem; key: string; sourceId?: string } | null = null;
  private sharedKey = '';
  private openedVersion = 0;
  private reported: LinkedState | null = null;
  private lastPhase = '';
  private pausedByWait = false;
  private lastControl = 0;
  private beatAt = -Infinity;
  private pushedAt = -Infinity;
  private sentStatus = '';
  private retryAt = 0;
  private beating = false;
  private again = false;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private hereTimer: ReturnType<typeof setTimeout> | undefined;
  private noteTimer: ReturnType<typeof setTimeout> | undefined;

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.view;
  private set(change: Partial<LinkedView>) { this.view = { ...this.view, ...change }; for (const listener of this.listeners) listener(); }
  private say(note: string) {
    clearTimeout(this.noteTimer);
    this.set({ note });
    if (note) this.noteTimer = setTimeout(() => this.set({ note: '' }), NOTE_MS);
  }
  get following() { return this.view.room?.role === 'follower'; }
  private get now() { return performance.now() + this.clock.offset; }

  private async post(path: string, body: object = {}, keepalive = false): Promise<Reply> {
    const sent = performance.now();
    const reply = await api<Reply>(`/linked-screens/${path}`, { tab, kind: this.kind, ...body }, undefined, undefined, keepalive);
    if (typeof reply.now === 'number') this.clock.add(sent, performance.now(), reply.now);
    return reply;
  }

  start(kind: ScreenKind, open: Opener) {
    this.kind = kind; this.open = open; this.enabled = true;
    const visible = () => { if (document.visibilityState === 'visible') void this.refresh(); };
    const leaving = () => { this.drop(); void this.post('leave', { closing: true }, true).catch(() => {}); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pagehide', leaving);
    void this.refresh();
    return () => {
      this.enabled = false;
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pagehide', leaving);
      clearTimeout(this.hereTimer);
      void this.post('leave', { closing: true }).catch(() => {});
      this.drop();
      this.set(empty);
    };
  }
  setOpener(open: Opener) { this.open = open; }

  refresh = async () => {
    clearTimeout(this.hereTimer);
    if (!this.enabled || document.visibilityState !== 'visible') return;
    let wait = HERE_MS;
    try {
      const reply = await this.post('here', { watching: !!this.playing });
      if (!this.enabled) return;
      this.set({ available: true });
      this.take(reply);
    } catch (reason) {
      if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) { this.set({ available: false, offers: [], screens: [] }); wait = HERE_MS * 4; }
    }
    if (this.enabled) { clearTimeout(this.hereTimer); this.hereTimer = setTimeout(() => void this.refresh(), wait); }
  };

  receive(data: string) {
    let push: Push;
    try { push = JSON.parse(data) as Push; } catch { return; }
    if (!this.enabled || push.to !== tab) return;
    this.pushedAt = performance.now();
    if (push.controls && push.controlsFor !== this.view.room?.id) return;
    this.take(push);
  }

  private take(reply: Reply) {
    if (reply.offers) this.set({ offers: reply.offers });
    if (reply.screens) this.set({ screens: reply.screens, asked: this.view.asked.filter(id => reply.screens!.some(screen => screen.id === id)) });
    if (reply.ended && reply.ended.room === this.view.room?.id) this.end(reply.ended);
    if (reply.room) this.enter(reply.room);
    if (reply.controls && this.view.room?.role === 'leader') for (const control of reply.controls) if (control.n > this.lastControl) {
      this.lastControl = control.n;
      this.port?.().send(control.command, control.value);
    }
    if (reply.invite && this.view.room?.id !== reply.invite) {
      if (this.kind === 'rear' && !this.playing) void this.join(reply.invite);
    }
  }

  private enter(room: LinkedRoom) {
    const current = this.view.room;
    if (!current || current.id !== room.id || room.seq < current.seq) return;
    this.adopt(room);
  }
  private adopt(room: LinkedRoom) {
    const current = this.view.room?.id === room.id ? this.view.room : null;
    const next = room.item || !current ? room : { ...room, item: current.item, sourceId: current.sourceId };
    this.set({ room: next });
    if (room.role !== 'follower') return;
    this.follower.follow(room.state);
    if (room.item && room.version > this.openedVersion) {
      this.openedVersion = room.version;
      this.sharedKey = itemKey(room.item);
      if (this.playing?.key !== this.sharedKey) this.open(room.item, room.sourceId);
    }
    this.tick();
  }
  private begin(room: LinkedRoom) {
    this.follower = new LinkFollower();
    this.openedVersion = 0; this.lastControl = 0; this.pausedByWait = false; this.sentStatus = ''; this.beatAt = performance.now();
    this.set({ room: null, note: '', asked: [] });
    this.adopt(room);
    clearInterval(this.ticker);
    this.ticker = setInterval(() => this.tick(), TICK_MS);
  }
  private drop() {
    clearInterval(this.ticker);
    const room = this.view.room;
    this.reported = null; this.held = false;
    if (!room) return;
    this.set({ room: null, asked: [] });
    const local = this.port?.().read();
    if (room.role === 'follower' && local?.smooth && local.rate !== room.state.rate) this.port?.().send('rate', room.state.rate);
  }
  private end(ended: Ended) {
    const role = this.view.room?.role, resume = this.pausedByWait;
    this.drop();
    if (role === 'leader') this.say('Sharing stopped because this screen was offline for a while.');
    else if (ended.reason === 'refused') this.say('The next title isn’t available on this profile. This screen is no longer linked.');
    else {
      if (resume) this.port?.().send('play');
      const who = ended.leader || 'The other screen';
      this.say(`${ended.reason === 'removed' ? `${who} unlinked this screen` : ended.reason === 'lost' ? `${who} can’t be reached` : `${who} stopped sharing`}. This screen carries on by itself.`);
    }
    void this.refresh();
  }

  private stateOf(local: LinkedReading | null): LinkedState {
    const phase = !local || local.phase === 'busy' || local.locked ? 'waiting' : local.phase;
    return { phase, position: Math.max(0, local?.position ?? 0), rate: local?.rate || 1, at: this.now };
  }
  private beatBody(state: LinkedState, live?: boolean) {
    return { state: { ...state, at: this.clock.ready ? state.at : null, ...(live === undefined ? {} : { live }) } };
  }

  async share() {
    if (!this.playing || this.view.busy) return;
    this.set({ busy: true });
    const { item, key, sourceId } = this.playing, local = this.port?.().read() ?? null, state = this.stateOf(local);
    try {
      const reply = await this.post('share', { item, sourceId, ...this.beatBody(state, local?.live) });
      this.sharedKey = key; this.reported = state;
      this.begin(reply.room!);
      if (!this.playing) await this.leave();
      else void this.refresh();
    } finally { this.set({ busy: false }); }
  }
  async join(id: string) {
    if (this.view.busy) return;
    this.set({ busy: true });
    try {
      const reply = await this.post('join', { room: id });
      let room = reply.room!;
      for (let count = 0; count < 3; count += 1) {
        const fresh = await this.post('here', { watching: !!this.playing }).catch(() => null);
        if (fresh?.room?.id === room.id) room = fresh.room;
      }
      this.begin(room);
      this.say(`Watching along with ${reply.room!.leader}.`);
    } catch (reason) {
      this.say(errorMessage(reason));
      this.set({ offers: this.view.offers.filter(offer => offer.id !== id) });
    } finally { this.set({ busy: false }); }
  }
  async leave() {
    if (!this.view.room) return;
    const resume = this.following && this.pausedByWait;
    this.drop();
    if (resume) this.port?.().send('play');
    await this.post('leave').catch(() => {});
    void this.refresh();
  }
  async invite(id: string) {
    try { await this.post('invite', { screen: id }); this.set({ asked: [...this.view.asked, id] }); }
    catch (reason) { this.say(errorMessage(reason)); }
  }
  async remove(id: string) {
    try { this.take(await this.post('remove', { screen: id })); }
    catch (reason) { this.say(errorMessage(reason)); }
  }

  playerChanged(item: MediaItem | null, sourceId?: string) {
    const before = this.playing;
    this.playing = item ? { item, key: itemKey(item), sourceId } : null;
    if (!before !== !item && !this.view.room) void this.refresh();
    const room = this.view.room;
    if (!room) return;
    if (!this.playing) {
      if (room.role === 'follower' && this.kind === 'rear' && this.lastPhase === 'ended') return;
      void this.leave();
    } else if (room.role === 'follower') { if (this.playing.key !== this.sharedKey) void this.leave(); }
    else if (this.playing.key !== this.sharedKey) { this.reported = null; this.changed(); }
  }
  startPosition() {
    const room = this.view.room;
    return room?.role === 'follower' && !room.live ? expectedPosition(room.state, this.now) : undefined;
  }
  get waitsPaused() { const room = this.view.room; return room?.role === 'follower' && !room.live && room.state.phase === 'paused'; }
  attach(port: () => LinkedPort, held: boolean) {
    this.port = port; this.held = held; this.lastPhase = '';
    return () => { if (this.port === port) this.port = null; };
  }
  changed() { if (this.view.room?.role === 'leader') this.tick(); }

  steer(command: string, value?: number): boolean {
    const room = this.view.room, local = this.port?.().read();
    if (room?.role !== 'follower' || room.live || !local || local.locked) return false;
    if (!['play', 'pause', 'seek', 'seek-to', 'rate'].includes(command)) return false;
    if (this.held) {
      if (command !== 'play') return false;
      this.held = false;
      if (room.state.phase !== 'paused') { this.tick(); return true; }
    }
    const sent = command === 'seek' ? { command: 'seek-to', value: Math.max(0, expectedPosition(room.state, this.now) + (value || 0)) }
      : { command, ...(command === 'play' || command === 'pause' ? {} : { value }) };
    void this.post('control', sent).catch(reason => this.say(errorMessage(reason)));
    return true;
  }

  private tick() {
    const room = this.view.room;
    if (!room) return;
    const port = this.port?.(), local = port?.read() ?? null, now = performance.now();
    if (local) this.lastPhase = local.phase;
    if (room.role === 'leader') {
      if (now < this.retryAt) return;
      const moved = !!this.playing && this.playing.key !== this.sharedKey, state = this.stateOf(local);
      if (moved || stateChanged(this.reported, state) || now - this.beatAt >= LEADER_MS) void this.beat(state, local?.live);
      return;
    }
    if (local && port && !this.held && !room.live) {
      const action = this.follower.next(local, this.now);
      if (action) {
        port.send(action.command, 'value' in action ? action.value : undefined);
        if (action.command === 'seek-to' && action.play) port.send('play');
        this.pausedByWait = action.command === 'pause' && room.state.phase === 'waiting';
      }
    }
    const status = !local ? 'catching-up' : local.locked ? 'tap' : this.held ? 'held' : room.live ? 'ok'
      : local.phase === 'busy' || (room.state.phase === 'playing' && local.phase === 'paused') || Math.abs(this.follower.drift ?? 0) > 0.5 ? 'catching-up' : 'ok';
    const every = now - this.pushedAt < PUSH_FRESH_MS ? FOLLOWER_MS : UNPUSHED_MS;
    if (now < this.retryAt) return;
    if (now - this.beatAt >= every || (status !== this.sentStatus && now - this.beatAt >= 500)) { this.sentStatus = status; void this.beat(undefined, undefined, status); }
  }
  private async beat(state?: LinkedState, live?: boolean, status?: string) {
    if (this.beating) { this.again = true; return; }
    const room = this.view.room;
    if (!room) return;
    this.beating = true; this.beatAt = performance.now();
    const moved = room.role === 'leader' && this.playing && this.playing.key !== this.sharedKey ? this.playing : null;
    try {
      const reply = await this.post('beat', {
        room: room.id, ...(state ? { ...this.beatBody(state, live), ack: this.lastControl } : { version: this.openedVersion, status }),
        ...(moved ? { item: moved.item, sourceId: moved.sourceId } : {}),
      });
      if (state) this.reported = state;
      if (moved) this.sharedKey = moved.key;
      if (this.view.room?.id !== room.id) return;
      this.take(reply);
      if (!reply.room && !reply.ended) this.end({ room: room.id, reason: 'lost', leader: room.role === 'follower' ? room.leader : '' });
    } catch (reason) {
      this.retryAt = performance.now() + 1000;
      if (this.view.room?.id !== room.id) return;
      if (moved && reason instanceof ApiError && reason.status === 400) { await this.leave(); this.say(errorMessage(reason)); }
      else if (reason instanceof ApiError && [401, 403].includes(reason.status)) this.end({ room: room.id, reason: 'lost', leader: room.role === 'follower' ? room.leader : '' });
    } finally {
      this.beating = false;
      if (this.again) { this.again = false; this.tick(); }
    }
  }
  report() { return { drift: this.follower.drift, lead: this.follower.lead, uncertainty: this.clock.uncertainty, now: this.now, local: this.port?.().read() ?? null }; }
}

export const linkedScreens = new LinkedScreens();
