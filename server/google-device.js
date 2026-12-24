import { rateLimit } from "express-rate-limit";
import {
  constantTimeEqual,
  cookieOptions,
  hashToken,
  httpError,
  randomToken,
} from "./security.js";

export const GOOGLE_DEVICE_COOKIE = "tesplay_google_device";
export const YOUTUBE_READONLY = "https://www.googleapis.com/auth/youtube.readonly";
export const GOOGLE_DEVICE_SCOPES = ["openid", "email", "profile", YOUTUBE_READONLY];
const DEVICE_CODE_URL = "https://oauth2.googleapis.com/device/code";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const MAX_LIFETIME_MS = 30 * 60_000;

async function googleRequest(url, { form, token } = {}) {
  const response = await fetch(url, {
    method: form ? "POST" : "GET",
    headers: {
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

export function createGoogleDeviceFlow({
  clientId,
  clientSecret,
  request = googleRequest,
  now = Date.now,
  capacity = 200,
}) {
  const flows = new Map();
  const call = (url, options) =>
    request(url, options).catch(() => {
      throw httpError(502, "Google could not be reached. Try again in a moment.");
    });
  const bound = (binding, flow) =>
    typeof binding === "string" && constantTimeEqual(hashToken(binding), flow.browserHash);
  function prune() {
    for (const [id, flow] of flows) if (flow.expiresAt <= now()) flows.delete(id);
  }
  return {
    async start(binding, previousBinding) {
      prune();
      for (const [id, flow] of flows) if (bound(previousBinding, flow)) flows.delete(id);
      if (flows.size >= capacity)
        throw httpError(429, "Too many Google sign-ins are waiting. Try again shortly.");
      const { status, body } = await call(DEVICE_CODE_URL, {
        form: { client_id: clientId, scope: GOOGLE_DEVICE_SCOPES.join(" ") },
      });
      if (status !== 200 || typeof body.device_code !== "string" || typeof body.user_code !== "string")
        throw httpError(502, "Google sign-in could not start. Check the server's Google device client settings.");
      const id = randomToken(24);
      const interval = Math.max(5, Number(body.interval) || 5);
      const expiresAt = now() + Math.min(MAX_LIFETIME_MS, (Number(body.expires_in) || 1800) * 1000);
      flows.set(id, {
        browserHash: hashToken(binding),
        deviceCode: body.device_code,
        interval,
        nextPollAt: now() + interval * 1000,
        expiresAt,
        busy: false,
      });
      const qrUrl = new URL("https://www.google.com/device");
      qrUrl.searchParams.set("user_code", body.user_code);
      return {
        id,
        userCode: body.user_code,
        verificationUrl: "https://www.google.com/device",
        qrUrl: qrUrl.href,
        interval,
        expiresAt,
      };
    },
    async poll(id, binding) {
      prune();
      const flow = typeof id === "string" ? flows.get(id) : undefined;
      if (!flow) return { status: "expired" };
      if (!bound(binding, flow))
        throw httpError(403, "Open this request on the screen that started it.");
      if (flow.busy || now() < flow.nextPollAt) return { status: "pending", interval: flow.interval };
      flow.busy = true;
      try {
        const { status, body } = await call(TOKEN_URL, {
          form: {
            client_id: clientId,
            client_secret: clientSecret,
            device_code: flow.deviceCode,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          },
        });
        if (body.error === "authorization_pending") return { status: "pending", interval: flow.interval };
        if (body.error === "slow_down") {
          flow.interval += 5;
          return { status: "pending", interval: flow.interval };
        }
        flows.delete(id);
        if (body.error === "access_denied") return { status: "denied" };
        if (["expired_token", "invalid_grant"].includes(body.error)) return { status: "expired" };
        if (status !== 200 || typeof body.access_token !== "string")
          throw httpError(502, "Google sign-in failed. Check the server's Google device client settings.");
        const info = await call(USERINFO_URL, { token: body.access_token });
        if (info.status !== 200 || typeof info.body.email !== "string" || info.body.email_verified !== true)
          throw httpError(502, "Google did not return a verified email address.");
        const sub = typeof info.body.sub === "string" && info.body.sub ? info.body.sub : undefined;
        return { status: "ok", email: info.body.email.trim().toLowerCase(), sub, tokens: body };
      } finally {
        flow.busy = false;
        flow.nextPollAt = now() + flow.interval * 1000;
      }
    },
    close() {
      flows.clear();
    },
  };
}

export function saveDeviceYouTube(store, userId, tokens, googleSub, now = Date.now) {
  if (!String(tokens.scope || "").split(/\s+/).includes(YOUTUBE_READONLY)) return false;
  const existing = store
    .listConnections(userId, true)
    .find((c) => c.type === "youtube" && c.config.oauthClient === "device");
  const refreshToken = tokens.refresh_token || existing?.config.refreshToken;
  if (!refreshToken) return false;
  store.saveConnection(userId, {
    ...(existing ? { id: existing.id } : { type: "youtube", name: "YouTube" }),
    config: {
      authMode: "oauth",
      oauthClient: "device",
      accessToken: tokens.access_token,
      refreshToken,
      expiresAt: now() + Number(tokens.expires_in || 3600) * 1000,
      ...(googleSub ? { googleSub } : {}),
    },
  });
  return true;
}

export function registerGoogleDeviceRoutes(
  app,
  { store, publicUrl, startSession, authStatus, clientId, clientSecret, request, now },
) {
  const flow =
    clientId && clientSecret
      ? createGoogleDeviceFlow({ clientId, clientSecret, request, now })
      : null;
  const limit = (limit, windowMs, error) =>
    rateLimit({ windowMs, limit, standardHeaders: "draft-8", legacyHeaders: false, message: { error } });
  const startLimit = limit(10, 15 * 60_000, "Too many Google sign-in requests. Try again in 15 minutes.");
  const pollLimit = limit(60, 60_000, "Slow down Google sign-in checks for a moment.");
  const cookie = (req) => ({
    ...cookieOptions(req, publicUrl),
    path: "/api/auth/google/device",
    sameSite: "strict",
    maxAge: MAX_LIFETIME_MS,
  });
  const clearCookie = (req, res) => {
    const { maxAge, ...options } = cookie(req);
    res.clearCookie(GOOGLE_DEVICE_COOKIE, options);
  };
  const requireFlow = (_req, _res, next) =>
    flow ? next() : next(httpError(404, "Google sign-in is not configured on this server."));

  app.get("/api/auth/google/device", (_req, res) => res.json({ enabled: Boolean(flow) }));
  app.post("/api/auth/google/device/start", requireFlow, startLimit, async (req, res) => {
    const binding = randomToken();
    const started = await flow.start(binding, req.cookies[GOOGLE_DEVICE_COOKIE]);
    res.cookie(GOOGLE_DEVICE_COOKIE, binding, cookie(req));
    res.status(201).json(started);
  });
  app.post("/api/auth/google/device/poll", requireFlow, pollLimit, async (req, res) => {
    const result = await flow.poll(req.body?.id, req.cookies[GOOGLE_DEVICE_COOKIE]);
    if (result.status === "pending") return res.json(result);
    clearCookie(req, res);
    if (result.status !== "ok") return res.json(result);
    const user = store.userForGoogleEmail(result.email);
    if (!user)
      throw Object.assign(
        httpError(403, `${result.email} is not linked to a TesPlay account. Ask the server owner to link this Google account to your account.`),
        { code: "google_unlinked" },
      );
    if (user.disabled) throw httpError(403, "This TesPlay account is disabled.");
    const youtube = saveDeviceYouTube(store, user.id, result.tokens, result.sub);
    startSession(req, res, user);
    res.json({ status: "ok", youtube, auth: authStatus(req) });
  });
  return { close: () => flow?.close() };
}
