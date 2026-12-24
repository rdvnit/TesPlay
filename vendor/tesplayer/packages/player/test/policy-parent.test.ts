import { describe, expect, it } from 'vitest';
import { safeDiagnosticValue } from '../src/errors.js';
import { validateHlsPlaylist } from '../src/hls.js';
import { MAX_SUBTITLE_CUES, parseSubtitles, readBoundedText } from '../src/subtitles.js';

describe('parent policy regressions', () => {
  it('allows byte-range metadata between EXTINF and its URI', () => {
    const parsed = validateHlsPlaylist(
      '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\n#EXT-X-BYTERANGE:100@0\nmedia.ts\n#EXTINF:4,\n#EXT-X-BYTERANGE:100@100\nmedia.ts\n#EXT-X-ENDLIST',
    );
    expect(parsed.segmentCount).toBe(2);
  });

  it('rejects unaccounted URI attributes on otherwise recognized tags', () => {
    expect(() =>
      validateHlsPlaylist(
        '#EXTM3U\n#EXT-X-MAP:URI="init.mp4",FUTURE-URI="hidden-resource"',
      ),
    ).toThrow();
  });

  it('rejects oversized static documents instead of silently dropping early cues', () => {
    const text =
      'WEBVTT\n\n' +
      Array.from(
        { length: MAX_SUBTITLE_CUES + 1 },
        (_, index) => `cue-${String(index)}\n00:00.000 --> 00:01.000\ntext`,
      ).join('\n\n');
    expect(() => parseSubtitles(text, 'webvtt')).toThrow();
  });

  it('cancels rejected declared-length bodies', async () => {
    let cancelled = false;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { 'Content-Length': '11' } },
    );
    await expect(readBoundedText(response, 10, 'Subtitle')).rejects.toThrow();
    expect(cancelled).toBe(true);
    expect(response.body?.locked).toBe(false);
  });

  it('does not let never-settling cancellation block rejection or lock release', async () => {
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(11));
        },
        cancel() {
          return new Promise<void>(() => undefined);
        },
      }),
    );
    const outcome = await Promise.race([
      readBoundedText(response, 10, 'Subtitle').then(
        () => 'resolved',
        () => 'rejected',
      ),
      new Promise<string>((resolve) => {
        setTimeout(() => {
          resolve('timed out');
        }, 100);
      }),
    ]);
    expect(outcome).toBe('rejected');
    expect(response.body?.locked).toBe(false);
  });

  it('does not expose arbitrary dependency Error messages through structured diagnostics', () => {
    const output = safeDiagnosticValue(new Error('PRIVATE-DEPENDENCY-CANARY'));
    expect(JSON.stringify(output)).not.toContain('PRIVATE-DEPENDENCY-CANARY');
  });
});
