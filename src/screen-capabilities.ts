import { canDecodeAudioInWorker, probeMediaCapabilities, probeTrackDecoderConfig } from '@canvas-stream-player/player';
import { api } from './api';

export type ScreenCapabilities = { webglRenderer?: string; codecs: Record<string, boolean> };
export type ScreenInfo = { capabilities: ScreenCapabilities | null; effectiveProfile?: 'older' | 'newer' };

const VIDEO: Record<string, string> = { h264: 'avc1.42E01E', hevc: 'hvc1.1.6.L93.B0', av1: 'av01.0.04M.08', vp9: 'vp09.00.10.08' };
const AUDIO: Record<string, string> = { aac: 'mp4a.40.2', mp3: 'mp3', opus: 'opus', ac3: 'ac-3', eac3: 'ec-3', dts: 'dtsc', mp2: 'mp4a.6B', flac: 'flac' };
const CACHE = 'tesplay-screen-probe-v1';

function webglRenderer(): string | undefined {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return undefined;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const value: unknown = gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) : '';
    return name || undefined;
  } catch { return undefined; }
}

export async function probeScreen(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.sessionStorage): Promise<ScreenCapabilities> {
  try {
    const cached = JSON.parse(storage?.getItem(CACHE) || 'null') as ScreenCapabilities | null;
    if (cached && typeof cached.codecs === 'object') return cached;
  } catch {}
  const codecs: Record<string, boolean> = {};
  for (const [key, codec] of Object.entries(VIDEO)) codecs[key] = await probeTrackDecoderConfig({ codec, codedWidth: 640, codedHeight: 360 }, 'video');
  for (const [key, codec] of Object.entries(AUDIO)) codecs[key] = await probeTrackDecoderConfig({ codec, sampleRate: 48000, numberOfChannels: 2 }, 'audio');
  codecs.mp2 ||= typeof Worker === 'function' && typeof WebAssembly === 'object';
  const renderer = webglRenderer();
  const result: ScreenCapabilities = { codecs, ...(renderer ? { webglRenderer: renderer } : {}) };
  try { storage?.setItem(CACHE, JSON.stringify(result)); } catch {}
  return result;
}

let media: ReturnType<typeof probeMediaCapabilities> | undefined;
export const mediaCapabilities = () => media ??= probeMediaCapabilities().catch(reason => { media = undefined; throw reason; });
export async function warmPlayer(): Promise<void> {
  await mediaCapabilities().catch(() => {});
  await Promise.all([44100, 48000].map(sampleRate => canDecodeAudioInWorker({ codec: 'mp4a.40.2', sampleRate, numberOfChannels: 2 })));
}

let current: { userId: string; info: Promise<ScreenInfo> } | null = null;
export function reportScreen(userId: string | null): Promise<ScreenInfo> | null {
  if (!userId) { current = null; return null; }
  if (current?.userId !== userId) {
    const entry = { userId, info: (async () => {
      const [server, capabilities] = await Promise.all([api<ScreenInfo>('/processing/screen'), probeScreen()]);
      const saved = server.capabilities ? server : await api<ScreenInfo>('/processing/screen', { capabilities }, 'PATCH');
      return { ...saved, capabilities };
    })() };
    entry.info.catch(() => { if (current === entry) current = null; });
    current = entry;
  }
  return current.info;
}

export type ScreenSettings = { route: 'auto' | 'browser' | 'server'; screenProfile: 'auto' | 'older' | 'newer'; detectedProfile?: 'older' | 'newer'; effectiveProfile?: 'older' | 'newer' };
export async function saveScreenSettings(patch: Partial<Pick<ScreenSettings, 'route' | 'screenProfile'>>): Promise<ScreenSettings> {
  const saved = await api<ScreenSettings>('/processing/screen', patch, 'PATCH');
  if (current) current.info = current.info.then(info => ({ ...info, effectiveProfile: saved.effectiveProfile }));
  return saved;
}
export function screenInfo(): Promise<ScreenInfo> | null {
  return current?.info ?? null;
}

export function codecKey(codec: string | null | undefined): string | null {
  const value = String(codec || '').toLowerCase();
  const keys: [RegExp, string][] = [[/^(?:avc[13]|h264)/, 'h264'], [/^(?:hvc1|hev1|hevc|h265)/, 'hevc'], [/^(?:av01|av1)/, 'av1'], [/^(?:vp09|vp9)/, 'vp9'], [/^vp8/, 'vp8'],
    [/^(?:mp4a\.40|aac)/, 'aac'], [/^(?:mp3|mp4a\.6b|mp4a\.69)/, 'mp3'], [/^opus/, 'opus'], [/^vorbis/, 'vorbis'], [/^flac/, 'flac'],
    [/^(?:ac-?3)/, 'ac3'], [/^(?:ec-?3|eac3)/, 'eac3'], [/^dts/, 'dts']];
  return keys.find(([pattern]) => pattern.test(value))?.[1] ?? null;
}

export async function markUndecodable(keys: string[]): Promise<void> {
  if (!keys.length) return;
  const capabilities = await (current?.info.then(info => info.capabilities).catch(() => null) ?? null) ?? await probeScreen();
  if (keys.every(key => capabilities.codecs[key] === false)) return;
  const next = { ...capabilities, codecs: { ...capabilities.codecs, ...Object.fromEntries(keys.map(key => [key, false])) } };
  const saved = await api<ScreenInfo>('/processing/screen', { capabilities: next }, 'PATCH');
  if (current) current.info = Promise.resolve({ ...saved, capabilities: next });
}

export async function youtubeScreenQuery(audioLanguage: string | null | undefined): Promise<Record<string, string>> {
  const query: Record<string, string> = {};
  if (audioLanguage) query.audioLanguage = audioLanguage;
  const info = await current?.info.catch(() => null);
  if (info?.effectiveProfile === 'older' || info?.effectiveProfile === 'newer') query.screenProfile = info.effectiveProfile;
  const codecs = ['vp9', 'av1'].filter(codec => info?.capabilities?.codecs[codec] === true);
  if (codecs.length) query.codecs = codecs.join(',');
  let maxHeight: string | null = null;
  try { maxHeight = globalThis.localStorage?.getItem('tesplay:youtube-max-height') ?? null; } catch { maxHeight = null; }
  if (maxHeight === '480' || maxHeight === '720' || maxHeight === '1080') query.maxHeight = maxHeight;
  return query;
}
