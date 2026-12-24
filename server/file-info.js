import { plainText as cleanText } from './text.js';

const positive = value => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : undefined; };
const text = value => typeof value === 'string' || typeof value === 'number' ? cleanText(String(value)).slice(0, 120) || undefined : undefined;
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const list = value => Array.isArray(value) ? value.filter(object) : [];
const truthy = value => value === true || value === 1 || value === '1' || value === 'true';
const compact = value => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== false && !(typeof v === 'object' && !Object.keys(v).length)));
const empty = value => !value || !Object.keys(value).length;

const codecNames = {
  h264: 'H.264', avc: 'H.264', avc1: 'H.264', hevc: 'HEVC', h265: 'HEVC', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', vc1: 'VC-1',
  aac: 'AAC', ac3: 'AC-3', eac3: 'E-AC-3', truehd: 'TrueHD', mlp: 'TrueHD', dts: 'DTS', dca: 'DTS', flac: 'FLAC', opus: 'Opus', vorbis: 'Vorbis', mp3: 'MP3', mp2: 'MP2', alac: 'ALAC',
  srt: 'SRT', subrip: 'SRT', ass: 'ASS', ssa: 'SSA', pgs: 'PGS', pgssub: 'PGS', hdmv_pgs_subtitle: 'PGS', vobsub: 'VobSub', dvdsub: 'VobSub', dvd_subtitle: 'VobSub',
  vtt: 'WebVTT', webvtt: 'WebVTT', mov_text: 'MP4 text', dvb_subtitle: 'DVB', dvbsub: 'DVB', eia_608: 'CEA-608', cc_dec: 'CEA-608',
};
const codec = value => {
  const name = text(value)?.toLowerCase();
  if (!name) return undefined;
  if (name.startsWith('pcm')) return 'PCM';
  return codecNames[name] || name.toUpperCase();
};
const audioCodec = (value, profile) => {
  const name = codec(value), p = String(profile || '').toLowerCase();
  if (name !== 'DTS') return name;
  return p === 'ma' || p.includes('dts-hd ma') ? 'DTS-HD MA' : p === 'hra' || p.includes('dts-hd hra') ? 'DTS-HD HRA' : name;
};
const container = value => text(String(value || '').split(',')[0])?.toUpperCase();
const languages = new Intl.DisplayNames(['en'], { type: 'language' });
function language(code, name) {
  const value = String(code || '').trim();
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(value) && !['und', 'zxx', 'mis', 'mul', 'qaa'].includes(value.toLowerCase()))
    try { const known = languages.of(value); if (known && known.toLowerCase() !== value.toLowerCase()) return known; } catch {}
  const label = text(name);
  return label && !/^(unknown|undetermined|und)$/i.test(label) ? label : undefined;
}
function fileName(value) {
  const path = String(value || '');
  if (!path || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return undefined;
  return text(path.split(/[\\/]/).pop());
}
function channels(count, layout) {
  const named = String(layout || '').toLowerCase().match(/^(\d{1,2}\.\d)(?:\(|$|\s)/)?.[1];
  if (named) return named === '2.0' ? 'Stereo' : named === '1.0' ? 'Mono' : named;
  if (/^stereo/.test(String(layout || '').toLowerCase())) return 'Stereo';
  if (/^mono/.test(String(layout || '').toLowerCase())) return 'Mono';
  const n = positive(count);
  return n === 1 ? 'Mono' : n === 2 ? 'Stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : n ? `${n} channels` : undefined;
}
function quality(width, height, fallback) {
  const w = positive(width), h = positive(height);
  if (w || h) return (w || 0) >= 3200 || (h || 0) >= 2000 ? '4K' : (w || 0) >= 1200 || (h || 0) >= 700 ? 'HD' : 'SD';
  const r = String(fallback ?? '').toLowerCase();
  return r === '4k' || Number(r) >= 2000 ? '4K' : ['1080', '720', 'hd'].includes(r) ? 'HD' : ['sd', '480', '576'].includes(r) ? 'SD' : undefined;
}
const hdrOrder = ['DV', 'HDR10+', 'HDR10', 'HLG'];
const hdrList = set => hdrOrder.filter(name => set.has(name) && !(name === 'HDR10' && set.has('HDR10+')));
const atmos = (...values) => values.some(value => /\batmos\b/i.test(String(value || '')));
const dtsx = (...values) => values.some(value => /\bdts[:\s-]?x\b/i.test(String(value || '')));

export function plexFileInfo(meta) {
  const media = list(meta?.Media)[0];
  if (!media) return {};
  const part = list(media.Part)[0] || {};
  const streams = list(part.Stream);
  const video = streams.find(s => Number(s.streamType) === 1) || {};
  const titles = [video.displayTitle, video.extendedDisplayTitle].join(' ');
  const hdr = new Set();
  const dolby = truthy(video.DOVIPresent);
  if (dolby) hdr.add('DV');
  if (video.colorTrc === 'smpte2084' && !(dolby && Number(video.DOVIProfile) === 5)) hdr.add('HDR10');
  if (video.colorTrc === 'arib-std-b67') hdr.add('HLG');
  if (/HDR10\+/i.test(titles)) hdr.add('HDR10+');
  const width = positive(video.width) || positive(media.width), height = positive(video.height) || positive(media.height);
  return compact({
    name: fileName(part.file),
    container: container(part.container || media.container),
    width, height, quality: quality(width, height, media.videoResolution),
    video: compact({
      codec: codec(video.codec || media.videoCodec), profile: text(video.profile || media.videoProfile), bitDepth: positive(video.bitDepth),
      dvProfile: dolby ? positive(video.DOVIProfile) : undefined, hdr: hdrList(hdr),
    }),
    bitrate: positive(media.bitrate), size: positive(part.size),
    duration: positive(media.duration || part.duration) ? Math.round(positive(media.duration || part.duration) / 1000) : undefined,
    audio: streams.filter(s => Number(s.streamType) === 2).slice(0, 20).map(s => compact({
      language: language(s.languageCode || s.languageTag, s.language), codec: audioCodec(s.codec, s.profile), channels: channels(s.channels, s.audioChannelLayout),
      atmos: atmos(s.displayTitle, s.extendedDisplayTitle, s.title, s.profile), dtsx: dtsx(s.displayTitle, s.extendedDisplayTitle, s.title, s.profile),
    })),
    subtitles: streams.filter(s => Number(s.streamType) === 3).slice(0, 30).map(s => compact({
      language: language(s.languageCode || s.languageTag, s.language), format: codec(s.codec), forced: truthy(s.forced),
    })),
  });
}

const jellyfinRanges = { HDR10: ['HDR10'], HDR10Plus: ['HDR10+'], HLG: ['HLG'], DOVI: ['DV'], DOVIWithHDR10: ['DV', 'HDR10'], DOVIWithHLG: ['DV', 'HLG'],
  DOVIWithSDR: ['DV'], DOVIWithHDR10Plus: ['DV', 'HDR10+'], DOVIWithEL: ['DV'], DOVIWithELHDR10Plus: ['DV', 'HDR10+'] };
const embyRanges = { DolbyVision: ['DV'], Hdr10: ['HDR10'], Hdr10Plus: ['HDR10+'], HyperLogGamma: ['HLG'] };

export function jellyfinFileInfo(source) {
  if (!object(source)) return {};
  const streams = list(source.MediaStreams);
  const video = streams.find(s => s.Type === 'Video') || {};
  const range = String(video.VideoRangeType || ''), extended = String(video.ExtendedVideoType || '');
  const hdr = new Set(jellyfinRanges[range] || (/^DOVI/.test(range) && range !== 'DOVIInvalid' ? ['DV'] : embyRanges[extended] || []));
  const dolby = video.DvProfile !== undefined || !!video.VideoDoViTitle;
  if (!range && !extended && !dolby && video.ColorTransfer === 'smpte2084') hdr.add('HDR10');
  if (!range && !extended && video.ColorTransfer === 'arib-std-b67') hdr.add('HLG');
  const width = positive(video.Width), height = positive(video.Height);
  const ticks = positive(source.RunTimeTicks), name = fileName(source.Path);
  const extension = name?.split('.').pop()?.toLowerCase(), formats = String(source.Container || '').toLowerCase().split(',');
  return compact({
    name,
    container: formats.length === 1 ? container(source.Container) : extension && formats.includes(extension) ? extension.toUpperCase() : undefined,
    width, height, quality: quality(width, height),
    video: compact({ codec: codec(video.Codec), profile: text(video.Profile), bitDepth: positive(video.BitDepth), hdr: hdrList(hdr) }),
    bitrate: positive(source.Bitrate) ? Math.round(positive(source.Bitrate) / 1000) : undefined,
    size: positive(source.Size),
    duration: ticks ? Math.round(ticks / 10_000_000) : undefined,
    audio: streams.filter(s => s.Type === 'Audio').slice(0, 20).map(s => compact({
      language: language(s.Language), codec: audioCodec(s.Codec, s.Profile), channels: channels(s.Channels, s.ChannelLayout),
      atmos: atmos(s.Profile, s.DisplayTitle, s.Title), dtsx: dtsx(s.Profile, s.DisplayTitle, s.Title),
    })),
    subtitles: streams.filter(s => s.Type === 'Subtitle').slice(0, 30).map(s => compact({
      language: language(s.Language), format: codec(s.Codec), forced: truthy(s.IsForced),
    })),
  });
}

export function xtreamFileInfo(info, extension) {
  const x = object(info) || {};
  const video = object(x.video) || {}, audio = object(x.audio);
  const hdr = new Set();
  const dovi = list(video.side_data_list).find(d => /dovi/i.test(String(d.side_data_type || '')));
  if (dovi) hdr.add('DV');
  if (video.color_transfer === 'smpte2084' && !(dovi && Number(dovi.dv_profile) === 5)) hdr.add('HDR10');
  if (video.color_transfer === 'arib-std-b67') hdr.add('HLG');
  const depth = positive(video.bits_per_raw_sample) || positive(String(video.pix_fmt || '').match(/p(\d{2})(?:le|be)$/)?.[1]);
  const width = positive(video.width), height = positive(video.height);
  const result = compact({
    container: /^[a-z0-9]{1,8}$/i.test(String(extension || '')) ? String(extension).toUpperCase() : undefined,
    width, height, quality: quality(width, height),
    video: compact({ codec: codec(video.codec_name), profile: text(video.profile), bitDepth: depth, dvProfile: dovi ? positive(dovi.dv_profile) : undefined, hdr: hdrList(hdr) }),
    bitrate: positive(x.bitrate),
    duration: positive(x.duration_secs),
    audio: audio && (audio.codec_name || audio.channels) ? [compact({
      language: language(object(audio.tags)?.language), codec: audioCodec(audio.codec_name, audio.profile), channels: channels(audio.channels, audio.channel_layout),
      atmos: atmos(audio.profile), dtsx: dtsx(audio.profile),
    })] : [],
  });
  return Object.keys(result).length === 1 && result.container ? {} : result;
}

export function badges(info) {
  if (empty(info)) return [];
  const audio = list(info.audio);
  const best = audio.some(a => a.channels === '7.1') ? '7.1' : audio.some(a => a.channels === '5.1') ? '5.1' : undefined;
  return [
    info.quality,
    ...(info.video?.hdr || []),
    audio.some(a => a.atmos) ? 'DA' : undefined,
    audio.some(a => a.dtsx) ? 'DTS:X' : undefined,
    best,
  ].filter(Boolean);
}
