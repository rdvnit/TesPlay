import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { rateLimit } from "express-rate-limit";
import { providerError } from "./media.js";
import { removeClosed } from "./text.js";

const API = "https://api.opensubtitles.com/api/v1";
const HOSTS = ["api.opensubtitles.com", "vip-api.opensubtitles.com"];
const USER_AGENT = "TesPlay v0.3.0";
const MAX_BYTES = 2 * 1024 * 1024, SEARCH_TTL = 5 * 60_000, TOKEN_TTL = 23 * 3600_000;
const NOT_CONFIGURED = "Add an OpenSubtitles API key in Settings → Online services.";
const LANGUAGE = /^[a-z]{2,3}(?:-[a-z]{2,4})?$/i;

const timestamp = (t) => {
  const [clock, ms] = t.split(/[.,]/), parts = clock.split(":").map((n) => n.padStart(2, "0"));
  return `${(parts.length === 2 ? ["00", ...parts] : parts).join(":")}.${ms.padEnd(3, "0")}`;
};
const TIMING = /^\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})(.*)$/;

export function srtToVtt(input) {
  const text = String(input).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const cues = [];
  for (const block of text.split(/\n(?:[ \t]*\n)+/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => TIMING.test(l));
    if (at < 0 || at > 1) continue;
    const [, start, end] = TIMING.exec(lines[at]);
    const body = lines.slice(at + 1).map((l) => removeClosed(removeClosed(l, /\{\\[^}]*\}/g, "}"), /<(?!\/?[ibu]>)[^>]*>/gi, ">")
      .trimEnd()).filter(Boolean);
    if (body.length) cues.push(`${timestamp(start)} --> ${timestamp(end)}\n${body.join("\n")}`);
  }
  return cues.length ? `WEBVTT\n\n${cues.join("\n\n")}\n` : "";
}

export function createOpenSubtitles({ fetch: request = fetch, settings, now = Date.now }) {
  const searches = new Map();
  let session = null;
  async function call(base, pathname, { method = "GET", params, body, token, key = settings().key } = {}) {
    if (!key) throw providerError(NOT_CONFIGURED, 409);
    const u = new URL(`${base}${pathname}`);
    if (params) { for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") u.searchParams.set(k, String(v).toLowerCase()); u.searchParams.sort(); }
    let response;
    try {
      response = await request(u, { method, headers: { "Api-Key": key, "User-Agent": USER_AGENT, Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000) });
    } catch {
      throw providerError("OpenSubtitles is not responding. Try again later.", 502);
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    const reset = data.reset_time ? ` It resets in ${data.reset_time}.` : "";
    if (response.status === 401 || response.status === 403) throw Object.assign(providerError("OpenSubtitles did not accept the API key. Check it in Settings → Online services.", 400), { upstream: response.status });
    if (response.status === 406 || (response.status === 429 && pathname === "/download")) throw providerError(`The daily OpenSubtitles download limit is reached.${reset}`, 429);
    if (response.status === 429) throw providerError("OpenSubtitles is busy. Try again in a moment.", 429);
    if (response.status === 404) throw providerError("OpenSubtitles doesn't have that subtitle any more.", 404);
    throw providerError("OpenSubtitles is not responding. Try again later.", 502);
  }
  async function login() {
    const { key, username, password } = settings();
    if (!username || !password) return null;
    const fingerprint = `${key}\n${username}\n${password}`;
    if (session?.fingerprint === fingerprint && (session.rejected || now() - session.at < TOKEN_TTL)) return session.rejected ? null : session;
    try {
      const data = await call(API, "/login", { method: "POST", body: { username, password } });
      const base = HOSTS.includes(data.base_url) ? `https://${data.base_url}/api/v1` : API;
      session = data.token ? { fingerprint, token: data.token, base, at: now() } : { fingerprint, rejected: true };
    } catch (error) {
      if (error.upstream) session = { fingerprint, rejected: true };
      return null;
    }
    return session.rejected ? null : session;
  }
  async function search({ moviehash, tmdbId, imdbId, episode, season, query, year, languages }) {
    const params = episode
      ? { parent_tmdb_id: tmdbId, parent_imdb_id: tmdbId ? undefined : imdbId, season_number: season, episode_number: episode, type: "episode" }
      : { tmdb_id: tmdbId, imdb_id: tmdbId ? undefined : imdbId, type: "movie" };
    if (!tmdbId && !imdbId) Object.assign(params, { query, year: episode ? undefined : year });
    if (moviehash) params.moviehash = moviehash;
    params.languages = [...languages].sort().join(",");
    const id = JSON.stringify([params, languages]), hit = searches.get(id);
    if (hit && now() - hit.at < SEARCH_TTL) return hit.value;
    const data = await call(API, "/subtitles", { params });
    const order = languages.map((l) => l.toLowerCase());
    const rank = (l) => { const i = order.indexOf(String(l).toLowerCase()); return i < 0 ? order.length : i; };
    const value = (Array.isArray(data.data) ? data.data : []).flatMap((x) => {
      const a = x?.attributes || {}, file = Array.isArray(a.files) ? a.files[0] : null;
      if (!Number.isSafeInteger(file?.file_id)) return [];
      return [{ fileId: file.file_id, language: String(a.language || ""), release: String(a.release || file.file_name || "").slice(0, 200),
        downloads: Number(a.download_count) || 0, ...(a.moviehash_match === true ? { fileMatch: true } : {}), hearingImpaired: !!a.hearing_impaired, fps: Number(a.fps) || undefined,
        uploader: a.uploader?.name ? String(a.uploader.name).slice(0, 80) : undefined }];
    }).sort((a, b) => rank(a.language) - rank(b.language) || Number(!!b.fileMatch) - Number(!!a.fileMatch) || b.downloads - a.downloads);
    searches.set(id, { at: now(), value });
    if (searches.size > 200) searches.delete(searches.keys().next().value);
    return value;
  }
  async function link(fileId) {
    const download = (account) => call(account?.base || API, "/download", { method: "POST", body: { file_id: fileId }, token: account?.token });
    const account = await login();
    const data = await download(account).catch(async (error) => {
      if (!account || !error.upstream) throw error;
      session = null;
      return download(await login());
    });
    if (typeof data.link !== "string" || !data.link.startsWith("https://"))
      throw providerError(`The daily OpenSubtitles download limit is reached.${data.reset_time ? ` It resets in ${data.reset_time}.` : ""}`, 429);
    return data.link;
  }
  async function validate({ key, username, password }, { strict = false } = {}) {
    await call(API, "/subtitles", { key, params: { languages: "en", query: `check-${randomUUID()}` } }).catch((error) => {
      if (error.upstream) throw providerError("OpenSubtitles did not accept this key.", 400);
      if (strict) throw error;
    });
    if (username && password) await call(API, "/login", { method: "POST", body: { username, password }, key }).catch((error) => {
      if (error.upstream) throw providerError("OpenSubtitles did not accept that username or password.", 400);
      if (strict) throw error;
    });
  }
  return { search, link, validate, reset: () => { searches.clear(); session = null; } };
}

export function registerOpenSubtitlesRoutes(app, { ctx, route, tmdb, fetchData, dataDir, fetch: request, now }) {
  const saved = () => ctx.openSubtitles?.() || {};
  const client = createOpenSubtitles({ fetch: request, settings: saved, now });
  const cacheDir = path.join(dataDir || "data", "subtitle-cache");
  const limit = rateLimit({ windowMs: 60_000, limit: 30, keyGenerator: (req) => req.user.id, standardHeaders: "draft-8", legacyHeaders: false,
    message: { error: "Too many subtitle searches. Try again in a minute." } });
  const languagesOf = (value) => String(value || "").split(",").map((l) => l.trim()).filter((l) => LANGUAGE.test(l)).slice(0, 10);
  const isOwner = (req) => req.user?.role === "owner" && req.session?.scope !== "remote";
  const state = (req) => {
    const s = saved(), hasAccount = !!(s.username && s.password);
    return { configured: !!s.key, hasAccount, languages: s.languages || [], ...(isOwner(req) ? { keyEnd: s.key?.slice(-4), username: hasAccount ? s.username : undefined } : {}) };
  };
  const proposed = (req) => {
    if (!isOwner(req)) throw providerError("Only the server owner can set the OpenSubtitles key.", 403);
    const body = req.body || {}, current = saved();
    const field = (name, max) => body[name] === undefined ? current[name] : String(body[name]).trim().slice(0, max);
    const next = { key: field("key", 200), username: field("username", 100), password: body.password === undefined ? current.password : String(body.password).slice(0, 200),
      languages: body.languages === undefined ? current.languages : languagesOf(Array.isArray(body.languages) ? body.languages.join(",") : body.languages) };
    if (body.username !== undefined && !next.username) next.password = "";
    if (next.key && !/^[A-Za-z0-9_-]{16,200}$/.test(next.key)) throw providerError("That doesn't look like an OpenSubtitles API key.");
    return next;
  };
  const credentials = ({ key, username, password }) => JSON.stringify([key, username, password]);
  let tested = "";

  app.get("/api/settings/opensubtitles", route(async (req, res) => res.json(state(req))));
  app.post("/api/settings/opensubtitles/test", limit, route(async (req, res) => {
    const next = proposed(req);
    if (!next.key) throw providerError(NOT_CONFIGURED, 409);
    await client.validate(req.body?.username === undefined ? { key: next.key } : next, { strict: true });
    tested = req.body?.username === undefined ? credentials({ key: next.key }) : credentials(next);
    res.json({ ok: true });
  }));
  app.put("/api/settings/opensubtitles", route(async (req, res) => {
    const next = proposed(req), current = saved();
    if (!next.key) ctx.setOpenSubtitles?.(null);
    else {
      const changed = credentials(next);
      if (changed !== credentials(current) && changed !== tested) await client.validate(next);
      tested = "";
      ctx.setOpenSubtitles?.(next);
    }
    client.reset();
    res.json(state(req));
  }));

  app.get("/api/subtitles/online", limit, route(async (req, res) => {
    const s = saved();
    if (!s.key) throw providerError(NOT_CONFIGURED, 409);
    const q = req.query, episode = q.type === "episode";
    const num = (v) => /^\d{1,5}$/.test(String(v ?? "")) ? Number(v) : undefined;
    const title = String(q.title || "").replace(/[\p{Cc}]/gu, " ").trim().slice(0, 200);
    const year = /^\d{4}$/.test(String(q.year || "")) ? String(q.year) : undefined;
    let tmdbId = /^\d{1,10}$/.test(String(q.tmdbId || "")) ? String(Number(q.tmdbId)) : undefined;
    const imdbId = /^(?:tt)?\d{1,10}$/.test(String(q.imdbId || "")) ? String(Number(String(q.imdbId).replace(/^tt/, ""))) : undefined;
    const season = episode ? num(q.season) : undefined, ep = episode ? num(q.episode) : undefined;
    if (episode && (season === undefined || !ep)) throw providerError("This episode has no season and episode number to search with.");
    if (!tmdbId && !imdbId && title && tmdb?.configured()) tmdbId = await tmdb.findId(episode ? "series" : "movie", { title, year: episode ? "" : year }).catch(() => null) || undefined;
    if (!tmdbId && !imdbId && !title) throw providerError("This title has nothing to search subtitles with.");
    const languages = languagesOf(q.languages).length ? languagesOf(q.languages) : s.languages?.length ? s.languages : ["en"];
    res.json(await client.search({ moviehash: /^[0-9a-f]{16}$/.test(String(q.moviehash || "")) ? String(q.moviehash) : undefined, tmdbId, imdbId, episode: ep, season, query: title, year, languages }));
  }));

  app.post("/api/subtitles/online/download", limit, route(async (req, res) => {
    const fileId = req.body?.fileId;
    if (!Number.isSafeInteger(fileId) || fileId <= 0) throw providerError("Choose a subtitle from the list.");
    const file = path.join(cacheDir, `${fileId}.vtt`);
    let vtt = await readFile(file, "utf8").catch(() => "");
    if (!vtt) {
      if (!saved().key) throw providerError(NOT_CONFIGURED, 409);
      const raw = await fetchData(await client.link(fileId), { text: true, maxBytes: MAX_BYTES }).catch((error) => {
        throw providerError(/too large/.test(error.message) ? "That subtitle file is too large." : "OpenSubtitles is not responding. Try again later.", 502);
      });
      vtt = srtToVtt(raw);
      if (!vtt) throw providerError("That subtitle file couldn't be read. Pick another one.", 502);
      await mkdir(cacheDir, { recursive: true }).then(() => writeFile(file, vtt)).catch(() => {});
    }
    res.type("text/vtt; charset=utf-8").send(vtt);
  }));
}
