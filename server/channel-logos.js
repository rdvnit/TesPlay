import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { countries, countryOfCode, countryOfGroup } from "./channel-countries.js";
import { fold, spellings, squash, strip, titleKeys } from "./channel-names.js";
import { readBytes, requestRemote } from "./media.js";

const lists = JSON.parse(readFileSync(new URL("./channel-logos.json", import.meta.url), "utf8"));
const CHECKED = new Map(Object.entries(lists).map(([country, names]) => [country, new Map(Object.entries(names))]));
const BRANDS = {
  TR: [["EXXEN", "EXXEN"], ["S SPORT+", "SSPORT+"], ["BEIN SPORT", "BEINSPORTS"], ["B SPOR", "BEINSPORTS"]],
  NL: [["VIAPLAY", "VIAPLAY"], ["DAZN", "DAZN"], ["ESPN", "ESPN"], ["ZIGGO SPORT", "ZIGGOSPORT"]],
};
const CITIES = new Set("ADANA ADIYAMAN AFYON AGRI AKSARAY AMASYA ANKARA ANTALYA ARDAHAN ARTVIN AYDIN BALIKESIR BARTIN BATMAN BAYBURT BILECIK BINGOL BITLIS BOLU BURDUR BURSA CANAKKALE CANKIRI CORUM DENIZLI DIYARBAKIR DUZCE EDIRNE ELAZIG ERZINCAN ERZURUM ESKISEHIR GAZIANTEP GIRESUN HAKKARI HATAY IGDIR ISPARTA ISTANBUL IZMIR KARABUK KARAMAN KARS KASTAMONU KAYSERI KILIS KIRIKKALE KIRKLARELI KIRSEHIR KOCAELI KONYA KUTAHYA MALATYA MANISA MARDIN MERSIN MUGLA MUS NEVSEHIR NIGDE ORDU OSMANIYE RIZE SAKARYA SAMSUN SIIRT SINOP SIVAS TEKIRDAG TOKAT TRABZON TUNCELI URFA USAK VAN YALOVA YOZGAT ZONGULDAK".split(" "));
const COUNTRY = /^\W*(?:(TR|T[UÜ]RK\p{L}*)|(NL|NEDERLAND\p{L}*|NETHERLANDS|DUTCH))(?!\p{L})/iu;

const DAY = 86_400_000;
const SOURCES = {
  tv: "https://api.github.com/repos/tv-logo/tv-logos/git/trees/main?recursive=1",
  channels: "https://iptv-org.github.io/api/channels.json",
  logos: "https://iptv-org.github.io/api/logos.json",
};
const TV_LOGOS = "https://cdn.jsdelivr.net/gh/tv-logo/tv-logos@main/countries/";

export function channelCountry(name) {
  const group = name.slice(0, 200);
  const match = COUNTRY.exec(group);
  return match ? match[1] ? "TR" : "NL" : countryOfGroup(group);
}

function checkedLogo(title, country) {
  const logos = CHECKED.get(country);
  if (!logos) return;
  const name = fold(title).replace(/^(TR|NL)\s+(?=\S)/, ""), words = strip(name).split(/\s+/), keys = [squash(name), squash(strip(name))];
  if (country === "TR") for (const [city, rest] of [[words.at(-1), words.slice(0, -1)], [words[0], words.slice(1)]])
    if (CITIES.has(city) && squash(rest.join(" ")).length > 3) keys.push(squash(rest.join(" ")));
  const found = [...new Set(keys.filter(Boolean).flatMap(spellings))].find((key) => logos.has(key));
  if (found) return logos.get(found);
  const brand = BRANDS[country].find(([start]) => name.startsWith(start));
  return brand && logos.get(brand[1]);
}

const STATION = /^(ABC|CBS|NBC|FOX|CW|PBS)\d*([KW][A-Z]{2,3})$/;
const picture = (url, version = "") => ({ url, key: createHash("sha256").update(version || url).digest("hex").slice(0, 32) });
const tvPicture = ([path, version]) => picture(TV_LOGOS + path.split("/").map(encodeURIComponent).join("/"), version);

export function createMatcher({ tv = {}, org = {} } = {}) {
  const names = new Map(), ids = new Map(), everywhere = new Map();
  for (const country of new Set([...Object.keys(tv), ...Object.keys(org)])) {
    const own = new Map(), others = new Map();
    for (const [id, url, closed, name, ...rest] of org[country] || []) {
      const entry = { url, closed };
      ids.set(id, { entry, country, name });
      for (const [index, key] of [name, ...rest].entries()) {
        if (!key) continue;
        const target = index ? others : own, known = target.get(key);
        if (!known || known.closed && !closed) target.set(key, entry);
        else if (known.closed === closed && known.url !== url) known.shared = true, target.set(key, { ...known, shared: true });
      }
    }
    for (const [key, entry] of others) if (!own.has(key)) own.set(key, entry);
    for (const [key, entry] of Object.entries(tv[country] || {})) own.set(key, { file: entry });
    names.set(country, own);
    for (const key of own.keys()) everywhere.set(key, everywhere.has(key) ? null : country);
  }
  const stations = new Map();
  for (const [key, entry] of names.get("US") || []) { const station = STATION.exec(key); if (station) stations.set(station[2], entry); }
  const image = (entry) => entry && !entry.shared ? entry.file ? tvPicture(entry.file) : picture(entry.url) : undefined;
  const within = (keys, places) => {
    for (const key of keys) {
      const found = places.map((place) => names.get(place)?.get(key)).filter(Boolean);
      if (found.length === 1 && !found[0].shared) return image(found[0]);
    }
  };
  return function match(title, group, id) {
    const label = /^\W*([A-Z]{2,4})\s*[:|]/.exec(title)?.[1] || /\(([A-Z]{2,3})\)\W*$/.exec(title)?.[1];
    const labelled = label && !["SD", "PAL"].includes(label) ? countryOfCode(label) : undefined;
    const country = labelled && group !== "NONE" && (!group || countries.get(labelled).own.length === 1) ? labelled : group;
    const checked = checkedLogo(title, country);
    if (checked) return picture(checked);
    const known = ids.get(id);
    if (country === "NONE") return null;
    const area = countries.get(country) || countries.get(countryOfCode(known?.country || (/\.([a-z]{2})(?:@\w+)?$/.exec(id || "")?.[1].toUpperCase())));
    const last = strip(fold(title)).split(" ").at(-1), member = area?.own.length > 1 && countries.get(countryOfCode(last));
    const inside = member && area.own.includes(member.own[0]);
    const { exact, loose } = titleKeys(title, inside ? [...area.codes, last] : area?.codes);
    if (area) {
      const places = inside ? member.own : area.own;
      const found = within(exact, places) || within(loose, places);
      if (found) return found;
      const network = country === "US" && /\b(ABC|CBS|NBC|FOX|CW|PBS)\b/.exec(fold(title))?.[1], sign = network && /\b[KW][A-Z]{2,3}\b/.exec(fold(title))?.[0];
      if (sign) return image(stations.get(sign) || names.get("US")?.get(network));
    }
    if (known) return image(names.get(known.country)?.get(known.name)?.file ? names.get(known.country).get(known.name) : known.entry);
    const long = [...exact, ...loose].filter((key) => key.length > 2);
    const wide = within(long, ["W"]) || area && within(long.filter((key) => key.length > 3), area.near);
    if (wide || area) return wide;
    for (const key of exact) if (key.length > 5 && everywhere.get(key)) return image(names.get(everywhere.get(key)).get(key));
  };
}

const kinds = [["image/png", "89504e47"], ["image/jpeg", "ffd8ff"], ["image/gif", "47494638"], ["image/webp", "52494646"]];
const kindOf = (body) => { const start = body.subarray(0, 4).toString("hex"); return kinds.find(([, magic]) => start.startsWith(magic))?.[0]; };

export function createChannelLogos({ dataDir, request = requestRemote, now = Date.now, maxBytes = 512 * 1024 * 1024, pause = 300, refreshAfter = 7 * DAY } = {}) {
  const directory = join(dataDir, "channel-logos"), images = join(directory, "images"), indexFile = join(directory, "index.json");
  const stopped = new AbortController(), saved = new Map(), flights = new Map(), failed = new Map(), waiting = new Map(), strikes = new Map(), lanes = new Map(), scanned = new WeakMap(), blocked = new Map();
  let index, match = createMatcher(), results = new Map(), version = 0, size = 0, ready, refreshing, retryAt = 0, importing = false;

  async function load() {
    for (const name of await readdir(images).catch(() => [])) {
      if (!/^[a-f\d]{32}$/.test(name)) { await unlink(join(images, name)).catch(() => {}); continue; }
      const info = await stat(join(images, name));
      saved.set(name, { size: info.size, time: info.mtimeMs });
      size += info.size;
    }
    try { use(JSON.parse(await readFile(indexFile, "utf8"))); } catch {}
  }
  function use(value) {
    index = value;
    match = createMatcher(value);
    results = new Map();
    version++;
  }
  const start = () => ready ??= load().catch(() => {});
  async function read(url, max, headers) {
    const response = await request(url, { headers, timeout: 30_000, signal: stopped.signal, allowedPrivateHosts: [] });
    if (response.statusCode !== 200) { response.resume?.(); return { status: response.statusCode, retry: Number(response.headers?.["retry-after"]) || 0 }; }
    return { status: 200, body: await readBytes(response, max), etag: response.headers.etag, url: String(response.finalUrl || url) };
  }
  const build = (sources) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./channel-logo-index.js", import.meta.url), { workerData: { channelLogoSources: sources, previous: index && { tv: index.tv, org: index.org } } });
    worker.once("message", resolve).once("error", reject).once("exit", () => reject(new Error("The logo list could not be read.")));
  });
  async function refresh() {
    const etags = { ...index?.etags }, sources = {};
    const answers = await Promise.allSettled(Object.entries(SOURCES).map(async ([name, url]) => [name, await read(url, 48 * 1024 * 1024, { "Accept-Encoding": "gzip", ...(etags[name] ? { "If-None-Match": etags[name] } : {}) })]));
    let complete = true;
    for (const answer of answers) {
      const [name, { status, body, etag } = {}] = answer.value || [];
      if (status === 200) { sources[name] = body; etags[name] = etag; }
      else if (status !== 304) complete = false;
    }
    if (!sources.channels !== !sources.logos) for (const name of ["channels", "logos"]) {
      if (sources[name]) { delete sources[name]; }
      delete etags[name];
    }
    const changed = Object.keys(sources).length > 0;
    const next = { ...(changed ? await build(sources) : { tv: index?.tv, org: index?.org }), etags, checked: complete && !(changed && !etags.channels) ? now() : index?.checked || 0 };
    if (stopped.signal.aborted || !next.tv && !next.org) return;
    const temporary = `${indexFile}.${randomUUID()}`;
    await mkdir(directory, { recursive: true });
    await writeFile(temporary, JSON.stringify(next));
    await rename(temporary, indexFile);
    if (changed) use(next); else index = next;
    retryAt = next.checked > now() - refreshAfter ? 0 : now() + DAY / 24;
  }
  function keepFresh() {
    if (!request || refreshing || stopped.signal.aborted || now() < retryAt || index?.checked > now() - refreshAfter) return;
    retryAt = now() + DAY / 4;
    refreshing = refresh().catch(() => {}).finally(() => { refreshing = undefined; });
  }

  function find(name, country, guideId = "") {
    if (!name) return null;
    const title = name.slice(0, 200), id = guideId.slice(0, 100);
    const key = `${country || ""}\n${id}\n${title}`;
    let found = results.get(key);
    if (found === undefined) {
      if (results.size > 60_000) results.clear();
      found = match(title, country, id);
      results.set(key, found = found && URL.canParse(found.url) ? found : null);
    }
    return found;
  }

  async function makeRoom() {
    if (size <= maxBytes) return;
    for (const [key, entry] of [...saved].sort(([, a], [, b]) => a.time - b.time)) {
      if (size <= maxBytes * 0.9) break;
      saved.delete(key);
      size -= entry.size;
      await unlink(join(images, key)).catch(() => {});
    }
  }
  function save({ key, url }) {
    if (flights.has(key)) return flights.get(key);
    if (!request) return Promise.resolve(null);
    const { host } = new URL(url);
    if (failed.get(key) > now() || blocked.get(host) > now()) return Promise.resolve(null);
    const lane = lanes.get(host) || lanes.set(host, []).get(host), previous = lane.length >= 4 ? lane.shift() : undefined;
    const flight = (async () => {
      await previous;
      if (blocked.get(host) > now()) { flights.delete(key); return null; }
      try {
        const answer = await read(url, 2 * 1024 * 1024);
        const type = answer.body && !/\/removed\.png$/.test(answer.url) && kindOf(answer.body);
        if (!type) {
          if ([403, 429, 503].includes(answer.status)) {
            const strike = Math.min((strikes.get(host) || 0) + 1, 10);
            strikes.set(host, strike);
            blocked.set(host, now() + Math.min(DAY / 24, Math.max(answer.retry * 1000, 2500 * 2 ** strike)));
          }
          else failed.set(key, now() + DAY);
          return null;
        }
        strikes.delete(host);
        const temporary = join(images, `${key}.${randomUUID()}`);
        try {
          await mkdir(images, { recursive: true });
          await writeFile(temporary, answer.body);
          await rename(temporary, join(images, key));
          size += answer.body.length - (saved.get(key)?.size || 0);
          saved.set(key, { size: answer.body.length, time: now() });
          await makeRoom();
        } catch { await unlink(temporary).catch(() => {}); }
        return { body: answer.body, type };
      } catch {
        failed.set(key, now() + DAY / 24);
        return null;
      } finally { flights.delete(key); }
    })();
    flights.set(key, flight);
    lane.push(flight);
    return flight;
  }
  async function image(found) {
    await start();
    if (saved.has(found.key)) try {
      const body = await readFile(join(images, found.key)), type = kindOf(body);
      if (type) return { body, type };
    } catch { size -= saved.get(found.key)?.size || 0; saved.delete(found.key); }
    return save(found);
  }

  async function open(title, country, id) {
    await start();
    const found = find(title, country, id), logo = found && await image(found);
    return logo ? Object.assign(Readable.from([logo.body]), { statusCode: 200, headers: { "content-type": logo.type, "content-length": String(logo.body.length) }, finalUrl: found.url }) : null;
  }

  async function importWaiting() {
    if (importing) return;
    importing = true;
    try {
      while (waiting.size && !stopped.signal.aborted) {
        const next = [], hosts = new Map();
        for (const found of waiting.values()) {
          const { host } = new URL(found.url), count = hosts.get(host) || 0;
          if (count > 1 || blocked.get(host) > now()) continue;
          hosts.set(host, count + 1);
          if (next.push(found) >= 6) break;
        }
        await Promise.all(next.map(async (found) => {
          const { host } = new URL(found.url), done = saved.has(found.key) || await save(found);
          if (done || !(blocked.get(host) > now()) || strikes.get(host) >= 10) waiting.delete(found.key);
        }));
        await new Promise((resolve) => setTimeout(resolve, next.length ? pause : 1000).unref());
      }
    } finally { importing = false; }
  }
  async function scan(list, describe) {
    await start();
    keepFresh();
    await refreshing;
    if (scanned.get(list) === version || !index) return;
    scanned.set(list, version);
    const current = version;
    for (let i = 0; i < list.length; i++) {
      if (i % 100 === 99) await new Promise(setImmediate);
      if (stopped.signal.aborted || current !== version) return;
      const { title, country, id } = describe(list[i]), found = find(title, country, id);
      if (found && !saved.has(found.key) && size < maxBytes) waiting.set(found.key, found);
    }
    void importWaiting().catch(() => {});
  }
  return { find, open, scan: (list, describe) => void scan(list, describe).catch(() => {}), refresh: () => start().then(refresh), prepare: () => start().then(keepFresh), start, close: () => stopped.abort(),
    status: () => ({ version, saved: saved.size, bytes: size, waiting: waiting.size }) };
}
