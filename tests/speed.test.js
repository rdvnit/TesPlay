import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { registerProviderRoutes } from "../server/providers.js";
import { createMediaService, plexOriginal } from "../server/media.js";

async function serve(t, app) {
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
async function fixture(t, connection, remoteData) {
  const app = express(), registered = [];
  app.use((req, _res, next) => { req.user = { id: "owner" }; req.session = { id: "s" }; next(); });
  registerProviderRoutes(app, {
    getConnection: () => connection, getProfileId: () => "p1",
    media: { register: (_req, _c, resource) => { registered.push(resource); return `/api/media/m_${registered.length}`; },
      playback: (_req, _c, value) => ({ url: value.resource.url, type: value.type }) },
  }, { remoteData });
  const base = await serve(t, app);
  return { registered, get: async (path) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; } };
}

test("Plex pictures are asked for at screen size, other addresses stay as they are", async (t) => {
  const meta = [
    { ratingKey: "12", type: "movie", title: "Orbit", thumb: "/library/metadata/12/thumb/1", art: "/library/metadata/12/art/2" },
    { ratingKey: "13", type: "movie", title: "Elsewhere", thumb: "https://images.example.com/13.jpg" },
  ];
  const f = await fixture(t, { id: "c", type: "plex", name: "Plex", config: { url: "https://plex.example.com:32400", token: "secret" } },
    async () => JSON.stringify({ MediaContainer: { Metadata: meta, totalSize: 2 } }));
  const parent = Buffer.from("/library/sections/1/all").toString("base64url");
  assert.equal((await f.get(`/api/catalog?connectionId=c&parentId=${parent}`)).status, 200);
  const [poster, backdrop, outside] = f.registered.map((r) => new URL(r.url));
  assert.equal(poster.pathname, "/photo/:/transcode");
  assert.deepEqual(Object.fromEntries(poster.searchParams), { url: "/library/metadata/12/thumb/1", width: "400", height: "600", minSize: "1", upscale: "0" });
  assert.equal(backdrop.searchParams.get("width"), "1280");
  assert.equal(poster.href.includes("secret"), false);
  assert.equal(f.registered[0].headers["X-Plex-Token"], "secret");
  assert.equal(outside.href, "https://images.example.com/13.jpg");
});

test("a failing Plex resizer falls back to the original picture", async (t) => {
  const asked = [];
  const requestRemote = async (url) => {
    asked.push(url);
    const { Readable } = await import("node:stream");
    const failed = url.includes("/photo/");
    return Object.assign(Readable.from([Buffer.from("picture")]), { statusCode: failed ? 500 : 200, finalUrl: url, headers: { "content-type": "image/jpeg", "content-length": "7" } });
  };
  const media = createMediaService({ getProfileId: () => "p1" }, { requestRemote });
  const app = express();
  app.use((req, _res, next) => { req.user = { id: "owner" }; req.session = {}; next(); });
  app.get("/link", (req, res) => res.json(media.register(req, null, { kind: "artwork", url: "https://plex.example.com/photo/:/transcode?url=%2Flibrary%2Fmetadata%2F12%2Fthumb%2F1&width=400", headers: {} })));
  app.get("/api/media/:token", media.handler);
  const base = await serve(t, app), link = await (await fetch(`${base}/link`)).json();
  assert.equal(await (await fetch(base + link)).text(), "picture");
  assert.equal(asked[1], "https://plex.example.com/library/metadata/12/thumb/1");
  assert.equal(plexOriginal("https://plex.example.com/photo/:/transcode?url=https%3A%2F%2Fother.example%2Fx"), null);
  assert.equal(plexOriginal("https://example.com/poster.jpg"), null);
});

test("playing an IPTV title reuses the details already loaded, and looks again for a new episode", async (t) => {
  const calls = [], episodes = [{ id: "77", episode_num: 1, container_extension: "mkv" }];
  const f = await fixture(t, { id: "c", type: "xtream", name: "IPTV", config: { url: "https://iptv.example.com", username: "u", password: "p" } }, async (input) => {
    const action = new URL(input).searchParams.get("action");
    calls.push(action);
    return action === "get_vod_info" ? { movie_data: { container_extension: "mp4" }, info: {} } : { info: { name: "Show" }, episodes: { 1: [...episodes] } };
  });
  await f.get("/api/details/file-info?connectionId=c&itemId=5&kind=movie");
  assert.match((await f.get("/api/playback?connectionId=c&itemId=5&kind=movie")).body.url, /\/movie\/u\/p\/5\.mp4$/);
  await f.get("/api/episodes?connectionId=c&itemId=9&kind=series");
  assert.match((await f.get("/api/playback?connectionId=c&itemId=9:77:mkv&kind=episode")).body.url, /\/series\/u\/p\/77\.mkv$/);
  assert.deepEqual(calls, ["get_vod_info", "get_series_info"]);
  episodes.push({ id: "78", episode_num: 2, container_extension: "mp4" });
  assert.match((await f.get("/api/playback?connectionId=c&itemId=9:78:mp4&kind=episode")).body.url, /78\.mp4$/);
  assert.equal(calls.length, 3);
});
