import type { Playback } from './types';

const RETRYABLE = ['DEMUX_FAILED', 'NETWORK_TIMEOUT', 'RECOVERY_EXHAUSTED', 'DECODE_FAILED'];
const BROWSER_MAY_PLAY = [...RETRYABLE, 'CODEC_UNSUPPORTED', 'HLS_MANIFEST_INVALID', 'UPSTREAM_RANGE_UNSUPPORTED', 'RESOURCE_LIMIT', 'INTERNAL'];
const HLS_TYPES = ['application/vnd.apple.mpegurl', 'audio/mpegurl'];
export const AUTOMATIC_RETRIES = 2;

export function failureStep({ code = '', undecodable, retries, playable }: { code?: string; undecodable: boolean; retries: number; playable: boolean }): 'native' | 'retry' | 'error' {
  if (undecodable && playable) return 'native';
  if (RETRYABLE.includes(code) && retries < AUTOMATIC_RETRIES) return 'retry';
  return playable && BROWSER_MAY_PLAY.includes(code) ? 'native' : 'error';
}

export function nativeFallbackUrl(
  playback: Pick<Playback, 'type' | 'url' | 'audioUrl' | 'fallbackUrl' | 'streamKind'>,
  codecs: { videoCodec?: string | null; audioCodec?: string | null },
  canPlayType: (type: string) => string,
): string | null {
  if (playback.fallbackUrl) return HLS_TYPES.some((type) => canPlayType(type) !== '') ? playback.fallbackUrl : null;
  if (playback.type === 'external' || playback.audioUrl || playback.streamKind === 'dual-input' || playback.streamKind === 'continuous-ts') return null;
  const list = [codecs.videoCodec, codecs.audioCodec].filter(Boolean).join(', ');
  const media = playback.type === 'audio' ? 'audio' : 'video';
  const types = playback.type === 'hls'
    ? HLS_TYPES
    : list ? [`${media}/mp4; codecs="${list}"`, `${media}/webm; codecs="${list}"`] : [`${media}/mp4`, `${media}/webm`];
  return types.some((type) => canPlayType(type) !== '') ? playback.url : null;
}

export async function sourceReachable(raw: string, base: string, signal: AbortSignal, request: typeof fetch, timeoutMs = 10000): Promise<boolean> {
  const probe = new AbortController();
  try {
    const url = new URL(raw, base);
    const own = url.origin === new URL(base).origin;
    const response = await request(url, {
      ...(own ? { headers: { Range: 'bytes=0-0' }, credentials: 'same-origin' as const } : { mode: 'no-cors' as const, credentials: 'omit' as const, referrerPolicy: 'no-referrer' as const }),
      signal: AbortSignal.any([signal, probe.signal, AbortSignal.timeout(timeoutMs)]),
    });
    return response.ok || response.type === 'opaque';
  } catch { return false; } finally { probe.abort(); }
}
