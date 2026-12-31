TesPlayer engine and contracts vendored from https://github.com/rdvnit/TesPlayer
Revision: dfd05ae757652353aa38ec186569477419c5e15a.
Only the engine and contracts are included; the reference frontend and API are excluded.
UPSTREAM.json records SHA-256 digests for every imported file. After an intended edit, run npm run refresh:player and list the change below.

Local patches (all TesPlay's own; everything else is the v0.2.2 engine):
- End of a growing on-demand playlist. `PlayerEngineOptions.endLiveAtStreamEnd`, off by default. A session loaded as live finishes and emits `ended` once every track has been read to the end. TesPlay sets it for server-repackaged on-demand streams, whose playlist grows until the job finishes. File: packages/player/src/engine.ts.
- Refused codec in diagnostics. Before asking the host for compatibility because the browser refuses a track's codec, the engine writes that codec to `diagnostics.videoCodec` or `diagnostics.audioCodec`, so the host knows which codec the server should convert. File: packages/player/src/engine.ts.
- Packet buffer. Downloaded packets stay in memory ahead of and behind the playhead (`bufferAheadSeconds`, `bufferBehindSeconds`, `maxPacketBufferBytes`). Skips inside that range, pauses, speed changes and audio offset changes keep the stream open. Files: packet-buffer.ts, engine.ts, contracts player.ts.
- Waiting after a stall. When the buffer runs dry, playback waits for `rebufferSeconds` of media, or `repeatRebufferSeconds` if it ran dry in the last minute. In the first 10 seconds it waits for 1 second. File: engine.ts.
- Resumed downloads. A broken download continues at the byte where it stopped, for up to `networkPatienceMs` without a connection. Files: resumable-response.ts, engine.ts.
- Audio decoding in a worker, with the page's own decoder as a fallback. Files: audio-worker.ts, worker-audio-decoder.ts, audio-decode.ts.
- Dolby Digital and Dolby Digital Plus decoding in its own worker, used when the browser refuses AC-3 or E-AC-3, mixed to stereo. If the worker cannot start, the engine asks for compatibility as before. vite.config.ts points `@mediabunny/ac3/wasm` at the package's decoder build. Files: dolby.ts, dolby-worker.ts, ac3-wasm.d.ts, audio-worker-host.ts, worker-audio-decoder.ts, engine.ts.
- Speech and music keep their pitch at other speeds. File: time-stretch.ts.
- Each frame is drawn once, on a screen refresh. Files: canvas-renderer.ts, frame-pacer.ts, engine.ts.
- H.264 restart points in MPEG-TS. Safari's demuxing accepts recovery-point frames as key frames, but its decoder fails on one that arrives without parameter sets. Playback starts at the nearest earlier key frame that carries them, and later ones count as ordinary frames. Files: avc.ts, engine.ts.
- Jumps drop old downloads. A jump outside the buffer in a direct file cancels the downloads of the old position, and picture and sound of the new position are read one after the other, so they share one download. File: engine.ts.
- Changing the audio track of a direct file keeps the file and its packets source open when the address and representation are the same. File: engine.ts.
- A direct file starts its sound, and with it the clock, once half a second of picture and sound is in memory, so it does not stop again right after the first picture. File: engine.ts.
- Codec checks run together instead of one after the other, and `canDecodeAudioInWorker` is exported so the page can warm the worker. Files: capabilities.ts, index.ts.
- Names. The packages are `@tesplay/contracts` and `@tesplay/player`, the engine class is `TesPlayerEngine` and the representation header is `X-TesPlay-Representation-Id`.
- The engine's own test suite is included in packages/player/test.

The engine ports added on 30 Nov 2026 (native audio output, decodable-track fallback and AAC Main relabel, half frame rate, audio waiting for video after a seek, keyframe-aligned seeks, rAF paint pacing, extra stats diagnostics, adaptive quality, parse worker) were removed on 11 Dec 2026: playback went back to this engine because they made quality shift on its own and track lists disagree with the stream.
Run npm run check:player to verify the bundle, and npm run build:player to rebuild dist.
Update using npm run sync:player -- --source /path/to/TesPlayer --revision <full-commit-sha>.
The upstream package metadata is preserved unmodified. The owner-authored copy bundled here is distributed under TesPlay's root LICENSE and NOTICE; third-party terms still apply.
Dependency notices: packages/player/LICENSES.md and public/licenses/.
