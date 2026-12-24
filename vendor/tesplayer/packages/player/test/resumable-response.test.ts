import { describe, expect, it, vi } from 'vitest';
import { resumableResponse } from '../src/resumable-response.js';

const media = 'abcdefghij';

function broken(text: string, headers: Record<string, string>): Response {
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(new TypeError('network lost'));
        else controller.enqueue(new TextEncoder().encode(text));
        sent = true;
      },
    }),
    { headers },
  );
}

const headers = { 'content-length': '10', etag: '"one"' };

describe('resumableResponse', () => {
  it('continues at the broken byte when ranges are supported', async () => {
    const reopen = vi.fn((offset: number) =>
      Promise.resolve(
        new Response(media.slice(offset), {
          status: 206,
          headers: { etag: '"one"', 'content-range': `bytes ${String(offset)}-9/10` },
        }),
      ),
    );
    const response = resumableResponse(broken('abcd', headers), {
      reopen,
      canResume: () => true,
    });
    expect(await response.text()).toBe(media);
    expect(reopen).toHaveBeenCalledExactlyOnceWith(4);
  });

  it('skips delivered bytes when the server restarts from the beginning', async () => {
    const response = resumableResponse(broken('abcd', headers), {
      reopen: () => Promise.resolve(new Response(media, { headers })),
      canResume: () => true,
    });
    expect(await response.text()).toBe(media);
  });

  it('refuses to join two different files', async () => {
    const response = resumableResponse(broken('abcd', headers), {
      reopen: () =>
        Promise.resolve(new Response(media, { headers: { ...headers, etag: '"two"' } })),
      canResume: () => true,
    });
    await expect(response.text()).rejects.toMatchObject({ code: 'DEMUX_FAILED' });
  });

  it('passes the failure on when waiting is no longer allowed', async () => {
    const reopen = vi.fn();
    const response = resumableResponse(broken('abcd', headers), {
      reopen,
      canResume: () => false,
    });
    await expect(response.text()).rejects.toThrow('network lost');
    expect(reopen).not.toHaveBeenCalled();
  });
});
