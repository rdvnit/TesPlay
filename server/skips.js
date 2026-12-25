const TICKS = 10_000_000;
const OVERRUN = 5;
const list = value => (Array.isArray(value) ? value : value ? [value] : []).filter(entry => entry && typeof entry === 'object');
const number = value => value === undefined || value === null || value === '' ? NaN : Number(value);

export function cleanSkips(segments, duration) {
  const length = Number(duration) > 0 ? Number(duration) : Infinity;
  return segments
    .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && start < length && end <= length + OVERRUN)
    .map(({ kind, start, end }) => ({ kind, start, end: Math.min(end, length) }))
    .sort((a, b) => a.start - b.start)
    .slice(0, 20);
}

export function plexSkips(meta) {
  return cleanSkips(list(meta?.Marker).filter(marker => ['intro', 'credits'].includes(marker.type))
    .map(marker => ({ kind: marker.type, start: number(marker.startTimeOffset) / 1000, end: number(marker.endTimeOffset) / 1000 })), number(meta?.duration) / 1000);
}

export function segmentSkips(data, duration) {
  const kinds = { Intro: 'intro', Outro: 'credits' };
  return cleanSkips(list(data?.Items).filter(segment => Object.hasOwn(kinds, String(segment.Type)))
    .map(segment => ({ kind: kinds[segment.Type], start: number(segment.StartTicks) / TICKS, end: number(segment.EndTicks) / TICKS })), duration);
}

export function chapterSkips(chapters, duration) {
  const at = type => number(list(chapters).find(chapter => chapter.MarkerType === type)?.StartPositionTicks) / TICKS;
  const credits = at('CreditsStart');
  return cleanSkips([
    { kind: 'intro', start: at('IntroStart'), end: at('IntroEnd') },
    ...(credits > 0 ? [{ kind: 'credits', start: credits, end: Number(duration) }] : []),
  ], duration);
}

export async function withinTime(run, milliseconds = 2000) {
  const controller = new AbortController();
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(() => { resolve(null); controller.abort(); }, milliseconds); });
  try { return await Promise.race([Promise.resolve().then(() => run(controller.signal)).catch(() => null), late]); }
  finally { clearTimeout(timer); }
}
