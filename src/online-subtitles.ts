import { api, ApiError, tesPlayFetch } from './api';
import type { MediaItem } from './types';

export type OnlineSubtitle = { fileId: number; language: string; release: string; downloads: number; hearingImpaired: boolean; fileMatch?: boolean; fps?: number; uploader?: string };

export function searchOnlineSubtitles(item: MediaItem, signal?: AbortSignal, fileHash?: string | null): Promise<OnlineSubtitle[]> {
  const episode = item.type === 'episode';
  const params = new URLSearchParams({ type: episode ? 'episode' : 'movie', title: episode ? item.subtitle || item.title : item.title });
  if (episode) { params.set('season', String(item.seasonNumber ?? '')); params.set('episode', String(item.episodeNumber ?? '')); }
  else if (item.year) params.set('year', item.year);
  if (fileHash) params.set('moviehash', fileHash);
  return api<OnlineSubtitle[]>(`/subtitles/online?${params}`, undefined, undefined, signal);
}

export async function downloadOnlineSubtitle(fileId: number, signal?: AbortSignal): Promise<string> {
  const res = await tesPlayFetch('/api/subtitles/online/download', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId }), signal });
  const text = await res.text();
  if (res.ok) return text;
  let message = `Couldn't download the subtitle (${res.status}).`;
  try { message = (JSON.parse(text) as { error?: string }).error || message; } catch {}
  throw new ApiError(message, res.status);
}

export function languageName(code: string): string {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code; } catch { return code; }
}

export const browserLanguages = (): string[] => [...new Set([navigator.language?.split('-')[0]?.toLowerCase(), 'en'].filter((l): l is string => !!l))];

const HASH_BYTES = 65536;
async function readRange(url: string, start: number, signal: AbortSignal) {
  const response = await tesPlayFetch(url, { headers: { Range: `bytes=${start}-${start + HASH_BYTES - 1}` }, credentials: 'same-origin', signal });
  const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(response.headers.get('content-range') || '');
  if (response.status !== 206 || !range || Number(range[1]) !== start) { void response.body?.cancel().catch(() => undefined); throw new Error('No range'); }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== HASH_BYTES) throw new Error('Short range');
  return { view: new DataView(bytes), size: Number(range[2]) };
}

export async function fileHash(url: string, signal: AbortSignal): Promise<string | null> {
  try {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
    const head = await readRange(url, 0, limit);
    if (head.size < HASH_BYTES * 2) return null;
    const tail = await readRange(url, head.size - HASH_BYTES, limit);
    let sum = BigInt(head.size);
    for (const { view } of [head, tail]) for (let offset = 0; offset < HASH_BYTES; offset += 8) sum = BigInt.asUintN(64, sum + view.getBigUint64(offset, true));
    return sum.toString(16).padStart(16, '0');
  } catch { return null; }
}
