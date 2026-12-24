import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { createGoogleAuth } from "../server/google-auth.js";
import { createMediaService } from "../server/media.js";
import { createTranscoder } from "../server/transcoder.js";

const TOO_MANY = /too many parts/;
const link = (user) => ({ user: { id: user } });
const segments = (count, prefix = "s") => `#EXTM3U\n${Array.from({ length: count }, (_, i) => `#EXTINF:2,\nhttp://8.8.4.10/${prefix}${i}.ts`).join("\n")}\n`;

function mediaFixture() {
  const service = createMediaService({ getProfileId: () => "profile", getConnection: () => null });
  const ask = (url, user = "a") => new Promise((resolve) => {
    const res = { status() { return this; }, set() { return this; }, setHeader() {}, once() {}, type() { return this; }, locals: {}, send: (text) => resolve({ text }), json: (body) => resolve({ body }) };
    service.handler({ params: { token: url.slice("/api/media/".length) }, query: {}, method: "GET", headers: {}, ...link(user) }, res, (error) => resolve({ error }));
  });
  const playlist = (text, user = "a") => service.register(link(user), null, { hlsText: text });
  return { service, ask, playlist };
}

test("a full account only pushes out its own oldest links, never another account's", async () => {
  const f = mediaFixture();
  const other = f.playlist(segments(2), "b"), first = f.playlist(segments(2));
  const used = f.playlist("#EXTM3U\n#EXTINF:2,\nhttp://127.0.0.1/blocked.ts\n");
  const child = (await f.ask(used)).text.split("\n")[2];
  for (let i = 0; i < 15000; i++) f.service.register(link("a"), null, { url: "http://8.8.4.10/x.ts" });
  assert.match((await f.ask(child)).error.message, /not allowed/);
  for (let i = 0; i < 6000; i++) f.service.register(link("a"), null, { url: "http://8.8.4.10/x.ts" });
  assert.equal((await f.ask(other, "b")).error, undefined);
  assert.equal((await f.ask(first)).error?.status, 404);
  assert.equal((await f.ask(used)).error, undefined, "playing a segment keeps its playlist");
});

test("expired links of idle accounts are removed when another account opens something", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const f = mediaFixture();
  let removed = 0;
  const original = Map.prototype.delete;
  t.mock.method(Map.prototype, "delete", function (key) { if (String(key).startsWith("m_") && this.has(key)) removed++; return original.call(this, key); });
  for (let i = 0; i < 50; i++) f.playlist(segments(1), "idle");
  t.mock.timers.tick(11 * 3600000);
  f.playlist(segments(1), "busy");
  assert.equal(removed, 0);
  t.mock.timers.tick(2 * 3600000);
  f.playlist(segments(1), "busy");
  assert.equal(removed, 50);
});

test("a playlist with too many parts is refused before any link is made, key addresses included", async () => {
  const f = mediaFixture();
  const other = f.playlist(segments(2));
  assert.equal((await f.ask(f.playlist(segments(15000)))).text.match(/^\/api\/media\/m_/gm).length, 15000);
  const keys = `#EXTM3U\n${Array.from({ length: 7600 }, (_, i) => `#EXT-X-KEY:METHOD=AES-128,URI="http://8.8.4.10/k${i}"\n#EXTINF:2,\nhttp://8.8.4.10/s${i}.ts`).join("\n")}\n`;
  for (const text of [segments(15001), keys]) {
    const { error } = await f.ask(f.playlist(text));
    assert.equal(error?.status, 502); assert.match(error.message, TOO_MANY);
  }
  assert.equal((await f.ask(other)).error, undefined);
  const ranges = `#EXTM3U\n${"#EXTINF:2,\n#EXT-X-BYTERANGE:10\nhttp://8.8.4.10/film.ts\n".repeat(16000)}`;
  assert.equal((await f.ask(f.playlist(ranges))).error, undefined, "many parts of one file are one link");
});

async function provider(t, answer) {
  const upstream = http.createServer((req, res) => answer(req, res));
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const original = http.request;
  t.mock.method(http, "request", (url, options, callback) => original(new URL(url.pathname + url.search, `http://127.0.0.1:${upstream.address().port}`), { ...options, lookup: undefined, agent: false }, callback));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
}

test("a fetched playlist with too many parts is refused too", async (t) => {
  await provider(t, (_req, res) => { res.setHeader("Content-Type", "application/vnd.apple.mpegurl"); res.end(segments(15001)); });
  const f = mediaFixture(), app = express();
  app.use((req, _res, next) => { req.user = { id: "a" }; next(); });
  app.get("/api/media/:token", f.service.handler);
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}${f.service.register(link("a"), null, { url: "http://8.8.4.10/film.m3u8", kind: "hls" })}`);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, TOO_MANY);
});

test("server processing keeps the start of a long playlist reachable", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tesplay-relay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffprobe = join(dir, "ffprobe.mjs"), ffmpeg = join(dir, "ffmpeg");
  await writeFile(ffmpeg, "#!/bin/sh\necho ffmpeg\n");
  await writeFile(ffprobe, `#!${process.execPath}
const entry = process.argv.at(-1), text = await (await fetch(entry)).text();
const first = await fetch(text.split("\\n").find((line) => line.startsWith("http"))), again = await fetch(entry);
console.log(JSON.stringify({ format: { format_name: "hls", duration: String(first.status + again.status) }, streams: [{ codec_type: "video", codec_name: "h264" }] }));
`);
  await Promise.all([ffmpeg, ffprobe].map((file) => chmod(file, 0o755)));
  await provider(t, (req, res) => { if (req.url.endsWith(".m3u8")) { res.setHeader("Content-Type", "application/vnd.apple.mpegurl"); res.end(segments(6000)); } else res.end("segment"); });
  const transcoder = createTranscoder({ ffmpeg, ffprobe, scratchDir: dir, probeTimeoutMs: 30000 });
  t.after(() => transcoder.close());
  const result = await transcoder.probe("long", { url: "http://8.8.4.10/film.m3u8" }, { hls: true });
  assert.equal(result.duration, 400, "the first segment and the playlist itself both answer 200");
});

test("server processing refuses a playlist with more parts than it can keep", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tesplay-relay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffprobe = join(dir, "ffprobe.mjs"), ffmpeg = join(dir, "ffmpeg");
  await writeFile(ffmpeg, "#!/bin/sh\necho ffmpeg\n");
  await writeFile(ffprobe, `#!${process.execPath}
const answer = await fetch(process.argv.at(-1)).then((r) => r.status, () => 599);
console.log(JSON.stringify({ format: { format_name: "hls", duration: String(answer) }, streams: [{ codec_type: "video", codec_name: "h264" }] }));
`);
  await Promise.all([ffmpeg, ffprobe].map((file) => chmod(file, 0o755)));
  await provider(t, (_req, res) => { res.setHeader("Content-Type", "application/vnd.apple.mpegurl"); res.end(segments(21000)); });
  const transcoder = createTranscoder({ ffmpeg, ffprobe, scratchDir: dir, probeTimeoutMs: 30000 });
  t.after(() => transcoder.close());
  const result = await transcoder.probe("long", { url: "http://8.8.4.10/film.m3u8" }, { hls: true });
  assert.equal(result.duration, 599);
});

test("one account opening Google sign-in again and again leaves room for the others", async (t) => {
  const saved = process.env.PUBLIC_URL;
  process.env.PUBLIC_URL = "https://media.example.com";
  t.after(() => { if (saved === undefined) delete process.env.PUBLIC_URL; else process.env.PUBLIC_URL = saved; });
  const routes = {}, c = { id: "yt", type: "youtube", config: { clientId: "client", clientSecret: "secret" } };
  createGoogleAuth({ fetchData: async () => ({}), saveConfig() {}, getConnection: () => c })
    .registerRoutes({ get: (path, handler) => { routes[path] = handler; } }, { connection: () => c, route: (fn) => fn });
  const open = async (user) => { let to; await routes["/api/youtube/auth"]({ ...link(user), session: { id: user }, query: {} }, { redirect: (url) => { to = url; } }); return to; };
  for (let i = 0; i < 600; i++) await open("a");
  assert.match(await open("b"), /^https:\/\/accounts\.google\.com\//);
});
