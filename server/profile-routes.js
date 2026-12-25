import { SESSION_COOKIE, cleanText, httpError } from "./security.js";
import { codeMatches, filterPayload, hashCode, restricts, validateParental } from "./parental.js";

const CODE_KEY = "householdCode";
const PARENTAL_FIELDS = ["kids", "maxAge", "hideAdult", "locked"];

const id = "[^/]+";
const paths = (...list) => new RegExp(`^(?:${list.join("|")})/?$`, "i");
const SIGN_IN = ["/auth/.+", "/connect/.+", "/health", "/screen-check"];
const KIDS_MAY = {
  GET: paths(...SIGN_IN, "/connections", "/connection-capabilities", "/catalog", "/episodes(?:/next)?", "/playback(?:/options)?", "/details/file-info", "/epg",
    `/discover(?:/${id})?`, "/tmdb/(?:logo|info)", "/library/state", "/settings", "/player/preferences", "/processing/(?:screen|policy)", "/free-tv", "/profiles", "/browsers",
    "/subtitles/online", `(?:/v1)?/media/${id}`, `/plex/${id}/(?:continuity|sections|hubs|list|logo/${id})`, `/channels/${id}/(?:guide|now|airing)`, `/stremio/${id}/catalogs`,
    `/youtube/${id}/(?:home|feed|latest|subscriptions|playlists|search|channel/${id}/videos|playlist/${id}/videos)`, `/drive/artwork/${id}/${id}`,
    `/youtube/skips/${id}`, "/remote/(?:events|state|screens|media)", `/remote/media/${id}/(?:status|playback)`),
  POST: paths(...SIGN_IN, "/profiles", `/profiles/${id}/select`, "/account/household-code/check", "/library/(?:favorites|progress|stars|queue)", "/subtitles/online/download",
    `/media/${id}/heartbeat`, "/remote/(?:screen|screen/disconnect|connect|disconnect|pair|join|command|state)", "/linked-screens/(?:here|share|join|beat|control|invite|remove|leave)", `/remote/media/(?:link|upload|upload/${id}/complete)`),
  PUT: paths("/account/household-code", "/library/live-layout", `/remote/media/upload/${id}`),
  PATCH: paths(`/profiles/${id}`, "/player/preferences", "/processing/screen"),
  DELETE: paths(`/profiles/${id}`, `(?:/v1)?/media/${id}`, `/remote/media/${id}`),
};
const UNCHOSEN_MAY = {
  GET: paths(...SIGN_IN, "/profiles", "/settings"),
  POST: paths(...SIGN_IN, `/profiles/${id}/select`, "/account/household-code/check"),
};
const may = (list, req) => !!list[req.method === "HEAD" ? "GET" : req.method]?.test(req.path);

export function createProfileGuard(store) {
  const misses = new Map();
  const active = (req) => req.session?.profileId ? store.parentalOf(req.session.profileId) : null;
  function checkCode(req, code, { required = true } = {}) {
    const stored = store.userSetting(req.user.id, CODE_KEY);
    if (!stored) { if (required) throw httpError(400, "Set a household code first, in Settings → Accounts → Profiles."); return; }
    if (code === undefined || code === null || code === "") throw Object.assign(httpError(403, "This needs the household code."), { code: "household_code" });
    const now = Date.now(), entry = misses.get(req.user.id);
    if (entry && entry.count >= 5 && now - entry.at < 60_000) throw httpError(429, "Too many wrong codes. Try again in a minute.");
    if (!codeMatches(stored, typeof code === "string" ? code : String(code ?? ""))) {
      misses.set(req.user.id, { count: entry && now - entry.at < 60_000 ? entry.count + 1 : 1, at: now });
      throw httpError(403, "That's not the household code.");
    }
    misses.delete(req.user.id);
  }
  function openProfile(req, profileId, code, { proven = false } = {}) {
    // An attached phone shows its screen's profile, so its own stored profile decides too.
    const own = store.sessionById(req.session.id)?.profile_id;
    const leavesKids = [own, req.session.profileId].some((from) => from && from !== profileId && store.parentalOf(from).kids);
    if (leavesKids || (!proven && own !== profileId && store.parentalOf(profileId).locked)) checkCode(req, code, { required: false });
  }
  function gate(req, _res, next) {
    if (!req.session) return next();
    const rules = active(req);
    if (!rules && !may(UNCHOSEN_MAY, req)) return next(httpError(409, "Select a profile first."));
    if (rules?.kids && !may(KIDS_MAY, req)) return next(httpError(403, "A kids profile can't do this. Switch to another profile."));
    next();
  }
  return { active, checkCode, openProfile, gate };
}

export function registerProfileRoutes(
  app,
  { store, getProfileId, authStatus, guard },
) {
  const { active, checkCode, openProfile } = guard;
  const listing = (req) => ({
    profiles: store.profiles(req.user.id),
    activeProfileId: req.session.profileId,
    householdCode: !!store.userSetting(req.user.id, CODE_KEY),
  });
  const notFromKids = (req) => { if (active(req)?.kids) checkCode(req, req.body?.code); };

  app.use("/api", (req, res, next) => {
    if (!["GET", "HEAD"].includes(req.method) || /^\/(library|profiles|auth|account|accounts|settings|player|remote\/events|health)\b/i.test(req.path)) return next();
    const rules = active(req);
    if (!restricts(rules)) return next();
    const json = res.json.bind(res);
    res.json = (body) => json(res.statusCode >= 400 ? body : filterPayload(body, { ...rules, seriesRating: req.seriesRating }));
    next();
  });

  app.get("/api/profiles", (req, res) => res.json(listing(req)));
  app.post("/api/profiles", (req, res) => {
    notFromKids(req);
    const name = cleanText(req.body?.name, "Profile name", 40);
    const color = req.body?.color ?? "#d6ff5f";
    if (!/^#[0-9a-fA-F]{6}$/.test(color))
      throw httpError(400, "Choose a six-digit profile color.");
    store.createProfile(req.user.id, name, color);
    res.status(201).json(listing(req));
  });
  app.patch("/api/profiles/:id", (req, res) => {
    if (!store.profileOwned(req.user.id, req.params.id)) throw httpError(404, "That profile was not found.");
    const body = req.body || {};
    const parental = PARENTAL_FIELDS.some((key) => body[key] !== undefined);
    if (parental) checkCode(req, body.code);
    else notFromKids(req);
    const name = body.name === undefined ? undefined : cleanText(body.name, "Profile name", 40);
    if (body.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(body.color))) throw httpError(400, "Choose a six-digit profile color.");
    store.renameProfile(req.user.id, req.params.id, name, body.color);
    const current = store.profileSetting(req.params.id, "parental");
    store.setProfileSetting(req.params.id, "parental", validateParental({ avatar: body.avatar, ...(parental ? Object.fromEntries(PARENTAL_FIELDS.map((k) => [k, body[k]])) : {}) }, current));
    res.json(listing(req));
  });
  app.put("/api/account/household-code", (req, res) => {
    if (store.userSetting(req.user.id, CODE_KEY)) checkCode(req, req.body?.current);
    store.setUserSetting(req.user.id, CODE_KEY, hashCode(req.body?.code));
    res.json(listing(req));
  });
  app.post("/api/account/household-code/check", (req, res) => {
    checkCode(req, req.body?.code);
    res.json({ ok: true });
  });
  app.get("/api/player/preferences", (req, res) =>
    res.json(store.playerPreferences(req.user.id, getProfileId(req))),
  );
  app.patch("/api/player/preferences", (req, res) => {
    res.json(
      store.savePlayerPreferences(req.user.id, getProfileId(req), req.body),
    );
  });
  app.post("/api/profiles/:id/select", (req, res) => {
    if (store.profileOwned(req.user.id, req.params.id)) openProfile(req, req.params.id, req.body?.code);
    store.selectProfile(req.user.id, req.session.id, req.params.id);
    req.session.profileId = req.params.id;
    req.session.deviceMode = "browser";
    req.session.remoteRoomId = null;
    res.json(authStatus(req));
  });
  app.delete("/api/profiles/:id", (req, res) => {
    notFromKids(req);
    store.deleteProfile(req.user.id, req.params.id);
    const current = store.getSession(req.cookies[SESSION_COOKIE]);
    req.session = current.session;
    res.json(listing(req));
  });
}
