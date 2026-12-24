import type { MediaItem } from './types';
import type { Programme } from './live-tv';

export type Reminder = { key: string; channel: MediaItem; programme: Programme };
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

export const REMINDER_GRACE = 5 * 60;
const storageKey = (identity: string) => `tesplay:reminders:${identity}`;
export const reminderKey = (channel: MediaItem, p: Programme) => `${channel.connectionId || ''}|${channel.id}|${p.start}`;

export function readReminders(identity: string, storage: Pick<Storage, 'getItem'> | undefined, now: number): Reminder[] {
  try {
    const value: unknown = JSON.parse(storage?.getItem(storageKey(identity)) || '[]');
    return (Array.isArray(value) ? value : []).filter((r): r is Reminder =>
      typeof r?.key === 'string' && typeof r.channel?.id === 'string' && Number.isFinite(r.programme?.start) && r.programme.start + REMINDER_GRACE > now);
  } catch { return []; }
}

export function writeReminders(identity: string, list: Reminder[], storage: Pick<Storage, 'setItem'> | undefined) {
  try { storage?.setItem(storageKey(identity), JSON.stringify(list)); } catch {}
}

export function toggleReminder(list: Reminder[], channel: MediaItem, programme: Programme): Reminder[] {
  const key = reminderKey(channel, programme);
  if (list.some(r => r.key === key)) return list.filter(r => r.key !== key);
  const { start, end, title, episodeTitle } = programme;
  return [...list, { key, channel, programme: { start, end, title, ...(episodeTitle ? { episodeTitle } : {}) } }].sort((a, b) => a.programme.start - b.programme.start);
}

export const dueReminder = (list: Reminder[], now: number) =>
  list.find(r => r.programme.start <= now && now < r.programme.start + REMINDER_GRACE);
