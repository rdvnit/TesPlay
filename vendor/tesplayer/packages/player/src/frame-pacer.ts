import { abortError } from './errors.js';

const FALLBACK_MS = 100;
const DEFAULT_REFRESH_SECONDS = 1 / 60;
const INTERVALS_KEPT = 8;

type TimerHandle = ReturnType<typeof setTimeout>;

export interface FramePacerDeps {
  requestFrame?: ((callback: (time: number) => void) => number) | undefined;
  cancelFrame?: (handle: number) => void;
  setTimer?: (callback: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
  hidden?: () => boolean;
}

export class FramePacer {
  private readonly deps: Required<FramePacerDeps>;
  private readonly intervals: number[] = [];
  private lastTime: number | null = null;

  constructor(deps: FramePacerDeps = {}) {
    this.deps = {
      requestFrame:
        typeof requestAnimationFrame === 'function'
          ? (callback) => requestAnimationFrame(callback)
          : undefined,
      cancelFrame: (handle) => {
        cancelAnimationFrame(handle);
      },
      setTimer: (callback, ms) => setTimeout(callback, ms),
      clearTimer: (handle) => {
        clearTimeout(handle);
      },
      hidden: () => typeof document !== 'undefined' && document.hidden,
      ...deps,
    };
  }

  get refreshSeconds(): number {
    return this.intervals.length > 0
      ? Math.min(...this.intervals) / 1000
      : DEFAULT_REFRESH_SECONDS;
  }

  next(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(abortError());
    const { requestFrame, cancelFrame, setTimer, clearTimer, hidden } = this.deps;
    return new Promise((resolve, reject) => {
      let frame: number | null = null;
      const cleanup = (): void => {
        if (frame !== null) cancelFrame(frame);
        clearTimer(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        cleanup();
        reject(abortError());
      };
      const timer = setTimer(() => {
        this.lastTime = null;
        this.intervals.length = 0;
        cleanup();
        resolve();
      }, FALLBACK_MS);
      signal.addEventListener('abort', onAbort, { once: true });
      if (requestFrame && !hidden())
        frame = requestFrame((time) => {
          frame = null;
          this.measure(time);
          cleanup();
          resolve();
        });
    });
  }

  private measure(time: number): void {
    if (this.lastTime !== null && time > this.lastTime) {
      this.intervals.push(time - this.lastTime);
      if (this.intervals.length > INTERVALS_KEPT) this.intervals.shift();
    }
    this.lastTime = time;
  }
}
