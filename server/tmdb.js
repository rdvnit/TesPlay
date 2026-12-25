import { providerError } from "./media.js";
import { scalarText } from "./text.js";

const TTL = 6 * 3600_000, PAGES = 3, MATCH_TTL = 24 * 3600_000, PATIENCE = 4000, REST = 30_000, LANES = 4;
const movieGenres = { action: 28, comedy: 35, drama: 18, horror: 27, scifi: 878, animation: 16, documentary: 99, family: 10751, thriller: 53, crime: 80, romance: 10749, war: 10752 };
const tvGenres = { action: 10759, comedy: 35, drama: 18, scifi: 10765, animation: 16, documentary: 99, family: 10751, crime: 80, war: 10768 };
const genre = (id, title) => ({ id: `genre-${id}`, title, group: "Genres", sources: [
  ...(movieGenres[id] ? [{ kind: "movie", path: "/discover/movie", params: { with_genres: movieGenres[id], sort_by: "vote_count.desc" } }] : []),
  ...(tvGenres[id] ? [{ kind: "series", path: "/discover/tv", params: { with_genres: tvGenres[id], sort_by: "vote_count.desc" } }] : []),
] });
const studio = (id, title, company) => ({ id: `studio-${id}`, title, group: "Studios", sources: [{ kind: "movie", path: "/discover/movie", params: { with_companies: company, sort_by: "popularity.desc" } }] });
const collection = (id, title, tmdbId) => ({ id: `collection-${id}`, title, group: "Film series", sources: [{ kind: "movie", path: `/collection/${tmdbId}`, parts: true }] });

export const DISCOVER = [
  { id: "trending", title: "Trending this week", group: "Lists", sources: [{ kind: "movie", path: "/trending/movie/week" }, { kind: "series", path: "/trending/tv/week" }] },
  { id: "top-movies", title: "Top rated films", group: "Lists", sources: [{ kind: "movie", path: "/movie/top_rated" }] },
  { id: "top-series", title: "Top rated series", group: "Lists", sources: [{ kind: "series", path: "/tv/top_rated" }] },
  { id: "popular-movies", title: "Popular films", group: "Lists", sources: [{ kind: "movie", path: "/movie/popular" }] },
  { id: "popular-series", title: "Popular series", group: "Lists", sources: [{ kind: "series", path: "/tv/popular" }] },
  genre("action", "Action"), genre("comedy", "Comedy"), genre("drama", "Drama"), genre("scifi", "Science fiction"), genre("thriller", "Thriller"),
  genre("horror", "Horror"), genre("crime", "Crime"), genre("animation", "Animation"), genre("family", "Family"), genre("documentary", "Documentary"),
  genre("romance", "Romance"), genre("war", "War"),
  studio("marvel", "Marvel Studios", 420), studio("pixar", "Pixar", 3), studio("disney", "Walt Disney Pictures", 2), studio("ghibli", "Studio Ghibli", 10342),
  studio("dreamworks", "DreamWorks Animation", 521), studio("lucasfilm", "Lucasfilm", 1), studio("a24", "A24", 41077), studio("blumhouse", "Blumhouse", 3172),
  collection("bond", "James Bond", 645), collection("star-wars", "Star Wars", 10), collection("harry-potter", "Harry Potter", 1241),
  collection("lotr", "The Lord of the Rings", 119), collection("avengers", "The Avengers", 86311), collection("matrix", "The Matrix", 2344),
  collection("hunger-games", "The Hunger Games", 131635), collection("pirates", "Pirates of the Caribbean", 295), collection("ice-age", "Ice Age", 8354),
  collection("toy-story", "Toy Story", 10194), collection("shrek", "Shrek", 2150), collection("fast", "Fast & Furious", 9485),
];

export const titleKey = (title) => scalarText(title).replace(/\p{M}+/gu, "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, "");

export function createTmdb({ fetchData, key, now = Date.now }) {
  const cache = new Map();
  async function check(secret) {
    const u = new URL("https://api.themoviedb.org/3/configuration"), bearer = secret.length > 40;
    if (!bearer) u.searchParams.set("api_key", secret);
    await fetchData(u, { headers: { Accept: "application/json", ...(bearer ? { Authorization: `Bearer ${secret}` } : {}) } })
      .catch(error => { throw /HTTP 401/.test(error.message) ? providerError("TMDB did not accept this key.", 400) : providerError("TMDB is not responding. Try again later.", 502); });
  }
  async function get(path, params = {}, keep = true) {
    const secret = key();
    if (!secret) throw providerError("Add a TMDB API key in Settings → Online services to use Discover.", 409);
    const u = new URL(`https://api.themoviedb.org/3${path}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
    const bearer = secret.length > 40;
    if (!bearer) u.searchParams.set("api_key", secret);
    const id = u.toString().replace(/api_key=[^&]+/, "");
    const hit = cache.get(id);
    if (hit && now() - hit.at < TTL) return hit.value;
    const value = await fetchData(u, { headers: { Accept: "application/json", ...(bearer ? { Authorization: `Bearer ${secret}` } : {}) } })
      .catch(error => { throw /HTTP 401/.test(error.message) ? providerError("TMDB did not accept the API key. Check it in Settings → Online services.", 400) : error; });
    if (!keep) return value;
    cache.set(id, { at: now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  }
  async function titles(list) {
    if (!key()) throw providerError("Add a TMDB API key in Settings → Online services to use Discover.", 409);
    const out = [];
    const lists = await Promise.all(list.sources.map(async (source) => {
      if (source.parts) return ((await get(source.path)).parts || []).sort((a, b) => String(a.release_date).localeCompare(String(b.release_date))).map(x => ({ x, kind: source.kind }));
      const pages = await Promise.all(Array.from({ length: PAGES }, (_, i) => get(source.path, { ...source.params, page: i + 1 }).catch(() => ({ results: [] }))));
      return pages.flatMap(p => (p.results || []).map(x => ({ x, kind: source.kind === "movie" || x.media_type === "movie" ? "movie" : "series" })));
    }));
    for (let i = 0; lists.some(l => i < l.length); i++)
      for (const l of lists) if (l[i]) out.push(l[i]);
    return out.map(({ x, kind }) => ({ tmdbId: String(x.id), kind, title: x.title || x.name || "", originalTitle: x.original_title || x.original_name || "",
      year: String(x.release_date || x.first_air_date || "").slice(0, 4) }));
  }
  async function findId(kind, { tmdbId, title, year }) {
    if (/^\d{1,10}$/.test(String(tmdbId || ""))) return String(tmdbId);
    if (!titleKey(title)) return null;
    const tv = kind === "series";
    const params = { query: title, ...(year ? { [tv ? "first_air_date_year" : "year"]: year } : {}) };
    const results = (await get(tv ? "/search/tv" : "/search/movie", params)).results || [];
    const wanted = titleKey(title);
    const hit = results.find(x => titleKey(x.name || x.title) === wanted || titleKey(x.original_name || x.original_title) === wanted) || (results.length === 1 ? results[0] : null);
    return hit ? String(hit.id) : null;
  }
  const matches = new Map(), waiting = [];
  let active = 0, restUntil = 0;
  async function ask(path, params) {
    if (now() < restUntil) throw providerError("TMDB is not responding. Try again later.", 502);
    if (active >= LANES) await new Promise(resolve => waiting.push(resolve));
    else active++;
    try { return await get(path, params, false); }
    catch (error) {
      if (/HTTP 404/.test(error.message)) return null;
      restUntil = now() + (/HTTP 429/.test(error.message) ? 2000 : REST);
      throw error;
    } finally { if (waiting.length) waiting.shift()(); else active--; }
  }
  function remembered(id, load) {
    const hit = matches.get(id);
    if (hit && now() - hit.at < MATCH_TTL) return hit.value;
    const value = load();
    matches.set(id, { at: now(), value });
    if (matches.size > 20_000) matches.delete(matches.keys().next().value);
    value.catch(() => { if (matches.get(id)?.value === value) matches.delete(id); });
    return value;
  }
  const paths = x => x ? { id: String(x.id), poster: x.poster_path || null, backdrop: x.backdrop_path || null } : null;
  const match = (kind, { id, title, year }) => remembered(`${kind}:${id || ""}:${titleKey(title)}:${year || ""}`, async () => {
    const tv = kind === "series", type = tv ? "tv" : "movie", wanted = titleKey(title);
    if (/^tt/.test(id || "")) {
      const found = (await ask(`/find/${id}`, { external_source: "imdb_id" }))?.[`${type}_results`]?.[0];
      if (found) return paths(found);
    } else if (id) {
      const found = await ask(`/${type}/${id}`);
      if (found) return paths(found);
    }
    if (!wanted) return null;
    const search = async params => ((await ask(`/search/${type}`, { query: title, ...params }))?.results || [])
      .filter(x => titleKey(x.name || x.title) === wanted || titleKey(x.original_name || x.original_title) === wanted);
    const yearOf = x => Number(String(x.first_air_date || x.release_date || "").slice(0, 4));
    if (year) {
      const exact = (await search({ [tv ? "first_air_date_year" : "year"]: year })).find(x => yearOf(x) === Number(year));
      if (exact) return paths(exact);
    }
    const near = (await search()).filter(x => !year || Math.abs(yearOf(x) - Number(year)) <= 1).sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0));
    return near.length === 1 || near.length > 1 && near[0].vote_count > 20 * (near[1].vote_count || 0) ? paths(near[0]) : null;
  });
  async function find({ kind, image, ...wanted }) {
    const found = await match(kind, wanted);
    const [, season, episode] = /^s(\d+)e(\d+)$/.exec(image) || [];
    if (!found) return null;
    const file = season ? (await remembered(`season:${found.id}:${season}`, async () =>
      new Map(((await ask(`/tv/${found.id}/season/${season}`))?.episodes || []).map(e => [String(e.episode_number), e.still_path])))).get(String(Number(episode))) : found[image];
    return file ? `https://image.tmdb.org/t/p/${season ? "w780" : image === "backdrop" ? "w1280" : "w500"}${file}` : null;
  }
  async function artwork(wanted) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(providerError("TMDB is not responding. Try again later.", 504)), PATIENCE); });
    try { return await Promise.race([find(wanted), late]); } finally { clearTimeout(timer); }
  }
  async function logo(kind, id) {
    const images = await get(`/${kind === "series" ? "tv" : "movie"}/${id}/images`, { include_image_language: "en,null" });
    const logos = (images.logos || []).filter(l => l.file_path && /\.(png|svg)$/i.test(l.file_path));
    const best = logos.find(l => l.iso_639_1 === "en") || logos[0];
    return best ? `https://image.tmdb.org/t/p/w500${best.file_path.replace(/\.svg$/i, ".png")}` : null;
  }
  async function info(kind, id) {
    const tv = kind === "series";
    const x = await get(`/${tv ? "tv" : "movie"}/${id}`, { append_to_response: "credits" });
    const crew = x.credits?.crew || [];
    const names = (list, limit = 4) => [...new Set(list.map(p => p.name).filter(Boolean))].slice(0, limit);
    const language = x.original_language ? new Intl.DisplayNames(["en"], { type: "language" }).of(x.original_language) : undefined;
    const out = {
      originalTitle: (x.original_title || x.original_name) !== (x.title || x.name) ? x.original_title || x.original_name : undefined,
      releaseDate: x.release_date || x.first_air_date || undefined,
      lastAirDate: tv ? x.last_air_date || undefined : undefined,
      status: tv ? x.status || undefined : undefined,
      seasons: tv ? x.number_of_seasons || undefined : undefined,
      episodes: tv ? x.number_of_episodes || undefined : undefined,
      runtime: (tv ? x.episode_run_time?.[0] : x.runtime) || undefined,
      genres: names(x.genres || [], 3),
      originalLanguage: language,
      countries: names(x.production_countries || [], 3),
      networks: tv ? names(x.networks || [], 3) : [],
      studios: names(x.production_companies || [], 3),
      directors: tv ? names(x.created_by || []) : names(crew.filter(p => p.job === "Director")),
      writers: names(crew.filter(p => ["Screenplay", "Writer"].includes(p.job)), 3),
      producers: names(crew.filter(p => p.job === "Producer"), 3),
      cast: (x.credits?.cast || []).slice(0, 15).map(p => ({ name: p.name, character: p.character || undefined, photo: p.profile_path ? `https://image.tmdb.org/t/p/w185${p.profile_path}` : undefined })).filter(p => p.name),
      budget: !tv && x.budget > 0 ? x.budget : undefined,
      revenue: !tv && x.revenue > 0 ? x.revenue : undefined,
    };
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)));
  }
  return { check, get, titles, findId, match, artwork, logo, info, configured: () => !!key() };
}

export function matchLibrary(wanted, entries) {
  const byId = new Map(), byTitleYear = new Map(), byTitle = new Map();
  for (const e of entries) {
    const kind = e.kind === "series" ? "series" : "movie";
    if (e.tmdbId) byId.set(`${kind}:${e.tmdbId}`, byId.get(`${kind}:${e.tmdbId}`) || e);
    const t = e.titleKey ??= titleKey(e.title);
    if (!t) continue;
    if (e.year) byTitleYear.set(`${kind}:${t}:${e.year}`, byTitleYear.get(`${kind}:${t}:${e.year}`) || e);
    const same = byTitle.get(`${kind}:${t}`);
    if (same) same.push(e); else byTitle.set(`${kind}:${t}`, [e]);
  }
  const seen = new Set(), out = [];
  for (const w of wanted) {
    const keys = [titleKey(w.title), titleKey(w.originalTitle)].filter(Boolean);
    let hit = byId.get(`${w.kind}:${w.tmdbId}`);
    for (const t of keys) hit ||= byTitleYear.get(`${w.kind}:${t}:${w.year}`);
    for (const t of keys) { const same = byTitle.get(`${w.kind}:${t}`); if (!hit && same?.length === 1 && (!same[0].year || !w.year || Math.abs(Number(same[0].year) - Number(w.year)) <= 1)) hit = same[0]; }
    if (hit && !hit.item) hit.item = hit.make();
    const id = hit && `${hit.item.connectionId}:${hit.item.type}:${hit.item.id}`;
    if (hit && !seen.has(id)) { seen.add(id); out.push(w.tmdbId ? { ...hit.item, tmdb: { id: w.tmdbId } } : hit.item); }
  }
  return out;
}
