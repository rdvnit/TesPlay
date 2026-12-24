import { SESSION_COOKIE, cleanText, httpError } from "./security.js";
import { codeMatches, filterPayload, hashCode, restricts, validateParental } from "./parental.js";

const CODE_KEY = "householdCode";
const PARENTAL_FIELDS = ["kids", "maxAge", "hideAdult", "locked"];

export function registerProfileRoutes(
  app,
  { store, getProfileId, authStatus },
) {
  const misses = new Map();
  function checkCode(req, code, { required = true } = {}) {
    const stored = store.userSetting(req.user.id, CODE_KEY);
    if (!stored) { if (required) throw httpError(400, "Set a household code first, in Settings → Accounts → Profiles."); return; }
    const now = Date.now(), entry = misses.get(req.user.id);
    if (entry && entry.count >= 5 && now - entry.at < 60_000) throw httpError(429, "Too many wrong codes. Try again in a minute.");
    if (!codeMatches(stored, typeof code === "string" ? code : String(code ?? ""))) {
      misses.set(req.user.id, { count: entry && now - entry.at < 60_000 ? entry.count + 1 : 1, at: now });
      throw httpError(403, "That's not the household code.");
    }
    misses.delete(req.user.id);
  }
  const active = (req) => { const id = getProfileId(req); return id ? store.parentalOf(id) : null; };
  const listing = (req) => ({
    profiles: store.profiles(req.user.id),
    activeProfileId: req.session.profileId,
    householdCode: !!store.userSetting(req.user.id, CODE_KEY),
  });
  const notFromKids = (req) => { if (active(req)?.kids) checkCode(req, req.body?.code); };

  const adminPaths = /^\/(connections|accounts|account\/password|settings|processing|free-tv|setup-codes|plex\/pin|plex\/[^/]+\/(server|servers|profile|profiles)|jellyfin\/|stremio\/(link|addon)|drive\/auth|youtube\/auth|browsers)/;
  app.use("/api", (req, res, next) => {
    const writes = req.method !== "GET" || /^\/connections\/[^/]+\/config/.test(req.path);
    if (writes && adminPaths.test(req.path) && active(req)?.kids) return next(httpError(403, "A kids profile can't change this. Switch to another profile."));
    next();
  });
  app.use("/api", (req, res, next) => {
    if (req.method !== "GET" || /^\/(library|profiles|auth|account|accounts|settings|player|remote\/events|health)\b/.test(req.path)) return next();
    const rules = active(req);
    if (!restricts(rules)) return next();
    const json = res.json.bind(res);
    res.json = (body) => json(res.statusCode >= 400 ? body : filterPayload(body, rules));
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
    if (req.params.id !== req.session.profileId && store.profileOwned(req.user.id, req.params.id)
      && (store.parentalOf(req.params.id).locked || active(req)?.kids)) checkCode(req, req.body?.code, { required: false });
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
