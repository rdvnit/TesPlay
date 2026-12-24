import { describe, expect, it } from 'vitest';
import type { EngineFault } from '../src/errors.js';
import {
  MAX_HLS_PLAYLIST_DEPTH,
  selectHlsVariant,
  validateHlsPlaylist,
  type HlsPlaylistBudgetState,
} from '../src/hls.js';

describe('HLS policy', () => {
  it('parses and chooses a capped rendition', () => {
    const result = validateHlsPlaylist(
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360\na\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nb',
    );
    expect(result.master).toBe(true);
    expect(selectHlsVariant(result.variants, null, 360)).toBe(0);
    expect(result.resources).toEqual([
      expect.objectContaining({ uri: 'a', kind: 'variant', tag: 'stream-inf' }),
      expect.objectContaining({ uri: 'b', kind: 'variant', tag: 'stream-inf' }),
    ]);
  });

  it('accounts every supported standard URI-bearing tag', () => {
    const result = validateHlsPlaylist(
      [
        '#EXTM3U',
        '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100,URI="iframe.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="main",URI="audio.m3u8"',
        '#EXT-X-SESSION-DATA:DATA-ID="com.test",URI="data.json"',
        '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="session.key"',
        '#EXT-X-MAP:URI="init.mp4"',
        '#EXT-X-KEY:METHOD=AES-128,URI="segment.key",IV=0x00000000000000000000000000000001',
        '#EXT-X-PART:DURATION=0.5,URI="part.m4s"',
        '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="next.m4s"',
        '#EXT-X-PRELOAD-HINT:TYPE=MAP,URI="next-init.mp4"',
        '#EXT-X-PRELOAD-HINT:TYPE=KEY,URI="next.key"',
        '#EXT-X-RENDITION-REPORT:URI="other.m3u8",LAST-MSN=1',
        '#EXTINF:2,',
        'segment.m4s',
      ].join('\n'),
      20,
      10,
    );
    expect(result.resources.map(({ uri, kind, tag }) => ({ uri, kind, tag }))).toEqual([
      { uri: 'iframe.m3u8', kind: 'variant', tag: 'i-frame-stream-inf' },
      { uri: 'audio.m3u8', kind: 'rendition', tag: 'media' },
      { uri: 'data.json', kind: 'rendition', tag: 'session-data' },
      { uri: 'session.key', kind: 'key', tag: 'session-key' },
      { uri: 'init.mp4', kind: 'map', tag: 'map' },
      { uri: 'segment.key', kind: 'key', tag: 'key' },
      { uri: 'part.m4s', kind: 'segment', tag: 'part' },
      { uri: 'next.m4s', kind: 'segment', tag: 'preload-hint' },
      { uri: 'next-init.mp4', kind: 'map', tag: 'preload-hint' },
      { uri: 'next.key', kind: 'key', tag: 'preload-hint' },
      { uri: 'other.m3u8', kind: 'rendition', tag: 'rendition-report' },
      { uri: 'segment.m4s', kind: 'segment', tag: 'segment' },
    ]);
    const finalSegment = result.segments.at(-1);
    expect(finalSegment?.sequence).toBe(0);
    expect(finalSegment?.discontinuitySequence).toBe(0);
    expect(finalSegment?.encryption?.iv).toBe('0x00000000000000000000000000000001');
  });

  it('accepts ordered segment metadata between EXTINF and URI', () => {
    const parsed = validateHlsPlaylist(
      [
        '#EXTM3U',
        '#EXTINF:4,',
        '#EXT-X-BYTERANGE:100@0',
        '#EXT-X-KEY:METHOD=AES-128,URI="key",IV=0x1',
        '#EXT-X-MAP:URI="init-a.mp4"',
        '#EXT-X-DISCONTINUITY',
        'media.ts',
        '#EXTINF:4,',
        '#EXT-X-BYTERANGE:100',
        '#EXT-X-KEY:METHOD=NONE',
        '#EXT-X-MAP:URI="init-b.mp4"',
        'media.ts',
      ].join('\n'),
    );
    expect(parsed.segments.map((segment) => segment.byteRange)).toEqual([
      { length: 100, offset: 0 },
      { length: 100, offset: 100 },
    ]);
    expect(parsed.segments[0]?.discontinuitySequence).toBe(1);
    expect(parsed.segments[0]?.encryption?.keyUri).toBe('key');
    expect(parsed.segments[1]?.encryption).toBeNull();
    const maps = parsed.resources.filter((resource) => resource.kind === 'map');
    expect(maps.map((resource) => resource.uri)).toEqual(['init-a.mp4', 'init-b.mp4']);
    expect(maps[0]?.encryption?.keyUri).toBe('key');
    expect(maps[1]?.encryption).toBeNull();
  });

  it('rejects unaccounted URI attributes on every supported attribute path', () => {
    for (const line of [
      '#EXT-X-KEY:METHOD=AES-128,URI="key",FUTURE-URI="hidden"',
      '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="key",FUTURE-URI="hidden"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1,FUTURE-URI="hidden"\nchild.m3u8',
      '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="child",FUTURE-URI="hidden"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="a",URI="a",FUTURE-URI="hidden"',
      '#EXT-X-SESSION-DATA:DATA-ID="a",VALUE="a",FUTURE-URI="hidden"',
      '#EXT-X-MAP:URI="init",FUTURE-URI="hidden"',
      '#EXT-X-PART:DURATION=1,URI="part",FUTURE-URI="hidden"',
      '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="part",FUTURE-URI="hidden"',
      '#EXT-X-RENDITION-REPORT:URI="child",FUTURE-URI="hidden"',
    ])
      expect(() => validateHlsPlaylist(`#EXTM3U\n${line}`), line).toThrow(/URI-bearing/u);
  });

  it('rejects malformed, duplicate, unsupported, and unknown URI-bearing attributes', () => {
    for (const playlist of [
      '#EXTM3U\n#EXT-X-MAP:URI="a",URI="b"',
      '#EXTM3U\n#EXT-X-PART:DURATION=1,URI="unterminated',
      '#EXTM3U\n#EXT-X-PRELOAD-HINT:TYPE=PART',
      '#EXTM3U\n#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,URI="captions"',
      '#EXTM3U\n#EXT-X-CONTENT-STEERING:SERVER-URI="steering"',
      '#EXTM3U\n#EXT-X-FUTURE:URI="hidden"',
      '#EXTM3U\norphan.ts',
    ])
      expect(() => validateHlsPlaylist(playlist), playlist).toThrow(
        expect.objectContaining<Partial<EngineFault>>({ code: 'HLS_MANIFEST_INVALID' }),
      );
  });

  it('tracks aggregate encryption separately from active METHOD=NONE state', () => {
    const result = validateHlsPlaylist(
      [
        '#EXTM3U',
        '#EXT-X-KEY:METHOD=AES-128,URI="key"',
        '#EXTINF:2,',
        'encrypted.ts',
        '#EXT-X-KEY:METHOD=NONE',
        '#EXTINF:2,',
        'clear.ts',
      ].join('\n'),
    );
    expect(result.protection).toBe('aes-128');
    expect(result.activeProtection).toBeNull();
    expect(result.segments[0]?.encryption?.keyUri).toBe('key');
    expect(result.segments[1]?.encryption).toBeNull();
  });

  it('accepts 1-to-128-bit identity IVs and rejects malformed or over-width values', () => {
    const short = validateHlsPlaylist(
      '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key",IV=0x1\n#EXTINF:1,\na.ts',
    );
    expect(short.activeProtection?.iv).toBe('0x00000000000000000000000000000001');
    const exact = validateHlsPlaylist(
      '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key",IV=0XABCDEF0123456789ABCDEF0123456789\n#EXTINF:1,\na.ts',
    );
    expect(exact.activeProtection?.iv).toBe('0xABCDEF0123456789ABCDEF0123456789');

    for (const declaration of [
      'METHOD=AES-128,URI="key",IV=0x',
      'METHOD=AES-128,URI="key",IV=0x100000000000000000000000000000000',
      'METHOD=AES-128,URI="key",IV=not-an-iv',
    ])
      expect(() => validateHlsPlaylist(`#EXTM3U\n#EXT-X-KEY:${declaration}`)).toThrow(
        expect.objectContaining<Partial<EngineFault>>({ code: 'HLS_MANIFEST_INVALID' }),
      );

    expect(() =>
      validateHlsPlaylist(
        '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXT-X-MAP:URI="init.mp4"',
      ),
    ).toThrow(/requires an IV/u);

    const canary = 'METHOD-CANARY';
    try {
      validateHlsPlaylist(
        `#EXTM3U\n#EXT-X-KEY:METHOD=${canary},KEYFORMAT="FORMAT-CANARY",URI="key"`,
      );
      throw new Error('expected protection rejection');
    } catch (error) {
      const fault = error as EngineFault;
      expect(fault.code).toBe('PROTECTION_UNSUPPORTED');
      expect(fault.message).not.toContain(canary);
      expect(fault.safeCause).toBeNull();
    }
    expect(() =>
      validateHlsPlaylist(
        '#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=NONE\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchild',
      ),
    ).toThrow(
      expect.objectContaining<Partial<EngineFault>>({ code: 'PROTECTION_UNSUPPORTED' }),
    );
  });

  it('uses distinct resource, segment, key, variant, and generation budgets', () => {
    const state: HlsPlaylistBudgetState = {
      playlists: 0,
      resources: 0,
      segments: 0,
      keyUris: new Set<string>(),
    };
    const playlist = [
      '#EXTM3U',
      '#EXT-X-MEDIA-SEQUENCE:7',
      '#EXT-X-DISCONTINUITY-SEQUENCE:3',
      '#EXTINF:2,',
      'a.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:2,',
      'b.ts',
    ].join('\n');
    const first = validateHlsPlaylist(playlist, 10, 10, {
      state,
      maxPlaylists: 2,
      maxResources: 4,
      maxSegments: 4,
    });
    expect(
      first.segments.map(({ sequence, discontinuitySequence }) => ({
        sequence,
        discontinuitySequence,
      })),
    ).toEqual([
      { sequence: 7, discontinuitySequence: 3 },
      { sequence: 8, discontinuitySequence: 4 },
    ]);
    validateHlsPlaylist('#EXTM3U\n#EXTINF:1,\nc.ts', 10, 10, {
      state,
      maxPlaylists: 2,
      maxResources: 4,
      maxSegments: 4,
    });
    expect(state).toMatchObject({ playlists: 2, resources: 3, segments: 3 });
    expect(() =>
      validateHlsPlaylist('#EXTM3U', 10, 10, {
        state,
        maxPlaylists: 2,
        maxResources: 4,
        maxSegments: 4,
      }),
    ).toThrow(/generation limit/u);
    expect(first.support.maxPlaylistDepth).toBe(MAX_HLS_PLAYLIST_DEPTH);
  });

  it('replaces stable live snapshots across 1,000 refreshes and commits active state atomically', () => {
    const state: HlsPlaylistBudgetState = {
      playlists: 0,
      resources: 0,
      segments: 0,
      keyUris: new Set<string>(),
      playlistSnapshots: new Map(),
      validationAttempts: 0,
      validatedBytes: 0,
    };
    const limits = {
      state,
      playlistIdentity: 'live-main',
      maxPlaylists: 2,
      maxResources: 10,
      maxSegments: 20,
      maxActiveSegments: 4,
      maxValidationAttempts: 1100,
      maxTotalPlaylistBytes: 1_000_000,
    } as const;
    let latest = validateHlsPlaylist('#EXTM3U', 10, 4, limits);
    expect(latest.resources).toHaveLength(0);
    for (let refresh = 0; refresh < 1005; refresh++) {
      latest = validateHlsPlaylist(
        [
          '#EXTM3U',
          `#EXT-X-MEDIA-SEQUENCE:${String(refresh)}`,
          `#EXT-X-KEY:METHOD=AES-128,URI="key-${String(refresh)}",IV=0x1`,
          `#EXT-X-MAP:URI="init-${String(refresh)}.mp4"`,
          '#EXTINF:1,',
          `segment-${String(refresh)}.m4s`,
        ].join('\n'),
        10,
        4,
        limits,
      );
    }
    expect(state).toMatchObject({ playlists: 1, resources: 3, segments: 1 });
    expect(state.keyUris).toEqual(new Set(['key-1004']));
    expect(latest.resources.map(({ kind }) => kind)).toEqual(['key', 'map', 'segment']);
    expect(latest.support.generationValidationAttempts).toBe(1006);

    validateHlsPlaylist(
      '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="retained-key",IV=0x2\n#EXTINF:1,\nother.ts',
      10,
      4,
      { ...limits, playlistIdentity: 'other' },
    );
    expect(state.keyUris).toEqual(new Set(['key-1004', 'retained-key']));

    const snapshotKeys = (): string[] => [...(state.playlistSnapshots?.keys() ?? [])];
    const activeBeforeFailure = {
      playlists: state.playlists,
      resources: state.resources,
      segments: state.segments,
      keys: [...state.keyUris],
      snapshots: snapshotKeys(),
      attempts: state.validationAttempts,
    };
    expect(() =>
      validateHlsPlaylist('#EXTM3U\n#EXT-X-MAP:URI="a",URI="b"', 10, 4, {
        ...limits,
        playlistIdentity: 'live-main',
      }),
    ).toThrow();
    expect({
      playlists: state.playlists,
      resources: state.resources,
      segments: state.segments,
      keys: [...state.keyUris],
      snapshots: snapshotKeys(),
    }).toEqual({
      playlists: activeBeforeFailure.playlists,
      resources: activeBeforeFailure.resources,
      segments: activeBeforeFailure.segments,
      keys: activeBeforeFailure.keys,
      snapshots: activeBeforeFailure.snapshots,
    });
    expect(state.validationAttempts).toBe((activeBeforeFailure.attempts ?? 0) + 1);

    expect(() =>
      validateHlsPlaylist('#EXTM3U\n#EXTINF:1,\nthird.ts', 10, 4, {
        ...limits,
        playlistIdentity: 'third',
      }),
    ).toThrow(/active snapshot limit/u);
    expect(state.playlistSnapshots?.has('third')).toBe(false);

    validateHlsPlaylist('#EXTM3U\n#EXTINF:1,\nclear.ts', 10, 4, {
      ...limits,
      playlistIdentity: 'live-main',
      retirePlaylistIdentities: ['other'],
    });
    expect(state.playlists).toBe(1);
    expect(state.keyUris.size).toBe(0);
  });
});
