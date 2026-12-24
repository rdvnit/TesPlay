import { DEFAULT_PLAYER_POLICY } from '@canvas-stream-player/contracts';
import { describe, expect, it } from 'vitest';

import { HlsResources } from '../src/hls-resources.js';

const root = 'https://media.example/root.m3u8';
const segmentPlaylist = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nsegment.ts\n';

describe('operation-owned HLS resources', () => {
  it('rebuilds bounded manifests with their status and headers and classifies children', async () => {
    const resources = new HlsResources(DEFAULT_PLAYER_POLICY, () => true);
    resources.registerRoot(root, false);
    const original = new Response(segmentPlaylist, {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/vnd.apple.mpegurl', 'x-marker': 'kept' },
    });
    const validated = await resources.validateResponse(
      original,
      root,
      resources.getResource(root),
    );
    expect(await validated.text()).toBe(segmentPlaylist);
    expect(validated.status).toBe(200);
    expect(validated.statusText).toBe('OK');
    expect(validated.headers.get('x-marker')).toBe('kept');
    expect(resources.getResource('https://media.example/segment.ts')).toEqual({
      kind: 'segment',
      depth: 0,
    });
    expect(resources.liveWindowDurationSeconds).toBe(2);
  });

  it('does not read or replace a classified segment body', async () => {
    const resources = new HlsResources(DEFAULT_PLAYER_POLICY, () => false);
    const response = new Response('segment');
    expect(
      await resources.validateResponse(response, root, { kind: 'segment', depth: 0 }),
    ).toBe(response);
    expect(response.bodyUsed).toBe(false);
  });

  it.each([0, 15, 17])(
    'rejects an AES key of %i bytes with the key-specific fault',
    async (length) => {
      const resources = new HlsResources(DEFAULT_PLAYER_POLICY, () => false);
      await expect(
        resources.validateResponse(new Response(new Uint8Array(length)), root, {
          kind: 'key',
          depth: 0,
        }),
      ).rejects.toMatchObject({ code: 'HLS_KEY_FAILED' });
    },
  );

  it('preserves the bytes of an exact AES-128 key', async () => {
    const resources = new HlsResources(DEFAULT_PLAYER_POLICY, () => false);
    const key = Uint8Array.from({ length: 16 }, (_, index) => index);
    const response = await resources.validateResponse(new Response(key), root, {
      kind: 'key',
      depth: 0,
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(key);
  });

  it('rejects trusted-direct children on another origin before authorizing them', async () => {
    const resources = new HlsResources(DEFAULT_PLAYER_POLICY, () => false);
    resources.registerRoot(root, true);
    await expect(
      resources.validateResponse(
        new Response(
          segmentPlaylist.replace('segment.ts', 'https://foreign.example/segment.ts'),
        ),
        root,
        resources.getResource(root),
      ),
    ).rejects.toMatchObject({ code: 'HLS_MANIFEST_INVALID' });
    expect(resources.getResource('https://foreign.example/segment.ts')).toBeUndefined();
  });

  it('keeps playlist depth and expansion budgets across separately fetched children', async () => {
    const resources = new HlsResources(DEFAULT_PLAYER_POLICY, () => false);
    resources.registerRoot(root, false);
    const variant = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nchild.m3u8\n';
    await expect(
      resources.validateResponse(new Response(variant), root, {
        kind: 'variant',
        depth: 6,
      }),
    ).rejects.toMatchObject({ code: 'HLS_MANIFEST_INVALID' });
    for (let index = 0; index < 31; index++) {
      await resources.validateResponse(
        new Response(variant.replace('child.m3u8', `child-${String(index)}.m3u8`)),
        root,
        resources.getResource(root),
      );
    }
    await expect(
      resources.validateResponse(
        new Response(variant),
        root,
        resources.getResource(root),
      ),
    ).rejects.toMatchObject({ code: 'HLS_MANIFEST_INVALID' });
    expect(resources.getResource('https://media.example/child.m3u8')).toBeUndefined();
  });
});
