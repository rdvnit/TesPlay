import type { Connection, Library, MediaItem } from './types';
import type { HomeShelf } from './home-library';

type Progress = Library['progress'][number];
const latestFirst = (a: Progress, b: Progress) => a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
const key = (item: MediaItem) => `${item.connectionId || item.source}:${item.type}:${item.id}`;

export function runtime(seconds?: number): string {
  if (!seconds || seconds < 60) return '';
  const minutes = Math.round(seconds / 60), hours = Math.floor(minutes / 60);
  return hours ? `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ''}` : `${minutes}m`;
}

export function episodeLabel(item: MediaItem): string {
  return item.type === 'episode' && item.seasonNumber && item.episodeNumber ? `S${item.seasonNumber} · E${item.episodeNumber}` : '';
}

export function artTitle(item: MediaItem): string {
  return item.type === 'episode' && item.subtitle ? item.subtitle : item.title;
}

export function itemLine(item: MediaItem): string {
  return item.type === 'episode' ? [episodeLabel(item), item.subtitle ? item.title : ''].filter(Boolean).join(' · ') : item.categoryLabel || item.category || '';
}

export function mediaLine(item: MediaItem): string {
  return itemLine(item) || (item.source === artTitle(item) ? '' : item.source);
}

// Under a tile headed by the show name: season, episode and title. Empty when the tile is not such an episode.
export function episodeCaption(item: MediaItem): string {
  return item.type === 'episode' && item.subtitle ? itemLine(item) : '';
}

const kindLabel: Partial<Record<MediaItem['type'], string>> = { movie: 'Movie', series: 'Series', episode: 'Episode', video: 'Video' };

export function categoryName(label?: string): string | undefined {
  const name = label?.replace(/^\s*(?:[[(|]\s*)?[A-Z0-9]{2,4}\s*[\])|]\s*/, '').trim();
  return name || label;
}

export function heroCopy(item: MediaItem): { title: string; subtitle?: string; meta: string[]; tags: string[]; credits: { label: string; names: string }[] } {
  const title = artTitle(item);
  const subtitle = title !== item.title ? [episodeLabel(item), item.title].filter(Boolean).join(' · ') : undefined;
  const meta = [kindLabel[item.type], item.year, runtime(item.duration), item.genres?.[0] || categoryName(item.categoryLabel)].filter((x): x is string => !!x);
  const tags = [item.contentRating, item.quality].filter((x): x is string => !!x);
  const credits = [
    item.directors?.length ? { label: 'Director', names: item.directors.join(', ') } : null,
    item.cast?.length ? { label: 'Starring', names: item.cast.join(', ') } : null,
  ].filter((x): x is { label: string; names: string } => !!x);
  return { title, subtitle, meta, tags, credits };
}

export function continueWatching(progress: Progress[], limit = 12): Progress[] {
  return progress.filter(p => p.duration > 0 && p.seconds > 5 && p.seconds / p.duration < 0.97)
    .sort(latestFirst).slice(0, limit);
}

export function timeLeft(entry: Progress, kind = true): string {
  const left = Math.max(0, entry.duration - entry.seconds);
  const remaining = left >= 3600 ? `${runtime(left)} left` : `${Math.max(1, Math.round(left / 60))} min left`;
  return [episodeLabel(entry.item) || (kind ? kindLabel[entry.item.type] : ''), remaining].filter(Boolean).join(' · ');
}

export function recentlyAdded(shelves: HomeShelf[], limit = 16): MediaItem[] {
  const seen = new Set<string>(), items: MediaItem[] = [];
  for (const shelf of shelves) for (const item of shelf.items) {
    if (!['movie', 'series'].includes(item.type) || !item.addedAt || item.unavailable || seen.has(key(item))) continue;
    seen.add(key(item)); items.push(item);
  }
  const time = (item: MediaItem) => Date.parse(item.addedAt || '') || 0;
  return items.sort((a, b) => time(b) - time(a)).slice(0, limit);
}

export function liveNow(library: Pick<Library, 'progress' | 'favorites' | 'channelUse'>, connections: Connection[], limit = 8): MediaItem[] {
  const usable = new Set(connections.filter(c => c.type !== 'freetv').map(c => c.id));
  const seen = new Set<string>(), items: MediaItem[] = [];
  const recent = [...library.progress].sort(latestFirst).map(p => p.item);
  for (const item of [...recent, ...library.favorites]) {
    if (item.type !== 'live' || !item.connectionId || !usable.has(item.connectionId) || seen.has(key(item))) continue;
    seen.add(key(item)); items.push(item);
  }
  const use = (item: MediaItem) => library.channelUse?.[`${item.connectionId}:live:${item.id}`] || { plays: 0, seconds: 0 };
  return items.map(item => ({ item, ...use(item) })).sort((a, b) => b.plays - a.plays || b.seconds - a.seconds).slice(0, limit).map(entry => entry.item);
}

export function freeTvItems(shelves: HomeShelf[], connections: Connection[]): MediaItem[] {
  const free = new Set(connections.filter(c => c.type === 'freetv').map(c => c.id));
  return shelves.filter(s => free.has(s.connectionId)).flatMap(s => s.items);
}

export function libraryShelves(shelves: HomeShelf[], connections: Connection[]): HomeShelf[] {
  const free = new Set(connections.filter(c => c.type === 'freetv').map(c => c.id));
  return shelves.filter(s => s.items.length && !free.has(s.connectionId));
}
