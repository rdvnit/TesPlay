export type MediaInfo = { title: string; artist: string; artwork: string[] };
type Skip = (seconds?: number) => void;
export type MediaActions = { play: () => void; pause: () => void; next?: () => void; previous?: () => void; forward?: Skip; back?: Skip };
type SilentAudio = Pick<HTMLAudioElement, 'play' | 'pause' | 'paused' | 'loop' | 'addEventListener'>;
type Session = Pick<MediaSession, 'metadata' | 'playbackState' | 'setActionHandler' | 'setPositionState'>;
type Deps = {
  createAudio: () => SilentAudio;
  session: () => Session | undefined;
  createMetadata: (init: MediaMetadataInit) => MediaMetadata;
  now: () => number;
  later: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancel: (timer: ReturnType<typeof setTimeout>) => void;
  inCar?: () => boolean;
  smallPicture?: (sources: string[]) => Promise<string | undefined>;
};

export const MAX_RESTARTS = 5;
const STEADY_MS = 60000;
const REPEAT_PRESS_MS = 200;
const START_PAUSE_MS = 500;
const PICTURE_DELAY_MS = 3000;
const nothing = () => {};
const NO_ACTIONS: MediaActions = { play: nothing, pause: nothing };
const NO_SKIPS: MediaActions = { ...NO_ACTIONS, next: nothing, previous: nothing, forward: nothing, back: nothing };

export function isCarScreen(userAgent: string) {
  return /Tesla|QtCarBrowser|Linux/i.test(userAgent) && !/Android/i.test(userAgent);
}

export function quietWav(seconds = 10, rate = 8000): ArrayBuffer {
  const samples = seconds * rate, buffer = new ArrayBuffer(44 + samples * 2), view = new DataView(buffer);
  const text = (at: number, value: string) => [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) view.setInt16(44 + i * 2, Math.round(2 * Math.sin(2 * Math.PI * 40 * i / rate)), true);
  return buffer;
}

export function mediaInfo(title: string, artist: string, images: (string | undefined)[], base: string): MediaInfo {
  const artwork = images.flatMap(image => {
    try { return image ? [new URL(image, base).href] : []; } catch { return []; }
  });
  return { title, artist, artwork: [...new Set(artwork)] };
}

export function createMediaSource(deps: Deps) {
  let audio: SilentAudio | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let shown = false, wanted = false, primed = false, attempts = 0, startedAt = 0;
  let playing = false, pausedByCar = false, pressedAt = -Infinity, movedAt = -Infinity, details = '', picture = 'none', lastPlay = 'not started', lastPress = 'none';
  const inCar = () => deps.inCar?.() ?? false;
  const quietly = (run: () => void) => { try { run(); } catch { return; } };
  const start = () => quietly(() => {
    if (!audio) {
      audio = deps.createAudio();
      audio.loop = true;
      audio.addEventListener('pause', restart);
    }
    const element = audio;
    startedAt = deps.now();
    primed = true;
    element.play().then(() => { lastPlay = 'started'; if (!wanted) element.pause(); }, reason => { lastPlay = `refused (${reason?.name ?? 'unknown'})`; if (wanted) restart(); else primed = false; }).catch(() => {});
  });
  function restart() {
    if (!wanted || !playing || timer !== undefined) return;
    if (deps.now() - startedAt > STEADY_MS) attempts = 0;
    if (attempts >= MAX_RESTARTS) return;
    timer = deps.later(() => { timer = undefined; if (wanted && playing && audio?.paused) start(); }, 1000 * 2 ** attempts++);
  }
  const follow = (loop: boolean) => {
    if (loop === wanted && !(loop && playing && audio?.paused && timer === undefined)) return;
    wanted = loop;
    attempts = 0;
    if (timer !== undefined) { deps.cancel(timer); timer = undefined; }
    if (loop) start(); else quietly(() => audio?.pause());
  };
  const pressed = (name: 'play' | 'pause' | 'stop', actions: MediaActions) => {
    lastPress = name;
    if (!inCar()) { (name === 'play' ? actions.play : actions.pause)(); return; }
    const now = deps.now(), sincePress = now - pressedAt;
    if (name !== 'play' && now - startedAt < START_PAUSE_MS) return;
    pressedAt = now;
    if (sincePress < REPEAT_PRESS_MS) return;
    if (name === 'play') { pausedByCar = false; actions.play(); }
    else if (playing) { pausedByCar = true; actions.pause(); }
    else if (pausedByCar) { pausedByCar = false; actions.play(); }
  };
  const moved = (name: string, run: () => void) => {
    lastPress = name;
    const now = deps.now(), sinceMove = now - movedAt;
    movedAt = now;
    if (!inCar() || sinceMove >= REPEAT_PRESS_MS) run();
  };
  const describe = (info: MediaInfo, artwork: MediaImage[]) => quietly(() => {
    const session = deps.session();
    if (session) session.metadata = deps.createMetadata({ title: info.title, artist: info.artist, artwork });
  });
  const sendSmallPicture = (info: MediaInfo, key: string) => {
    if (!inCar() || !deps.smallPicture) return;
    picture = 'loading';
    const waited = new Promise<void>(resolve => { deps.later(resolve, PICTURE_DELAY_MS); });
    void Promise.all([deps.smallPicture([...info.artwork, '/favicon.svg']), waited]).then(([src]) => {
      if (details !== key) return;
      picture = src ? 'sent' : 'unavailable';
      if (src) describe(info, [{ src, sizes: '512x512', type: 'image/jpeg' }]);
    }, () => { if (details === key) picture = 'failed'; });
  };
  const handlers = (actions?: MediaActions) => {
    const session = deps.session();
    for (const name of ['play', 'pause', 'stop'] as const)
      quietly(() => session?.setActionHandler(name, actions ? () => quietly(() => pressed(name, actions)) : null));
    for (const [name, run] of [['nexttrack', actions?.next], ['previoustrack', actions?.previous], ['seekforward', actions?.forward], ['seekbackward', actions?.back]] as const)
      quietly(() => session?.setActionHandler(name, run ? details => quietly(() => moved(name, () => run(details?.seekOffset))) : null));
  };
  const show = (info: MediaInfo, actions: MediaActions) => {
    quietly(() => { const session = deps.session(); if (session && !shown) session.playbackState = 'paused'; });
    shown = true;
    const key = JSON.stringify(info);
    if (key !== details) {
      details = key;
      describe(info, info.artwork.map(src => ({ src })));
      sendSmallPicture(info, key);
    }
    handlers(actions);
  };
  const setPlaying = (next: boolean, withQuietAudio = true) => {
    if (!shown) return;
    playing = next;
    if (next) pausedByCar = false;
    quietly(() => { const session = deps.session(); if (session) session.playbackState = next ? 'playing' : 'paused'; });
    follow(withQuietAudio && (next || (wanted && inCar())));
  };
  return {
    prime() {
      if (wanted) { if (audio?.paused) { attempts = 0; start(); } }
      else if (!primed && !inCar()) start();
    },
    open(info: MediaInfo, live = false) {
      if (!inCar()) return;
      show(info, live ? NO_ACTIONS : NO_SKIPS);
      setPlaying(true);
    },
    show,
    setPlaying,
    setPosition(state: { duration: number; position: number; rate: number } | null) {
      if (!shown) return;
      quietly(() => {
        const session = deps.session();
        if (state && Number.isFinite(state.duration) && state.duration > 0)
          session?.setPositionState({ duration: state.duration, position: Math.max(0, Math.min(state.position, state.duration)), playbackRate: state.rate || 1 });
        else session?.setPositionState();
      });
    },
    close() {
      playing = pausedByCar = false;
      follow(false);
      if (!shown) return;
      shown = false;
      details = '';
      picture = 'none';
      handlers();
      quietly(() => { const session = deps.session(); if (session) { session.metadata = null; session.playbackState = 'none'; } });
      quietly(() => deps.session()?.setPositionState());
    },
    report() {
      return `${inCar() ? 'Car' : 'Standard'} mode · loop ${lastPlay}${audio ? audio.paused ? ', paused' : ', running' : ''} · picture ${picture} · last button ${lastPress}`;
    },
  };
}

async function smallPicture(sources: string[]) {
  for (const src of sources) {
    try {
      const image = new Image();
      image.src = src;
      await image.decode();
      if (!image.naturalWidth || !image.naturalHeight) continue;
      const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.naturalWidth * scale);
      canvas.height = Math.round(image.naturalHeight * scale);
      const pen = canvas.getContext('2d');
      if (!pen) return undefined;
      pen.fillStyle = '#000';
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.85);
    } catch { continue; }
  }
  return undefined;
}

export const mediaSource = createMediaSource({
  createAudio: () => new Audio(URL.createObjectURL(new Blob([quietWav()], { type: 'audio/wav' }))),
  session: () => navigator.mediaSession,
  createMetadata: init => new MediaMetadata(init),
  now: () => performance.now(),
  later: (run, ms) => setTimeout(run, ms),
  cancel: timer => clearTimeout(timer),
  inCar: () => isCarScreen(navigator.userAgent),
  smallPicture,
});
