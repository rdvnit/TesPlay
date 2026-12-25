import { gunzipSync } from "node:zlib";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { channelKey } from "./channel-names.js";

const FOLDERS = {
  albania: "AL", argentina: "AR", australia: "AU", austria: "AT", azerbaijan: "AZ", belgium: "BE", brazil: "BR", bulgaria: "BG", canada: "CA", caribbean: "CARIB", chile: "CL", "costa-rica": "CR", croatia: "HR",
  "czech-republic": "CZ", france: "FR", germany: "DE", greece: "GR", "hong-kong": "HK", hungary: "HU", india: "IN", indonesia: "ID", international: "W", ireland: "IE", israel: "IL", italy: "IT", lebanon: "LB",
  lithuania: "LT", luxembourg: "LU", malaysia: "MY", malta: "MT", mexico: "MX", netherlands: "NL", "new-zealand": "NZ", "nordic/denmark": "DK", "nordic/finland": "FI", "nordic/iceland": "IS", "nordic/norway": "NO",
  "nordic/sweden": "SE", philippines: "PH", poland: "PL", portugal: "PT", romania: "RO", russia: "RU", serbia: "RS", singapore: "SG", slovakia: "SK", slovenia: "SI", "south-africa": "ZA", spain: "ES", switzerland: "CH",
  turkey: "TR", ukraine: "UA", "united-arab-emirates": "AE", "united-kingdom": "UK", "united-states": "US", "world-africa": "AFRICA", "world-asia": "ASIA", "world-europe": "W", "world-latin-america": "LATAM", "world-middle-east": "ARAB",
};
const BRANDS = /^(ALJAZEERA|ANIMALPLANET|AXN|BABYTV|BBC(EARTH|WORLD|NEWS|LIFESTYLE|FIRST)|BLOOMBERG|BOOMERANG|CARTOON(NETWORK|ITO)|CBSREALITY|CINEMAX|CNBC|CNN|COMEDYCENTRAL|CRIMEANDINVESTIGATION|DAVINCI|DISCOVERY|DISNEY|DOCUBOX|DUCKTV|EUROSPORT|EURONEWS|FASHIONTV|FIGHTBOX|FILMBOX|FOODNETWORK|FRANCE24|GINX|HBO|HGTV|HISTORY|HUSTLER|INVESTIGATIONDISCOVERY|JIMJAM|LOVENATURE|MEZZO|MOTORVISION|MTV|NATIONALGEOGRAPHIC|NICK|OUTDOORCHANNEL|PARAMOUNT|SHOWTIME|SKYNEWS|STINGRAY|SUNDANCE|SYFY|TLC|TRACE|TRAVEL(CHANNEL|XP)|TV5MONDE|VH1|VIASAT|WARNERTV)/;
const UNSUITED = /\/(custom|obsolete|screen-bug|other)\/|brazzers|erox|playboy|hustler|dorcel|penthouse|private|redlight|venus|\/(star|museum)-(int|asi)\./i;

export function readTvLogos(tree) {
  if (tree.truncated || !Array.isArray(tree.tree)) throw new Error("The logo list is incomplete.");
  const found = {}, plain = (path) => /-hz-|_|-icon-|-white-|\/hd\/|-hd-/.test(path) ? 1 : 0;
  const files = tree.tree.filter((x) => x.type === "blob" && /^countries\/.*\.png$/.test(x.path) && !UNSUITED.test(x.path)).sort((a, b) => plain(a.path) - plain(b.path) || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  for (const { path, sha } of files) {
    const parts = path.split("/"), country = FOLDERS[`${parts[1]}/${parts[2]}`] || FOLDERS[parts[1]];
    const name = channelKey(parts.at(-1).slice(0, -4).replace(/-[a-z]{2,3}$/, "").replace(/-hz$/, "").replace(/-plus(?=-|$)/g, "+").replaceAll("-", " "));
    if (country && name) (found[country] ??= {})[name] ??= [path.slice(10), sha.slice(0, 12)];
  }
  const world = found.W ??= {}, spread = new Map();
  for (const names of Object.values(found)) for (const name in names) if (BRANDS.test(name)) spread.set(name, (spread.get(name) || 0) + 1);
  for (const [name, count] of spread) if (count > 1 && !world[name]) world[name] = found[["UK", "US", "DE", "NL", "IT", "PL", ...Object.keys(found)].find((country) => found[country]?.[name])][name];
  return found;
}

export function readIptvOrg(channels, logos) {
  const pictures = new Map();
  for (const x of logos) {
    if (x.format === "SVG" || typeof x.url !== "string" || !x.url.startsWith("https://") || !URL.canParse(x.url)) continue;
    const score = (x.in_use ? 4e4 : 0) + (x.feed ? 0 : 2e4) + (x.format === "PNG" ? 1e4 : 0) + Math.min(x.width || 0, 9999);
    if (score > (pictures.get(x.channel)?.score ?? -1)) pictures.set(x.channel, { score, url: x.url });
  }
  const found = {};
  for (const x of channels) {
    if (x.is_nsfw || !pictures.has(x.id) || !/^[A-Z]{2}$/.test(x.country)) continue;
    const name = channelKey(x.name), others = [...new Set((x.alt_names || []).map(channelKey))].filter((key) => key && key !== name);
    (found[x.country] ??= []).push([x.id, pictures.get(x.id).url, x.closed ? 1 : 0, name, ...others]);
  }
  return found;
}

export function buildIndex(sources, previous = {}) {
  const read = (name) => JSON.parse(sources[name][0] === 0x1f ? gunzipSync(sources[name], { maxOutputLength: 256 * 1024 * 1024 }) : Buffer.from(sources[name]));
  return {
    tv: sources.tv ? readTvLogos(read("tv")) : previous.tv || {},
    org: sources.channels && sources.logos ? readIptvOrg(read("channels"), read("logos")) : previous.org || {},
  };
}

if (!isMainThread && workerData?.channelLogoSources) parentPort.postMessage(buildIndex(workerData.channelLogoSources, workerData.previous));
