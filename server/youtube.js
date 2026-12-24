import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { providerError, validateRemoteUrl } from './media.js';
const execute = promisify(execFile);
const streamTemplate = '{"info":%(.{id,is_live,live_status,has_drm,url,vcodec,acodec,protocol,http_headers,width,height,fps,dynamic_range})j,"formats":%(formats.:.{format_id,url,vcodec,acodec,protocol,http_headers,has_drm,width,height,fps,dynamic_range,language,language_preference,format_note,tbr,abr,audio_channels})j}';

export const YOUTUBE_SIZES = [1080, 720, 480, 360, 240, 144];
export const YOUTUBE_CAPS = [480, 720, 1080];

export function validateYouTubeId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(value)) throw providerError('Enter a valid YouTube video ID.', 400);
  return value;
}

export function youtubeOptions(query = {}) {
  const value = (name) => {
    const raw = query[name];
    if (raw !== undefined && typeof raw !== 'string') throw providerError('Choose valid YouTube playback options.', 400);
    return raw || undefined;
  };
  const listed = (name, allowed) => {
    const raw = value(name);
    if (raw === undefined) return undefined;
    if (!allowed.includes(Number(raw))) throw providerError(`Choose a YouTube ${name === 'height' ? 'picture size' : 'resolution limit'} of ${allowed.join(', ')}.`, 400);
    return Number(raw);
  };
  const audioLanguage = value('audioLanguage');
  if (audioLanguage && (audioLanguage.length > 35 || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(audioLanguage))) throw providerError('Choose a valid audio language.', 400);
  return {
    height: listed('height', YOUTUBE_SIZES),
    maxHeight: listed('maxHeight', YOUTUBE_CAPS),
    screenProfile: ['older', 'newer'].includes(value('screenProfile')) ? value('screenProfile') : undefined,
    codecs: [...new Set((value('codecs') || '').toLowerCase().split(',').map((codec) => codec.trim()).filter((codec) => ['vp9', 'av1'].includes(codec)))],
    audioLanguage,
  };
}

export function youtubeCeiling({ height, maxHeight, screenProfile } = {}, ownerDefault = process.env.YOUTUBE_MAX_HEIGHT) {
  return height || maxHeight || (YOUTUBE_CAPS.includes(Number(ownerDefault)) ? Number(ownerDefault) : screenProfile === 'newer' ? 1080 : 720);
}

const family = (codec) => /^(?:avc1|h264)/i.test(codec || '') ? 'avc1' : /^vp0?9/i.test(codec || '') ? 'vp9' : /^av01/i.test(codec || '') ? 'av1' : null;
const hasVideo = (f) => !!f.vcodec && f.vcodec !== 'none';
const hls = (f) => /m3u8/.test(f.protocol || '');
const fps = (f) => Number(f.fps) || 30;
const LADDER = [4320, 2160, 1440, ...YOUTUBE_SIZES];
export function youtubeSize(f) {
  const height = Number(f.height) || 0, width = Number(f.width) || height;
  const short = Math.min(width, height), long = Math.max(width, height);
  return height ? LADDER.find((size) => short >= size || long >= Math.round(size * 16 / 9)) || height : 0;
}
const note = (f) => String(f.format_note || '');
const original = (f) => Number(f.language_preference) >= 10 || /\boriginal\b/i.test(note(f));
const isDefault = (f) => Number(f.language_preference) === 5 || /\(default\)/i.test(note(f));
const dubbed = (f) => /dubbed/i.test(note(f));
const processed = (f) => /-(?:drc|vb)\b/i.test(String(f.format_id || '')) || /\bDRC\b|voice.?boost/i.test(note(f));
const language = (value) => String(value || '').toLowerCase().split('-')[0];
const bitrate = (f) => Number(f.abr || f.tbr) || ({ 233: 48, 234: 128 })[String(f.format_id || '').split('-')[0]] || 0;

export function chooseYouTubeFormats(formats, { maxHeight = 720, codecs = [], audioLanguage } = {}) {
  const codecOrder = ['avc1', ...codecs];
  const usable = (Array.isArray(formats) ? formats : []).filter((f) => f && typeof f.url === 'string' && !f.has_drm);
  const muxed = (f) => !!f.acodec && f.acodec !== 'none';
  const audios = usable.filter((f) => !hasVideo(f) && f.acodec !== 'none' && (/^mp4a/i.test(f.acodec || '') || (!f.acodec && hls(f)))
    && (Number(f.audio_channels) || 2) <= 2 && Number(f.language_preference) !== -10 && !/-desc$/.test(f.language || ''));
  const videos = usable.filter((f) => hasVideo(f) && (muxed(f) || audios.length) && codecOrder.includes(family(f.vcodec)) && (!f.dynamic_range || f.dynamic_range === 'SDR') && youtubeSize(f) <= 1080)
    .sort((a, b) => youtubeSize(b) - youtubeSize(a) || Number(fps(a) > 31) - Number(fps(b) > 31)
      || codecOrder.indexOf(family(a.vcodec)) - codecOrder.indexOf(family(b.vcodec))
      || Number(/-sr\b/.test(a.format_id || '')) - Number(/-sr\b/.test(b.format_id || ''))
      || Number(hls(b)) - Number(hls(a)) || Number(muxed(a)) - Number(muxed(b)) || (Number(b.tbr) || 0) - (Number(a.tbr) || 0));
  const rank = (f) => original(f) ? 0 : dubbed(f) ? 3 : isDefault(f) ? 1 : 2;
  const preferred = (f) => Number(!!audioLanguage && language(f.language) === language(audioLanguage));
  const video = videos.find((f) => youtubeSize(f) <= maxHeight);
  if (!video) return null;
  const audio = muxed(video) ? null : audios.sort((a, b) => rank(a) - rank(b) || Number(processed(a)) - Number(processed(b))
    || Number(hls(b) === hls(video)) - Number(hls(a) === hls(video)) || preferred(b) - preferred(a) || bitrate(b) - bitrate(a))[0];
  const sizes = [];
  for (const f of videos) if (youtubeSize(f) && !sizes.some((size) => size.height === youtubeSize(f))) sizes.push({ height: youtubeSize(f), fps: fps(f) });
  return { video, audio, sizes, picture: { height: youtubeSize(video) || null, fps: fps(video), codec: family(video.vcodec) } };
}

export function normalizeYouTube(info, expectedId) {
  if (!info || info.id !== expectedId || info.has_drm || ['is_upcoming', 'post_live'].includes(info.live_status)) throw providerError('This YouTube video is not available for TesPlayer playback.', 422);
  const selected = Array.isArray(info.requested_formats) ? info.requested_formats : [info];
  const endpoint = (format) => {
    const url = validateRemoteUrl(format?.url);
    if (url.protocol !== 'https:' || !/(?:^|\.)(?:googlevideo\.com|youtube\.com)$/.test(url.hostname) || format.has_drm) throw providerError('YouTube did not return a supported media stream.', 422);
    const headers = {};
    for (const [name, value] of Object.entries(format.http_headers || info.http_headers || {})) if (['user-agent', 'referer', 'origin'].includes(name.toLowerCase()) && typeof value === 'string' && value.length <= 2048 && !/[\r\n]/.test(value)) headers[name] = value;
    return { url: url.href, headers, hls: /m3u8/.test(format.protocol || '') || /\.m3u8(?:\?|$)/.test(url.href) };
  };
  const video = selected.find((format) => format.vcodec && format.vcodec !== 'none');
  if (!video) throw providerError('YouTube did not return a playable video stream.', 422);
  const sound = selected.find((format) => format !== video && format.vcodec === 'none' && (format.acodec !== 'none'));
  return { video: endpoint(video), audio: sound ? endpoint(sound) : null, isLive: info.is_live === true };
}
const cleanSizes = (value) => (Array.isArray(value) ? value : []).filter((size) => YOUTUBE_SIZES.includes(size?.height)).slice(0, YOUTUBE_SIZES.length)
  .map((size) => ({ height: size.height, fps: Math.min(Math.max(Math.round(Number(size.fps)) || 30, 1), 120) }));
const cleanPicture = (value) => value && Number.isInteger(value.height) && value.height > 0 && value.height <= 4320
  ? { height: value.height, fps: Math.min(Math.max(Math.round(Number(value.fps)) || 30, 1), 120), ...(['avc1', 'vp9', 'av1'].includes(value.codec) ? { codec: value.codec } : {}) } : null;

export function createYouTubeResolver({ binary = process.env.YT_DLP_PATH || 'yt-dlp', run = execute, enabled = process.env.YOUTUBE_ENABLED === 'true', resolverUrl = process.env.YOUTUBE_RESOLVER_URL || '', ownerMaxHeight = process.env.YOUTUBE_MAX_HEIGHT } = {}) {
  let active = 0;
  return async (input, signal, options = {}) => {
    const id = validateYouTubeId(input);
    const { codecs = [], audioLanguage } = options;
    const maxHeight = youtubeCeiling(options, ownerMaxHeight);
    if (resolverUrl) {
      try {
        const address = new URL(`/resolve/${id}`, resolverUrl);
        address.searchParams.set('height', String(maxHeight));
        if (codecs.length) address.searchParams.set('codecs', codecs.join(','));
        if (audioLanguage) address.searchParams.set('audioLanguage', audioLanguage);
        const response = await fetch(address, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(95000)]) : AbortSignal.timeout(95000) });
        if (!response.ok) throw providerError(response.status === 429 ? 'YouTube is preparing another video. Try again in a moment.' : 'YouTube could not prepare this video. Try another video or update the resolver.', response.status === 429 ? 429 : 502);
        const resolved = await response.json();
        return { ...normalizeYouTube({ id, is_live: resolved.isLive, requested_formats: [
          { ...resolved.video, http_headers: resolved.video?.headers, protocol: resolved.video?.hls ? 'm3u8_native' : 'https', vcodec: 'avc1', acodec: resolved.audio ? 'none' : 'mp4a' },
          ...(resolved.audio ? [{ ...resolved.audio, http_headers: resolved.audio.headers, protocol: resolved.audio.hls ? 'm3u8_native' : 'https', acodec: 'mp4a', vcodec: 'none' }] : []),
        ] }, id), sizes: cleanSizes(resolved.sizes), picture: cleanPicture(resolved.picture) };
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (error.status) throw error;
        throw providerError('YouTube playback is disabled or its resolver is unavailable. Start the optional youtube Docker profile.', 503);
      }
    }
    if (!enabled) throw providerError('YouTube playback is disabled on this server. Enable the optional youtube Docker profile or set YOUTUBE_ENABLED=true for a native installation.', 503);
    if (active >= 2) throw providerError('YouTube is preparing another video. Try again in a moment.', 429);
    active++;
    try {
      const { stdout } = await run(binary, [
        '--ignore-config', '--no-playlist', '--skip-download', '--print', streamTemplate, '--no-warnings', '--no-progress', '--no-cache-dir',
        '--socket-timeout', '15', '--retries', '1', '--extractor-retries', '1', '--js-runtimes', `node:${process.execPath}`,
        '-f', 'bv*+ba/b',
        '--', `https://www.youtube.com/watch?v=${id}`,
      ], { timeout: 90000, maxBuffer: 8 * 1024 * 1024, signal, windowsHide: true });
      const compact = JSON.parse(stdout);
      const chosen = chooseYouTubeFormats(Array.isArray(compact.formats) ? compact.formats : [compact.info], { maxHeight, codecs, audioLanguage });
      return { ...normalizeYouTube({ ...compact.info, requested_formats: chosen ? [chosen.video, chosen.audio].filter(Boolean) : [] }, id), sizes: chosen?.sizes || [], picture: chosen?.picture || null };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error.status) throw error;
      if (error.code === 'ENOENT') throw providerError('YouTube playback needs yt-dlp installed on the TesPlay server.', 503);
      throw providerError('YouTube could not prepare this video. It may be restricted, unavailable, or require a resolver update. Try another video.', 502);
    } finally { active--; }
  };
}
