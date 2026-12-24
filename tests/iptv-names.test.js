import test from "node:test";
import assert from "node:assert/strict";
import { cleanName, isSeparatorName } from "../server/iptv-names.js";

test("films and series lose provider labels and tags, and keep a bracketed year", () => {
  assert.deepEqual(cleanName("FR | The Matrix (1999) MULTI 4K", "movie"), { title: "The Matrix", year: "1999" });
  assert.deepEqual(cleanName("NL | Dune Part Two (2024) 4K HDR NL", "movie"), { title: "Dune Part Two", year: "2024" });
  assert.deepEqual(cleanName("EN - Breaking Bad (2008)", "series"), { title: "Breaking Bad", year: "2008" });
  assert.equal(cleanName("Mission: Impossible [VOSTFR]", "movie").title, "Mission: Impossible");
});

test("titles that only look like labels stay as written", () => {
  assert.equal(cleanName("Blade Runner 2049", "movie").title, "Blade Runner 2049");
  assert.equal(cleanName("Stephen King's It", "movie").title, "Stephen King's It");
  assert.equal(cleanName("2012", "movie").title, "2012");
  assert.equal(cleanName("BBC: One", "live").title, "BBC: One");
  assert.equal(cleanName("HD", "live").title, "HD");
});

test("live channels keep their quality tag at the end", () => {
  assert.equal(cleanName("FR 4K | C8", "live").title, "C8 4K");
  assert.equal(cleanName("|NL| NPO 1 FHD", "live").title, "NPO 1 FHD");
  assert.equal(cleanName("NL: RTL 4 HD", "live").title, "RTL 4 HD");
  assert.equal(cleanName("[UK] BBC One ᴴᴰ", "live").title, "BBC One HD");
  assert.equal(cleanName("TR ★ Show TV", "live").title, "Show TV");
  assert.equal(cleanName("16K | RTL 7 UHD", "live").title, "RTL 7 16K");
  assert.equal(cleanName("8K | NPO 2", "live").title, "NPO 2 8K");
  assert.equal(cleanName("|NL| [4K] RTL 4 HD", "live").title, "RTL 4 4K");
});

test("separator rows are recognised", () => {
  assert.ok(isSeparatorName("##### FRANCE #####"));
  assert.ok(isSeparatorName("---- NL Sport ----"));
  assert.ok(isSeparatorName("====="));
  assert.ok(!isSeparatorName("#1 Hits"));
  assert.ok(!isSeparatorName("A-Team"));
});

test("saved IPTV items get cleaned names when the library is read", async () => {
  const { cleanStoredNames } = await import("../server/library-routes.js");
  const episode = cleanStoredNames({ providerType: "xtream", type: "episode", title: "[ALL] Truth Be Told (2019) - S01E01 - Monster", subtitle: "[ALL] Truth Be Told (2019)" });
  assert.equal(episode.subtitle, "Truth Be Told");
  assert.equal(episode.title, "Truth Be Told - S01E01 - Monster");
  assert.equal(cleanStoredNames({ providerType: "m3u", type: "movie", title: "NL | The Matrix (1999) MULTI 4K" }).title, "The Matrix");
  const plex = { providerType: "plex", type: "movie", title: "[ALL] Keep Me (2019)" };
  assert.equal(cleanStoredNames(plex), plex);
});

test("Xtream films and series show the provider's 0–10 rating as a star score", async () => {
  const { xtreamRatings } = await import("../server/providers.js");
  assert.deepEqual(xtreamRatings({ rating: "7.4" }), { ratings: [{ source: "score", value: "7.4" }] });
  assert.deepEqual(xtreamRatings({ rating: "0", rating_5based: 4.05 }), { ratings: [{ source: "score", value: "8.1" }] });
  assert.deepEqual(xtreamRatings({ rating: "" }), {});
  assert.deepEqual(xtreamRatings({ rating: "85" }), {});
});

test("TMDB images from IPTV panels are asked for at a sharp size", async () => {
  const { sharperTmdb } = await import("../server/providers.js");
  assert.equal(sharperTmdb("https://image.tmdb.org/t/p/w185/abc.jpg", "w780"), "https://image.tmdb.org/t/p/w780/abc.jpg");
  assert.equal(sharperTmdb("https://image.tmdb.org/t/p/w600_and_h900_bestv2/abc.jpg"), "https://image.tmdb.org/t/p/w600_and_h900_bestv2/abc.jpg");
  assert.equal(sharperTmdb("https://image.tmdb.org/t/p/w1280/abc.jpg", "w780"), "https://image.tmdb.org/t/p/w1280/abc.jpg");
  assert.equal(sharperTmdb("http://panel.example/images/abc.jpg"), "http://panel.example/images/abc.jpg");
  assert.equal(sharperTmdb(undefined), undefined);
});
