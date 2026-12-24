import { useEffect, useState } from 'react';
import { api } from '../api';
import type { MediaItem } from '../types';

const lookups = new Map<string, Promise<string | null>>();
const remember = (key: string, load: () => Promise<string | null>) => {
  let request = lookups.get(key);
  if (!request) { request = load().catch(() => null); lookups.set(key, request); }
  return request;
};

function lookup(item: MediaItem): { key: string; load: () => Promise<string | null> } | null {
  const plex = item.providerType === 'plex' && item.connectionId && /^[A-Za-z0-9_-]{1,200}$/.test(item.id);
  const series = item.type === 'episode' || item.type === 'series';
  const title = item.type === 'episode' ? item.subtitle : item.title;
  if (!plex && (!title || !['movie', 'series', 'episode'].includes(item.type))) return null;
  const tmdb = () => title ? api<{ logo: string | null }>(`/tmdb/logo?${new URLSearchParams({ kind: series ? 'series' : 'movie', title, ...(item.year && item.type !== 'episode' ? { year: item.year } : {}) })}`).then(r => r.logo) : Promise.resolve(null);
  if (plex) return {
    key: `plex:${item.connectionId}/${item.id}`,
    load: () => remember(`tmdb:${series}:${title}:${item.type === 'episode' ? '' : item.year || ''}`, tmdb).then(logo => logo || api<{ logo: string | null }>(`/plex/${encodeURIComponent(item.connectionId!)}/logo/${encodeURIComponent(item.id)}`).then(r => r.logo)),
  };
  return { key: `tmdb:${series}:${title}:${item.type === 'episode' ? '' : item.year || ''}`, load: tmdb };
}

export function useTitleLogo(item?: MediaItem): { logo?: string; pending: boolean } {
  const direct = item?.type === 'live' ? item.logo || item.poster : undefined;
  const wanted = !direct && item ? lookup(item) : null;
  const [found, setFound] = useState<{ key: string; logo: string | null }>();
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void remember(wanted.key, wanted.load).then(logo => { if (live) setFound({ key: wanted.key, logo }); });
    return () => { live = false; };
  }, [wanted?.key]);
  if (direct) return { logo: direct, pending: false };
  if (!wanted) return { logo: item?.logo, pending: false };
  return found?.key === wanted.key ? { logo: found.logo || item?.logo, pending: false } : { pending: true };
}
