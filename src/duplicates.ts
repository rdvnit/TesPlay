import type { MediaItem } from './types';

export const titleKey = (title: string) => title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');

const mergeable = (item: MediaItem) => (item.type === 'movie' || item.type === 'series') && !item.unavailable && !!titleKey(item.title);

export function mergeDuplicates(items: MediaItem[]): MediaItem[] {
  const groups = new Map<string, MediaItem[]>(), byTitle = new Map<string, string[]>(), order: (MediaItem | string)[] = [];
  const noYear: MediaItem[] = [];
  for (const item of items) {
    if (!mergeable(item)) { order.push(item); continue; }
    if (!item.year) { noYear.push(item); order.push(item); continue; }
    const title = `${item.type}:${titleKey(item.title)}`, key = `${title}:${item.year}`;
    if (!groups.has(key)) { groups.set(key, []); order.push(key); byTitle.set(title, [...(byTitle.get(title) || []), key]); }
    groups.get(key)!.push(...(item.alternates?.length ? [item, ...item.alternates] : [item]));
  }
  const joined = new Set<MediaItem>();
  for (const item of noYear) {
    const keys = byTitle.get(`${item.type}:${titleKey(item.title)}`);
    if (keys?.length === 1) { groups.get(keys[0])!.push(item); joined.add(item); }
  }
  const loose = new Map<string, MediaItem[]>();
  for (const item of noYear) if (!joined.has(item)) {
    const key = `${item.type}:${titleKey(item.title)}`;
    loose.set(key, [...(loose.get(key) || []), item]);
  }
  const seen = new Set<string>();
  return order.flatMap(entry => {
    if (typeof entry === 'string') {
      const [first, ...rest] = unique(groups.get(entry)!);
      return [rest.length ? { ...first, alternates: rest } : first];
    }
    if (!noYear.includes(entry)) return [entry];
    if (joined.has(entry)) return [];
    const key = `${entry.type}:${titleKey(entry.title)}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const [first, ...rest] = unique(loose.get(key)!);
    return [rest.length ? { ...first, alternates: rest } : first];
  });
}

const unique = (list: MediaItem[]) => [...new Map(list.map(item => [`${item.connectionId}:${item.type}:${item.id}`, { ...item, alternates: undefined }])).values()];

export function nextCopy(item: MediaItem): MediaItem | undefined {
  const [next, ...rest] = item.alternates || [];
  return next && { ...next, alternates: rest };
}
