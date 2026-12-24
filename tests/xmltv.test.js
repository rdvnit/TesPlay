import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { parseXmltv, xmltvTime, m3uGuideUrls, channelKey, createGuideCache } from "../server/xmltv.js";

const now = Date.UTC(2026, 11, 8, 20, 0);
const guide = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="NPO1.nl"><display-name>NPO 1 HD</display-name></channel>
  <channel id="rtl4.nl"><display-name>RTL 4</display-name></channel>
  <programme start="20261208200000 +0100" stop="20261208213000 +0100" channel="NPO1.nl">
    <title lang="nl">NOS Journaal</title><desc>Nieuws &amp; weer</desc>
  </programme>
  <programme start="20261208213000 +0100" stop="20261208220000 +0100" channel="NPO1.nl"><title><![CDATA[Op1]]></title></programme>
  <programme start="20261108200000 +0100" stop="20261108210000 +0100" channel="NPO1.nl"><title>Too old</title></programme>
  <programme start="20261208190000 +0000" stop="20261208200000 +0000" channel="rtl4.nl"><title>RTL Nieuws</title></programme>
</tv>`;
const stream = (bytes) => Readable.from(Array.from({ length: Math.ceil(bytes.length / 37) }, (_, i) => bytes.subarray(i * 37, i * 37 + 37)));

test("XMLTV times carry their zone", () => {
  assert.equal(xmltvTime("20261208213000 +0100"), Date.UTC(2026, 11, 8, 20, 30));
  assert.equal(xmltvTime("20261208213000"), Date.UTC(2026, 11, 8, 21, 30));
  assert.ok(Number.isNaN(xmltvTime("tonight")));
});

test("a guide is read in chunks, plain or gzipped, keeping programmes near now", async () => {
  for (const bytes of [Buffer.from(guide), gzipSync(Buffer.from(guide))]) {
    const parsed = await parseXmltv(stream(bytes), now);
    const npo = parsed.programmes.get("npo1.nl");
    assert.deepEqual(npo.map((p) => p.title), ["NOS Journaal", "Op1"]);
    assert.equal(npo[0].description, "Nieuws & weer");
    assert.equal(npo[0].start, Date.UTC(2026, 11, 8, 19, 0));
    assert.equal(parsed.names.get(channelKey("NPO 1")), "npo1.nl");
  }
});

test("playlists name their guide in the header", () => {
  assert.deepEqual(m3uGuideUrls('#EXTM3U url-tvg="https://a.example/epg.xml.gz,https://b.example/x.xml" refresh="3600"\n#EXTINF:-1,One\nhttp://x/1'),
    ["https://a.example/epg.xml.gz", "https://b.example/x.xml"]);
  assert.deepEqual(m3uGuideUrls('#EXTM3U x-tvg-url="https://c.example/g.xml"'), ["https://c.example/g.xml"]);
  assert.deepEqual(m3uGuideUrls("#EXTINF:-1,One"), []);
});

test("channels find their guide by id, then by name, and a failing guide falls through", async () => {
  let opened = 0;
  const cache = createGuideCache({
    now: () => now,
    open: async (url) => { opened++; if (url.includes("broken")) throw new Error("down"); return stream(Buffer.from(guide)); },
  });
  const urls = ["https://broken.example/g.xml", "https://ok.example/g.xml"];
  assert.equal((await cache.programmes(urls, { epgId: "NPO1.nl", name: "x" })).length, 2);
  assert.equal((await cache.programmes(urls, { epgId: "", name: "RTL 4 HD" }))[0].title, "RTL Nieuws");
  assert.equal(await cache.programmes(urls, { epgId: "", name: "Unknown" }), undefined);
  assert.equal(opened, 2, "each guide is downloaded once");
  await assert.rejects(cache.programmes(["https://broken.example/other.xml"], { epgId: "a", name: "b" }));
});

test("only the source's own channels are kept from a guide", async () => {
  const parsed = await parseXmltv(stream(Buffer.from(guide)), now, { ids: new Set(), names: new Set([channelKey("RTL 4")]) });
  assert.deepEqual([...parsed.programmes.keys()], ["rtl4.nl"]);
});

test("a failing guide is retried later and later, not every request", async () => {
  let clock = now, opened = 0;
  const cache = createGuideCache({ now: () => clock, open: async () => { opened++; throw new Error("down"); } });
  const ask = () => cache.programmes(["https://down.example/g.xml"], { epgId: "a", name: "b" }).catch(() => {});
  await ask(); await ask();
  assert.equal(opened, 1);
  clock += 16 * 60_000; await ask(); assert.equal(opened, 2);
  clock += 16 * 60_000; await ask(); assert.equal(opened, 2, "second wait is 30 minutes");
  clock += 15 * 60_000; await ask(); assert.equal(opened, 3);
});
