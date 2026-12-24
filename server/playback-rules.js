import { allowed, restricts } from "./parental.js";
import { parseCatchupId } from "./catchup.js";
import { httpError } from "./security.js";

const LABEL_MS = 10 * 60_000, LABEL_LIMIT = 2000;

export function createPlaybackRules({ active, getConnection, itemLabel }) {
  const labels = new Map();
  function assertViewable(req, item) {
    const rules = active(req);
    if (restricts(rules) && (!item || !allowed(item, rules))) throw httpError(403, "This title isn't available on this profile.");
  }
  function label(req, connectionId, id, kind) {
    const c = getConnection(req, connectionId), key = JSON.stringify([req.user.id, req.session.profileId, c.id, id, kind]), hit = labels.get(key);
    if (hit?.expires > Date.now()) return hit.promise;
    const entry = { expires: Date.now() + LABEL_MS, promise: Promise.resolve(itemLabel(req, c, id, kind)) };
    labels.delete(key);
    labels.set(key, entry);
    if (labels.size > LABEL_LIMIT) labels.delete(labels.keys().next().value);
    entry.promise.then((value) => { if (!value) labels.delete(key); }, () => labels.delete(key));
    return entry.promise;
  }
  async function check(req, connectionId, id, kind, wantsSeries = false) {
    let item = await label(req, connectionId, id, kind), series = item;
    if (item?.type === "episode" && item.seriesId && (wantsSeries || !item.contentRating)) {
      series = await label(req, connectionId, item.seriesId, "series");
      item = { ...item, contentRating: item.contentRating || series?.contentRating };
    }
    assertViewable(req, item);
    req.seriesRating = series?.contentRating;
  }
  return {
    assertViewable,
    async viewableItem(req, item) {
      if (!restricts(active(req)) || item.providerType === "remote-media") return item;
      if (item.connectionId) await check(req, item.connectionId, item.id, item.type);
      else assertViewable(req, item);
      return item;
    },
    registerRoutes(app) {
      const guard = (read) => async (req, _res, next) => {
        const [connectionId, id, kind, wantsSeries] = read(req);
        if (id && restricts(active(req))) await check(req, connectionId, String(id), kind, wantsSeries);
        next();
      };
      const query = (kind, wantsSeries) => guard(({ query: q }) => [q.connectionId, q.itemId, String(q.kind || kind), wantsSeries]);
      app.get(["/api/playback", "/api/playback/options", "/api/details/file-info"], query("movie"));
      app.get(["/api/episodes", "/api/episodes/next"], query("episode", true));
      app.get("/api/epg", guard(({ query: q }) => [q.connectionId, q.itemId, "live"]));
      app.get("/api/catalog", guard(({ query: q }) => [q.connectionId, q.parentId, "series", true]));
      app.get("/api/channels/:connectionId/airing", guard(({ params, query: q }) => [params.connectionId, `live:${q.channel}`, "live"]));
    },
  };
}

export function createItemLabel({ stremioLabel, typed, xtreamCatalog, iptvCategories, playlist, named, plexRequest, plexToken, plexItem, decode, driveFile, driveToken, youtubeRequest }) {
  const list = (value) => [value ?? []].flat();
  async function plex(req, c, id) {
    const token = plexToken(req, c), folder = /^\d{1,20}$/.test(id) ? null : decode(id);
    const section = folder && /^\/library\/sections\/(\d+)\/all$/.exec(folder)?.[1];
    if (section) {
      const root = list((await plexRequest(c, "/library/sections", token)).MediaContainer?.Directory).find((x) => String(x.key) === section);
      return root && { type: "folder", title: String(root.title) };
    }
    const metadata = async (key) => {
      const data = (await plexRequest(c, `/library/metadata/${key}`, token)).MediaContainer || {};
      return list(data.Metadata || data.Video || data.Track || data.Directory)[0];
    };
    const key = folder ? /^\/library\/metadata\/(\d+)\/children$/.exec(folder)?.[1] : id;
    let x = key && await metadata(key);
    if (x?.type === "season" && /^\d{1,20}$/.test(String(x.parentRatingKey))) x = await metadata(x.parentRatingKey);
    return x && plexItem(req, c, x, token);
  }
  return async (req, c, id, kind) => {
    if (typed[c.type]) return typed[c.type].label(req, c, id);
    const channel = parseCatchupId(id)?.channelId;
    if (c.type === "stremio") return stremioLabel(req, c, id);
    if (c.type === "plex") return plex(req, c, id);
    if (c.type === "xtream") {
      const series = /^(\d+):\d+:[a-z0-9]{1,8}$/i.exec(id)?.[1], type = channel ? "live" : series ? "series" : kind;
      if (!["movie", "series", "live"].includes(type)) return;
      const x = (await xtreamCatalog(c, type)).find((entry) => String(entry?.series_id ?? entry?.stream_id) === (channel || series || id));
      if (!x) return;
      const category = `${type}:${x.category_id ?? ""}`;
      return { type, title: named(x.name, type).title, category, categoryLabel: (await iptvCategories(c, [type])).find((entry) => entry.id === category)?.name };
    }
    if (c.type === "m3u") {
      const x = (await playlist(c)).find((entry) => entry.id === (channel || id));
      return x && { type: "live", title: named(x.title, "live").title, category: x.category };
    }
    if (c.type === "local") return { type: "video", title: decode(id) };
    if (c.type === "drive") return id === "root" || id === c.config.folderId ? { type: "folder" } : { type: "video", title: (await driveFile(c, id, await driveToken(req, c))).name };
    if (c.type === "youtube" && /^[A-Za-z0-9_-]{11}$/.test(id)) {
      const snippet = list((await youtubeRequest(req, c, "videos", { part: "snippet", id })).items)[0]?.snippet;
      return snippet && { type: "video", title: snippet.title, subtitle: snippet.channelTitle };
    }
  };
}
