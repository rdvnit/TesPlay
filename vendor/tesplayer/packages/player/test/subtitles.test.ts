import { describe, expect, it, vi } from 'vitest';
import {
  MAX_SUBTITLE_CUES,
  activeCuesAt,
  loadSubtitleResource,
  mergeSubtitleWindowCues,
  parseSubtitles,
  parseTimestamp,
  readBoundedText,
  type SubtitleTimelineState,
} from '../src/subtitles.js';

describe('subtitle timeline', () => {
  it('parses strict WebVTT, timestamp maps, settings, BOM/CRLF, and EOF', () => {
    const cues = parseSubtitles(
      '\uFEFFWEBVTT\r\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:90000\r\n\r\ncue-a\r\n00:00:01.000 --> 00:00:03.000 align:center position:50%\r\n<b>Hello</b> &amp; world',
      'webvtt',
    );
    expect(cues).toEqual([
      { id: 'cue-a', startSeconds: 2, endSeconds: 4, text: 'Hello & world' },
    ]);
    expect(activeCuesAt(cues, 2)).toHaveLength(1);
    expect(activeCuesAt(cues, 4)).toHaveLength(0);
  });

  it('keeps WebVTT and documented SRT compatibility grammars separate', () => {
    expect(parseTimestamp('00:00.000')).toBe(0);
    expect(parseTimestamp('00:59:59.999')).toBe(3599.999);
    expect(
      parseSubtitles('1\r\n00:00:00,000 --> 00:00:01,000\r\nSRT at EOF', 'srt'),
    ).toEqual([{ id: 'srt-1', startSeconds: 0, endSeconds: 1, text: 'SRT at EOF' }]);

    const invalidVtt = [
      '00:00:00,000 --> 00:00:01,000',
      '0:00:00.000 --> 00:00:01.000',
      '00:00:60.000 --> 00:01:01.000',
      '00:00:00.000 -> 00:00:01.000',
      '00:00:00.000 --> 00:00:01.000 unknown:value',
      '00:00:00.000 --> 00:00:01.000 position:100.5%',
      '00:00:00.000 --> 00:00:01.000 size:100.0001%',
      '00:00:00.000 --> 00:00:01.000 line:100.5%',
    ];
    for (const timing of invalidVtt)
      expect(
        () => parseSubtitles(`WEBVTT\n\n${timing}\ntext`, 'webvtt'),
        timing,
      ).toThrow();
    expect(() =>
      parseSubtitles('00:00:00.000 --> 00:00:01.000\nheaderless', 'webvtt'),
    ).toThrow(/header/u);

    for (const timing of [
      '00:00:00.000 --> 00:00:01.000',
      '0:00:00,000 --> 00:00:01,000',
      '00:60:00,000 --> 00:60:01,000',
      '00:00:00,000 --> 00:00:01,000 align:center',
    ])
      expect(() => parseSubtitles(`1\n${timing}\ntext`, 'srt'), timing).toThrow();
    expect(() => parseSubtitles('00:00:00,000 --> 00:00:01,000\ntext', 'srt')).toThrow(
      /block/u,
    );
  });

  it('rejects nonfinite offsets and bounds final epoch-prefixed cue identifiers', () => {
    const cue = 'WEBVTT\n\n00:00.000 --> 00:01.000 position:100% size:100.0%\ntext';
    expect(parseSubtitles(cue, 'webvtt')).toHaveLength(1);
    expect(() => parseSubtitles(cue, 'webvtt', Number.NaN)).toThrow(/offset/u);
    expect(() => parseSubtitles(cue, 'webvtt', Number.POSITIVE_INFINITY)).toThrow(
      /offset/u,
    );

    const timeline: SubtitleTimelineState = {
      epoch: 0,
      discontinuitySequence: null,
      lastUnwrappedMpegTs: null,
    };
    expect(() =>
      parseSubtitles(
        `WEBVTT\n\n${'a'.repeat(254)}\n00:00.000 --> 00:01.000\ntext`,
        'webvtt',
        0,
        timeline,
        0,
      ),
    ).toThrow(/identifier exceeds/u);
  });

  it('bounds UTF-8 cue IDs/text and retains the newest cues', () => {
    expect(() =>
      parseSubtitles(
        `WEBVTT\n\n${'é'.repeat(129)}\n00:00.000 --> 00:01.000\ntext`,
        'webvtt',
      ),
    ).toThrow(/identifier exceeds/u);
    expect(() =>
      parseSubtitles(`WEBVTT\n\n00:00.000 --> 00:01.000\n${'é'.repeat(4097)}`, 'webvtt'),
    ).toThrow(/text exceeds/u);

    const retained = Array.from({ length: MAX_SUBTITLE_CUES }, (_, index) => ({
      id: `old-${String(index)}`,
      startSeconds: index,
      endSeconds: index + 1,
      text: 'old',
    }));
    const merged = mergeSubtitleWindowCues(
      retained,
      [{ id: 'new', startSeconds: 20_000, endSeconds: 20_001, text: 'new' }],
      5000,
    );
    expect(merged).toHaveLength(5001);
    expect(merged.at(-1)?.text).toBe('new');
    expect(merged[0]?.startSeconds).toBe(5000);
  });

  it('rejects invalid UTF-8 and oversized streams while cancelling readers', async () => {
    for (const chunks of [
      [new Uint8Array(8), new Uint8Array(8)],
      [new Uint8Array([0xc3, 0x28])],
    ]) {
      let cancelled = false;
      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
      await expect(readBoundedText(response, 10, 'Subtitle')).rejects.toThrow();
      expect(cancelled).toBe(true);
      expect(response.body?.locked).toBe(false);
    }

    let malformedCancelled = false;
    const malformedLength = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          malformedCancelled = true;
        },
      }),
      { headers: { 'Content-Length': 'not-a-number' } },
    );
    await expect(readBoundedText(malformedLength, 10, 'Subtitle')).rejects.toThrow(
      /invalid content length/u,
    );
    expect(malformedCancelled).toBe(true);
    expect(malformedLength.body?.locked).toBe(false);
  });

  it('loads segmented WebVTT with dedupe and live refresh metadata', async () => {
    const resources = new Map([
      [
        'https://example.test/subs/live',
        '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:2,\na.vtt\n#EXTINF:2,\nb.vtt',
      ],
      [
        'https://example.test/subs/a.vtt',
        'WEBVTT\n\na\n00:00:01.000 --> 00:00:02.000\nA',
      ],
      [
        'https://example.test/subs/b.vtt',
        'WEBVTT\n\nb\n00:00:03.000 --> 00:00:04.000\nB',
      ],
    ]);
    const fetchFn = vi.fn<typeof fetch>((input) => {
      const resourceUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return Promise.resolve(
        new Response(resources.get(resourceUrl), {
          status: resources.has(resourceUrl) ? 200 : 404,
        }),
      );
    });
    const seen = new Set<string>();
    const first = await loadSubtitleResource(
      'https://example.test/subs/live',
      'webvtt',
      new AbortController().signal,
      { fetchFn, seenSegments: seen },
    );
    expect(first.cues.map((cue) => cue.text)).toEqual(['A', 'B']);
    expect(first.live).toBe(true);
    expect(first.refreshMs).toBe(2000);
    const second = await loadSubtitleResource(
      'https://example.test/subs/live',
      'webvtt',
      new AbortController().signal,
      { fetchFn, seenSegments: seen },
    );
    expect(second.cues).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it('marks live segments only after successful parsing and keeps timeline state atomic', async () => {
    const seen = new Set<string>();
    const timeline: SubtitleTimelineState = {
      epoch: 3,
      discontinuitySequence: 8,
      lastUnwrappedMpegTs: 90_000,
    };
    const fetchFn = vi.fn<typeof fetch>((input) => {
      const resourceUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return Promise.resolve(
        new Response(
          resourceUrl.endsWith('/live')
            ? '#EXTM3U\n#EXT-X-DISCONTINUITY-SEQUENCE:9\n#EXTINF:1,\nbad.vtt'
            : 'WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00.000,MPEGTS:180000\n\nbad\nnot a timing line\ntext',
        ),
      );
    });
    await expect(
      loadSubtitleResource(
        'https://example.test/live',
        'webvtt',
        new AbortController().signal,
        { fetchFn, seenSegments: seen, timelineState: timeline },
      ),
    ).rejects.toThrow();
    expect(seen.size).toBe(0);
    expect(timeline).toEqual({
      epoch: 3,
      discontinuitySequence: 8,
      lastUnwrappedMpegTs: 90_000,
    });
  });

  it('bounds identities across more than 1,000 sliding windows with repeated URLs', async () => {
    let sequence = 0;
    const fetchFn = vi.fn<typeof fetch>((input) => {
      const resourceUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (resourceUrl.endsWith('/live')) {
        return Promise.resolve(
          new Response(
            `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:${String(sequence)}\n#EXTINF:1,\nsegment.vtt`,
          ),
        );
      }
      return Promise.resolve(
        new Response(
          `WEBVTT\n\ncue-${String(sequence)}\n00:00.000 --> 00:01.000\n${String(sequence)}`,
        ),
      );
    });
    const seen = new Set<string>();
    let latest = '';
    for (sequence = 0; sequence < 1005; sequence++) {
      const loaded = await loadSubtitleResource(
        'https://example.test/live',
        'webvtt',
        new AbortController().signal,
        {
          fetchFn,
          seenSegments: seen,
          maxRetainedSegmentIdentities: 40,
          windowOverlapSegments: 8,
        },
      );
      latest = loaded.cues.at(-1)?.text ?? latest;
    }
    expect(seen.size).toBeLessThanOrEqual(40);
    expect(latest).toBe('1004');
  });

  it('unwraps 33-bit MPEGTS timestamps and starts explicit discontinuity epochs', () => {
    const timeline: SubtitleTimelineState = {
      epoch: 0,
      discontinuitySequence: null,
      lastUnwrappedMpegTs: null,
    };
    const beforeWrap = parseSubtitles(
      'WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00.000,MPEGTS:8589844592\n\na\n00:00.000 --> 00:01.000\nA',
      'webvtt',
      0,
      timeline,
      4,
    );
    const afterWrap = parseSubtitles(
      'WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00.000,MPEGTS:0\n\nb\n00:00.000 --> 00:01.000\nB',
      'webvtt',
      0,
      timeline,
      4,
    );
    expect(afterWrap[0]?.startSeconds).toBeCloseTo(
      (beforeWrap[0]?.startSeconds ?? 0) + 1,
      6,
    );
    parseSubtitles(
      'WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00.000,MPEGTS:90000\n\nc\n00:00.000 --> 00:01.000\nC',
      'webvtt',
      0,
      timeline,
      5,
    );
    expect(timeline.epoch).toBe(1);
    expect(timeline.discontinuitySequence).toBe(5);

    const noMap = parseSubtitles(
      'WEBVTT\n\nplain\n00:00.000 --> 00:01.000\nNo map',
      'webvtt',
      0,
      timeline,
      6,
    );
    expect(noMap[0]?.id).toBe('e2-plain');
    expect(noMap[0]?.startSeconds).toBe(0);
    expect(timeline).toEqual({
      epoch: 2,
      discontinuitySequence: 6,
      lastUnwrappedMpegTs: null,
    });
  });
});
