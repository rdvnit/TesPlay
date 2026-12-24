import { ALL_FORMATS, Input, UrlSource } from 'mediabunny';
import type { MediaTrack, PlayerSnapshot } from '@canvas-stream-player/contracts';
import { AccessSessionExpiredError, api, tesPlayFetch, youtubeId } from './api';
import type { MediaItem, Playback, PlaybackSettings, PlaybackOptions, PlayerPreferences } from './types';
import { serverQuality } from './media-servers';
import { defaultPlayerPreferences, preferredLanguageTrack } from './player-preferences';
import { youtubeScreenQuery } from './screen-capabilities';

export function playbackPath(item: MediaItem, settings: PlaybackSettings = {}) {
  const params = new URLSearchParams({connectionId:item.connectionId || '',itemId:item.id,kind:item.type});
  if (settings.compatibility) params.set('transcode','1');
  if (settings.audioTrackId && settings.audioTrackId !== 'default') params.set('audioTrackId',settings.audioTrackId);
  if (settings.qualityId) params.set('qualityId',settings.qualityId);
  if (settings.sourceId) params.set('sourceId', settings.sourceId);
  return `/playback?${params}`;
}
export type ServerVod = { start: number; duration: number | null };
export const serverVod = (playback: Playback): ServerVod | null =>
  playback.route === 'server' && playback.processing && !playback.isLive
    ? { start: playback.processing.startSeconds, duration: playback.processing.durationSeconds } : null;
export function titleSnapshot(state: PlayerSnapshot, vod: ServerVod | null): PlayerSnapshot {
  if (!vod) return state;
  const duration = vod.duration ?? vod.start + (state.seekableEndSeconds ?? state.positionSeconds);
  return { ...state, isLive: false, positionSeconds: vod.start + state.positionSeconds, durationSeconds: duration, seekableStartSeconds: 0, seekableEndSeconds: duration };
}
export const ENGINE_SAFE_SECONDS = 60;
export function serverSeek(state: PlayerSnapshot, vod: ServerVod, seconds: number): { engine: number } | { restart: number } {
  const target = Math.max(0, vod.duration ? Math.min(seconds, vod.duration - 1) : seconds);
  const local = target - vod.start, end = state.seekableEndSeconds ?? 0;
  const start = state.seekableStartSeconds ?? 0, { bufferedAheadSeconds = 0, bufferedBehindSeconds = 0 } = state.diagnostics ?? {};
  const held = local >= start && local >= state.positionSeconds - bufferedBehindSeconds && local <= state.positionSeconds + bufferedAheadSeconds - 1;
  const produced = local >= 0 && start < 0.5 && end < ENGINE_SAFE_SECONDS && local <= end - 1;
  return held || produced ? { engine: local } : { restart: target };
}
export const releasePlayback = (url: string) =>
  /^\/api\/media\/[A-Za-z0-9_-]+$/.test(url) ? api(url.slice(4), {}, 'DELETE').then(() => undefined, () => undefined) : Promise.resolve();

export async function resolvePlayback(item: MediaItem, settings: PlaybackSettings, signal: AbortSignal, defaults?: PlayerPreferences, server?: { start: number; route?: 'browser' }): Promise<Playback> {
  const asked = defaults ? Promise.resolve(defaults) : api<PlayerPreferences>('/player/preferences',undefined,undefined,signal).catch(() => { signal.throwIfAborted(); return defaultPlayerPreferences; });
  if (!needsPreferences(item, settings)) {
    const [playback, preferences] = await Promise.all([requestPlayback(item, settings, signal, defaultPlayerPreferences, server), asked]);
    return { ...playback, defaults: preferences };
  }
  return requestPlayback(item, settings, signal, await asked, server);
}
function needsPreferences(item: MediaItem, settings: PlaybackSettings) {
  if (item.playbackUrl) return !!youtubeId(item.playbackUrl) || item.playbackUrl.startsWith('/api/youtube/resolve/');
  if (item.providerType === 'youtube') return true;
  return serverQuality(item.providerType) && (settings.qualityId === undefined || settings.audioTrackId === undefined);
}
async function requestPlayback(item: MediaItem, settings: PlaybackSettings, signal: AbortSignal, preferences: PlayerPreferences, server?: { start: number; route?: 'browser' }): Promise<Playback> {
  const effective = { ...settings };
  if (serverQuality(item.providerType) && !item.playbackUrl) {
    if (effective.qualityId === undefined) effective.qualityId = item.type === 'audio' ? 'auto' : preferences.qualityId;
    if (effective.audioTrackId === undefined && preferences.audioLanguage) {
      const options = await api<PlaybackOptions>(`/playback/options?${new URLSearchParams({connectionId:item.connectionId || '',itemId:item.id,kind:item.type})}`,undefined,undefined,signal).catch(() => { signal.throwIfAborted(); return {audio:[]}; });
      effective.audioTrackId = preferredLanguageTrack(options.audio,preferences.audioLanguage)?.id;
    }
  }
  const query = new URLSearchParams();
  if (server) { query.set('route',server.route || 'server'); if (!server.route && server.start > 0) query.set('start',String(Math.floor(server.start))); }
  const withQuery = (path: string) => String(query) ? `${path}${path.includes('?') ? '&' : '?'}${query}` : path;
  let playback: Playback;
  if (!item.playbackUrl) {
    if (item.providerType === 'youtube') for (const [key, value] of Object.entries(await youtubeScreenQuery(preferences.audioLanguage))) query.set(key, value);
    playback = await api<Playback>(withQuery(playbackPath(item,effective)),undefined,undefined,signal);
  } else {
    const id = youtubeId(item.playbackUrl);
    const remoteMedia = /^\/api\/remote\/media\/remote-[a-f0-9-]+\/playback$/.test(item.playbackUrl);
    const youtube = !remoteMedia && (!!id || item.playbackUrl.startsWith('/api/youtube/resolve/'));
    const resolver = remoteMedia ? item.playbackUrl.slice(4) : item.playbackUrl.startsWith('/api/radio/stream/') ? item.playbackUrl.slice(4).replace('/radio/stream/','/radio/playback/') : id ? `/youtube/resolve/${id}` : item.playbackUrl.startsWith('/api/youtube/resolve/') ? item.playbackUrl.slice(4) : null;
    if (youtube) for (const [key, value] of Object.entries(await youtubeScreenQuery(preferences.audioLanguage))) query.set(key, value);
    playback = resolver ? await api<Playback>(remoteMedia || youtube ? withQuery(resolver) : resolver,undefined,undefined,signal) : {url:item.playbackUrl,type:item.type==='audio'?'audio':/\.m3u8(?:[?#]|$)/i.test(item.playbackUrl)?'hls':'video',...(/\.ts(?:[?#]|$)/i.test(item.playbackUrl)?{streamKind:'continuous-ts' as const}:{})};
  }
  return {...playback,settings:effective,defaults:preferences};
}
const base64Url = (bytes:Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
async function representation(response:Response, proxied:boolean):Promise<string|null> {
  if(proxied) {const value=response.headers.get('x-csp-representation-id');return value && /^mr1_[A-Za-z0-9_-]{43}$/.test(value)?value:null;}
  const etag=response.headers.get('etag'),range=/^bytes \d+-\d+\/(\d+)$/.exec(response.headers.get('content-range')||'');
  const total=range?.[1] || response.headers.get('content-length');
  if(!etag || !/^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag) || !total || !/^\d+$/.test(total) || !response.url)return null;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`canvas-stream-player-media-representation-v1\0${response.url}\0${etag}\0${Number(total)}`));
  return `mr1_${base64Url(new Uint8Array(digest))}`;
}
export const mediaAddress = (input: string | URL | Request) => new URL(input instanceof Request ? input.url : String(input), location.href).href;
const likeOriginal = (response: Response, original: Response) => {
  for (const key of ['url', 'redirected', 'type'] as const) Object.defineProperty(response, key, { value: original[key] });
  return response;
};
type KeptDownload = { url: string; start: number; last: number; total: string; end: number; response: Response; chunks: Uint8Array[]; next: () => Promise<boolean>; stop: (reason?: unknown) => void };
const KEPT_BYTES = 4 * 1024 * 1024;
export class KeptMedia {
  private downloads: KeptDownload[] = [];
  private texts = new Map<string, { text: string; response: Response }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private observe?: (url: string, start: number) => ((chunk: Uint8Array) => void) | undefined) {}
  private expireSoon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.release(), 10000); }
  keepText(url: string, text: string, response: Response) { this.texts.set(url, { text, response }); this.expireSoon(); }
  keep(url: string, response: Response, download: AbortController, signal: AbortSignal): Response {
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
    if (response.status !== 206 || !response.body || !range) { signal.addEventListener('abort', () => download.abort(signal.reason), { once: true }); return response; }
    const reader = response.body.getReader(), chunks: Uint8Array[] = [], seen = this.observe?.(mediaAddress(url), Number(range[1]));
    let reading: Promise<boolean> | undefined;
    const entry: KeptDownload = { url: mediaAddress(url), start: Number(range[1]), last: Number(range[2]), total: range[3], end: Number(range[1]), response, chunks,
      next: () => reading ??= reader.read().then(({ done, value }) => { reading = undefined; if (value) { seen?.(value); chunks.push(value); entry.end += value.byteLength; } return !done; }),
      stop: reason => download.abort(reason) };
    this.downloads.push(entry);
    this.expireSoon();
    let sent = 0;
    return likeOriginal(new Response(new ReadableStream<Uint8Array>({
      start: controller => signal.addEventListener('abort', () => { try { controller.error(signal.reason); } catch {} }, { once: true }),
      async pull(controller) {
        const more = await entry.next();
        if (signal.aborted) return;
        if (sent < chunks.length) controller.enqueue(chunks[sent++]);
        else if (!more) controller.close();
      },
    }, { highWaterMark: 0 }), { status: 206, headers: response.headers }), response);
  }
  take(input: string | URL | Request, init?: RequestInit): Response | null {
    const url = mediaAddress(input), range = new Headers(init?.headers).get('range'), text = this.texts.get(url);
    if (!range && text) {
      this.texts.delete(url);
      const headers = new Headers(text.response.headers);
      headers.delete('content-length'); headers.delete('content-encoding');
      return likeOriginal(new Response(text.text, { status: text.response.status, headers }), text.response);
    }
    const from = Number(/^bytes=(\d+)-$/.exec(range || '')?.[1] ?? NaN);
    const index = this.downloads.findIndex(entry => entry.url === url && from >= entry.start && from <= entry.end && from <= entry.last);
    if (index < 0 || init?.signal?.aborted) return null;
    const [entry] = this.downloads.splice(index, 1), signal = init?.signal;
    let skip = from - entry.start;
    const headers = new Headers(entry.response.headers);
    headers.set('content-range', `bytes ${from}-${entry.last}/${entry.total}`);
    headers.set('content-length', String(entry.last - from + 1));
    return likeOriginal(new Response(new ReadableStream<Uint8Array>({
      start: controller => signal?.addEventListener('abort', () => { entry.stop(signal.reason); entry.chunks.length = 0; try { controller.error(signal.reason); } catch {} }, { once: true }),
      async pull(controller) {
        for (;;) {
          if (!entry.chunks.length && !await entry.next() && !entry.chunks.length) { if (!signal?.aborted) controller.close(); return; }
          if (signal?.aborted) return;
          const chunk = entry.chunks.shift();
          if (!chunk) continue;
          if (skip >= chunk.byteLength) { skip -= chunk.byteLength; continue; }
          controller.enqueue(skip ? chunk.subarray(skip) : chunk);
          skip = 0;
          return;
        }
      },
      cancel: reason => entry.stop(reason),
    }, { highWaterMark: 0 }), { status: 206, headers }), entry.response);
  }
  async fill() {
    await Promise.all(this.downloads.map(async entry => { while (this.downloads.includes(entry) && entry.end - entry.start < KEPT_BYTES && await entry.next()); })).catch(() => {});
  }
  release() {
    clearTimeout(this.timer);
    for (const entry of this.downloads.splice(0)) { entry.stop(); entry.chunks.length = 0; }
    this.texts.clear();
  }
}
export async function discoverAudioTracks(url: string, resourceId: string, signal: AbortSignal, kept?: KeptMedia): Promise<{tracks:MediaTrack[];representationId:string|null}> {
  signal.throwIfAborted();
  const proxied=new URL(url,location.href).origin===location.origin;
  let representationId:string|null=null;
  const probe = new AbortController();
  let input: Input | undefined;
  let disposed = false, active = true, retries = 0;
  let rejectStopped!: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; });
  const dispose = () => { if (input && !disposed) { disposed = true; input.dispose(); } };
  const stop = (reason: unknown) => {
    if (!active || probe.signal.aborted) return;
    probe.abort(reason);
    dispose();
    rejectStopped(reason);
  };
  const abort = () => stop(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  const deadline = setTimeout(() => stop(new DOMException('Audio track discovery timed out.', 'TimeoutError')), 10000);
  try {
    input = new Input({formats:ALL_FORMATS,source:new UrlSource(url,{
      fetchFn:async(resource,init)=>{
        const requestSignal=AbortSignal.any([probe.signal,...(init?.signal?[init.signal]:[])]);
        requestSignal.throwIfAborted();
        const download=new AbortController(),forward=()=>download.abort(requestSignal.reason);
        if(kept)requestSignal.addEventListener('abort',forward,{once:true});
        const response=await tesPlayFetch(resource,{...init,signal:kept?download.signal:requestSignal});
        try {
          requestSignal.throwIfAborted();
          const observed=await representation(response,proxied);
          requestSignal.throwIfAborted();
          if(representationId && observed!==representationId){
            const reason=new Error('The file changed while reading its audio tracks.');
            stop(reason);
            throw reason;
          }
          representationId=observed;
          if(!kept)return response;
          requestSignal.removeEventListener('abort',forward);
          return kept.keep(url,response,download,requestSignal);
        } catch (reason) { void response.body?.cancel().catch(()=>undefined); throw reason; }
      },
      getRetryDelay:(_attempts,error)=>{
        if (probe.signal.aborted || error instanceof AccessSessionExpiredError || error instanceof DOMException && error.name==='AbortError' || retries>=2) return null;
        return ++retries * 0.25;
      },
      handleUnhandledError:stop,
      requestInit:{credentials:proxied?'same-origin':'omit'},maxCacheSize:4*1024*1024,
    })});
    const discover = async (sourceInput: Input) => {
      const tracks = await sourceInput.getAudioTracks();
      if(!representationId)return {tracks:[],representationId:null};
      const pinned=representationId;
      const catalogue=await Promise.all(tracks.slice(0,128).map(async (track,index) => {
        const [codec,language,name,disposition] = await Promise.all([track.getCodec(),track.getLanguageCode(),track.getName(),track.getDisposition()]);
        return {id:`file-audio-${track.number}`,kind:'audio' as const,codec:codec || 'unknown',language:language==='und'?null:language,label:name || (language && language!=='und'?language:`Audio ${index+1}`),default:disposition.default,forced:false,selector:{kind:'file-track' as const,resourceId,trackKind:'audio' as const,trackNumber:track.number,representation:'mediabunny-track-number-per-type-v1' as const,representationId:pinned}};
      }));
      return {tracks:catalogue,representationId:pinned};
    };
    const result = await Promise.race([discover(input), stopped]);
    void kept?.fill();
    return result;
  } catch (reason) { kept?.release(); probe.signal.throwIfAborted(); throw reason; }
  finally {
    active = false;
    clearTimeout(deadline);
    signal.removeEventListener('abort', abort);
    dispose();
  }
}
