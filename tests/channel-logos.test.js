import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";
import { channelCountry, channelLogo as logoFor } from "../server/channel-logos.js";
import { titleArtwork, readArtwork } from "../server/title-artwork.js";
import { appFixture } from "./helpers/app-fixture.js";

const channelLogo = (name, country = "TR") => logoFor(name, country);

test("a channel name finds its logo through quality tags, spelling and city names", () => {
  const same = (names) => { const urls = names.map((name) => channelLogo(name)?.url); assert.ok(urls[0]); assert.equal(new Set(urls).size, 1, names.join()); };
  same(["SHOW TV", "SHOW TV 8K", "Show TVʳᵉᶜ", "TR | SHOW TV FHD"]);
  same(["TRT Çocuk", "TRT COCUK 8K"]);
  same(["KANAL 33", "KANAL 33 MERSIN"]);
  same(["TON TV", "CANAKKALE TON TV", "TON TV CANAKKALE"]);
  assert.notEqual(channelLogo("TRT TURK").url, channelLogo("TRT 4K")?.url);
  assert.notEqual(channelLogo("TV 8").url, channelLogo("TV 8.5").url);
  for (const name of ["", "TABII SPOR 1", "KRAL SAKIR 2", "constructor"]) assert.equal(channelLogo(name), null, name);
  assert.equal(new Set(["B.SPOR 1 HD", "BEIN SPORTS FEED 1"].map((name) => channelLogo(name).url)).size, 1, "streams without a logo of their own share the brand's");
  assert.equal(channelLogo("EXXEN SPORT 1").url, channelLogo("EXXEN DIZI").url);
  const dutch = (names) => assert.equal(new Set(names.map((name) => channelLogo(name, "NL")?.url)).size, 1, names.join());
  dutch(["NPO 1", "NPO 1 16K", "[Delta] NPO 1", "NPO 1ʳᵉᶜ"]);
  dutch(["ESPN", "ESPN 1 ᴠɪᴘ 8K", "ESPN WATCH 16K"]);
  assert.notEqual(channelLogo("ESPN 2", "NL").url, channelLogo("ESPN 1", "NL").url);
  assert.match(channelLogo("NPO 1", "NL").url, /tv-logos.*npo1-nl\.png$/);
  assert.match(channelLogo("TRT 1").url, /tv-logos.*trt-1-tr\.png$/);
  assert.equal(channelLogo("NPO 1", "XX"), null);
  for (const name of ["TR | HABER", "|TR| ULUSAL", "Türkiye", "TURKISH", "TR"]) assert.equal(channelCountry(name), "TR", name);
  for (const name of ["NL | DELTA", "Nederland", "Nederlandse zenders"]) assert.equal(channelCountry(name), "NL", name);
  for (const name of ["FR | TV 5", "TRAVEL", "Trends", "live:12", "US | TRUE CRIME", "NLP"]) assert.equal(channelCountry(name), null, name);
});

test("only Turkish channels from IPTV get the new logo link, once", () => {
  const poster = "/api/media/a_abc", base = { id: "1", type: "live", providerType: "xtream", poster, title: "TRT 2", categoryLabel: "TR | ULUSAL" };
  const change = (more) => titleArtwork({ ...base, ...more }, false).poster;
  assert.match(change({}), /^\/api\/media\/a_abc\?art=live\.logo&t=TRT\+2&c=TR$/);
  assert.match(change({ title: "DISCOVERY CHANNEL" }), /t=DISCOVERY\+CHANNEL&c=TR$/);
  assert.match(change({ title: "NPO 1", categoryLabel: "NL | HD" }), /t=NPO\+1&c=NL$/);
  assert.match(change({ poster: undefined }), /^\/api\/media\/none\?/);
  assert.match(change({ providerType: "m3u", categoryLabel: undefined, category: "TR | ULUSAL" }), /live\.logo/);
  for (const more of [{ categoryLabel: "FR | GENERAL" }, { title: "Unknown" }, { providerType: "channels" }, { type: "movie" }]) assert.equal(change(more), poster);
  assert.equal(change({ poster: change({}) }), change({}), "a saved link is not changed twice");
  assert.equal(readArtwork({ art: "live.logo", t: "https://evil.example/x.png" }), null);
  assert.equal(readArtwork({ art: "live.logo", t: ["TRT 2"] }), null);
});

test("the provider's logo is used when the new one does not load, and none is a 404", async (t) => {
  let status = 200;
  const app = await appFixture(t, (url) => {
    const action = url.searchParams.get("action");
    if (action === "get_live_streams") return [["TR | TRT 2 8K", "own"], ["TR | TABII SPOR 1", "tabii"], ["TR | STAR TV"], ["TR | TABII SPOR 2"]].map(([name, icon], i) => ({ stream_id: i + 1, name, category_id: 1, stream_icon: icon && `https://images.example/${icon}.png` }));
    if (action === "get_live_categories") return [{ category_id: 1, category_name: "TR | ULUSAL" }];
    return action ? [] : { user_info: { auth: 1 } };
  }, { dependencies: { requestRemote: async (url) => Object.assign(Readable.from([Buffer.from(String(url))]), { statusCode: String(url).startsWith("https://images.example") ? 200 : status, finalUrl: String(url), headers: { "content-type": "image/png" } }) } });
  const c = (await app.request("/connections", { type: "xtream", name: "IPTV", config: { url: "https://tv.example", username: "u", password: "p" } })).data;
  const list = (await app.request(`/catalog?connectionId=${c.id || c.connection?.id}&kind=live`)).data.items;
  const item = (name) => list.find((x) => x.title.startsWith(name));
  const image = (name) => app.request(item(name).poster.replace(/^\/api/, ""));
  status = 404;
  assert.equal((await image("TRT 2")).raw, "https://images.example/own.png");
  assert.equal((await image("STAR TV")).status, 404);
  status = 200;
  assert.equal((await image("TRT 2")).raw, channelLogo("TRT 2").url);
  assert.equal((await image("STAR TV")).raw, channelLogo("STAR TV").url);
  assert.equal((await image("TABII SPOR 1")).raw, "https://images.example/tabii.png");
  assert.equal(item("TABII SPOR 2").poster, undefined);
  const saved = await app.request("/library/favorites", { item: item("TRT 2") });
  assert.equal(saved.status, 200, saved.raw);
  assert.equal((await app.request("/library/state")).data.favorites[0].poster, item("TRT 2").poster);
});
