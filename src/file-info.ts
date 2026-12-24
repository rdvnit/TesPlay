import { useEffect, useState } from 'react';
import { api } from './api';
import { itemKey } from './types';
import type { MediaItem } from './types';

export type FileInfo = {
  name?: string; container?: string; width?: number; height?: number; quality?: string;
  video?: { codec?: string; profile?: string; bitDepth?: number; dvProfile?: number; hdr?: string[] };
  bitrate?: number; size?: number; duration?: number;
  audio?: { language?: string; codec?: string; channels?: string; atmos?: boolean; dtsx?: boolean }[];
  subtitles?: { language?: string; format?: string; forced?: boolean }[];
  badges?: string[];
};

const described = new Set(['plex', 'jellyfin', 'emby', 'silo', 'xtream']);

export function useFileInfo(item: MediaItem): FileInfo {
  const [info, setInfo] = useState<{ key: string; value: FileInfo }>();
  const key = item.connectionId && described.has(item.providerType || '') && ['movie', 'episode'].includes(item.type) && !item.unavailable ? itemKey(item) : '';
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void api<FileInfo>(`/details/file-info?${new URLSearchParams({ connectionId: item.connectionId || '', itemId: item.id, kind: item.type })}`, undefined, undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setInfo({ key, value }); }, () => {});
    return () => controller.abort();
  }, [key]);
  return info?.key === key ? info.value : {};
}
