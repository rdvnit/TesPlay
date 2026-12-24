import { httpError } from './security.js';

export const defaultServerPolicy = Object.freeze({ serverProcessing: 'convert', maxConversions: 1, hardwareAcceleration: 'auto', convertHdr: false });
export const defaultScreenSettings = Object.freeze({ route: 'auto', screenProfile: 'auto' });

const CODEC_KEYS = ['h264', 'hevc', 'av1', 'vp8', 'vp9', 'aac', 'mp3', 'opus', 'vorbis', 'flac', 'mp2', 'ac3', 'eac3', 'dts'];
const DEFAULT_SUPPORT = { h264: true, vp8: true, vp9: true, aac: true, mp3: true, opus: true, vorbis: true, flac: true, mp2: true };
const PROFILE_CAPS = { older: { maxHeight: 720, maxFps: 30 }, newer: { maxHeight: 1080, maxFps: 60 } };

const plainObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

export function validateServerPolicy(value, previous = defaultServerPolicy) {
  if (!plainObject(value) || !Object.keys(value).length || Object.keys(value).some((key) => !(key in defaultServerPolicy)))
    throw httpError(400, 'Choose valid server processing settings.');
  const result = { ...previous, ...value };
  if (!['passthrough', 'copy', 'convert'].includes(result.serverProcessing) ||
      !Number.isInteger(result.maxConversions) || result.maxConversions < 0 || result.maxConversions > 8 ||
      !['auto', 'off'].includes(result.hardwareAcceleration) || typeof result.convertHdr !== 'boolean')
    throw httpError(400, 'Choose passthrough, copy or convert, 0 to 8 conversions, auto or off hardware acceleration, and whether HDR colours are converted.');
  return result;
}

export function validateCapabilities(value) {
  if (value === null) return null;
  if (!plainObject(value) || Object.keys(value).some((key) => !['webglRenderer', 'codecs'].includes(key)))
    throw httpError(400, 'Send a valid device capability summary.');
  const result = {};
  if (value.webglRenderer !== undefined) {
    if (typeof value.webglRenderer !== 'string' || value.webglRenderer.length > 200 || /[\u0000-\u001f]/.test(value.webglRenderer))
      throw httpError(400, 'The graphics renderer name is invalid.');
    result.webglRenderer = value.webglRenderer;
  }
  if (value.codecs !== undefined) {
    if (!plainObject(value.codecs) || Object.entries(value.codecs).some(([key, supported]) => !CODEC_KEYS.includes(key) || typeof supported !== 'boolean'))
      throw httpError(400, `Codec support must map ${CODEC_KEYS.join(', ')} to true or false.`);
    result.codecs = { ...value.codecs };
  }
  return result;
}

export function validateScreenSettings(value, previous = { ...defaultScreenSettings, capabilities: null }) {
  if (!plainObject(value) || !Object.keys(value).length || Object.keys(value).some((key) => !['route', 'screenProfile', 'capabilities'].includes(key)))
    throw httpError(400, 'Choose valid screen playback settings.');
  const result = { ...previous, ...value };
  if (!['auto', 'browser', 'server'].includes(result.route) || !['auto', 'older', 'newer'].includes(result.screenProfile))
    throw httpError(400, 'Choose route auto, browser or server, and screen profile auto, older or newer.');
  if (Object.hasOwn(value, 'capabilities')) result.capabilities = validateCapabilities(value.capabilities);
  return result;
}

export function classifyScreen({ userAgent = '', screenProfile = 'auto', capabilities = null } = {}) {
  if (screenProfile === 'older' || screenProfile === 'newer') return { profile: screenProfile, reason: 'Set on this screen.' };
  const renderer = capabilities?.webglRenderer || '';
  if (/Atom|HD Graphics 50[05]|\bAPL\b|Apollo ?Lake/i.test(renderer)) return { profile: 'older', reason: 'Intel Atom graphics (Tesla MCU2).' };
  if (/AMD|Radeon|Ryzen|RAVEN/i.test(renderer)) return { profile: 'newer', reason: 'AMD Ryzen graphics (Tesla MCU3).' };
  if (!/Tesla/i.test(userAgent)) return { profile: 'newer', reason: 'Phone or computer browser.' };
  return { profile: 'newer', reason: capabilities ? 'Unrecognised Tesla graphics; assuming newer.' : 'No device report from this screen yet; assuming newer.' };
}

const supports = (capabilities, codec) => capabilities?.codecs?.[codec] ?? DEFAULT_SUPPORT[codec] ?? false;
const fps = (value) => {
  const [n, d = 1] = String(value || '').split('/').map(Number);
  return n > 0 && d > 0 ? n / d : 0;
};

export function pickRoute({ probe, provider = '', screen = {}, policy = defaultServerPolicy }) {
  const profile = screen.profile === 'older' ? 'older' : 'newer';
  const browser = (reason, extra = {}) => ({ route: 'browser', reason, ffmpegPlan: null, ...extra });
  if (screen.route === 'browser') return browser('This screen is set to play in the browser.');
  if (policy.serverProcessing === 'passthrough') return browser('Server processing is turned off.');
  if (!probe) return browser('The stream could not be inspected, so the browser plays it directly.');
  const video = probe.video, audio = probe.audio?.[0];
  const caps = screen.capabilities;
  const plan = (mode, extra) => ({ mode, live: !!probe.live, video: 'copy', audio: 'copy', ...extra });
  const videoProblem = !video ? null
    : !supports(caps, video.codec) ? `${String(video.codec || 'This').toUpperCase()} video is not supported by this browser`
    : video.bitDepth > 8 ? '10-bit video is not supported by this browser'
    : video.height > 1080 ? `${video.height}p video is above what this screen decodes`
    : null;
  if (videoProblem) {
    if (['plex', 'jellyfin', 'emby', 'silo'].includes(provider)) return { route: 'provider', reason: `${videoProblem}; the media server converts it.`, ffmpegPlan: null };
    if (policy.serverProcessing !== 'convert') return browser(`${videoProblem}, and server conversion is turned off.`, { unsupported: true });
    if (policy.maxConversions < 1) return browser(`${videoProblem}, and the server allows no conversions.`, { unsupported: true });
    const cap = PROFILE_CAPS[profile];
    return { route: 'server', reason: `${videoProblem}; the server converts it to H.264 ${cap.maxHeight}p.`,
      ffmpegPlan: plan('convert', { video: { codec: 'h264', maxHeight: cap.maxHeight, maxFps: Math.min(cap.maxFps, Math.round(fps(video.fps)) || cap.maxFps), ...(policy.convertHdr && video.hdr ? { hdr: video.hdr } : {}) }, audio: audio ? 'aac' : 'none' }) };
  }
  const audioCopy = !audio || supports(caps, audio.codec);
  if (!audioCopy)
    return { route: 'server', reason: `${String(audio.codec).toUpperCase()} audio is not supported by this browser; the server converts the audio to AAC.`, ffmpegPlan: plan('copy', { audio: 'aac' }) };
  const container = probe.container;
  if (screen.route === 'server') return { route: 'server', reason: 'This screen is set to use the server.', ffmpegPlan: plan('copy') };
  if ((container === 'mpegts' || container === 'matroska') && profile === 'older')
    return { route: 'server', reason: `This screen is an older Tesla; the server repackages ${container === 'mpegts' ? 'MPEG-TS' : 'MKV'} without re-encoding.`, ffmpegPlan: plan('copy') };
  const label = { mpegts: 'MPEG-TS', matroska: 'MKV' }[container];
  return browser(label ? `The browser plays this ${label} stream directly.` : 'The browser plays this stream directly.');
}

export function summarizeProbe(data, { live = false } = {}) {
  const format = String(data?.format?.format_name || '');
  const container = /^hls/.test(format) ? 'hls' : /mpegts/.test(format) ? 'mpegts' : /matroska|webm/.test(format) ? 'matroska' : /mov|mp4/.test(format) ? 'mp4' : format.split(',')[0] || 'unknown';
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const duration = Number(data?.format?.duration);
  return {
    container, live: live || !(duration > 0), duration: duration > 0 ? duration : null,
    video: video ? {
      codec: video.codec_name, profile: video.profile || null,
      bitDepth: Number(/p(\d{2})(?:le|be)?$/.exec(video.pix_fmt || '')?.[1]) || Number(video.bits_per_raw_sample) || 8,
      height: Number(video.height) || 0,
      ...(['smpte2084', 'arib-std-b67'].includes(video.color_transfer) ? { hdr: video.color_transfer } : {}),
      fps: video.avg_frame_rate && video.avg_frame_rate !== '0/0' ? video.avg_frame_rate : video.r_frame_rate || null,
    } : null,
    audio: streams.filter((s) => s.codec_type === 'audio').map((s) => ({ codec: s.codec_name, channels: Number(s.channels) || null })),
  };
}

const hdrToNormal = (transfer) => `zscale=tin=${transfer}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv`;

export function ffmpegOutputArgs(plan, { encoder = 'libx264', tonemap = false, segmentSeconds = 4, listSize = plan.live ? 6 : 30 } = {}) {
  const args = ['-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1'];
  if (plan.video === 'copy') args.push('-c:v', 'copy');
  else {
    const { maxHeight, maxFps } = plan.video;
    const upload = { h264_vaapi: 'format=nv12,hwupload', h264_qsv: 'format=nv12' }[encoder] || 'format=yuv420p';
    args.push('-vf', `scale=-2:'min(${maxHeight},ih)',fps=${maxFps},${plan.video.hdr && tonemap ? `${hdrToNormal(plan.video.hdr)},` : ''}${upload}`, '-c:v', encoder);
    if (encoder === 'libx264') args.push('-preset', 'veryfast', '-crf', '23', '-profile:v', 'high', '-level', '4.1');
    else if (encoder === 'h264_nvenc') args.push('-preset', 'p4');
    else if (encoder === 'h264_qsv') args.push('-preset', 'veryfast');
    args.push('-force_key_frames', `expr:gte(t,n_forced*${segmentSeconds})`, '-maxrate', maxHeight > 720 ? '8M' : '4M', '-bufsize', maxHeight > 720 ? '16M' : '8M');
  }
  if (plan.audio === 'aac') args.push('-c:a', 'aac', '-ac', '2', '-b:a', '160k');
  else if (plan.audio === 'copy') args.push('-c:a', 'copy');
  return [...args,
    '-f', 'hls', '-hls_time', String(segmentSeconds), '-hls_list_size', String(listSize),
    '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', 'seg_%d.m4s',
    '-hls_flags', 'delete_segments+independent_segments+temp_file', 'index.m3u8'];
}
