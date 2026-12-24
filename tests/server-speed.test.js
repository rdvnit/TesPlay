import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../server/store.js";
import { createProviderCache } from "../server/provider-cache.js";
import { createArtworkCache, createMediaService } from "../server/media.js";
import { appFixture } from "./helpers/app-fixture.js";

test("parallel readers share one provider request and many small answers do not push out a catalogue in use", async () => {
  const cache = createProviderCache(), c = { id: "c", config: Object.freeze({ url: "https://iptv.example" }) };
  let reads = 0;
  const get = async () => { reads++; await new Promise((resolve) => setTimeout(resolve, 5)); return reads; };
  assert.deepEqual(await Promise.all([cache.cached("a", get), cache.cached("a", get)]), [1, 1]);
  const failing = async () => { reads++; throw new Error("offline"); };
  await Promise.all([assert.rejects(cache.cached("b", failing)), assert.rejects(cache.cached("b", failing))]);
  assert.equal(reads, 2);
  assert.equal(await cache.cached("b", async () => "back"), "back");
  const films = [{ stream_id: 1 }];
  await cache.catalogCached(c, "films", async () => films);
  for (let i = 0; i < 700; i++) {
    await cache.cached(`info:${i}`, async () => i);
    if (i % 100 === 0) assert.equal(await cache.catalogCached(c, "films", () => assert.fail("the catalogue in use was dropped")), films);
  }
});

test("artwork links are short, survive a restart, keep old links working and stay with their viewer", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "tesplay-links-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const viewer = { user: { id: "b88a227d-4c1f-4e4b-8341-9e2f5a7c4811" } }, profileId = "a07325cc-2222-4c7a-9f43-0123456789ab";
  const connection = { id: "df6dba62-3161-4e3d-90dc-571602e2dac5", type: "xtream", config: {} };
  const resource = { kind: "artwork", url: "https://images.example/poster.jpg", headers: {}, allowedPrivateHosts: ["10.0.0.9"] };
  const open = () => {
    const store = createStore({ dataDir });
    const media = createMediaService({ sealMedia: store.sealMedia, openMedia: store.openMedia, getProfileId: (req) => req.profileId || profileId, getConnection: () => connection });
    return { store, media, link: media.register(viewer, connection, resource), handler: media.handler };
  };
  const first = open(), other = first.store.sealMedia({ url: "https://images.example/other.jpg" });
  assert.ok(first.link.length < 280, `link has ${first.link.length} characters`);
  assert.notEqual(first.link.slice(14, 30), other.slice(0, 16));
  first.store.close();
  const second = open();
  t.after(() => second.store.close());
  assert.equal(second.link, first.link);
  const guarded = second.media.register(viewer, connection, { ...resource, remoteRoomId: "room" });
  assert.equal(second.store.openMedia(guarded.slice("/api/media/a_".length)).remoteRoomId, "room", "a field the short form does not know is never dropped");
  const answer = (token, req) => new Promise((resolve) => second.handler({ params: { token }, method: "GET", headers: {}, ...req }, { once() {}, setHeader() {}, locals: {} }, resolve));
  const old = `a_${second.store.sealMedia({ ...resource, url: "http://127.0.0.1/x.jpg", userId: viewer.user.id, profileId, connectionId: connection.id, identity: null, expires: null })}`;
  assert.match((await answer(old, viewer)).message, /not allowed/);
  const token = first.link.slice("/api/media/".length);
  assert.equal((await answer(token, { user: { id: "someone-else" } })).status, 404);
  assert.equal((await answer(token, { ...viewer, profileId: "another-profile" })).status, 404);
});

test("the picture cache is bounded, expires and keeps signed-in pictures apart", async () => {
  let now = 0;
  const cache = createArtworkCache({ maxBytes: 25, maxItem: 10, lifetime: 100, now: () => now });
  const keep = async (key, body, length = body.length) => {
    const response = Object.assign(Readable.from([Buffer.from(body)]), { headers: { "content-type": "image/png", "content-length": String(length), "set-cookie": "private" }, finalUrl: key });
    cache.keep(key, response);
    response.resume();
    await new Promise((resolve) => response.once("close", resolve));
  };
  await keep("a", "aaaaaaaaaa"); await keep("b", "bbbbbbbbbb");
  const hit = cache.open("a");
  assert.equal((await hit.toArray()).join(""), "aaaaaaaaaa");
  assert.deepEqual(hit.headers, { "content-type": "image/png", "content-length": "10" });
  await keep("c", "cccccccccc"); await keep("large", "xxxxxxxxxxx"); await keep("cut", "xx", 9);
  assert.deepEqual(["a", "b", "c", "large", "cut"].map((key) => !!cache.open(key)), [true, false, true, false, false]);
  now = 100;
  assert.equal(cache.open("a"), undefined);
  const picture = { url: "https://plex.example/thumb", allowedPrivateHosts: [] };
  assert.notEqual(cache.key({ ...picture, headers: { "X-Plex-Token": "one" } }), cache.key({ ...picture, headers: { "X-Plex-Token": "two" } }));
});

test("prepared catalogues follow a refresh, loaded categories and a kids profile", async (t) => {
  let films = [
    { stream_id: 1, name: "EN | First Film (2001)", category_id: 1, added: "1700000000", stream_icon: "https://images.example/1.jpg" },
    { stream_id: 2, name: "EN | Second Film (2002)", category_id: 2, added: "1800000000" },
    { stream_id: 3, name: "XXX Night", category_id: 1, added: "1750000000", stream_icon: "http://127.0.0.1/3.jpg" },
  ];
  const app = await appFixture(t, (url) => {
    const action = url.searchParams.get("action"), category = url.searchParams.get("category_id");
    if (action === "get_vod_streams") return films.filter((x) => !category || String(x.category_id) === category);
    if (action === "get_vod_categories") return [{ category_id: 1, category_name: "One" }, { category_id: 2, category_name: "Two" }];
    return action ? [] : { user_info: { auth: 1 } };
  });
  const { connection } = (await app.request("/connections", { type: "xtream", name: "IPTV", config: { url: "https://tv.example", username: "u", password: "p" } })).data;
  const page = async (query = "") => (await app.request(`/catalog?connectionId=${connection.id}&kind=movie${query}`)).data;
  const ids = async (query) => (await page(query)).items.map((item) => item.id);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await ids(), ["1", "2", "3"]);
    assert.deepEqual(await ids("&sort=recent"), ["2", "3", "1"]);
    assert.deepEqual(await ids("&sort=recent&artwork=prefer"), ["1"]);
    assert.deepEqual(await ids("&q=FILM&category=2"), ["2"]);
  }
  films = [{ stream_id: 4, name: "Fresh Film", category_id: 2 }, films[0]];
  assert.deepEqual(await ids(), ["1", "2", "3"]);
  assert.deepEqual(await ids("&refresh=1"), ["4", "1"]);
  assert.deepEqual(await ids("&q=film"), ["4", "1"]);
  await app.request(`/connections/${connection.id}`, { config: { loadedCategories: ["movie:1"] } }, "PUT");
  assert.deepEqual(await ids(), ["1"]);
  assert.deepEqual((await page()).categories, [{ id: "movie:1", name: "One", count: 1 }]);
  films = [films[1], { stream_id: 3, name: "XXX Night", category_id: 1 }];
  assert.deepEqual(await ids("&refresh=1"), ["1", "3"]);
  await app.request("/account/household-code", { code: "1234" }, "PUT");
  const { profiles } = (await app.request("/profiles")).data;
  await app.request(`/profiles/${profiles[0].id}`, { hideAdult: true, code: "1234" }, "PATCH");
  assert.deepEqual(await ids(), ["1"]);
});
