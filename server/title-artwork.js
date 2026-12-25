import { channelCountry } from "./channel-logos.js";

const sources = new Set(["plex", "xtream", "jellyfin", "emby", "silo", "stremio", "channels"]);
const text = (value) => typeof value === "string" ? value : "";
const link = (base, kind, image, title, year, id) => `${base || "/api/media/none"}?${new URLSearchParams({ art: `${kind}.${image}`, t: title.slice(0, 200), ...(year ? { y: year } : {}), ...(id ? { i: id } : {}) })}`;
const plain = (url) => url === undefined || /^\/api\/media\/a_[\w-]+$/.test(url);

function decorate(item, enabled) {
  const { tmdb, ...rest } = item;
  const episode = item.type === "episode", kind = item.type === "movie" ? "movie" : "series", title = text(episode ? item.subtitle : item.title);
  if (!enabled || !title || !plain(item.poster) || !plain(item.backdrop)) return tmdb ? rest : item;
  const year = /\d{4}/.exec(String(tmdb?.year || (episode ? "" : item.year) || ""))?.[0], id = tmdb?.id;
  const still = episode && item.providerType !== "plex";
  const numbered = item.seasonNumber > 0 && item.episodeNumber > 0;
  if ((item.poster || id) && (!still || numbered)) rest.poster = link(item.poster, kind, still ? `s${item.seasonNumber}e${item.episodeNumber}` : "poster", title, year, id);
  if (item.backdrop || item.poster) rest.backdrop = link(item.backdrop || item.poster, kind, "backdrop", title, year, id);
  return rest;
}

function decorateChannel(item, logos) {
  const { guideId, ...rest } = item;
  if (!logos || !plain(item.poster)) return guideId === undefined ? item : rest;
  const title = text(item.title).slice(0, 200), country = channelCountry(text(item.categoryLabel) || text(item.category)), id = text(guideId).slice(0, 100);
  if (logos.find(title, country, id)) rest.poster = `${item.poster || "/api/media/none"}?${new URLSearchParams({ art: "live.logo", t: title, ...(country ? { c: country } : {}), ...(id ? { i: id } : {}) })}`;
  return rest;
}

export function titleArtwork(value, enabled, logos, depth = 0) {
  if (depth > 6 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((entry) => titleArtwork(entry, enabled, logos, depth + 1));
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  if (typeof value.id === "string" && ["movie", "series", "episode"].includes(value.type) && sources.has(value.providerType)) value = decorate(value, enabled);
  else if (typeof value.id === "string" && value.type === "live" && ["xtream", "m3u"].includes(value.providerType)) value = decorateChannel(value, logos);
  let copy;
  for (const [key, entry] of Object.entries(value)) {
    if (!entry || typeof entry !== "object") continue;
    const next = titleArtwork(entry, enabled, logos, depth + 1);
    if (next !== entry) (copy ??= { ...value })[key] = next;
  }
  return copy || value;
}

export function readArtwork(query = {}) {
  if (query.art === "live.logo") {
    const title = text(query.t).slice(0, 200);
    return title ? { logo: [title, text(query.c).slice(0, 4) || null, text(query.i).slice(0, 100)] } : null;
  }
  const [, kind, image] = /^(movie|series)\.(poster|backdrop|s\d{1,4}e\d{1,5})$/.exec(text(query.art)) || [];
  const title = text(query.t);
  if (!kind || !title || title.length > 200) return null;
  return { kind, image, title, year: /^\d{4}$/.test(text(query.y)) ? query.y : "", id: /^(\d{1,10}|tt\d{5,12})$/.test(text(query.i)) ? query.i : "" };
}
