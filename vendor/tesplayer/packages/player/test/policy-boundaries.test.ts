import { describe, expect, it } from 'vitest';
import { safeDiagnosticValue, safePublicText } from '../src/errors.js';
import { loadSubtitleResource, readBoundedText } from '../src/subtitles.js';

describe('policy sibling-boundary regressions', () => {
  it('does not invoke array accessors while serializing diagnostics', () => {
    let accessed = 0;
    const values: unknown[] = [];
    Object.defineProperty(values, '0', {
      enumerable: true,
      get() {
        accessed++;
        throw new Error('ACCESSOR-CANARY');
      },
    });
    expect(() => safeDiagnosticValue(values)).not.toThrow();
    expect(accessed).toBe(0);
    expect(safeDiagnosticValue(values)).toEqual(['[unavailable]']);
  });

  it('bounds oversized raw diagnostic text before redaction work', () => {
    expect(safePublicText('x'.repeat(5000))).toBe('[bounded]');
  });

  it('requests body cancellation when a subtitle HTTP request fails', async () => {
    let cancelled = false;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
          return new Promise<void>(() => undefined);
        },
      }),
      { status: 503 },
    );
    const fetchFn: typeof fetch = () => Promise.resolve(response);
    await expect(
      loadSubtitleResource(
        'https://fixture.test/cues.vtt',
        'webvtt',
        new AbortController().signal,
        { fetchFn },
      ),
    ).rejects.toMatchObject({
      code: 'DEMUX_FAILED',
      retryable: true,
    });
    expect(cancelled).toBe(true);
    expect(response.body?.locked).toBe(false);
  });

  it('does not misclassify transport TypeErrors as invalid UTF-8', async () => {
    const transportError = new TypeError('synthetic transport termination');
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(transportError);
        },
      }),
    );
    await expect(readBoundedText(response, 1024, 'Subtitle')).rejects.toBe(
      transportError,
    );
    expect(response.body?.locked).toBe(false);
  });
});
