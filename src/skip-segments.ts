import type { ScreenPreferences } from './screen-preferences';
import type { SkipSegment } from './types';

export type SkipPreferences = Pick<ScreenPreferences, 'showSkipButtons' | 'sponsorSegments'>;
export type SkipContext = { duration: number; hasNext: boolean; skipped?: ReadonlySet<string> };
export type ActiveSkip = { key: string; kind: SkipSegment['kind']; action: 'seek' | 'next'; to: number; auto: boolean };

const WORTHWHILE_SECONDS = 10;
const kinds = ['intro', 'sponsor', 'credits'] as const;

function joined(segments: readonly SkipSegment[], kind: SkipSegment['kind']) {
  const gap = kind === 'credits' ? WORTHWHILE_SECONDS : 0.5;
  const result: { start: number; end: number }[] = [];
  for (const { start, end } of segments.filter(segment => segment.kind === kind && Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start).sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last && start - last.end <= gap) last.end = Math.max(last.end, end);
    else result.push({ start, end });
  }
  return result;
}

export function activeSkip(segments: readonly SkipSegment[], position: number, preferences: SkipPreferences, { duration, hasNext, skipped }: SkipContext): ActiveSkip | null {
  for (const kind of kinds) {
    if (kind === 'sponsor' ? preferences.sponsorSegments === 'off' : !preferences.showSkipButtons) continue;
    for (const { start, end } of joined(segments, kind)) {
      const key = `${kind}:${start}`;
      if (position < start) break;
      if (kind === 'credits') {
        if (!(duration > 0)) continue;
        if (duration - end <= WORTHWHILE_SECONDS) {
          if (hasNext) return { key, kind, action: 'next', to: duration, auto: false };
          continue;
        }
      }
      if (position < end - 1) return { key, kind, action: 'seek', to: end, auto: kind === 'sponsor' && preferences.sponsorSegments === 'auto' && !skipped?.has(key) };
    }
  }
  return null;
}

export function beforeCredits(segments: readonly SkipSegment[], position: number, preferences: SkipPreferences): boolean {
  const closing = preferences.showSkipButtons ? joined(segments, 'credits').at(-1) : undefined;
  return !!closing && position < closing.start;
}
