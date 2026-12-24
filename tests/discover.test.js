import test from "node:test";
import assert from "node:assert/strict";
import { matchLibrary, titleKey, DISCOVER } from "../server/tmdb.js";
import { appFixture } from "./helpers/app-fixture.js";

const entry = (id, title, year, kind = "movie", tmdbId) => ({ item: { id, connectionId: "c", type: kind, title }, title, year, kind, tmdbId });

test("titles match by TMDB id, then title and year, then a unique title", () => {
  assert.equal(titleKey("The Matrix: Reloaded!"), titleKey("the matrix reloaded"));
  const library = [entry("1", "Dune", "2021", "movie", "438631"), entry("2", "Dune", "1984"), entry("3", "Heat", "1995"), entry("4", "Heat", ""), entry("5", "Up", ""), entry("6", "Severance", "2022", "series")];
  const wanted = [
    { tmdbId: "438631", kind: "movie", title: "Dune: Part One", year: "2021" },
    { tmdbId: "841", kind: "movie", title: "Dune", year: "1984" },
    { tmdbId: "949", kind: "movie", title: "Heat", year: "1995" },
    { tmdbId: "14160", kind: "movie", title: "Up", year: "2009" },
    { tmdbId: "95396", kind: "series", title: "Severance", year: "2022" },
    { tmdbId: "1", kind: "series", title: "Heat", year: "1995" },
    { tmdbId: "2", kind: "movie", title: "Not Here", year: "2020" },
  ];
  assert.deepEqual(matchLibrary(wanted, library).map((i) => i.id), ["1", "2", "3", "5", "6"]);
});

test("every Discover tile has a source", () => {
  assert.ok(DISCOVER.length > 20);
  for (const list of DISCOVER) assert.ok(list.sources.length, list.id);
});

test("Discover shows TMDB lists with only the household's own IPTV titles", async (t) => {
  const tmdbCalls = [];
  const app = await appFixture(t, (url) => {
    if (url.hostname === "api.themoviedb.org") {
      tmdbCalls.push(url.pathname);
      assert.equal(url.searchParams.get("api_key"), "0123456789abcdef0123456789abcdef");
      if (url.pathname === "/3/configuration") return { images: {} };
      if (url.pathname === "/3/movie/top_rated") return url.searchParams.get("page") === "1"
        ? { results: [{ id: 278, title: "The Shawshank Redemption", release_date: "1994-09-23" }, { id: 238, title: "The Godfather", release_date: "1972-03-14" }, { id: 424, title: "Schindler's List", release_date: "1993-12-15" }] }
        : { results: [] };
      throw new Error(`unexpected TMDB ${url.pathname}`);
    }
    const action = url.searchParams.get("action");
    if (action === "get_vod_streams") return [
      { stream_id: 7, name: "NL | The Godfather (1972) 4K", category_id: 1 },
      { stream_id: 8, name: "EN | Schindlers List", category_id: 1, year: "1993", tmdb: "424" },
      { stream_id: 9, name: "Some Other Film", category_id: 1 },
    ];
    if (action === "get_series") return [];
    if (action === "get_vod_categories") return [{ category_id: 1, category_name: "Films" }];
    return { user_info: { auth: 1 } };
  });
  const created = await app.request("/connections", { type: "xtream", name: "IPTV", config: { url: "https://tv.example", username: "u", password: "p" } });
  assert.equal(created.status, 201, created.raw);
  assert.deepEqual((await app.request("/discover")).data.configured, false);
  assert.equal((await app.request("/discover/top-movies")).status, 409, "no key yet");
  assert.equal((await app.request("/settings/tmdb", { key: "nope" }, "PUT")).status, 400);
  const saved = await app.request("/settings/tmdb", { key: "0123456789abcdef0123456789abcdef" }, "PUT");
  assert.equal(saved.status, 200, saved.raw);
  assert.equal(saved.data.configured, true);
  const list = await app.request("/discover/top-movies");
  assert.equal(list.status, 200, list.raw);
  assert.deepEqual(list.data.items.map((i) => [i.id, i.title]), [["7", "The Godfather"], ["8", "Schindlers List"]]);
  assert.ok(!JSON.stringify(list.data).includes("0123456789abcdef"));
  assert.equal((await app.request("/discover/nothing")).status, 404);
  const member = app.member([]);
  assert.equal((await app.request("/settings/tmdb", { key: "" }, "PUT", member)).status, 403);
});

test("a TMDB key is tested before it is saved, and a wrong one keeps the old key", async (t) => {
  const good = "0123456789abcdef0123456789abcdef", bad = "ffffffffffffffffffffffffffffffff";
  const app = await appFixture(t, (url) => {
    if (url.searchParams.get("api_key") !== good) throw new Error("Provider returned HTTP 401.");
    return { images: {} };
  });
  const member = app.member([]);
  assert.equal((await app.request("/settings/tmdb/test", { key: good }, "POST", member)).status, 403);
  assert.deepEqual((await app.request("/settings/tmdb/test", { key: good })).data, { ok: true });
  assert.equal((await app.request("/settings/tmdb")).data.configured, false);
  assert.equal((await app.request("/settings/tmdb", { key: good }, "PUT")).data.keyEnd, "cdef");
  assert.equal((await app.request("/settings/tmdb/test", { key: bad })).status, 400);
  assert.equal((await app.request("/settings/tmdb", { key: bad }, "PUT")).status, 400);
  assert.equal((await app.request("/settings/tmdb")).data.keyEnd, "cdef");
  assert.equal((await app.request("/settings/tmdb", undefined, "GET", member)).data.keyEnd, undefined);
});
