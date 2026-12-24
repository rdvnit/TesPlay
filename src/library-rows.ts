import type { Connection, Library, MediaItem } from './types';

type Progress = Library['progress'][number];
type Shelf = { items: MediaItem[] };
const key = (item: MediaItem) => `${item.connectionId || item.source}:${item.type}:${item.id}`;

export type ItemKind = 'movie' | 'show' | 'live' | 'youtube' | 'other';
export const isYouTubeItem = (item: MediaItem, connections: Connection[] = []) =>
  item.providerType === 'youtube' || item.source === 'YouTube' || connections.some(c => c.id === item.connectionId && c.type === 'youtube');
export function itemKind(item: MediaItem, connections: Connection[] = []): ItemKind {
  if (isYouTubeItem(item, connections)) return 'youtube';
  if (item.type === 'live') return 'live';
  if (item.type === 'movie') return 'movie';
  if (item.type === 'series' || item.type === 'episode' || item.type === 'folder' && !!item.seriesId) return 'show';
  return 'other';
}

export function splitByKind(items: MediaItem[], connections: Connection[] = []): Record<ItemKind, MediaItem[]> {
  const groups: Record<ItemKind, MediaItem[]> = { movie: [], show: [], live: [], youtube: [], other: [] };
  for (const item of items) groups[itemKind(item, connections)].push(item);
  return groups;
}

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
export function dayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Earlier';
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

export function historyByDay(progress: Progress[], limit: number, now = new Date()): { label: string; entries: Progress[] }[] {
  const groups: { label: string; entries: Progress[] }[] = [];
  for (const entry of [...progress].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit)) {
    const label = dayLabel(entry.updatedAt, now), last = groups.at(-1);
    if (last?.label === label) last.entries.push(entry); else groups.push({ label, entries: [entry] });
  }
  return groups;
}

export function progressState(entry: Progress): string {
  if (!(entry.duration > 0)) return '';
  if (entry.seconds / entry.duration >= 0.97) return 'Watched';
  const left = Math.max(60, entry.duration - entry.seconds), minutes = Math.round(left / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min left` : `${minutes} min left`;
}

export function libraryContinue(progress: Progress[], mode: 'movies' | 'series', sources: Set<string>, limit = 12): Progress[] {
  const wanted = (item: MediaItem) => mode === 'series' ? ['episode', 'series'].includes(item.type) : item.type === 'movie' || item.type === 'video';
  return progress.filter(p => p.duration > 0 && p.seconds > 5 && p.seconds / p.duration < 0.97 && !!p.item.connectionId && sources.has(p.item.connectionId) && wanted(p.item))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

export function libraryFeatures(shelves: Shelf[], mode: 'movies' | 'series', limit = 6): MediaItem[] {
  const wanted = mode === 'series' ? ['series'] : ['movie', 'video'];
  const seen = new Set<string>(), items: MediaItem[] = [];
  for (const shelf of shelves) for (const item of shelf.items) {
    if (!wanted.includes(item.type) && !(mode === 'series' && item.type === 'folder' && item.seriesId) || !(item.backdrop || item.poster) || item.unavailable || seen.has(key(item))) continue;
    seen.add(key(item)); items.push(item);
  }
  const time = (item: MediaItem) => Date.parse(item.addedAt || '') || 0;
  return items.sort((a, b) => Number(!!b.backdrop) - Number(!!a.backdrop) || time(b) - time(a)).slice(0, limit);
}

export function genreRows(shelves: Shelf[], count = 2, min = 4, perRow = 16): { genre: string; items: MediaItem[] }[] {
  const groups = new Map<string, MediaItem[]>(), seen = new Set<string>();
  for (const shelf of shelves) for (const item of shelf.items) {
    if (seen.has(key(item)) || item.type === 'live' || item.unavailable) continue;
    seen.add(key(item));
    for (const genre of item.genres?.length ? item.genres : item.categoryLabel ? [item.categoryLabel] : []) groups.set(genre, [...groups.get(genre) || [], item]);
  }
  return [...groups].filter(([, items]) => items.length >= min).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, count).map(([genre, items]) => ({ genre, items: items.slice(0, perRow) }));
}

const normal = (title: string) => title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]+/g, '');
export function otherVersions(item: MediaItem, candidates: MediaItem[]): MediaItem[] {
  const title = normal(item.title), seen = new Set([key(item)]);
  return candidates.filter(candidate => {
    if (candidate.type !== item.type || normal(candidate.title) !== title || !title || candidate.unavailable) return false;
    if (item.year && candidate.year && item.year !== candidate.year) return false;
    if (seen.has(key(candidate))) return false;
    seen.add(key(candidate)); return true;
  });
}

export type SearchBuckets = { top?: MediaItem; titles: MediaItem[]; live: MediaItem[]; videos: MediaItem[]; other: MediaItem[] };
export function searchBuckets(items: MediaItem[], query: string, connections: Connection[] = []): SearchBuckets {
  const seen = new Set<string>(), buckets: SearchBuckets = { titles: [], live: [], videos: [], other: [] };
  for (const item of items) {
    if (seen.has(key(item))) continue;
    seen.add(key(item));
    const kind = itemKind(item, connections);
    (kind === 'youtube' ? buckets.videos : kind === 'live' ? buckets.live : kind === 'movie' || kind === 'show' ? buckets.titles : buckets.other).push(item);
  }
  const wanted = normal(query);
  const top = buckets.titles.find(item => normal(item.title) === wanted) || buckets.titles.find(item => normal(item.title).startsWith(wanted)) || buckets.titles[0];
  if (top) { buckets.top = top; buckets.titles = buckets.titles.filter(item => item !== top); }
  return buckets;
}

export function clock(seconds: number): string {
  const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
