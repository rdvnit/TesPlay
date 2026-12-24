import createModule from '@mediabunny/ac3/wasm';
import { serveAudioDecoding } from './audio-worker-host.js';
import { DolbyDecoder, isDolbyCodec } from './dolby.js';

const loading = createModule();
loading.catch(() => undefined);

serveAudioDecoding({
  async supports(config) {
    await loading;
    return isDolbyCodec(config.codec);
  },
  create: (config, output, error) => new DolbyDecoder(loading, config, output, error),
});
