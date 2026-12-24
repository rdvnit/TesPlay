import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { createTmdb } from "../server/tmdb.js";
import { titleArtwork, readArtwork } from "../server/title-artwork.js";
import { appFixture } from "./helpers/app-fixture.js";

const KEY = "0123456789abcdef0123456789abcdef";
const film = (id, title, date, votes = 10) => ({ id, title, release_date: date, vote_count: votes, poster_path: `/p${id}.jpg`, backdrop_path: `/b${id}.jpg` });
const reader = (answer) => { const calls = []; return { calls, tmdb: createTmdb({ key: () => KEY, fetchData: async (url) => { calls.push(url.pathname + url.search.replace(/&?api_key=[^&]+/, "")); return answer(url); } }) }; };

test("TMDB art needs a sure match", async () => {
  const { tmdb, calls } = reader((url) => {
    if (url.pathname === "/3/movie/42") return film(42, "Otherwise named", "1990-01-01");
    if (url.pathname === "/3/movie/43") throw new Error("Provider returned HTTP 404.");
    if (url.pathname === "/3/find/tt0903747") return { tv_results: [{ id: 1396, name: "Breaking Bad", poster_path: "/bb.jpg" }] };
    if (url.pathname === "/3/tv/1396/season/2") return { episodes: [{ episode_number: 3, still_path: "/s2e3.jpg" }] };
    const dune = [film(1, "Dune", "2021-09-15", 12000), film(2, "Dune", "1984-12-14", 3000), film(3, "Dune World", "2021-01-01")];
    const year = url.searchParams.get("year"), query = url.searchParams.get("query");
    if (query === "Dune") return { results: year ? dune.filter((x) => x.release_date.startsWith(year)) : dune };
    if (query === "Alone") return { results: [film(9, "Something else", "2000-01-01")] };
    if (query === "Famous") return { results: [film(5, "Famous", "2001-01-01", 5000), film(6, "Famous", "2011-01-01", 3)] };
    return { results: [] };
  });
  const art = (title, more = {}) => tmdb.artwork({ kind: "movie", image: "poster", title, ...more });
  assert.match(await art("Dune", { year: "1984" }), /w500\/p2\.jpg$/);
  assert.match(await art("Dune", { year: "1985" }), /p2\.jpg$/, "a year that is one off still matches");
  assert.equal(await art("Dune"), null, "two well known films with one name are not guessed");
  assert.equal(await art("Dune", { year: "1999" }), null);
  assert.equal(await art("Alone"), null, "a single result with another title is not a match");
  assert.match(await art("Famous"), /p5\.jpg$/);
  assert.match(await art("Lokale titel", { id: "42", image: "backdrop" }), /w1280\/b42\.jpg$/);
  assert.match(await art("Dune", { id: "43", year: "2021" }), /p1\.jpg$/, "an unknown id falls back to the title");
  const before = calls.length;
  await Promise.all([art("Dune", { year: "1984" }), art("Dune", { year: "1984", image: "backdrop" })]);
  assert.equal(calls.length, before, "a known title is not looked up again");
  const show = (image) => tmdb.artwork({ kind: "series", image, title: "Breaking Bad", id: "tt0903747" });
  assert.match(await show("s2e3"), /w780\/s2e3\.jpg$/);
  assert.equal(await show("s2e4"), null);
});

test("TMDB is left alone for a while after it fails, and a failure is not remembered", async () => {
  let down = true, now = 0, calls = 0;
  const tmdb = createTmdb({ key: () => KEY, now: () => now, fetchData: async () => { calls++; if (down) throw new Error("offline"); return { results: [film(1, "Film", "2020-01-01")] }; } });
  const wanted = { kind: "movie", image: "poster", title: "Film", year: "2020" };
  await assert.rejects(tmdb.artwork(wanted));
  await assert.rejects(tmdb.artwork({ ...wanted, title: "Second" }));
  assert.equal(calls, 1);
  down = false; now = 31_000;
  assert.match(await tmdb.artwork(wanted), /p1\.jpg/);
});

test("only films, series and episodes get TMDB links, once", () => {
  const poster = "/api/media/a_abc", base = { id: "1", providerType: "xtream", poster };
  const args = (url) => readArtwork(Object.fromEntries(new URL(url, "http://x").searchParams));
  const page = { items: [{ ...base, type: "movie", title: "Film", year: "2020", tmdb: { id: "7" } }, { ...base, type: "live", title: "News" }, { ...base, type: "movie", title: "Clip", providerType: "drive" },
    { ...base, type: "episode", title: "Pilot", subtitle: "Show", year: "2009", seasonNumber: 1, episodeNumber: 2 }, { ...base, type: "episode", title: "Special", subtitle: "Show", seasonNumber: 0, episodeNumber: 1 },
    { ...base, type: "episode", title: "Pilot", subtitle: "Show", providerType: "plex", seasonNumber: 1, episodeNumber: 2 }, { ...base, type: "movie", title: "Bare", poster: undefined, tmdb: { id: "8" } }, { ...base, type: "movie", title: "Unknown", poster: undefined }] };
  const { items } = titleArtwork(page, true);
  assert.deepEqual(args(items[0].poster), { kind: "movie", image: "poster", title: "Film", year: "2020", id: "7" });
  assert.equal(args(items[0].backdrop).image, "backdrop");
  assert.equal(items[0].tmdb, undefined);
  assert.equal(items[1], page.items[1]); assert.equal(items[2], page.items[2]);
  assert.deepEqual(args(items[3].poster), { kind: "series", image: "s1e2", title: "Show", year: "", id: "" });
  assert.equal(items[4].poster, poster, "specials keep the source's own image");
  assert.equal(args(items[5].poster).image, "poster");
  assert.ok(items[6].poster.startsWith("/api/media/none?")); assert.equal(items[6].backdrop, undefined);
  assert.equal(items[7].poster, undefined, "a title without any image keeps its title tile unless TMDB knows it");
  assert.deepEqual(titleArtwork({ items }, true), { items }, "saved links are not changed twice");
  assert.deepEqual(titleArtwork(page, false).items[0], { ...base, type: "movie", title: "Film", year: "2020" });
  assert.equal(readArtwork({ art: "movie.poster", t: ["a"] }), null);
});

test("an image comes from TMDB first and from the source when TMDB has none or fails", async (t) => {
  let slow = 0, imageStatus = 200; const asked = [];
  const app = await appFixture(t, async (url) => {
    if (url.hostname === "api.themoviedb.org") {
      if (url.pathname === "/3/configuration") return { images: {} };
      if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
      return { results: url.searchParams.get("query") === "The Godfather" ? [film(238, "The Godfather", "1972-03-14")] : [] };
    }
    const action = url.searchParams.get("action");
    if (action === "get_vod_streams") return [
      { stream_id: 1, name: "NL | The Godfather (1972) 4K", category_id: 1, stream_icon: "https://images.example/own.jpg" },
      { stream_id: 2, name: "Home film", category_id: 1, stream_icon: "https://images.example/home.jpg" }, { stream_id: 3, name: "Bare film", category_id: 1, tmdb: "77" }];
    if (action === "get_vod_categories") return [{ category_id: 1, category_name: "Films" }];
    return action ? [] : { user_info: { auth: 1 } };
  }, { dependencies: { requestRemote: async (url, options) => {
    asked.push({ url: String(url), headers: options.headers });
    const body = Buffer.from(String(url)), status = String(url).includes("tmdb.org") ? imageStatus : 200;
    return Object.assign(Readable.from([body]), { statusCode: status, finalUrl: String(url), headers: { "content-type": "image/jpeg", "content-length": String(body.length) } });
  } } });
  const c = (await app.request("/connections", { type: "xtream", name: "IPTV", config: { url: "https://tv.example", username: "u", password: "p" } })).data;
  const id = c.id || c.connection?.id;
  const list = async () => { const r = await app.request(`/catalog?connectionId=${id}&kind=movie`); assert.equal(r.status, 200, r.raw); return Object.fromEntries(r.data.items.map((i) => [i.title, i])); };
  const image = async (url, token) => (await app.request(url.replace(/^\/api/, ""), undefined, "GET", token));
  const plain = await list();
  assert.ok(!plain["The Godfather"].poster.includes("?"), "without a key nothing changes");
  assert.equal((await app.request("/settings/tmdb", { key: KEY }, "PUT")).status, 200);
  slow = 1000;
  const started = Date.now(), items = await list();
  assert.ok(Date.now() - started < 800, "a list never waits for TMDB");
  slow = 0;
  assert.equal((await image(items["The Godfather"].poster)).raw, "https://image.tmdb.org/t/p/w500/p238.jpg");
  assert.equal((await image(items["The Godfather"].backdrop)).raw, "https://image.tmdb.org/t/p/w1280/b238.jpg");
  assert.equal((await image(items["Home film"].poster)).raw, "https://images.example/home.jpg");
  assert.equal((await image(items["Home film"].backdrop)).raw, "https://images.example/home.jpg");
  assert.equal((await image(items["Bare film"].poster)).status, 404);
  assert.equal((await image(items["The Godfather"].poster, app.member([]))).status, 404, "another viewer cannot use the link");
  for (const [route, more] of [["favorites", {}], ["queue", { action: "add" }], ["progress", { seconds: 60, duration: 600 }]]) {
    const saved = await app.request(`/library/${route}`, { item: items["The Godfather"], ...more });
    assert.equal(saved.status, 200, route + saved.raw);
  }
  const bare = await app.request("/library/favorites", { item: items["Bare film"] });
  assert.equal(bare.status, 200, bare.raw);
  const state = (await app.request("/library/state")).data;
  for (const kept of [state.favorites.find((i) => i.id === "1"), state.queue[0], state.progress[0].item]) {
    assert.equal(kept.poster, items["The Godfather"].poster);
    assert.equal((await image(kept.poster)).raw, "https://image.tmdb.org/t/p/w500/p238.jpg");
  }
  assert.equal(state.favorites.find((i) => i.id === "3").poster, items["Bare film"].poster);
  imageStatus = 404;
  const other = await fetch(app.base + items["The Godfather"].poster.replace("t=The+Godfather", "t=The+Godfather%21"), { headers: { cookie: "aperture_session=fixture-owner-token-000000000000000000" } });
  assert.equal(await other.text(), "https://image.tmdb.org/t/p/w500/p238.jpg", "a picture that was already fetched is kept");
  assert.ok(asked.filter((x) => x.url.includes("tmdb.org")).every((x) => !Object.keys(x.headers).length), "nothing private goes to TMDB");
  assert.equal((await app.request("/settings/tmdb", { key: "" }, "PUT")).status, 200);
  assert.equal((await image(items["The Godfather"].poster)).raw, "https://images.example/own.jpg");
});

test("a missing TMDB picture shows the source's own for a short time", async (t) => {
  const app = await appFixture(t, (url) => url.hostname === "api.themoviedb.org" ? url.pathname === "/3/configuration" ? {} : { results: [film(1, "Film", "2020-01-01")] }
    : url.searchParams.get("action") === "get_vod_streams" ? [{ stream_id: 1, name: "Film (2020)", category_id: 1, stream_icon: "https://images.example/own.jpg" }] : url.searchParams.get("action") ? [] : { user_info: { auth: 1 } },
  { dependencies: { requestRemote: async (url) => Object.assign(Readable.from([Buffer.from(String(url))]), { statusCode: String(url).includes("tmdb.org") ? 404 : 200, finalUrl: String(url), headers: { "content-type": "image/jpeg" } }) } });
  const c = (await app.request("/connections", { type: "xtream", name: "IPTV", config: { url: "https://tv.example", username: "u", password: "p" } })).data;
  await app.request("/settings/tmdb", { key: KEY }, "PUT");
  const item = (await app.request(`/catalog?connectionId=${c.id || c.connection?.id}&kind=movie`)).data.items[0];
  const response = await fetch(app.base + item.poster, { headers: { cookie: "aperture_session=fixture-owner-token-000000000000000000" } });
  assert.equal(await response.text(), "https://images.example/own.jpg");
  assert.equal(response.headers.get("cache-control"), "private, max-age=300");
});

test("ids that Plex and Jellyfin know reach the image link", async (t) => {
  const plexCalls = [];
  const app = await appFixture(t, (url) => {
    if (url.hostname === "api.themoviedb.org") return {};
    if (url.hostname === "jelly.example") return { Items: [{ Id: "a".repeat(32), Name: "Lokale film", Type: "Movie", ProductionYear: 2020, ImageTags: { Primary: "p" }, ProviderIds: { Tmdb: "501" } },
      { Id: "c".repeat(32), Name: "Pilot", Type: "Episode", SeriesName: "Show", SeriesId: "b".repeat(32), ParentIndexNumber: 1, IndexNumber: 1, ImageTags: { Primary: "e" }, ProviderIds: { Tmdb: "999" } }], TotalRecordCount: 2 };
    plexCalls.push(url);
    if (url.pathname === "/library/sections") return { MediaContainer: { Directory: [{ key: "1", type: "movie", title: "Films" }] } };
    return { MediaContainer: { totalSize: 1, Metadata: [{ ratingKey: "5", type: "movie", title: "Lokale titel", year: 2019, thumb: "/t", art: "/a", librarySectionID: "1", Guid: [{ id: "imdb://tt1" }, { id: "tmdb://402" }] }] } };
  });
  const add = (type, config) => app.store.saveConnection(app.owner.id, { type, name: type, config });
  const plex = add("plex", { url: "https://plex.example", token: "x" }), jellyfin = add("jellyfin", { url: "https://jelly.example", accessToken: "x", userId: "d".repeat(32) });
  assert.equal((await app.request("/settings/tmdb", { key: KEY }, "PUT")).status, 200);
  const id = (url) => new URL(url, "http://x").searchParams.get("i");
  const hubs = await app.request(`/plex/${plex.id}/hubs?sectionId=1`);
  assert.equal(hubs.status, 200, hubs.raw);
  const film = hubs.data.hubs.flatMap((h) => h.items)[0];
  assert.deepEqual([id(film.poster), id(film.backdrop)], ["402", "402"]);
  assert.ok(plexCalls.some((u) => u.searchParams.get("includeGuids") === "1"));
  const found = await app.request(`/catalog?connectionId=${jellyfin.id}&parentId=jellyfin:movies`), items = found.data.items;
  assert.equal(id(items[0].poster), "501");
  assert.equal(id(items.find((i) => i.type === "episode").poster), null, "an episode's own id is not taken for its series");
});
