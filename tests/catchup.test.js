import test from "node:test";
import assert from "node:assert/strict";
import { parseCatchupId, catchupAllowed, xtreamStart, xtreamCatchupUrl, m3uCatchup, fillCatchup, m3uCatchupUrl } from "../server/catchup.js";
import { parseM3U } from "../server/providers.js";
import { readFileSync } from "node:fs";
import ts from "typescript";

const load = (path) => "data:text/javascript;base64," + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString("base64");
const { canCatchUp, catchupItem } = await import(load("../src/live-tv.ts"));

const start = Date.UTC(2026, 11, 8, 19, 30) / 1000, end = start + 3600;
const now = Date.UTC(2026, 11, 8, 22, 0);

test("programme ids carry channel, start and end", () => {
  assert.deepEqual(parseCatchupId(`catchup:1234:${start}:${end}`), { channelId: "1234", start, end });
  assert.equal(parseCatchupId(`catchup:1234:${end}:${start}`), null);
  assert.equal(parseCatchupId(`catchup:1234:${start}:${start + 13 * 3600}`), null);
  assert.equal(parseCatchupId("1234"), null);
});

test("only programmes that started, inside the archive, can be replayed", () => {
  assert.ok(catchupAllowed({ start }, 1, now));
  assert.ok(!catchupAllowed({ start }, 0, now));
  assert.ok(!catchupAllowed({ start: now / 1000 + 600 }, 7, now));
  assert.ok(!catchupAllowed({ start: start - 3 * 86400 }, 2, now));
});

test("Xtream timeshift URLs use the panel's time zone and the length in minutes", () => {
  assert.equal(xtreamStart(start, "Europe/Amsterdam"), "2026-12-08:20-30");
  assert.equal(xtreamStart(start, "Not/AZone"), "2026-12-08:19-30");
  assert.equal(xtreamCatchupUrl({ url: "https://tv.example:8080/player_api.php", username: "u", password: "p w" }, "42", { start, end }, "Europe/Amsterdam"),
    "https://tv.example:8080/timeshift/u/p%20w/60/2026-12-08:20-30/42.ts");
});

test("M3U catch-up attributes are read from the playlist", () => {
  const [entry] = parseM3U('#EXTM3U\n#EXTINF:-1 tvg-id="a" catchup="default" catchup-days="3" catchup-source="https://arc.example/a.m3u8?start={utc}&end={utcend}",NL | Ziggo\nhttps://live.example/a.m3u8', "https://p.example/list.m3u");
  assert.deepEqual(entry.catchup, { mode: "default", source: "https://arc.example/a.m3u8?start={utc}&end={utcend}", days: 3 });
  assert.equal(m3uCatchup({ catchup: "default" }), undefined, "default needs a source");
  assert.equal(m3uCatchup({}), undefined);
  assert.equal(m3uCatchupUrl(entry, { start, end }, now), `https://arc.example/a.m3u8?start=${start}&end=${end}`);
});

test("catch-up templates and modes", () => {
  assert.equal(fillCatchup("/${start}-{duration:60}-{Y}{m}{d}{H}{M}-{lutc}", { start, end }, now), `/${start}-60-202612081930-${now / 1000}`);
  const base = { url: "https://live.example/ch/index.m3u8?token=x" };
  assert.equal(m3uCatchupUrl({ ...base, catchup: { mode: "shift" } }, { start, end }, now), `https://live.example/ch/index.m3u8?token=x&utc=${start}&lutc=${now / 1000}`);
  assert.equal(m3uCatchupUrl({ ...base, catchup: { mode: "append", source: "&s={utc}" } }, { start, end }, now), `https://live.example/ch/index.m3u8?token=x&s=${start}`);
  assert.equal(m3uCatchupUrl({ ...base, catchup: { mode: "flussonic" } }, { start, end }, now), `https://live.example/ch/index-${start}-3600.m3u8?token=x`);
});

test("the guide offers past programmes of archive channels as videos", () => {
  const channel = { id: "42", connectionId: "c1", providerType: "xtream", type: "live", title: "NPO 1", source: "IPTV", catchupDays: 2 };
  const programme = { start, end, title: "Journaal" };
  assert.ok(canCatchUp(channel, programme, now / 1000));
  assert.ok(!canCatchUp({ ...channel, catchupDays: undefined }, programme, now / 1000));
  assert.ok(!canCatchUp(channel, { ...programme, start: now / 1000 + 60, end: now / 1000 + 3600 }, now / 1000));
  const item = catchupItem(channel, programme);
  assert.equal(item.type, "video");
  assert.deepEqual(parseCatchupId(item.id), { channelId: "42", start, end });
});
