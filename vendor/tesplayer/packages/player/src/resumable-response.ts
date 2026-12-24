import { EngineFault } from './errors.js';

export interface ResumeOptions {
  reopen(offset: number): Promise<Response>;
  canResume(error: unknown): boolean;
}

async function skipBytes(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  count: number,
): Promise<Uint8Array | null> {
  let remaining = count;
  for (;;) {
    const item = await reader.read();
    if (item.done) throw new EngineFault('DEMUX_FAILED', 'Resumed media is shorter');
    if (item.value.byteLength >= remaining) return item.value.subarray(remaining);
    remaining -= item.value.byteLength;
  }
}

export function resumableResponse(response: Response, options: ResumeOptions): Response {
  if (response.body === null) return response;
  let reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  let delivered = 0;
  let cancelled = false;
  const etag = response.headers.get('etag');
  const length = response.headers.get('content-length');

  const resume = async (): Promise<Uint8Array | null> => {
    const next = await options.reopen(delivered);
    const partial = next.status === 206;
    const from = /^bytes (\d+)-/u.exec(next.headers.get('content-range') ?? '')?.[1];
    const same =
      next.ok &&
      next.body !== null &&
      next.headers.get('etag') === etag &&
      (partial
        ? Number(from) === delivered
        : next.headers.get('content-length') === length);
    if (!same || cancelled) {
      await next.body?.cancel().catch(() => undefined);
      throw new EngineFault('DEMUX_FAILED', 'Media changed while reconnecting', {
        retryable: true,
      });
    }
    reader = next.body.getReader();
    return partial || delivered === 0 ? null : skipBytes(reader, delivered);
  };

  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let broken = false;
        for (;;) {
          try {
            const head = broken ? await resume() : null;
            broken = false;
            if (head !== null && head.byteLength > 0) {
              delivered += head.byteLength;
              controller.enqueue(head);
              return;
            }
            const item = await reader.read();
            if (item.done) {
              controller.close();
              return;
            }
            if (item.value.byteLength === 0) continue;
            delivered += item.value.byteLength;
            controller.enqueue(item.value);
            return;
          } catch (error) {
            if (cancelled || error instanceof EngineFault || !options.canResume(error)) {
              controller.error(error);
              return;
            }
            broken = true;
          }
        }
      },
      async cancel(reason) {
        cancelled = true;
        await reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
  const wrapped = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  for (const key of ['url', 'redirected', 'type'] as const)
    Object.defineProperty(wrapped, key, { value: response[key] });
  return wrapped;
}
