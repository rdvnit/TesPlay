import { webUrl } from './text.js';

const CHUNK = 65536;
const MASK = (1n << 64n) - 1n;

export function openSubtitlesHash(size, head, tail) {
  if (!Number.isSafeInteger(size) || size < CHUNK * 2 || head.length < CHUNK || tail.length < CHUNK) return null;
  let sum = BigInt(size);
  for (const block of [head, tail])
    for (let offset = 0; offset < CHUNK; offset += 8) sum = (sum + block.readBigUInt64LE(offset)) & MASK;
  return sum.toString(16).padStart(16, '0');
}

const RANGE = /^bytes (\d+)-(\d+)\/(\d+)$/;
async function readRange(request, url, headers, start, end, signal) {
  const response = await request(url, { headers: { ...headers, Range: `bytes=${start}-${end}` }, timeout: 4000, signal });
  try {
    if (response.statusCode !== 206) throw new Error('Range requests are not supported.');
    const range = RANGE.exec(String(response.headers?.['content-range'] || ''));
    if (!range || Number(range[1]) !== start) throw new Error('Unexpected range.');
    const parts = []; let length = 0;
    for await (const chunk of response) {
      parts.push(chunk); length += chunk.length;
      if (length >= end - start + 1) break;
    }
    return { bytes: Buffer.concat(parts).subarray(0, end - start + 1), size: Number(range[3]) };
  } finally { response.destroy?.(); }
}

export async function remoteFileHash(request, url, headers = {}, timeoutMs = 4000) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const head = await readRange(request, url, headers, 0, CHUNK - 1, signal);
    if (head.size < CHUNK * 2) return null;
    const tail = await readRange(request, url, headers, head.size - CHUNK, head.size - 1, signal);
    if (tail.size !== head.size) return null;
    const value = openSubtitlesHash(head.size, head.bytes, tail.bytes);
    return value ? { hash: value, size: head.size } : null;
  } catch { return null; }
}

const SOURCES = [
  ['remux', /\bremux\b/], ['bluray', /\b(?:blu-?ray|bdrip|brrip|bdremux|bd25|bd50)\b/], ['webdl', /\bweb-?dl\b|\bweb\b(?!-?rip)/],
  ['webrip', /\bweb-?rip\b/], ['hdtv', /\bhdtv\b|\bpdtv\b/], ['dvd', /\bdvd(?:rip|scr|r)?\b/], ['cam', /\b(?:cam|hdcam|telesync)\b/],
];
const SERVICES = { amzn: 'amzn', amazon: 'amzn', nf: 'nf', netflix: 'nf', dsnp: 'dsnp', dsny: 'dsnp', hmax: 'hmax', atvp: 'atvp', hulu: 'hulu', pcok: 'pcok', pmtp: 'pmtp', itunes: 'itunes' };
const EDITIONS = /\b(extended|uncut|unrated|director'?s?[ .]cut|theatrical|imax|remastered|criterion)\b/g;
const NOISE = new Set(['x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'aac', 'ac3', 'eac3', 'dts', 'ddp', 'dd', 'atmos', 'truehd', '10bit', 'hdr', 'hdr10', 'dv', 'sdr', 'proper', 'repack', 'mkv', 'mp4', 'srt', 'vtt', 'sub', 'subs', 'eng', 'english']);

export function releaseInfo(name) {
  const raw = typeof name === 'string' ? name.slice(0, 500) : '';
  const base = raw.split(/[\\/\n]/).map(part => part.trim()).filter(Boolean).find(part => /\.(?:mkv|mp4|m4v|avi|mov|ts|webm|srt|vtt|ass|sub)$/i.test(part) || /[ .](?:\d{3,4}p|web|bluray|hdtv|x26[45])[ .-]/i.test(part)) || raw.split('\n')[0] || '';
  const stem = base.replace(/\.(?:mkv|mp4|m4v|avi|mov|ts|webm|srt|vtt|ass|sub)$/i, '');
  const lower = stem.toLowerCase().replace(/[_]+/g, '.');
  const words = lower.replace(/\[[^\]]*\]/g, ' ').split(/[^a-z0-9']+/).filter(Boolean);
  const group = /-([a-z0-9]{2,20})(?:\[[^\]]*\])?$/i.exec(stem.trim())?.[1]?.toLowerCase() || null;
  const episode = /\bs(\d{1,2})[ .]?e(\d{1,3})\b/.exec(lower);
  return {
    group: group && !NOISE.has(group) ? group : null,
    source: SOURCES.find(([, pattern]) => pattern.test(lower))?.[0] || null,
    service: words.map(word => SERVICES[word]).find(Boolean) || null,
    resolution: /\b(2160|1080|720|576|480)p\b/.exec(lower)?.[1] || (/\b4k\b|\buhd\b/.test(lower) ? '2160' : null),
    edition: [...lower.replace(/\./g, ' ').matchAll(EDITIONS)].map(match => match[1].replace(/[^a-z]/g, '').replace(/^director.*/, 'directorscut')).sort().join(',') || null,
    episode: episode ? `${Number(episode[1])}x${Number(episode[2])}` : null,
    tokens: new Set(words.filter(word => word.length > 1 && !NOISE.has(word))),
  };
}

const WEB = new Set(['webdl', 'webrip']);
const NAME_FIELDS = ['releaseName', 'release', 'filename', 'fileName', 'SubFileName', 'MovieReleaseName', 'title', 'name'];
export function subtitleName(subtitle) {
  for (const key of NAME_FIELDS) if (typeof subtitle[key] === 'string' && subtitle[key].trim()) return subtitle[key];
  try {
    const last = decodeURIComponent(webUrl(subtitle.url).pathname.split('/').pop() || '');
    if (/[ .](?:\d{3,4}p|web|bluray|hdtv|x26[45])[ .-]/i.test(last)) return last;
  } catch {}
  return '';
}
function hashMatched(subtitle, videoHash) {
  if (subtitle.moviehashMatch === true || subtitle.moviehash_match === true || subtitle.hashMatch === true || subtitle.matchedBy === 'moviehash') return true;
  if (subtitle.m === 'h') return true;
  return !!videoHash && typeof subtitle.hash === 'string' && subtitle.hash.toLowerCase() === videoHash.toLowerCase();
}

export function subtitleScore(subtitle, video) {
  if (hashMatched(subtitle, video.hash)) return { score: 1000, match: 'file' };
  const name = subtitleName(subtitle);
  if (!name || !video.release) return { score: 0, match: null };
  const sub = releaseInfo(name), file = video.release;
  let score = 0;
  if (file.episode && sub.episode && file.episode !== sub.episode) return { score: -500, match: null };
  if (file.group && sub.group === file.group) score += 300;
  if (file.source && sub.source) score += sub.source === file.source ? 100 : WEB.has(sub.source) && WEB.has(file.source) ? 70 : -60;
  if (file.service && sub.service) score += sub.service === file.service ? 60 : -20;
  if (file.resolution && sub.resolution === file.resolution) score += 15;
  if ((file.edition || '') !== (sub.edition || '')) score -= 80;
  if (file.tokens.size && sub.tokens.size) {
    let shared = 0; for (const token of sub.tokens) if (file.tokens.has(token)) shared++;
    score += Math.round(40 * shared / new Set([...file.tokens, ...sub.tokens]).size);
  }
  const match = score >= 380 ? 'release' : score >= 100 ? 'similar' : null;
  return { score, match };
}

export function rankSubtitles(subtitles, video) {
  return subtitles.map((subtitle, index) => ({ subtitle, index, ...subtitleScore(subtitle, video) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ subtitle, match }) => ({ ...subtitle, match }));
}

export function streamReleaseName(stream) {
  const hints = stream.behaviorHints || {};
  if (typeof hints.filename === 'string' && hints.filename.trim()) return hints.filename;
  for (const value of [stream.title, stream.description, stream.name]) {
    if (typeof value !== 'string') continue;
    const line = value.split('\n').map(part => part.trim()).find(part => /\.(?:mkv|mp4|m4v|avi|mov|webm)$/i.test(part) || /[ .](?:\d{3,4}p|web|bluray|hdtv|x26[45])[ .-]/i.test(part));
    if (line) return line;
  }
  try {
    const last = decodeURIComponent(webUrl(stream.url).pathname.split('/').pop() || '');
    if (/\.(?:mkv|mp4|m4v|avi|mov|webm)$/i.test(last)) return last;
  } catch {}
  return '';
}

export const MATCH_LABELS = { file: 'Matches this file', release: 'Same release', similar: 'Similar release' };
