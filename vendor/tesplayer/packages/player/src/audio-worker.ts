import { serveAudioDecoding } from './audio-worker-host.js';

serveAudioDecoding({
  supports: async (config) =>
    (await AudioDecoder.isConfigSupported(config)).supported === true,
  create(config, output, error) {
    const decoder = new AudioDecoder({ output, error });
    decoder.configure(config);
    return {
      get decodeQueueSize() {
        return decoder.decodeQueueSize;
      },
      decode({ data, timestamp, duration, type }) {
        decoder.decode(
          new EncodedAudioChunk({
            data,
            type,
            timestamp: Math.trunc(timestamp * 1e6),
            duration: Math.trunc(duration * 1e6),
          }),
        );
      },
      flush: () => decoder.flush(),
      close: () => {
        decoder.close();
      },
    };
  },
});
