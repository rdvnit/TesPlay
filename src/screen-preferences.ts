type Store = Pick<Storage, 'getItem' | 'setItem'>;

export type ScreenPreferences = {
  showStats: boolean;
  playNextEpisode: boolean;
  keepPlayingForPassengers: boolean;
  showPassengerReminder: boolean;
  carAudioControls: boolean;
  holdToSpeedUp: boolean;
  showSkipButtons: boolean;
  sponsorSegments: 'off' | 'button' | 'auto';
  skipSeconds: 5 | 10 | 15 | 30;
  subtitleSize: 75 | 100 | 125 | 150 | 200;
  subtitleColor: 'white' | 'yellow';
  subtitleBackground: 'dark' | 'light' | 'none';
};

export const SPONSOR_SEGMENTS = ['off', 'button', 'auto'] as const;
export const SKIP_SECONDS = [5, 10, 15, 30] as const;
export const SUBTITLE_SIZES = [75, 100, 125, 150, 200] as const;
export const SUBTITLE_COLORS = ['white', 'yellow'] as const;
export const SUBTITLE_BACKGROUNDS = ['dark', 'light', 'none'] as const;
const choices: Record<string, readonly unknown[]> = { sponsorSegments: SPONSOR_SEGMENTS, skipSeconds: SKIP_SECONDS, subtitleSize: SUBTITLE_SIZES, subtitleColor: SUBTITLE_COLORS, subtitleBackground: SUBTITLE_BACKGROUNDS };

export const SCREEN_PREFERENCES_KEY = 'tesplay:screen-preferences';
export const SCREEN_PREFERENCES_CHANGE = 'tesplay:screen-preferences-change';
export const PASSENGER_NOTICE_KEY = 'tesplay:passenger-notice-shown';
export const defaultScreenPreferences: Readonly<ScreenPreferences> = Object.freeze({
  showStats: false, playNextEpisode: true, keepPlayingForPassengers: true, showPassengerReminder: true, carAudioControls: true,
  holdToSpeedUp: false, showSkipButtons: true, sponsorSegments: 'off', skipSeconds: 10, subtitleSize: 100, subtitleColor: 'white', subtitleBackground: 'dark',
});

const local = (): Store | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };
const session = (): Store | undefined => { try { return globalThis.sessionStorage; } catch { return undefined; } };
let unsaved: ScreenPreferences | null = null;
let cached: { raw: string | null; value: ScreenPreferences } | null = null;

export function readScreenPreferences(storage: Store | undefined = local()): ScreenPreferences {
  if (unsaved) return unsaved;
  let raw: string | null = null;
  try { raw = storage?.getItem(SCREEN_PREFERENCES_KEY) ?? null; } catch {}
  if (cached && cached.raw === raw) return cached.value;
  let saved: Record<string, unknown> = {};
  try { const parsed: unknown = JSON.parse(raw || '{}'); if (parsed && typeof parsed === 'object') saved = parsed as Record<string, unknown>; } catch {}
  const value = Object.fromEntries(Object.entries(defaultScreenPreferences).map(([key, fallback]) => [key, (choices[key] ? choices[key].includes(saved[key]) : typeof saved[key] === 'boolean') ? saved[key] : fallback])) as ScreenPreferences;
  cached = { raw, value };
  return value;
}

export function writeScreenPreferences(change: Partial<ScreenPreferences>, storage: Store | undefined = local()): ScreenPreferences {
  const next = { ...readScreenPreferences(storage), ...change };
  try {
    if (!storage) throw new Error('No storage');
    storage.setItem(SCREEN_PREFERENCES_KEY, JSON.stringify(next));
    unsaved = null;
  } catch { unsaved = next; }
  try { globalThis.dispatchEvent?.(new Event(SCREEN_PREFERENCES_CHANGE)); } catch {}
  return next;
}

export function passengerNoticeDue(userAgent: string, preferences: ScreenPreferences = readScreenPreferences(), storage: Store | undefined = session()): boolean {
  if (!/\b(?:Tesla|QtCarBrowser)\b/i.test(userAgent) || !preferences.keepPlayingForPassengers || !preferences.showPassengerReminder) return false;
  try { return storage?.getItem(PASSENGER_NOTICE_KEY) !== '1'; } catch { return true; }
}

export function markPassengerNoticeShown(storage: Store | undefined = session()) {
  try { storage?.setItem(PASSENGER_NOTICE_KEY, '1'); } catch {}
}
