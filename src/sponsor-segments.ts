import { useEffect, useState } from 'react';
import { api } from './api';
import type { Playback, SkipSegment } from './types';
import type { ScreenPreferences } from './screen-preferences';

const NONE: SkipSegment[] = [];

export const sponsorVideo = (playback: Pick<Playback, 'youtubeId' | 'isLive'>, live: boolean, choice: ScreenPreferences['sponsorSegments']) =>
  choice === 'off' || live || playback.isLive ? '' : playback.youtubeId || '';

export async function loadSponsorSegments(id: string, signal: AbortSignal): Promise<SkipSegment[]> {
  try {
    const { segments } = await api<{ segments?: SkipSegment[] }>(`/youtube/skips/${id}`, undefined, undefined, signal);
    return Array.isArray(segments) ? segments : NONE;
  } catch { return NONE; }
}

export default function useSponsorSegments(playback: Playback, live: boolean, choice: ScreenPreferences['sponsorSegments']): SkipSegment[] {
  const id = sponsorVideo(playback, live, choice);
  const [found, setFound] = useState({ id: '', segments: NONE });
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    void loadSponsorSegments(id, controller.signal).then(segments => { if (!controller.signal.aborted) setFound({ id, segments }); });
    return () => controller.abort();
  }, [id]);
  return id && found.id === id ? found.segments : NONE;
}
