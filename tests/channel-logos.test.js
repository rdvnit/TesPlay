import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { channelCountry, createChannelLogos, createMatcher } from "../server/channel-logos.js";
import { buildIndex } from "../server/channel-logo-index.js";
import { titleArtwork, readArtwork } from "../server/title-artwork.js";
import { appFixture } from "./helpers/app-fixture.js";

const files = ["germany/rtl-de.png", "germany/hd/rtl-hd-de.png", "germany/das-erste-de.png", "croatia/rtl-hr.png", "france/tf1-fr.png", "nordic/denmark/tv-2-dk.png", "nordic/norway/tv-2-no.png", "international/animal-planet-int.png",
  "united-kingdom/mtv-uk.png", "poland/mtv-pl.png", "canada/bnn-ca.png", "united-states/cbs-us.png", "united-states/us-local/abc-7-wabc-us.png", "international/erox-int.png", "argentina/america-ar.png", "united-kingdom/custom/bbc-one-uk.png", "united-kingdom/bbc-one-uk.png"];
const tree = (version = "a") => ({ truncated: false, tree: files.map((path) => ({ type: "blob", path: `countries/${path}`, sha: createHash("sha1").update(version + path).digest("hex") })) });
const channel = (id, name, more = {}) => ({ id, name, alt_names: [], country: id.split(".")[1].toUpperCase(), is_nsfw: false, closed: null, ...more });
const channels = [channel("RTL.de", "RTL"), channel("PervyKanal.ru", "Channel One", { alt_names: ["Первый канал"] }), channel("NovaTV.bg", "Nova TV"), channel("NovaTV.hr", "Nova TV"), channel("OnlyHere.ke", "Only Here"),
  channel("Same1.us", "Same"), channel("Same2.us", "Same"), channel("Old.it", "Rete", { closed: "2020-01-01" }), channel("New.it", "Rete"), channel("Adult.de", "Adult", { is_nsfw: true })];
const logos = channels.map(({ id }) => ({ channel: id, feed: null, in_use: true, width: 100, format: "PNG", url: `https://pictures.example/${id}.png` }));
const bytes = (value) => Buffer.from(JSON.stringify(value));
const index = (version) => buildIndex({ tv: bytes(tree(version)), channels: bytes(channels), logos: bytes(logos) });
const match = createMatcher(index()), url = (title, country, id) => match(title, country, id)?.url.replace(/^.*(countries|example)\//, "");
const png = Buffer.from("89504e470d0a1a0a", "hex");

function sources() {
  const calls = [], state = { version: "a", pictures: 200, offline: false };
  const request = async (address, options = {}) => {
    const { host } = new URL(address);
    calls.push(String(address));
    if (state.offline) throw new Error("offline");
    const answer = (statusCode, body = "", headers = {}) => Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers, finalUrl: String(address) });
    const value = { "api.github.com": tree(state.version), "iptv-org.github.io": /channels/.test(address) ? channels : logos }[host];
    if (!value) return answer(state.pictures, png, { "content-type": "image/png" });
    const etag = `"${host === "api.github.com" ? state.version : "1"}"`;
    return options.headers["If-None-Match"] === etag ? answer(304) : answer(200, JSON.stringify(value), { etag });
  };
  return { calls, state, request, pictures: () => calls.filter((x) => /jsdelivr|pictures\.example/.test(x)) };
}
const until = async (ready) => { for (let i = 0; i < 400; i++) { if (await ready()) return; await new Promise((done) => setTimeout(done, 10)); } assert.fail("timed out"); };

test("checked Turkish and Dutch names keep their logos", () => {
  const plain = createMatcher(), logo = (name, country = "TR") => plain(name, country)?.url;
  const same = (names, country) => { const urls = names.map((name) => logo(name, country)); assert.ok(urls[0]); assert.equal(new Set(urls).size, 1, names.join()); };
  same(["SHOW TV", "SHOW TV 8K", "Show TVʳᵉᶜ", "TR | SHOW TV FHD"]);
  same(["TRT Çocuk", "TRT COCUK 8K"]);
  same(["KANAL 33", "KANAL 33 MERSIN"]);
  same(["TON TV", "CANAKKALE TON TV", "TON TV CANAKKALE"]);
  same(["B.SPOR 1 HD", "BEIN SPORTS FEED 1"]);
  same(["EXXEN SPORT 1", "EXXEN DIZI"]);
  same(["NPO 1", "NPO 1 16K", "[Delta] NPO 1", "NPO 1ʳᵉᶜ"], "NL");
  same(["ESPN", "ESPN 1 ᴠɪᴘ 8K", "ESPN WATCH 16K"], "NL");
  assert.notEqual(logo("TV 8"), logo("TV 8.5"));
  assert.notEqual(logo("ESPN 2", "NL"), logo("ESPN 1", "NL"));
  for (const name of ["", "TABII SPOR 1", "KRAL SAKIR 2", "constructor"]) assert.equal(logo(name), undefined, name);
});

test("the country comes from the group in any common spelling", () => {
  const groups = { TR: ["TR | HABER", "|TR| ULUSAL", "Türkiye", "TURKISH", "TR"], NL: ["NL | DELTA", "Nederland", "Nederlandse zenders"], GE: ["GE | GEORGIA", "GE | NEWS"], IE: ["IR | IRELAND"], DE: ["GE | GERMANY", "DE | HD", "Germany", "|DE| Sport", "DE: KINO"], FR: ["FR | TV 5", "France"], US: ["US | TRUE CRIME", "USA | NEWS", "United States"],
    AR: ["AR | MBC"], ARG: ["AR | ARGENTINA", "Argentina"], MA: ["AR | MOROCCO | المغرب"], AT: ["AU | AUSTRIA"], AU: ["AU | SPORT"], EXYU: ["EX-YU | SPORT"], HR: ["EX-YU | HRVATSKA"], PK: ["ASIA | PAKISTAN"], NONE: ["RU | RADIO", "XXX"] };
  for (const [country, names] of Object.entries(groups)) for (const name of names) assert.equal(channelCountry(name), country, name);
  for (const name of ["TRAVEL", "Trends", "live:12", "NLP", "Live TV", "4K | SPORT", ""]) assert.equal(channelCountry(name), null, name);
});

test("a channel gets the logo of its own country, never of a namesake elsewhere", () => {
  assert.equal(url("RTL HD", "DE"), "germany/rtl-de.png");
  assert.equal(url("RTL", "HR"), "croatia/rtl-hr.png");
  assert.equal(url("RTL", "FR"), undefined);
  assert.equal(url("RTL"), undefined);
  assert.equal(url("DE: RTL FHD"), "germany/rtl-de.png");
  assert.equal(url("[Magenta] RTL HD - Main", "DE"), "germany/rtl-de.png");
  assert.equal(url("TV 2", "DK"), "nordic/denmark/tv-2-dk.png");
  assert.equal(url("TV 2", "NO"), "nordic/norway/tv-2-no.png");
  assert.equal(url("RTL", null, "RTL.de"), "germany/rtl-de.png");
  assert.equal(url("Something", null, "PervyKanal.ru"), "PervyKanal.ru.png");
  assert.equal(url("ПЕРВЫЙ КАНАЛ HD", "RU"), "PervyKanal.ru.png");
  assert.equal(url("Nova TV", "BG"), "NovaTV.bg.png");
  assert.equal(url("Nova TV"), undefined);
  assert.equal(url("Only Here"), "OnlyHere.ke.png");
  assert.equal(url("Same", "US"), undefined, "two channels in one country with this name");
  assert.equal(url("Rete", "IT"), "New.it.png");
  assert.equal(url("Animal Planet FHD", "RO"), "international/animal-planet-int.png");
  assert.equal(url("MTV", "GR"), "united-kingdom/mtv-uk.png");
  assert.equal(url("America", "AR"), undefined);
  assert.equal(url("CBS 46 (WGCL) Atlanta HD US", "US"), "united-states/cbs-us.png");
  assert.equal(url("New York | ABC WABC", "US"), "united-states/us-local/abc-7-wabc-us.png");
  for (const [name, country] of [["Adult", "DE"], ["Erox", "DE"], ["RTL", "NONE"], ["", "DE"], ["constructor", "DE"], ["__proto__", "DE"]]) assert.equal(url(name, country), undefined, name);
});

test("a found logo is saved once, and again only when its source changes", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "tesplay-logos-")), source = sources(), images = join(dataDir, "channel-logos/images");
  let time = 1e12;
  const create = (more) => createChannelLogos({ dataDir, request: source.request, now: () => time, pause: 0, ...more });
  let service = create();
  t.after(async () => { service.close(); await rm(dataDir, { recursive: true, force: true }); });
  await service.refresh();
  const list = [{ title: "RTL", country: "DE" }, { title: "RTL HD", country: "DE" }, { title: "TF1", country: "FR" }, { title: "Nobody", country: "FR" }];
  service.scan(list, (x) => x);
  await until(() => service.status().saved === 2);
  assert.equal((await readdir(images)).length, 2);
  source.state.offline = true;
  service.close();
  service = create();
  const read = async (...args) => { const answer = await service.open(...args); return answer && Buffer.concat(await answer.toArray()); };
  assert.deepEqual(await read("RTL", "DE"), png, "still there after a restart without the source");
  assert.equal(await read("Das Erste", "DE"), null);
  source.state.offline = false;
  time += 8 * 86_400_000;
  const before = source.pictures().length;
  service.scan([...list], (x) => x);
  await until(() => source.calls.filter((x) => /github/.test(x)).length >= 6);
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(source.pictures().length, before, "nothing changed, so nothing is fetched again");
  source.state.version = "b";
  await service.refresh();
  service.scan(list, (x) => x);
  await until(() => service.status().saved === 4);
  assert.equal(source.pictures().length, before + 2);
  service.close();
  service = create({ maxBytes: 17 });
  await service.start();
  assert.ok(await read("Das Erste", "DE"));
  assert.ok(service.status().bytes <= 17, "the oldest logos make room");
  let open = 0, most = 0;
  const together = await mkdtemp(join(tmpdir(), "tesplay-logos-")), hosts = createChannelLogos({ dataDir: together, now: () => time, request: async (address, options) => {
    if (/jsdelivr/.test(address)) { most = Math.max(most, ++open); await new Promise((done) => setTimeout(done, 5)); open--; }
    return source.request(address, options);
  } });
  await hosts.refresh();
  const many = [["RTL", "DE"], ["RTL", "HR"], ["Das Erste", "DE"], ["TF1", "FR"], ["TV 2", "DK"], ["TV 2", "NO"], ["Animal Planet", "FR"], ["MTV", "UK"], ["BNN", "CA"]];
  assert.ok((await Promise.all(many.map((x) => hosts.open(...x)))).every(Boolean));
  assert.equal(most, 4, "one source gets four requests at a time");
  hosts.close();
  await rm(together, { recursive: true, force: true });
  source.state.pictures = 429;
  const asked = source.pictures().length;
  for (const name of ["TV 2", "BBC One", "RTL"]) await read(name, { "TV 2": "DK", "BBC One": "UK", RTL: "HR" }[name]);
  assert.equal(source.pictures().length, asked + 1, "a source that says stop is left alone");
});

test("channels from any IPTV list get a logo link, once", () => {
  const poster = "/api/media/a_abc", base = { id: "1", type: "live", providerType: "xtream", poster, title: "TF1", categoryLabel: "FR | GENERAL", guideId: "TF1.fr" }, logos = { find: (...args) => match(...args) || null };
  const change = (more, service = logos) => titleArtwork({ ...base, ...more }, false, service);
  assert.equal(change({}).poster, `${poster}?art=live.logo&t=TF1&c=FR&i=TF1.fr`);
  assert.equal("guideId" in change({}), false);
  assert.equal("guideId" in change({}, undefined), false);
  assert.match(change({ poster: undefined }).poster, /^\/api\/media\/none\?/);
  assert.match(change({ providerType: "m3u", categoryLabel: undefined, category: "Germany", title: "RTL" }).poster, /c=DE/);
  for (const more of [{ title: "Unknown" }, { providerType: "channels" }, { type: "movie" }]) assert.equal(change(more).poster, poster);
  assert.equal(change({ poster: change({}).poster }).poster, change({}).poster, "a saved link is not changed twice");
  assert.deepEqual(readArtwork({ art: "live.logo", t: "TF1", c: "FR" }), { logo: ["TF1", "FR", ""] });
  assert.equal(readArtwork({ art: "live.logo", t: ["TRT 2"] }), null);
});

test("the provider's logo is used when no other one loads, and none is a 404", async (t) => {
  const source = sources();
  const own = async (address) => Object.assign(Readable.from([Buffer.from(String(address))]), { statusCode: 200, finalUrl: String(address), headers: { "content-type": "image/png" } });
  const app = await appFixture(t, (url) => {
    const action = url.searchParams.get("action");
    if (action === "get_live_streams") return [["RTL 4K", "rtl"], ["Unknown One", "unknown"], ["Das Erste"], ["Unknown Two"]].map(([name, icon], i) => ({ stream_id: i + 1, name, category_id: 1, stream_icon: icon && `https://images.example/${icon}.png` }));
    if (action === "get_live_categories") return [{ category_id: 1, category_name: "DE | HD" }];
    return action ? [] : { user_info: { auth: 1 } };
  }, { dependencies: { requestRemote: own, logoRequest: source.request } });
  const c = (await app.request("/connections", { type: "xtream", name: "IPTV", config: { url: "https://tv.example", username: "u", password: "p" } })).data, address = `/catalog?connectionId=${c.id || c.connection?.id}&kind=live`;
  const items = async () => (await app.request(address)).data.items;
  assert.doesNotMatch((await items())[0].poster, /live\.logo/);
  await until(async () => app.ctx.channelLogos.status().saved === 2);
  const list = await items(), item = (name) => list.find((x) => x.title.startsWith(name)), image = (name) => app.request(item(name).poster.replace(/^\/api/, ""));
  assert.match(item("RTL").poster, /live\.logo/);
  assert.equal((await image("RTL")).raw, png.toString());
  assert.equal((await image("Das Erste")).raw, png.toString());
  assert.equal((await image("Unknown One")).raw, "https://images.example/unknown.png");
  assert.equal(item("Unknown Two").poster, undefined);
  source.state.pictures = 404;
  const missing = "?art=live.logo&t=TF1&c=FR";
  assert.equal((await app.request(item("RTL").poster.replace(/^\/api/, "").replace(/\?.*/, missing))).raw, "https://images.example/rtl.png");
  assert.equal((await app.request(`/media/none${missing}`)).status, 404);
  const saved = await app.request("/library/favorites", { item: item("RTL") });
  assert.equal(saved.status, 200, saved.raw);
  assert.equal((await app.request("/library/state")).data.favorites[0].poster, item("RTL").poster);
});

test("an unusable address or a very long name in a list does no harm", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "tesplay-logos-")), source = sources();
  const saved = { tv: {}, org: { DE: [["Broken.de", "https://[", 0, "BROKEN"], ["Fine.de", "https://pictures.example/fine.png", 0, "FINE"]] }, etags: {}, checked: Date.now() };
  await mkdir(join(dataDir, "channel-logos"), { recursive: true });
  await writeFile(join(dataDir, "channel-logos/index.json"), JSON.stringify(saved));
  const service = createChannelLogos({ dataDir, request: source.request, pause: 0 }), refused = [];
  const refuse = (error) => refused.push(error);
  process.on("unhandledRejection", refuse);
  t.after(async () => { process.off("unhandledRejection", refuse); service.close(); await rm(dataDir, { recursive: true, force: true }); });
  service.scan([{ title: "Broken", country: "DE" }, { title: "Fine", country: "DE" }], (x) => x);
  await until(() => service.status().saved === 1);
  assert.deepEqual(refused, []);
  assert.equal(service.find("Broken", "DE"), null);
  const seen = [], long = "(".repeat(500_000);
  await service.start();
  const started = performance.now();
  for (let i = 0; i < 20; i++) seen.push(service.find(`${i}${long}`, "DE"));
  assert.ok(performance.now() - started < 5000);
  assert.ok(seen.every((x) => x === null));
  const listed = buildIndex({ channels: bytes([...channels, channel("A.b", "Odd", { country: "constructor" }), channel("Bad.de", "Bad")]), logos: bytes([...logos, { channel: "A.b", url: "https://pictures.example/a.png" }, { channel: "Bad.de", url: "https://[" }]) });
  assert.equal(listed.org.DE.some(([id]) => id === "Bad.de"), false);
  assert.ok(listed.org.DE.some(([id]) => id === "RTL.de"));
});
