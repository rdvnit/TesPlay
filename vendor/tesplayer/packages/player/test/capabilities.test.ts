import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  probeMediaCapabilities,
  probeTrackDecoderCapability,
  probeTrackDecoderConfig,
} from '../src/capabilities.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('track decoder capability probing', () => {
  const video: VideoDecoderConfig = {
    codec: 'avc1.42E01E',
    codedWidth: 640,
    codedHeight: 360,
  };
  const audio: AudioDecoderConfig = {
    codec: 'mp4a.40.2',
    sampleRate: 48_000,
    numberOfChannels: 2,
  };

  it('returns unsupported rather than throwing when APIs are absent', async () => {
    vi.stubGlobal('VideoDecoder', undefined);
    vi.stubGlobal('AudioDecoder', undefined);
    await expect(probeTrackDecoderConfig(video, 'video')).resolves.toBe(false);
    await expect(probeTrackDecoderConfig(audio, 'audio')).resolves.toBe(false);
  });

  it('returns a structured safe result when a browser probe rejects', async () => {
    vi.stubGlobal('VideoDecoder', {
      isConfigSupported: vi
        .fn()
        .mockRejectedValue(
          new Error('bad https://media.test/file?token=CAPABILITY-CANARY'),
        ),
    });
    const result = await probeTrackDecoderCapability(video, 'video');
    expect(result.supported).toBe(false);
    expect(result.error).not.toContain('CAPABILITY-CANARY');
    expect(result.error).not.toContain('?token=');
  });

  it('reflects supported false without throwing', async () => {
    vi.stubGlobal('AudioDecoder', {
      isConfigSupported: vi.fn().mockResolvedValue({ supported: false, config: audio }),
    });
    await expect(probeTrackDecoderConfig(audio, 'audio')).resolves.toBe(false);
  });
});

describe('browser capability probing', () => {
  it('reports Canvas2D when WebGL has claimed its own exclusive context', async () => {
    const contexts: string[][] = [];
    vi.stubGlobal('document', {
      createElement: () => {
        const requests: string[] = [];
        contexts.push(requests);
        let mode: string | null = null;
        return {
          getContext: (requested: string) => {
            requests.push(requested);
            if (mode !== null && mode !== requested) return null;
            mode = requested;
            return requested === 'webgl' ? { getExtension: () => null } : {};
          },
          requestFullscreen: () => undefined,
        };
      },
    });
    vi.stubGlobal('navigator', {
      userAgent: 'capability-test',
      platform: 'test',
      maxTouchPoints: 0,
      hardwareConcurrency: 2,
    });
    vi.stubGlobal('screen', { width: 640, height: 360, colorDepth: 24 });
    vi.stubGlobal('devicePixelRatio', 1);
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('VideoDecoder', undefined);
    vi.stubGlobal('AudioDecoder', undefined);

    const result = await probeMediaCapabilities({ videoConfigs: [], audioConfigs: [] });

    expect(result.canvas2d).toBe(true);
    expect(result.webglRenderer).toBeNull();
    expect(result.webAudio).toBe(false);
    expect(result.fullscreen).toBe(true);
    expect(contexts).toEqual([['2d'], ['webgl']]);
  });
});
