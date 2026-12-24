import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import { Input, UrlSource, HLS_FORMATS, EncodedPacketSink } from "mediabunny";
import { addressClass, createMediaService } from "../server/media.js";
import {
  classifyScreen, ffmpegOutputArgs, pickRoute, summarizeProbe,
  validateCapabilities, validateScreenSettings, validateServerPolicy,
} from "../server/processing-policy.js";
import { createProcessing } from "../server/processing.js";
import { createTranscoder, exposePlaylist } from "../server/transcoder.js";

const run = promisify(execFile);
const policy = { serverProcessing: "copy", maxConversions: 1, hardwareAcceleration: "auto" };
const probe = (video, audio = "aac", container = "mp4", extra = {}) => ({
  container, live: false, duration: 600,
  video: video && { codec: video, profile: null, bitDepth: 8, height: 1080, fps: "24/1", ...extra },
  audio: audio ? [{ codec: audio, channels: 2 }] : [],
});

test("screen classification: MCU2 older, MCU3/phones/desktops newer, unknown Tesla keeps browser playback", () => {
  const tesla = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136 Safari/537.36 Tesla/2026.20";
  assert.equal(classifyScreen({ userAgent: tesla, capabilities: { webglRenderer: "ANGLE (Intel, Mesa Intel(R) HD Graphics 505 (APL 3), OpenGL 4.6)" } }).profile, "older");
  assert.equal(classifyScreen({ userAgent: tesla, capabilities: { webglRenderer: "Intel Atom x7 graphics" } }).profile, "older");
  assert.equal(classifyScreen({ userAgent: tesla, capabilities: { webglRenderer: "ANGLE (AMD, AMD Radeon Vega (RAVEN), OpenGL 4.6)" } }).profile, "newer");
  assert.equal(classifyScreen({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" }).profile, "newer");
  const unknown = classifyScreen({ userAgent: tesla });
  assert.equal(unknown.profile, "newer");
  assert.match(unknown.reason, /No device report/);
  assert.equal(classifyScreen({ userAgent: tesla, screenProfile: "older", capabilities: { webglRenderer: "AMD Radeon" } }).profile, "older");
});

test("route picker follows the owner policy and screen preference", () => {
  const older = { profile: "older", route: "auto" }, newer = { profile: "newer", route: "auto" };
  assert.equal(pickRoute({ probe: probe("h264"), screen: older, policy }).route, "browser");
  assert.equal(pickRoute({ probe: probe("h264", "aac", "hls"), screen: older, policy }).route, "browser");
  assert.equal(pickRoute({ probe: probe("h264", "aac", "mpegts"), screen: newer, policy }).route, "browser");
  const remux = pickRoute({ probe: probe("h264", "aac", "matroska"), screen: older, policy });
  assert.deepEqual([remux.route, remux.ffmpegPlan.mode, remux.ffmpegPlan.video, remux.ffmpegPlan.audio], ["server", "copy", "copy", "copy"]);
  for (const codec of ["ac3", "eac3", "dts", "truehd"]) {
    const audio = pickRoute({ probe: probe("h264", codec, "mpegts"), screen: newer, policy });
    assert.deepEqual([audio.route, audio.ffmpegPlan.video, audio.ffmpegPlan.audio], ["server", "copy", "aac"], codec);
  }
  assert.equal(pickRoute({ probe: probe("h264", "ac3"), screen: { ...newer, capabilities: { codecs: { ac3: true } } }, policy }).route, "browser");

  const hevc = probe("hevc");
  assert.equal(pickRoute({ probe: hevc, provider: "plex", screen: newer, policy }).route, "provider");
  const refused = pickRoute({ probe: hevc, screen: newer, policy });
  assert.deepEqual([refused.route, refused.unsupported], ["browser", true]);
  assert.match(refused.reason, /HEVC video is not supported.*conversion is turned off/);
  const convertPolicy = { ...policy, serverProcessing: "convert" };
  assert.deepEqual(pickRoute({ probe: hevc, screen: older, policy: convertPolicy }).ffmpegPlan.video, { codec: "h264", maxHeight: 720, maxFps: 24 });
  assert.deepEqual(pickRoute({ probe: probe("h264", "aac", "mp4", { height: 2160, fps: "60/1" }), screen: newer, policy: convertPolicy }).ffmpegPlan.video, { codec: "h264", maxHeight: 1080, maxFps: 60 });
  assert.equal(pickRoute({ probe: probe("h264", "aac", "mp4", { bitDepth: 10 }), screen: newer, policy: convertPolicy }).ffmpegPlan.mode, "convert");
  assert.equal(pickRoute({ probe: probe("av1"), screen: newer, policy: convertPolicy }).ffmpegPlan.mode, "convert");
  assert.equal(pickRoute({ probe: probe("av1"), screen: { ...newer, capabilities: { codecs: { av1: true } } }, policy: convertPolicy }).route, "browser");
  assert.equal(pickRoute({ probe: hevc, screen: newer, policy: { ...convertPolicy, maxConversions: 0 } }).unsupported, true);

  assert.match(pickRoute({ probe: probe("h264", "ac3"), screen: { ...newer, route: "browser" }, policy }).reason, /set to play in the browser/);
  assert.match(pickRoute({ probe: probe("h264", "ac3"), screen: newer, policy: { ...policy, serverProcessing: "passthrough" } }).reason, /turned off/);
  assert.equal(pickRoute({ probe: probe("h264"), screen: { ...newer, route: "server" }, policy }).route, "server");
  assert.match(pickRoute({ probe: null, screen: newer, policy }).reason, /could not be inspected/);
});

test("settings validation accepts only known fields and values", () => {
  assert.deepEqual(validateServerPolicy({ serverProcessing: "convert" }), { serverProcessing: "convert", maxConversions: 1, hardwareAcceleration: "auto", convertHdr: false });
  for (const bad of [{ convertHdr: "yes" }, {}, { serverProcessing: "always" }, { maxConversions: 1.5 }, { maxConversions: 9 }, { hardwareAcceleration: "on" }, { extra: 1 }, []])
    assert.throws(() => validateServerPolicy(bad), { status: 400 });
  assert.deepEqual(validateScreenSettings({ route: "server" }), { route: "server", screenProfile: "auto", capabilities: null });
  assert.throws(() => validateScreenSettings({ route: "car" }), { status: 400 });
  assert.deepEqual(validateCapabilities({ webglRenderer: "AMD Radeon", codecs: { hevc: false, ac3: true } }), { webglRenderer: "AMD Radeon", codecs: { hevc: false, ac3: true } });
  for (const bad of [{ codecs: { h265: true } }, { codecs: { hevc: "yes" } }, { webglRenderer: "x".repeat(201) }, { webglRenderer: "a\nb" }, { gpu: "x" }])
    assert.throws(() => validateCapabilities(bad), { status: 400 });
});

test("probe summary and ffmpeg arguments", () => {
  const summary = summarizeProbe({ format: { format_name: "mpegts", duration: "N/A" }, streams: [
    { codec_type: "video", codec_name: "hevc", pix_fmt: "yuv420p10le", height: 2160, avg_frame_rate: "0/0", r_frame_rate: "50/1" },
    { codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } },
    { codec_type: "audio", codec_name: "eac3", channels: 6 },
  ] });
  assert.deepEqual(summary, { container: "mpegts", live: true, duration: null,
    video: { codec: "hevc", profile: null, bitDepth: 10, height: 2160, fps: "50/1" }, audio: [{ codec: "eac3", channels: 6 }] });
  assert.equal(summarizeProbe({ format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "12.5" }, streams: [] }).container, "mp4");

  const copy = ffmpegOutputArgs({ mode: "copy", live: false, video: "copy", audio: "aac" });
  assert.deepEqual(copy.slice(copy.indexOf("-c:v"), copy.indexOf("-c:v") + 2), ["-c:v", "copy"]);
  assert.ok(copy.join(" ").includes("-c:a aac -ac 2"));
  assert.ok(copy.join(" ").includes("-hls_segment_type fmp4"));
  assert.ok(copy.join(" ").includes("-hls_list_size 30"));
  const convert = ffmpegOutputArgs({ mode: "convert", live: true, video: { codec: "h264", maxHeight: 720, maxFps: 30 }, audio: "aac" }, { segmentSeconds: 2 }).join(" ");
  assert.match(convert, /scale=-2:'min\(720,ih\)',fps=30,format=yuv420p -c:v libx264 -preset veryfast/);
  assert.match(convert, /-force_key_frames expr:gte\(t,n_forced\*2\)/);
  assert.match(convert, /-hls_list_size 6/);
  assert.match(ffmpegOutputArgs({ mode: "convert", video: { maxHeight: 1080, maxFps: 30 }, audio: "copy" }, { encoder: "h264_vaapi" }).join(" "), /format=nv12,hwupload -c:v h264_vaapi/);
  const hdr = summarizeProbe({ format: { format_name: "matroska,webm", duration: "60" }, streams: [{ codec_type: "video", codec_name: "hevc", pix_fmt: "yuv420p10le", height: 2160, avg_frame_rate: "24/1", color_transfer: "smpte2084" }] });
  assert.equal(pickRoute({ probe: hdr, policy: { ...policy, serverProcessing: "convert" } }).ffmpegPlan.video.hdr, undefined);
  const converted = pickRoute({ probe: hdr, policy: { ...policy, serverProcessing: "convert", convertHdr: true } }).ffmpegPlan;
  assert.match(ffmpegOutputArgs(converted, { tonemap: true }).join(" "), /fps=24,zscale=tin=smpte2084:.*tonemap=tonemap=mobius.*,format=yuv420p -c:v libx264/);
  assert.doesNotMatch(ffmpegOutputArgs(converted).join(" "), /tonemap/);
});

test("VOD playlists are exposed a few segments ahead of the viewer and end only when complete", () => {
  const playlist = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-TARGETDURATION:4", "#EXT-X-MEDIA-SEQUENCE:0", '#EXT-X-MAP:URI="init.mp4"',
    ...Array.from({ length: 8 }, (_, i) => [`#EXTINF:4.000000,`, `seg_${i}.m4s`]).flat(), "#EXT-X-ENDLIST"].join("\n");
  const first = exposePlaylist(playlist, { live: false, fetchedMax: -1 });
  assert.deepEqual(first.match(/seg_\d+/g), ["seg_0", "seg_1"]);
  assert.ok(first.includes('#EXT-X-MAP:URI="init.mp4"'));
  assert.ok(!first.includes("ENDLIST"));
  assert.deepEqual(exposePlaylist(playlist, { live: false, fetchedMax: 2 }).match(/seg_\d+/g), ["seg_0", "seg_1", "seg_2", "seg_3", "seg_4", "seg_5"]);
  assert.ok(exposePlaylist(playlist, { live: false, fetchedMax: 6 }).includes("#EXT-X-ENDLIST"));
  assert.equal(exposePlaylist(playlist, { live: true, fetchedMax: -1 }), playlist);
});

const lan = Object.values(os.networkInterfaces()).flat().find((x) => x && x.family === "IPv4" && !x.internal && addressClass(x.address) === "private")?.address;
const ffmpegAvailable = await run("ffmpeg", ["-version"]).then(() => true, () => false);

async function harness(t, { transcoder = createTranscoder({ scratchDir: path.join(os.tmpdir(), "tesplay-processing-test"), probeTimeoutMs: 30000 }), routeOverride, routes } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "tesplay-processing-"));
  const upstreamHits = [];
  const upstream = express();
  const userAgents = new Set();
  upstream.use((req, _res, next) => { upstreamHits.push(req.path); userAgents.add(String(req.headers["user-agent"])); next(); });
  const upstreamServer = await new Promise((resolve) => { const s = upstream.listen(0, "0.0.0.0", () => resolve(s)); });
  const base = `http://${lan}:${upstreamServer.address().port}`;
  routes?.(upstream, base, directory);
  upstream.use(express.static(directory));
  const ctx = { getProfileId: () => "p1", getConnection: () => null, transcoder };
  const media = createMediaService(ctx);
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE sessions (id TEXT UNIQUE NOT NULL); INSERT INTO sessions VALUES ('s1')");
  const processing = createProcessing({ db, media, transcoder });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: "u1" }; req.session = { id: "s1" }; next(); });
  processing.registerRoutes(app, { requireOwner: (_req, _res, next) => next() });
  app.get("/play", async (req, res, next) => {
    try {
      if (routeOverride) req.query.route = routeOverride;
      res.json(await processing.playback(req, null, { resource: { url: `${base}/${req.query.file}`, allowedPrivateHosts: [lan] }, type: req.query.file.endsWith(".m3u8") ? "hls" : "video", cacheKey: req.query.file, live: req.query.live === "1" }));
    } catch (error) { next(error); }
  });
  app.get("/api/media/:token", media.handler);
  app.post("/api/media/:token/heartbeat", media.heartbeatHandler);
  app.delete("/api/media/:token", media.releaseHandler);
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message, ...(error.code ? { code: error.code } : {}) }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    transcoder.close();
    server.closeAllConnections(); server.close();
    upstreamServer.closeAllConnections(); upstreamServer.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, origin, upstreamHits, userAgents, transcoder, db };
}

test("server copy repackages MPEG-TS with AC-3 into fMP4 HLS that mediabunny reads, then cleans up", { skip: !ffmpegAvailable || !lan, timeout: 90000 }, async (t) => {
  const { directory, origin } = await harness(t);
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "14", "-c:v", "libx264", "-preset", "ultrafast", "-g", "25", "-c:a", "ac3", "-f", "mpegts", path.join(directory, "movie.ts")], { timeout: 30000 });
  const descriptor = await (await fetch(`${origin}/play?file=movie.ts`)).json();
  assert.equal(descriptor.route, "server", descriptor.reason);
  assert.equal(descriptor.type, "hls");
  assert.match(descriptor.reason, /AC3 audio/);
  assert.deepEqual(descriptor.processing, { mode: "copy", startSeconds: 0, durationSeconds: descriptor.processing.durationSeconds });
  assert.ok(descriptor.processing.durationSeconds > 13);
  assert.match(descriptor.url, /^\/api\/media\/m_/);

  const firstPlaylist = await (await fetch(origin + descriptor.url)).text();
  assert.match(firstPlaylist, /#EXT-X-MAP:URI="\/api\/media\/m_[A-Za-z0-9_-]+"/);
  assert.ok((firstPlaylist.match(/#EXTINF/g) || []).length <= 2);
  assert.ok(!firstPlaylist.includes("#EXT-X-ENDLIST"));
  assert.equal((await fetch(`${origin}${descriptor.url}/heartbeat`, { method: "POST" })).status, 200);

  const input = new Input({ source: new UrlSource(origin + descriptor.url), formats: HLS_FORMATS });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
  assert.match(await video.getCodecParameterString(), /^avc1\./);
  assert.equal(await audio.getCodecParameterString(), "mp4a.40.2");
  let last = 0, frames = 0;
  for await (const packet of new EncodedPacketSink(video).packets()) { frames++; last = packet.timestamp; }
  assert.ok(frames >= 340 && last > 13.5, `${frames} frames, last ${last}`);

  const scratch = path.join(os.tmpdir(), "tesplay-processing-test");
  assert.ok((await readdir(scratch)).length >= 1);
  assert.equal((await fetch(origin + descriptor.url, { method: "DELETE" })).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await readdir(scratch), []);
  assert.equal((await fetch(origin + descriptor.url)).status, 404);

  const later = await (await fetch(`${origin}/play?file=movie.ts&start=8`)).json();
  assert.equal(later.processing.startSeconds, 8);
  const rest = new Input({ source: new UrlSource(origin + later.url), formats: HLS_FORMATS });
  let restLast = 0;
  for await (const packet of new EncodedPacketSink(await rest.getPrimaryVideoTrack()).packets()) restLast = packet.timestamp;
  assert.ok(restLast > 4 && restLast < 7.5, `last ${restLast}`);
});

test("live sources use a rolling window and drop old segments", { skip: !ffmpegAvailable || !lan, timeout: 90000 }, async (t) => {
  const { directory, origin } = await harness(t, { routes: (upstream, _base, dir) => upstream.get("/slow.ts", async (_req, res) => {
    const body = await readFile(path.join(dir, "channel.ts"));
    res.type("video/mp2t");
    for (let i = 0; i < 30 && !res.destroyed; i++) {
      res.write(body.subarray(Math.floor(i * body.length / 30), Math.floor((i + 1) * body.length / 30)));
      await new Promise((r) => setTimeout(r, 200));
    }
    res.end();
  }) });
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "30", "-c:v", "libx264", "-preset", "ultrafast", "-g", "25", "-c:a", "eac3", "-f", "mpegts", path.join(directory, "channel.ts")], { timeout: 30000 });
  const descriptor = await (await fetch(`${origin}/play?file=slow.ts&live=1`)).json();
  assert.deepEqual([descriptor.route, descriptor.isLive, descriptor.processing.startSeconds], ["server", true, 0], descriptor.reason);
  const first = await (await fetch(origin + descriptor.url)).text();
  assert.match(first, /#EXT-X-MEDIA-SEQUENCE:0\b/);
  const firstSegment = first.split("\n").find((line) => line.startsWith("/api/media/"));
  let playlist = first;
  for (let i = 0; i < 80 && !playlist.includes("#EXT-X-ENDLIST"); i++) {
    await new Promise((r) => setTimeout(r, 250));
    playlist = await (await fetch(origin + descriptor.url)).text();
  }
  assert.ok(playlist.includes("#EXT-X-ENDLIST"));
  assert.ok((playlist.match(/#EXTINF/g) || []).length <= 10);
  assert.ok(Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(playlist)[1]) > 0);
  assert.equal((await fetch(origin + firstSegment)).status, 404);
});

test("a text/plain playlist is still rewritten, so FFmpeg never contacts the provider itself", { skip: !ffmpegAvailable || !lan, timeout: 60000 }, async (t) => {
  const { directory, origin, userAgents } = await harness(t, { routes: (upstream, base) =>
    upstream.get("/list", (_req, res) => res.type("text/plain").send(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n${base}/part.ts\n#EXT-X-ENDLIST\n`)) });
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "6", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "ac3", "-f", "mpegts", path.join(directory, "part.ts")], { timeout: 30000 });
  const descriptor = await (await fetch(`${origin}/play?file=list`)).json();
  assert.equal(descriptor.route, "server", descriptor.reason);
  const input = new Input({ source: new UrlSource(origin + descriptor.url), formats: HLS_FORMATS });
  for await (const _packet of new EncodedPacketSink(await input.getPrimaryVideoTrack()).packets()) {}
  assert.deepEqual([...userAgents], ["TesPlay/0.2"]);
});

test("passthrough and browser preferences skip probing; uninspectable sources play in the browser", { skip: !ffmpegAvailable || !lan, timeout: 90000 }, async (t) => {
  const probes = [];
  const real = createTranscoder({ scratchDir: path.join(os.tmpdir(), "tesplay-processing-test2"), probeTimeoutMs: 30000 });
  const transcoder = { ...real, probe: (...args) => { probes.push(args[0]); return real.probe(...args); } };
  const { directory, origin, upstreamHits } = await harness(t, { transcoder });
  await writeFile(path.join(directory, "clip.mp4"), "not a video");
  const owner = (body) => fetch(`${origin}/api/processing/policy`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await owner({ serverProcessing: "passthrough" })).status, 200);
  let descriptor = await (await fetch(`${origin}/play?file=clip.mp4`)).json();
  assert.deepEqual([descriptor.route, descriptor.type, probes.length], ["browser", "video", 0]);
  assert.match(descriptor.reason, /turned off/);
  assert.equal((await owner({ serverProcessing: "copy" })).status, 200);
  const screen = await (await fetch(`${origin}/api/processing/screen`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ route: "browser", capabilities: { webglRenderer: "Mesa Intel(R) HD Graphics 505 (APL 3)" } }) })).json();
  assert.deepEqual([screen.route, screen.detectedProfile, screen.effectiveProfile], ["browser", "older", "older"]);
  descriptor = await (await fetch(`${origin}/play?file=clip.mp4`)).json();
  assert.equal(probes.length, 0);
  await fetch(`${origin}/api/processing/screen`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ route: "auto" }) });
  descriptor = await (await fetch(`${origin}/play?file=clip.mp4`)).json();
  assert.deepEqual([descriptor.route, probes.length], ["browser", 1]);
  assert.match(descriptor.reason, /could not be inspected/);
  assert.ok(upstreamHits.includes("/clip.mp4"));
  assert.equal((await owner({ serverProcessing: "sometimes" })).status, 400);
  const status = await (await fetch(`${origin}/api/processing/policy`)).json();
  assert.equal(status.serverProcessing, "copy");
  assert.equal(typeof status.ffmpegAvailable, "boolean");
});

test("the relay refuses playlist children outside HTTP(S) or on restricted networks", { skip: !ffmpegAvailable || !lan, timeout: 30000 }, async (t) => {
  const { directory, origin, upstreamHits } = await harness(t);
  await writeFile(path.join(directory, "evil.m3u8"), [
    "#EXTM3U", "#EXT-X-TARGETDURATION:4", "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXTINF:4,", "file:///etc/passwd",
    "#EXTINF:4,", "http://169.254.169.254/latest/meta-data/x.ts",
    "#EXTINF:4,", "http://127.0.0.1:1/local.ts",
    "#EXT-X-ENDLIST",
  ].join("\n"));
  const descriptor = await (await fetch(`${origin}/play?file=evil.m3u8`)).json();
  assert.equal(descriptor.route, "browser");
  assert.match(descriptor.reason, /could not be inspected/);
  assert.deepEqual(upstreamHits, ["/evil.m3u8"]);
});

test("conversion re-encodes 10-bit video to 8-bit H.264 and a second conversion is busy", { skip: !ffmpegAvailable || !lan, timeout: 90000 }, async (t) => {
  const { directory, origin } = await harness(t, { transcoder: createTranscoder({ scratchDir: path.join(os.tmpdir(), "tesplay-processing-test3"), probeTimeoutMs: 30000 }) });
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "120", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le", "-c:a", "aac", "-f", "mp4", path.join(directory, "tenbit.mp4")], { timeout: 60000 });
  const settings = (body) => fetch(`${origin}/api/processing/policy`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  await settings({ serverProcessing: "copy" });
  const refused = await (await fetch(`${origin}/play?file=tenbit.mp4`)).json();
  assert.deepEqual([refused.route, refused.unsupported], ["browser", true]);
  await settings({ serverProcessing: "convert" });
  const descriptor = await (await fetch(`${origin}/play?file=tenbit.mp4`)).json();
  assert.deepEqual([descriptor.route, descriptor.processing.mode], ["server", "convert"], descriptor.reason);
  const playlist = await (await fetch(origin + descriptor.url)).text();
  const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)[1];
  const segment = playlist.split("\n").find((line) => line.startsWith("/api/media/"));
  const bytes = Buffer.concat(await Promise.all([init, segment].map(async (url) => Buffer.from(await (await fetch(origin + url)).arrayBuffer()))));
  await writeFile(path.join(directory, "converted.mp4"), bytes);
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,pix_fmt,height", "-of", "json", path.join(directory, "converted.mp4")]);
  const [video, audio] = JSON.parse(stdout).streams;
  assert.deepEqual([video.codec_name, video.pix_fmt, video.height, audio.codec_name], ["h264", "yuv420p", 180, "aac"]);
  const busy = await fetch(`${origin}/play?file=tenbit.mp4`);
  assert.equal(busy.status, 503);
  assert.equal((await busy.json()).code, "busy");
  await fetch(origin + descriptor.url, { method: "DELETE" });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await fetch(`${origin}/play?file=tenbit.mp4`)).status, 200);
});

test("processing settings are owner-only for the policy and per session for screens", async (t) => {
  const { createApp } = await import("../server/index.js");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "tesplay-processing-app-"));
  const instance = await createApp({ dataDir, setupToken: "processing-setup", registerProviders: false, quiet: true });
  const server = instance.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => { instance.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await rm(dataDir, { recursive: true, force: true }); });
  const client = (userAgent = "Chrome/136 Tesla/2026.20") => {
    let cookie = "";
    return async (url, body, method = body === undefined ? "GET" : "POST") => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, headers: { cookie, "User-Agent": userAgent, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      if (response.headers.get("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
      return { status: response.status, data: await response.json() };
    };
  };
  const password = "processing fixture password";
  const owner = client();
  await owner("/api/auth/setup", { name: "Owner", username: "processing_owner", password, setupToken: "processing-setup" });
  assert.equal((await owner("/api/processing/policy", { maxConversions: 2 }, "PATCH")).data.maxConversions, 2);
  assert.equal((await owner("/api/processing/policy")).data.serverProcessing, "convert");
  await owner("/api/accounts", { name: "Member", username: "processing_member", password, grants: [] });
  const member = client("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)");
  await member("/api/auth/login", { username: "processing_member", password });
  assert.equal((await member("/api/processing/policy")).status, 403);
  assert.equal((await member("/api/processing/policy", { serverProcessing: "passthrough" }, "PATCH")).status, 403);
  const screen = await member("/api/processing/screen", { route: "server", capabilities: { codecs: { ac3: true } } }, "PATCH");
  assert.deepEqual([screen.status, screen.data.route, screen.data.effectiveProfile], [200, "server", "newer"]);
  const ownerScreen = (await owner("/api/processing/screen")).data;
  assert.equal(ownerScreen.route, "auto");
  assert.match(ownerScreen.profileReason, /No device report/);
  const qr = (await owner("/api/remote/pair", {})).data;
  const phone = client("Safari/605 iPhone");
  assert.equal((await phone("/api/auth/remote/redeem", { code: qr.code, token: qr.token })).status, 200);
  assert.equal((await phone("/api/processing/screen")).status, 403);
  assert.equal((await phone("/api/processing/screen", { route: "browser" }, "PATCH")).status, 403);
  await member("/api/auth/logout", {});
  assert.equal(instance.store.db.prepare("SELECT COUNT(*) AS n FROM screen_processing").get().n, 0);
});
