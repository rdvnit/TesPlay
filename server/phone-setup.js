import { randomInt } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { hashToken, httpError } from "./security.js";
import { supportedConnections, validateConnection } from "./connection-routes.js";

export const SETUP_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const SETUP_CODE_LIFETIME_MS = 10 * 60_000;
const MAX_FAILURES = 5;
const PLEX_CHECK_GAP_MS = 2000;
const PHONE_FIELDS = {
  xtream: { required: ["url", "username", "password"] },
  m3u: { required: ["url"] },
  plex: { required: ["url", "token"] },
  jellyfin: { required: ["url", "username"], optional: ["password"] },
  emby: { required: ["url", "username"], optional: ["password"] },
  silo: { required: ["url", "username"], optional: ["password"] },
  channels: { required: ["url"], optional: ["maxQuality"] },
};
const JELLYFIN_CHECK_GAP_MS = 2000;
const gone = () =>
  httpError(410, "This setup code has expired or was already used. Show a new code on the screen.");

export function normalizeSetupCode(value) {
  const code = typeof value === "string" ? value.toUpperCase().replace(/[\s-]/g, "") : "";
  return code.length === 8 && [...code].every((c) => SETUP_CODE_ALPHABET.includes(c)) ? code : null;
}

export function createSetupCodes({ now = Date.now, capacity = 500 } = {}) {
  const codes = new Map();
  function prune() {
    for (const [key, entry] of codes) if (entry.expiresAt <= now()) codes.delete(key);
  }
  function get(value) {
    prune();
    const code = normalizeSetupCode(value);
    return code ? codes.get(hashToken(code)) ?? null : null;
  }
  return {
    create({ userId, profileId, sessionId }) {
      prune();
      for (const [key, entry] of codes) if (entry.sessionId === sessionId) codes.delete(key);
      if (codes.size >= capacity) throw httpError(429, "Too many setup codes are open. Try again shortly.");
      let code;
      do code = Array.from({ length: 8 }, () => SETUP_CODE_ALPHABET[randomInt(SETUP_CODE_ALPHABET.length)]).join("");
      while (codes.has(hashToken(code)));
      const expiresAt = now() + SETUP_CODE_LIFETIME_MS;
      codes.set(hashToken(code), { userId, profileId, sessionId, expiresAt, status: "waiting", failures: 0, busy: false, plex: null, jellyfin: null, connection: null });
      return { code, expiresAt };
    },
    waiting(value) {
      const entry = get(value);
      return entry?.status === "waiting" ? entry : null;
    },
    forSession(value, sessionId) {
      const entry = get(value);
      return entry?.sessionId === sessionId ? entry : null;
    },
    fail(value) {
      const entry = get(value);
      if (entry && ++entry.failures >= MAX_FAILURES) codes.delete(hashToken(normalizeSetupCode(value)));
    },
    close() {
      codes.clear();
    },
  };
}

function phoneConfig(type, config) {
  const spec = PHONE_FIELDS[type];
  if (!spec || !supportedConnections.includes(type))
    throw httpError(400, "This source type cannot be added from a phone yet.");
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw httpError(400, "Connection settings must be a JSON object.");
  const result = {};
  for (const key of [...spec.required, ...(spec.optional ?? [])]) {
    const value = config[key];
    if (value === undefined || value === null || value === "") {
      if (spec.required.includes(key)) throw httpError(400, `Enter the ${key === "url" ? "address" : key}.`);
      continue;
    }
    if (typeof value !== "string" || value.length > 2048)
      throw httpError(400, "Each setting must be text of up to 2048 characters.");
    result[key] = value.trim();
  }
  let url;
  try { url = new URL(result.url); } catch {}
  if (!url || !["http:", "https:"].includes(url.protocol))
    throw httpError(400, "Enter an address that starts with http:// or https://.");
  return result;
}

export function registerPhoneSetupRoutes(app, { store, ctx, publicUrl, requireAuth, now }) {
  const clock = now ?? Date.now;
  const codes = createSetupCodes({ now: clock });
  const limit = (limit, windowMs, error, extra = {}) =>
    rateLimit({ windowMs, limit, standardHeaders: "draft-8", legacyHeaders: false, message: { error }, ...extra });
  const phoneLimit = limit(30, 10 * 60_000, "Too many setup requests. Try again in a few minutes.");
  const failedLimit = limit(10, 15 * 60_000, "Too many invalid setup attempts. Try again in 15 minutes.", { skipSuccessfulRequests: true });
  const plexPollLimit = limit(40, 60_000, "Slow down Plex sign-in checks for a moment.");
  const jellyfinPollLimit = limit(40, 60_000, "Slow down Jellyfin sign-in checks for a moment.");
  const createLimit = limit(10, 10 * 60_000, "Too many setup codes. Try again in a few minutes.", { keyGenerator: (req) => req.user.id });
  const statusLimit = limit(60, 60_000, "Slow down setup checks for a moment.", { keyGenerator: (req) => req.user.id });
  const requireScreen = (req, res, next) =>
    requireAuth(req, res, (error) =>
      error ? next(error) : req.session.scope === "remote" ? next(httpError(403, "This browser is authorized as a remote only.")) : next());
  const types = () => Object.keys(PHONE_FIELDS).filter((type) => supportedConnections.includes(type));

  function ownerOf(entry) {
    const user = store.findUserById(entry.userId);
    const session = store.sessionById(entry.sessionId);
    return user && !user.disabled && user.role === "owner" && session?.user_id === user.id ? user : null;
  }
  function requireOwner(entry) {
    const user = ownerOf(entry);
    if (!user)
      throw httpError(403, "Only the server owner can add media sources. Ask the owner to show a setup code on their screen.");
    return user;
  }
  function waiting(req) {
    const entry = codes.waiting(req.body?.code);
    if (!entry) throw gone();
    return entry;
  }
  function finish(entry, value) {
    const user = requireOwner(entry);
    const saved = store.saveConnection(user.id, validateConnection(value));
    entry.status = "done";
    entry.plex = null;
    entry.jellyfin = null;
    entry.connection = { id: saved.id, type: saved.type, name: saved.name };
    return entry.connection;
  }
  const plexPin = () => {
    if (!ctx.plexPin) throw httpError(503, "Plex sign-in is unavailable on this server.");
    return ctx.plexPin;
  };
  const busy = () => httpError(409, "This setup code is busy. Try again in a moment.");

  app.post("/api/setup-codes", requireScreen, createLimit, (req, res) => {
    const profileId = ctx.getProfileId(req);
    const { code, expiresAt } = codes.create({ userId: req.user.id, profileId, sessionId: req.session.id });
    const origin = publicUrl || req.get("origin") || `${req.protocol}://${req.get("host")}`;
    const url = new URL("/connect", origin);
    url.searchParams.set("c", code);
    res.status(201).json({ code, url: url.href, expiresAt, canAddConnections: req.user.role === "owner" });
  });
  app.get("/api/setup-codes/:code", requireScreen, statusLimit, (req, res) => {
    const entry = codes.forSession(req.params.code, req.session.id);
    if (!entry) return res.json({ status: "expired" });
    res.json({ status: entry.status, ...(entry.connection ? { connection: entry.connection } : {}) });
  });

  app.use("/api/connect", failedLimit);
  app.post("/api/connect/peek", phoneLimit, (req, res) => {
    const entry = waiting(req);
    const canAddConnections = Boolean(ownerOf(entry));
    res.json({
      valid: true,
      expiresAt: entry.expiresAt,
      canAddConnections,
      types: canAddConnections ? types() : [],
      plexSignIn: canAddConnections && Boolean(ctx.plexPin),
      jellyfinQuickConnect: canAddConnections && Boolean(ctx.jellyfinQuickConnect),
      ...(canAddConnections ? {} : { message: "Only the server owner can add media sources. Ask the owner to show a setup code on their screen." }),
    });
  });
  app.post("/api/connect/submit", phoneLimit, (req, res) => {
    const entry = waiting(req);
    if (entry.busy) throw busy();
    requireOwner(entry);
    try {
      const type = req.body?.type;
      const value = { type, config: phoneConfig(type, req.body?.config) };
      if (req.body?.name !== undefined) value.name = req.body.name;
      res.status(201).json({ connection: finish(entry, value) });
    } catch (error) {
      if (error.status === 400) codes.fail(req.body?.code);
      throw error;
    }
  });
  app.post("/api/connect/plex/pin", phoneLimit, async (req, res) => {
    const entry = waiting(req);
    if (entry.busy) throw busy();
    requireOwner(entry);
    const helper = plexPin();
    entry.busy = true;
    try {
      const forward = new URL("/connect", publicUrl || req.get("origin") || `${req.protocol}://${req.get("host")}`);
      forward.searchParams.set("c", normalizeSetupCode(req.body.code));
      forward.searchParams.set("plex", "1");
      const pin = await helper.start(forward.href);
      entry.plex = { id: pin.id, code: pin.code, clientIdentifier: pin.clientIdentifier, nextCheckAt: 0, auth: null };
      res.json({ url: pin.url, expiresAt: entry.expiresAt });
    } finally {
      entry.busy = false;
    }
  });
  app.post("/api/connect/plex/check", plexPollLimit, async (req, res) => {
    const entry = waiting(req);
    if (!entry.plex) throw httpError(409, "Start Plex sign-in first.");
    const publicServers = (servers) => servers.map((s) => ({ id: s.clientIdentifier, name: String(s.name || "Plex Media Server") }));
    if (entry.plex.auth) return res.json({ status: "choose", servers: publicServers(entry.plex.auth.servers) });
    if (entry.busy || clock() < entry.plex.nextCheckAt)
      return res.json({ status: "pending" });
    requireOwner(entry);
    const helper = plexPin();
    const pending = entry.plex;
    entry.busy = true;
    try {
      const approved = await helper.check(pending);
      pending.nextCheckAt = clock() + PLEX_CHECK_GAP_MS;
      if (!approved) return res.json({ status: "pending" });
      const servers = approved.servers.filter((s) => s.connections.length);
      if (!servers.length) {
        entry.plex = null;
        throw httpError(409, "Plex signed in, but this Plex account has no reachable Plex Media Server.");
      }
      if (servers.length > 1) {
        pending.auth = { authToken: approved.authToken, servers };
        return res.json({ status: "choose", servers: publicServers(servers) });
      }
      const config = helper.config({ clientIdentifier: pending.clientIdentifier, authToken: approved.authToken, server: servers[0], profileId: entry.profileId });
      res.json({ status: "done", connection: finish(entry, { type: "plex", name: "Plex", config }) });
    } finally {
      entry.busy = false;
    }
  });
  app.post("/api/connect/plex/server", phoneLimit, (req, res) => {
    const entry = waiting(req);
    const auth = entry.plex?.auth;
    if (!auth) throw httpError(409, "Sign in to Plex first.");
    const server = auth.servers.find((s) => s.clientIdentifier === req.body?.serverId);
    if (!server) throw httpError(400, "Choose a server returned by Plex.");
    const config = plexPin().config({ clientIdentifier: entry.plex.clientIdentifier, authToken: auth.authToken, server, profileId: entry.profileId });
    res.json({ status: "done", connection: finish(entry, { type: "plex", name: "Plex", config }) });
  });

  const jellyfinQuickConnect = () => {
    if (!ctx.jellyfinQuickConnect) throw httpError(503, "Jellyfin Quick Connect is unavailable on this server.");
    return ctx.jellyfinQuickConnect;
  };
  app.post("/api/connect/jellyfin/quickconnect", phoneLimit, async (req, res) => {
    const entry = waiting(req);
    if (entry.busy) throw busy();
    requireOwner(entry);
    const helper = jellyfinQuickConnect();
    entry.busy = true;
    try {
      const url = req.body?.url;
      if (typeof url !== "string" || url.length > 2048) throw httpError(400, "Enter the address.");
      const started = await helper.start(url.trim(), entry.userId);
      entry.jellyfin = { url: started.url, privateHosts: started.privateHosts, device: started.device, secret: started.secret, nextCheckAt: 0 };
      res.json({ code: started.code, expiresAt: entry.expiresAt });
    } catch (error) {
      if (error.status === 400) codes.fail(req.body?.code);
      throw error;
    } finally {
      entry.busy = false;
    }
  });
  app.post("/api/connect/jellyfin/quickconnect/check", jellyfinPollLimit, async (req, res) => {
    const entry = waiting(req);
    if (!entry.jellyfin) throw httpError(409, "Start Jellyfin Quick Connect first.");
    if (entry.busy || clock() < entry.jellyfin.nextCheckAt) return res.json({ status: "pending" });
    requireOwner(entry);
    const helper = jellyfinQuickConnect();
    const pending = entry.jellyfin;
    entry.busy = true;
    try {
      const signed = await helper.check(pending);
      pending.nextCheckAt = clock() + JELLYFIN_CHECK_GAP_MS;
      if (!signed) return res.json({ status: "pending" });
      res.json({ status: "done", connection: finish(entry, { type: "jellyfin", name: "Jellyfin", config: helper.config(pending, signed) }) });
    } finally {
      entry.busy = false;
    }
  });
  return codes;
}
