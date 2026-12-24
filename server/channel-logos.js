import { readFileSync } from "node:fs";

const lists = JSON.parse(readFileSync(new URL("./channel-logos.json", import.meta.url), "utf8"));
const LOGOS = new Map(Object.entries(lists).map(([country, names]) => [country, new Map(Object.entries(names))]));
const BRANDS = {
  TR: [["EXXEN", "EXXEN"], ["S SPORT+", "SSPORT+"], ["BEIN SPORT", "BEINSPORTS"], ["B SPOR", "BEINSPORTS"]],
  NL: [["VIAPLAY", "VIAPLAY"], ["DAZN", "DAZN"], ["ESPN", "ESPN"], ["ZIGGO SPORT", "ZIGGOSPORT"]],
};
const QUALITY = /\b(\d{1,2}K|FHD|UHD|QHD|HDR|HD|SD|HEVC|H ?26[45]|RAW|VIP|BACKUP|YEDEK|LQ|HQ|50FPS|60FPS|FPS|CANLI|LIVE|TURKIYE|TURKEY)\b/g;
const CITIES = new Set("ADANA ADIYAMAN AFYON AGRI AKSARAY AMASYA ANKARA ANTALYA ARDAHAN ARTVIN AYDIN BALIKESIR BARTIN BATMAN BAYBURT BILECIK BINGOL BITLIS BOLU BURDUR BURSA CANAKKALE CANKIRI CORUM DENIZLI DIYARBAKIR DUZCE EDIRNE ELAZIG ERZINCAN ERZURUM ESKISEHIR GAZIANTEP GIRESUN HAKKARI HATAY IGDIR ISPARTA ISTANBUL IZMIR KARABUK KARAMAN KARS KASTAMONU KAYSERI KILIS KIRIKKALE KIRKLARELI KIRSEHIR KOCAELI KONYA KUTAHYA MALATYA MANISA MARDIN MERSIN MUGLA MUS NEVSEHIR NIGDE ORDU OSMANIYE RIZE SAKARYA SAMSUN SIIRT SINOP SIVAS TEKIRDAG TOKAT TRABZON TUNCELI URFA USAK VAN YALOVA YOZGAT ZONGULDAK".split(" "));

const fold = (name) => name.replace(/^\s*\[[^\]]*\]\s*(?=\S)/, "").replace(/[ʰ-˿ᴬ-ᵪᵸᶛ-ᶿ⁰-₟]+/g, " ").normalize("NFKC").replace(/ı/g, "i").toUpperCase().normalize("NFKD").replace(/\p{M}/gu, "")
  .replace(/[^A-Z0-9+&/ ]+/g, " ").replace(/^\s*(TR|NL)\s+(?=\S)/, "").replaceAll("HD+", "HD").trim();
const squash = (name) => name.replaceAll("&", "AND").replace(/[^A-Z0-9+]/g, "");
const strip = (name) => name.replace(QUALITY, " ").trim() || name;

function spellings(key) {
  const sport = key.includes("SPORTS") ? key.replaceAll("SPORTS", "SPORT") : key.replaceAll("SPORT", "SPORTS");
  return [key, key.endsWith("TV") ? key.slice(0, -2) : `${key}TV`, sport];
}

const COUNTRY = /^\W*(?:(TR|T[UÜ]RK\p{L}*)|(NL|NEDERLAND\p{L}*|NETHERLANDS|DUTCH))(?!\p{L})/iu;
export function channelCountry(category) {
  const match = COUNTRY.exec(category);
  return match ? match[1] ? "TR" : "NL" : null;
}

export function channelNames(title, country) {
  const name = fold(title), words = strip(name).split(/\s+/), keys = [squash(name), squash(strip(name))];
  if (country === "TR") for (const [city, rest] of [[words.at(-1), words.slice(0, -1)], [words[0], words.slice(1)]])
    if (CITIES.has(city) && squash(rest.join(" ")).length > 3) keys.push(squash(rest.join(" ")));
  return [...new Set(keys.filter(Boolean).flatMap(spellings))];
}

export function channelLogo(title, country) {
  const logos = LOGOS.get(country);
  if (!logos || !title) return null;
  let found;
  for (const name of channelNames(title, country)) if (found = logos.get(name)) break;
  if (!found) {
    const name = fold(title), brand = BRANDS[country].find(([start]) => name.startsWith(start));
    found = brand && logos.get(brand[1]);
  }
  return found ? { url: found } : null;
}
