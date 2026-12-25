import test from "node:test";
import assert from "node:assert/strict";
import { srtToVtt } from "../server/opensubtitles.js";
import { appFixture } from "./helpers/app-fixture.js";

test("SRT becomes WebVTT", () => {
  const srt = "﻿1\r\n00:00:01,000 --> 00:00:02,500\r\n{\\an8}<i>Hello</i>\r\n<font color=\"red\">there</font>\r\n\r\n"
    + "2\r\nnot a timing line\r\nskipped\r\n\r\n"
    + "3\n0:01:02,5 --> 0:01:04,25 X1:10 X2:20\nTwo\n<b>lines</b>\n\n\n\n"
    + "4\n00:00:09,000 --> 00:00:10,000\n{\\an8}\n";
  assert.equal(srtToVtt(srt), "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<i>Hello</i>\nthere\n\n00:01:02.500 --> 00:01:04.250\nTwo\n<b>lines</b>\n");
  assert.equal(srtToVtt("WEBVTT\n\nNOTE hi\n\nid\n00:05.000 --> 00:06.000\nShort clock"), "WEBVTT\n\n00:00:05.000 --> 00:00:06.000\nShort clock\n");
  assert.equal(srtToVtt("no cues here"), "");
});

const KEY = "abcdefghijklmnopqrstuvwxyz012345";
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fixture(t, handler) {
  const calls = [];
  const opensubtitlesFetch = async (url, init) => { calls.push({ url: new URL(url), init }); return handler(new URL(url), init); };
  const app = await appFixture(t, (url) => {
    if (url.hostname === "dl.opensubtitles.example") return "1\n00:00:01,000 --> 00:00:02,000\nHi\n";
    throw new Error(`unexpected ${url}`);
  }, { dependencies: { opensubtitlesFetch } });
  return { app, calls };
}

test("online subtitles: settings, search, download with cache, quota", async (t) => {
  let quota = false;
  const { app, calls } = await fixture(t, (url, init) => {
    assert.equal(init.headers["Api-Key"], KEY);
    assert.match(init.headers["User-Agent"], /^TesPlay v/);
    if (url.pathname === "/api/v1/subtitles") return json(200, { data: [
      { attributes: { language: "en", release: "Film.2020.1080p", download_count: 900, files: [{ file_id: 11 }] } },
      { attributes: { language: "nl", release: "Film.2020.NL", download_count: 5, hearing_impaired: true, uploader: { name: "u" }, files: [{ file_id: 12 }] } },
      { attributes: { language: "nl", release: "Film.2020.NL.2", download_count: 50, files: [{ file_id: 13 }] } },
      { attributes: { language: "en", files: [] } },
    ] });
    if (url.pathname === "/api/v1/download") return quota
      ? json(406, { message: "quota", reset_time: "7 hours and 40 minutes" })
      : json(200, { link: "https://dl.opensubtitles.example/f.srt", remaining: 4 });
    throw new Error(`unexpected ${url}`);
  });
  const notYet = await app.request("/subtitles/online?type=movie&title=Film");
  assert.equal(notYet.status, 409);
  assert.match(notYet.data.error, /Settings → Online services/);
  const someone = app.member([]);
  assert.equal((await app.request("/settings/opensubtitles", { key: KEY }, "PUT", someone)).status, 403);
  assert.equal((await app.request("/settings/opensubtitles", { key: "x" }, "PUT")).status, 400);
  const saved = await app.request("/settings/opensubtitles", { key: KEY, languages: "nl,en" }, "PUT");
  assert.equal(saved.status, 200, saved.raw);
  assert.deepEqual(saved.data, { configured: true, hasAccount: false, languages: ["nl", "en"], keyEnd: "2345" });

  const member = await app.request("/settings/opensubtitles", undefined, "GET", someone);
  assert.deepEqual(member.data, { configured: true, hasAccount: false, languages: ["nl", "en"] }, "only the owner sees part of the key");
  calls.length = 0;

  const found = await app.request("/subtitles/online?type=movie&title=Film&year=2020");
  assert.equal(found.status, 200, found.raw);
  assert.deepEqual(found.data.map((s) => s.fileId), [13, 12, 11]);
  const search = calls.find((c) => c.url.pathname === "/api/v1/subtitles").url;
  assert.equal(search.search, "?languages=en%2Cnl&query=film&type=movie&year=2020");
  await app.request("/subtitles/online?type=movie&title=Film&year=2020");
  assert.equal(calls.filter((c) => c.url.pathname === "/api/v1/subtitles").length, 1, "search is cached");

  await app.request("/subtitles/online?type=episode&title=Show&season=2&episode=3&imdbId=tt0012345");
  const episode = calls.filter((c) => c.url.pathname === "/api/v1/subtitles").at(-1).url;
  assert.equal(episode.search, "?episode_number=3&languages=en%2Cnl&parent_imdb_id=12345&season_number=2&type=episode");

  const vtt = await app.request("/subtitles/online/download", { fileId: 13 });
  assert.equal(vtt.status, 200, vtt.raw);
  assert.equal(vtt.raw, "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n");
  quota = true;
  const again = await app.request("/subtitles/online/download", { fileId: 13 });
  assert.equal(again.raw, vtt.raw, "cached file, no second download");
  assert.equal(calls.filter((c) => c.url.pathname === "/api/v1/download").length, 1);

  const limited = await app.request("/subtitles/online/download", { fileId: 12 });
  assert.equal(limited.status, 429);
  assert.match(limited.data.error, /limit.*7 hours and 40 minutes/);
  assert.equal((await app.request("/subtitles/online/download", { fileId: "../x" })).status, 400);

  for (const r of [saved, found, vtt, limited, await app.request("/settings/opensubtitles")]) assert.ok(!r.raw.includes(KEY));
});

test("online subtitles: a rejected key is not saved, a network error keeps it", async (t) => {
  let mode = "reject";
  const { app } = await fixture(t, () => mode === "reject" ? json(401, { message: "bad key" }) : Promise.reject(new Error("offline")));
  const rejected = await app.request("/settings/opensubtitles", { key: KEY }, "PUT");
  assert.equal(rejected.status, 400);
  assert.equal((await app.request("/settings/opensubtitles")).data.configured, false);
  mode = "offline";
  const kept = await app.request("/settings/opensubtitles", { key: KEY }, "PUT");
  assert.equal(kept.data.configured, true);
  const down = await app.request("/subtitles/online?type=movie&title=Film");
  assert.equal(down.status, 502);
  assert.match(down.data.error, /not responding/);
});

test("online subtitles: an account logs in once and downloads on its own API host", async (t) => {
  let logins = 0, loginStatus = 200, tokenValid = true;
  const { app, calls } = await fixture(t, (url, init) => {
    if (url.pathname === "/api/v1/subtitles") return json(200, {});
    if (url.pathname === "/api/v1/login") { logins++; return loginStatus === 200 ? json(200, { token: `tok${logins}`, base_url: "vip-api.opensubtitles.com", user: {} }) : json(loginStatus, {}); }
    if (url.pathname === "/api/v1/download") {
      if (init.headers.Authorization && !tokenValid) return json(401, {});
      return json(200, { link: "https://dl.opensubtitles.example/f.srt", remaining: 90 });
    }
    throw new Error(`unexpected ${url}`);
  });
  const saved = await app.request("/settings/opensubtitles", { key: KEY, username: "me", password: "secret-pass" }, "PUT");
  assert.equal(saved.data.hasAccount, true, saved.raw);
  assert.ok(!saved.raw.includes("secret-pass"));
  logins = 0;
  for (const fileId of [1, 2]) assert.equal((await app.request("/subtitles/online/download", { fileId })).status, 200);
  const downloads = calls.filter((c) => c.url.pathname === "/api/v1/download");
  assert.equal(logins, 1);
  assert.deepEqual(downloads.map((c) => [c.url.hostname, c.init.headers.Authorization]), [["vip-api.opensubtitles.com", "Bearer tok1"], ["vip-api.opensubtitles.com", "Bearer tok1"]]);

  tokenValid = false;
  loginStatus = 401;
  assert.equal((await app.request("/subtitles/online/download", { fileId: 3 })).status, 200);
  const last = calls.filter((c) => c.url.pathname === "/api/v1/download").at(-1);
  assert.equal(last.url.hostname, "api.opensubtitles.com");
  assert.equal(last.init.headers.Authorization, undefined);
  assert.equal((await app.request("/subtitles/online/download", { fileId: 4 })).status, 200);
  assert.equal(logins, 2, "rejected credentials are not retried");
});

test("online subtitles: testing a key or account saves nothing and reports every failure", async (t) => {
  const other = "zyxwvutsrqponmlkjihgfedcba987654";
  let down = false, logins = 0;
  const { app, calls } = await fixture(t, (url, init) => {
    if (down) throw new Error("offline");
    if (![KEY, other].includes(init.headers["Api-Key"])) return json(403, { message: "You cannot consume this service" });
    if (url.pathname === "/api/v1/login") { logins++; return JSON.parse(init.body).password === "right" ? json(200, { token: "t" }) : json(401, {}); }
    return json(200, { data: [] });
  });
  const check = (body, as) => app.request("/settings/opensubtitles/test", body, "POST", as);
  const save = (body) => app.request("/settings/opensubtitles", body, "PUT");
  assert.equal((await check({ key: KEY }, app.member([]))).status, 403);
  assert.deepEqual((await check({ key: KEY })).data, { ok: true });
  assert.equal((await app.request("/settings/opensubtitles")).data.configured, false);
  const tested = calls.length;
  assert.equal((await save({ key: KEY })).data.keyEnd, "2345");
  assert.equal(calls.length, tested, "a key that was just tested is not checked again");

  const wrong = await check({ key: "wrongwrongwrongwrong" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /did not accept this key/);
  assert.equal((await check({ username: "me", password: "wrong" })).status, 400);
  assert.equal((await check({ username: "me", password: "right" })).status, 200);
  const account = await save({ username: "me", password: "right" });
  assert.equal(account.data.username, "me");
  assert.equal(logins, 2, "one sign-in for each test, none for the save");
  down = true;
  assert.equal((await check({ key: other })).status, 502, "no answer is not a pass");
  assert.equal((await app.request("/settings/opensubtitles")).data.keyEnd, "2345");
});
