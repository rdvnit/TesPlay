import { removeClosed } from './text.js';

const MAX_CUES = 10000, MAX_LINES = 20;
const seconds = (hours, minutes, rest) => Number(hours || 0) * 3600 + Number(minutes) * 60 + Number(rest);
const stamp = (value) => {
  const total = Math.round(value * 1000), pad = (number, size = 2) => String(number).padStart(size, '0');
  return `${pad(Math.floor(total / 3600000))}:${pad(Math.floor(total / 60000) % 60)}:${pad(Math.floor(total / 1000) % 60)}.${pad(total % 1000, 3)}`;
};
const plain = (line) => removeClosed(line, /<[^>]*>/g, '>').replace(/&(?:amp;)?(?:#39|apos);/g, "'").replace(/&(?:amp;)?quot;/g, '"').replace(/&nbsp;|\u00a0/g, ' ').replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim();

function readCues(text) {
  const cues = [];
  for (const block of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n'), at = lines.findIndex((line) => line.includes('-->'));
    const time = at < 0 ? null : /^\s*(?:(\d{2,}):)?(\d{2}):(\d{2}\.\d{3})\s+-->\s+(?:(\d{2,}):)?(\d{2}):(\d{2}\.\d{3})/.exec(lines[at]);
    if (!time) continue;
    const start = seconds(time[1], time[2], time[3]), end = seconds(time[4], time[5], time[6]);
    const words = lines.slice(at + 1, at + 1 + MAX_LINES).map(plain).filter(Boolean);
    if (words.length && end > start) cues.push({ start, end, lines: words });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function unroll(cues) {
  const result = [];
  let shown = [], until = -1;
  for (const cue of cues) {
    let repeated = 0;
    if (cue.start <= until + 0.05) for (let count = Math.min(shown.length, cue.lines.length); count && !repeated; count--)
      if (cue.lines.slice(0, count).every((line, index) => line === shown[shown.length - count + index])) repeated = count;
    const fresh = cue.lines.slice(repeated), last = result.at(-1);
    shown = cue.lines;
    until = cue.end;
    if (!fresh.length) last.end = Math.max(last.end, cue.end);
    else if (last && cue.start <= last.start) {
      last.lines.push(...fresh);
      last.end = Math.max(last.end, cue.end);
    } else {
      if (last && last.end > cue.start) last.end = cue.start;
      result.push({ ...cue, lines: fresh });
    }
  }
  return result;
}

export function cleanCaptions(text, { automatic = false } = {}) {
  if (!/^\uFEFF?WEBVTT/.test(text)) throw new Error('YouTube did not send WebVTT.');
  const cues = readCues(text);
  return ['WEBVTT', ...(automatic ? unroll(cues) : cues).slice(0, MAX_CUES).map((cue) => `${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.lines.join('\n')}`)].join('\n\n') + '\n';
}
