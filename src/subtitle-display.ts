import type { CSSProperties } from 'react';
import type { ScreenPreferences } from './screen-preferences';

export const SUBTITLE_DELAY_LIMIT = 60;
export const SUBTITLE_DELAY_STEP = 0.5;

export const clampSubtitleDelay = (seconds: number) => Number.isFinite(seconds) ? Math.round(Math.max(-SUBTITLE_DELAY_LIMIT, Math.min(SUBTITLE_DELAY_LIMIT, seconds)) * 10) / 10 || 0 : 0;
export const subtitleDelayLabel = (seconds: number) => seconds === 0 ? 'In sync' : `${Math.abs(seconds).toFixed(1)} s ${seconds > 0 ? 'later' : 'earlier'}`;

export const subtitleSizeNames = { 75: 'Small', 100: 'Normal', 125: 'Large', 150: 'Larger', 200: 'Largest' } as const;
export const subtitleColorNames = { white: 'White', yellow: 'Yellow' } as const;
export const subtitleBackgroundNames = { dark: 'Dark', light: 'Light', none: 'None' } as const;

export function subtitleStyle(screen: Pick<ScreenPreferences, 'subtitleSize' | 'subtitleColor' | 'subtitleBackground'>): CSSProperties {
  return {
    '--caption-scale': String(screen.subtitleSize / 100),
    '--caption-color': screen.subtitleColor === 'yellow' ? '#ffe14d' : '#fff',
    '--caption-background': { dark: '#000c', light: '#0006', none: 'transparent' }[screen.subtitleBackground],
    '--caption-shadow': screen.subtitleBackground === 'none' ? '0 0 2px #000, 0 0 4px #000, 0 1px 4px #000' : 'none',
  } as CSSProperties;
}
