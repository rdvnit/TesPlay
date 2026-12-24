import { clock } from './live-tv';

export const time = (seconds: number) => {
  const whole = Math.floor(Math.max(0, seconds));
  return whole >= 3600 ? `${Math.floor(whole / 3600)}:${String(Math.floor(whole / 60) % 60).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}` : `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

export const endModes = ['total', 'left', 'ends'] as const;
export type EndMode = typeof endModes[number];

export const endLabel = (mode: EndMode, position: number, total: number, rate: number, now: number) => {
  const left = Math.max(0, total - position);
  return mode === 'total' ? time(total) : mode === 'left' ? `−${time(left)}` : `Ends ${clock(now / 1000 + left / (rate || 1))}`;
};
