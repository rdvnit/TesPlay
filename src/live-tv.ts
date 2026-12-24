import type { Connection, LiveLayout, MediaItem, Starred } from './types';

export type Programme = { start: number; end: number; title: string; episodeTitle?: string; description?: string; image?: string };
export type DvrAiring = { start: number; end: number; title: string; episodeTitle?: string; summary?: string; image?: string };
export type DvrChannel = { id: string; number: string; name: string; logo?: string; hd?: boolean; airings: DvrAiring[]; next?: DvrAiring };
export type CategoryResult = { categories?: { id: string; name: string; count?: number }[]; total?: number };
export type LiveCategory = { key: string; name: string; count?: number; connectionId?: string; sources?: { connectionId: string; id: string }[] };

export const isLiveIptv = (c: Connection) => c.type === 'xtream' || c.type === 'm3u';

export function epgProgrammes(programs: { title: string; start: string; end: string; description?: string }[]): Programme[] {
  return programs.flatMap(p => {
    const start = Date.parse(p.start) / 1000, end = Date.parse(p.end) / 1000;
    return Number.isFinite(start) && end > start ? [{ start, end, title: p.title, description: p.description || undefined }] : [];
  }).sort((a, b) => a.start - b.start);
}

export function dvrProgrammes(channel: DvrChannel): Programme[] {
  return [...channel.airings, ...(channel.next ? [channel.next] : [])]
    .map(a => ({ start: a.start, end: a.end, title: a.title, episodeTitle: a.episodeTitle, description: a.summary, image: a.image }))
    .filter((p, index, all) => all.findIndex(q => q.start === p.start) === index)
    .sort((a, b) => a.start - b.start);
}

export function onAir(programmes: Programme[] | undefined, now: number, upNext = 3): { current?: Programme; next: Programme[] } {
  const list = programmes || [];
  const current = list.find(p => p.start <= now && now < p.end);
  return { current, next: list.filter(p => p.start >= (current ? current.end : now)).slice(0, upNext) };
}

export const progressAt = (p: Programme, now: number) => Math.min(100, Math.max(0, (now - p.start) / (p.end - p.start) * 100));
export const minutesLeft = (p: Programme, now: number) => Math.max(0, Math.ceil((p.end - now) / 60));

export function guideCells(programmes: Programme[] | undefined, windowStart: number, windowEnd: number) {
  const span = windowEnd - windowStart;
  return (programmes || []).filter(p => p.end > windowStart && p.start < windowEnd).map(p => {
    const start = Math.max(p.start, windowStart), end = Math.min(p.end, windowEnd);
    return { programme: p, left: (start - windowStart) / span * 100, width: (end - start) / span * 100, clipped: p.start < windowStart };
  });
}

export function guideWindow(now: number, hours = 3, shiftHours = 0) {
  const start = Math.floor(now / 1800) * 1800 + shiftHours * 3600;
  return { start, end: start + hours * 3600, ticks: Array.from({ length: hours * 2 }, (_, index) => start + index * 1800) };
}

export const canCatchUp = (item: MediaItem, p: Programme, now: number) =>
  !!item.catchupDays && p.start < now && p.start >= now - item.catchupDays * 86400 && (p.end <= now || p.start < now - 60);

export const catchupItem = (item: MediaItem, p: Programme): MediaItem => ({
  id: `catchup:${item.id}:${Math.floor(p.start)}:${Math.floor(p.end)}`, connectionId: item.connectionId, providerType: item.providerType,
  type: 'video', title: p.title, subtitle: item.title, source: item.source, poster: item.poster, artwork: 'logo',
  description: p.description, duration: p.end - p.start,
});

export function liveCategories(sources: Connection[], results: Record<string, CategoryResult | undefined>, favourites: number): LiveCategory[] {
  const totals = sources.map(c => results[c.id]?.total);
  const list: LiveCategory[] = [{ key: 'all', name: 'All channels', count: totals.every(t => t !== undefined) ? totals.reduce<number>((a, b) => a + (b || 0), 0) : undefined }];
  if (favourites) list.push({ key: 'favourites', name: 'Favourites', count: favourites });
  for (const c of sources) if (!isLiveIptv(c) && results[c.id]?.total !== 0) list.push({ key: `source:${c.id}`, name: c.name, count: results[c.id]?.total, connectionId: c.id });
  const groups = new Map<string, LiveCategory & { count: number; sources: { connectionId: string; id: string }[] }>();
  for (const c of sources.filter(isLiveIptv)) for (const category of results[c.id]?.categories || []) {
    if (category.count === 0) continue;
    const name = category.name.trim(), id = name.toLowerCase();
    const group = groups.get(id) || { key: `group:${id}`, name, count: 0, sources: [] };
    group.count += category.count || 0; group.sources.push({ connectionId: c.id, id: category.id }); groups.set(id, group);
  }
  return [...list, ...[...groups.values()].sort((a, b) => a.name.localeCompare(b.name))];
}

export const emptyLiveLayout = (): LiveLayout => ({ hiddenCategories: [], hiddenChannels: [], categoryOrder: [], channelOrder: {} });
export const fixedCategory = (key: string) => key === 'all' || key === 'favourites';
export const channelCategoryKey = (item: MediaItem, sources: Connection[]) => {
  const c = sources.find(s => s.id === item.connectionId);
  return c && !isLiveIptv(c) ? `source:${c.id}` : `group:${(item.categoryLabel || item.category || '').trim().toLowerCase()}`;
};

export function arrange<T>(list: T[], keyOf: (value: T) => string, order: string[]): T[] {
  if (!order.length) return list;
  const rank = new Map(order.map((key, index) => [key, index]));
  return list.map((value, index) => ({ value, index, rank: rank.get(keyOf(value)) ?? order.length + index }))
    .sort((a, b) => a.rank - b.rank).map(entry => entry.value);
}

export function moveKey(shown: string[], order: string[], key: string, delta: -1 | 1): string[] {
  const index = shown.indexOf(key), target = index + delta;
  if (index < 0 || target < 0 || target >= shown.length) return order;
  const next = [...shown];
  [next[index], next[target]] = [next[target], next[index]];
  return [...next, ...order.filter(k => !next.includes(k))].slice(0, 2000);
}

export const toggleKey = (list: string[], key: string) => list.includes(key) ? list.filter(k => k !== key) : [...list, key];

export const groupStarred = (stars: Starred[] | undefined, sources: { connectionId: string; id: string }[]) =>
  sources.every(source => stars?.some(s => s.kind === 'category' && s.connectionId === source.connectionId && s.id === source.id));

export function favouriteChannels(saved: MediaItem[], sources: Connection[]): MediaItem[] {
  const ids = new Set(sources.map(c => c.id)), seen = new Set<string>();
  return saved.filter(item => {
    const key = `${item.connectionId}:${item.id}`;
    if (item.type !== 'live' || !item.connectionId || !ids.has(item.connectionId) || seen.has(key)) return false;
    seen.add(key); return true;
  });
}

export function recordedWhen(value: string | undefined, now = new Date()): string {
  const date = value ? new Date(value) : undefined;
  if (!date || Number.isNaN(date.getTime())) return '';
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86400000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return `${date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

export function runtime(seconds: number | undefined): string {
  if (!seconds || seconds < 60) return '';
  const minutes = Math.round(seconds / 60), h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}

export function recordingProgress(item: MediaItem, saved?: { seconds: number; duration: number }): number {
  if (item.watched) return 100;
  const duration = saved?.duration || item.duration || 0, seconds = saved ? saved.seconds : item.resumeSeconds || 0;
  return duration > 0 ? Math.min(100, seconds / duration * 100) : 0;
}

export const clock = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const timeRange = (p: Programme) => `${clock(p.start)} – ${clock(p.end)}`;
