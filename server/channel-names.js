const QUALITY = /\b(\d{1,2}K|\d{3,4}[PI]|FHD|UHD|QHD|HDR|HD|SD|HEVC|H ?26[45]|RAW|VIP|BACKUP|YEDEK|LQ|HQ|\d\dFPS|FPS|CANLI|LIVE|MAIN|MULTI|TURKIYE|TURKEY)\b/g;
const SCRIPTS = "A-Z0-9\\p{sc=Cyrillic}\\p{sc=Greek}\\p{sc=Arabic}\\p{sc=Hebrew}\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}\\p{sc=Thai}\\p{sc=Devanagari}\\p{sc=Armenian}\\p{sc=Georgian}";
const OTHER = new RegExp(`[^${SCRIPTS}+&/ ]+`, "gu"), LOOSE = new RegExp(`[^${SCRIPTS}+]`, "gu");
const ALIASES = [["NATGEO", "NATIONALGEOGRAPHIC"], ["DISNEYJR", "DISNEYJUNIOR"], ["NICKJR", "NICKJUNIOR"], ["CANALPLUS", "CANAL+"], ["ENTERTAINMENTTELEVISION", "ENTERTAINMENT"]];

export const fold = (name) => name.replaceAll("⚽", "O").replace(/^\s*\[[^\]]*\]\s*(?=\S)/, "").replace(/[ʰ-˿ᴬ-ᵪᵸᶛ-ᶿ⁰-₟]+/g, " ").normalize("NFKC").replace(/ı/g, "i").toUpperCase().normalize("NFKD").replace(/\p{M}/gu, "")
  .replace(OTHER, " ").replaceAll("HD+", "HD").trim();
export const squash = (name) => name.replaceAll("&", "AND").replace(LOOSE, "");
export const strip = (name) => name.replace(QUALITY, " ").replace(/\s+/g, " ").trim() || name;

export function spellings(key) {
  const sport = key.includes("SPORTS") ? key.replaceAll("SPORTS", "SPORT") : key.replaceAll("SPORT", "SPORTS");
  return [key, key.endsWith("TV") ? key.slice(0, -2) : `${key}TV`, sport];
}

const canonical = (key) => ALIASES.reduce((value, [from, to]) => value.includes(to) ? value : value.replace(from, to), key);
export const channelKey = (name) => canonical(squash(strip(fold(name))));

export function titleKeys(title, codes = []) {
  const source = title.replace(/(?:\s*\[[^\]]*\])+\s*$/, "") || title;
  const forms = [source, source.split("|").at(-1)].flatMap((form) => [form, form.replace(/\([^)]*\)/g, " ")]);
  const exact = new Set(), loose = new Set();
  for (const form of new Set(forms)) {
    const full = fold(form), words = strip(full).split(" ");
    if (words.length > 1 && codes.includes(words[0])) words.shift();
    if (words.length > 1 && codes.includes(words.at(-1))) words.pop();
    for (const name of [full, strip(full), words.join(" ")]) if (squash(name)) exact.add(canonical(squash(name)));
  }
  for (const key of exact) {
    for (const other of spellings(key)) if (other.length > 3) loose.add(other);
    for (const other of [key.endsWith("CHANNEL") ? key.slice(0, -7) : `${key}CHANNEL`, /\D1$/.test(key) ? key.slice(0, -1) : "", key.startsWith("THE") ? key.slice(3) : ""]) if (other.length > 4 && key.length > 3) loose.add(other);
  }
  return { exact: [...exact], loose: [...loose].filter((key) => !exact.has(key)) };
}
