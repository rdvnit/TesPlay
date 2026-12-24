import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/index.js";
import { createGoogleDeviceFlow, GOOGLE_DEVICE_COOKIE, YOUTUBE_READONLY } from "../server/google-device.js";
import { createGoogleAuth, deviceYouTubeAccount } from "../server/google-auth.js";

function fakeGoogle() {
  const calls = [];
  const google = {
    calls,
    tokenReplies: [],
    email: "driver@gmail.com",
    verified: true,
    async request(url, { form, token } = {}) {
      calls.push({ url, form, token });
      if (url.endsWith("/device/code"))
        return { status: 200, body: { device_code: "device-secret", user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", expires_in: 1800, interval: 5 } };
      if (url.endsWith("/token")) return google.tokenReplies.shift() ?? { status: 428, body: { error: "authorization_pending" } };
      if (url.endsWith("/userinfo")) return { status: 200, body: { sub: "google-sub-1", email: google.email, email_verified: google.verified } };
      throw new Error(`unexpected ${url}`);
    },
  };
  return google;
}
const granted = (extra = {}) => ({ status: 200, body: { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600, scope: `openid email profile ${YOUTUBE_READONLY}`, ...extra } });

test("device flow throttles to Google's interval, single-flights, binds the screen and expires", async () => {
  let clock = 1_000_000;
  const google = fakeGoogle();
  const flow = createGoogleDeviceFlow({ clientId: "cid", clientSecret: "secret", request: (...a) => google.request(...a), now: () => clock });
  const started = await flow.start("binding-a".repeat(4));
  assert.equal(started.qrUrl, "https://www.google.com/device?user_code=ABCD-EFGH");
  assert.equal(started.interval, 5);
  assert.ok(!JSON.stringify(started).includes("device-secret"), "device code never leaves the server");
  await assert.rejects(flow.poll(started.id, "other-binding".repeat(3)), { status: 403 });
  assert.deepEqual(await flow.poll(started.id, "binding-a".repeat(4)), { status: "pending", interval: 5 });
  assert.equal(google.calls.filter((c) => c.url.endsWith("/token")).length, 0, "no Google call before the interval");
  clock += 5000;
  google.tokenReplies.push({ status: 403, body: { error: "slow_down" } });
  const [first, second] = await Promise.all([flow.poll(started.id, "binding-a".repeat(4)), flow.poll(started.id, "binding-a".repeat(4))]);
  assert.equal(first.interval, 10);
  assert.equal(second.status, "pending");
  assert.equal(google.calls.filter((c) => c.url.endsWith("/token")).length, 1, "concurrent polls share one Google request");
  assert.equal(google.calls.at(-1).form.grant_type, "urn:ietf:params:oauth:grant-type:device_code");
  clock += 10_000;
  google.tokenReplies.push({ status: 403, body: { error: "access_denied" } });
  assert.deepEqual(await flow.poll(started.id, "binding-a".repeat(4)), { status: "denied" });
  assert.deepEqual(await flow.poll(started.id, "binding-a".repeat(4)), { status: "expired" }, "terminal results are single use");

  const late = await flow.start("binding-b".repeat(4));
  clock += 31 * 60_000;
  assert.deepEqual(await flow.poll(late.id, "binding-b".repeat(4)), { status: "expired" });
  google.verified = false;
  const unverified = await flow.start("binding-c".repeat(4));
  clock += 5000;
  google.tokenReplies.push(granted());
  await assert.rejects(flow.poll(unverified.id, "binding-c".repeat(4)), { status: 502 });
});

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "tesplay-google-device-"));
  const google = fakeGoogle();
  const clock = { now: Date.now() };
  const instance = await createApp({
    dataDir, setupToken: "private-setup-token", registerProviders: false, quiet: true,
    googleDevice: { clientId: "device-client", clientSecret: "device-secret", request: (...a) => google.request(...a), now: () => clock.now },
  });
  const server = instance.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { instance.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(dataDir, { recursive: true, force: true }); });
  const client = () => {
    const cookies = new Map();
    const request = async (path, body, method = body === undefined ? "GET" : "POST") => {
      const response = await fetch(base + path, { method, headers: { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "), ...(method === "GET" ? {} : { "Content-Type": "application/json" }) }, ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) });
      for (const header of response.headers.getSetCookie()) {
        const pair = header.split(";", 1)[0], index = pair.indexOf("=");
        if (pair.slice(index + 1)) cookies.set(pair.slice(0, index), pair.slice(index + 1)); else cookies.delete(pair.slice(0, index));
      }
      return { status: response.status, data: await response.json() };
    };
    request.cookies = cookies;
    return request;
  };
  const owner = client();
  const setup = await owner("/api/auth/setup", { name: "Owner", email: "owner@tesplay.test", password: "owner password 123", setupToken: "private-setup-token" });
  return { instance, google, clock, client, owner, ownerId: setup.data.user.id };
}

test("Google device sign-in maps only owner-linked emails to sessions and stores YouTube tokens encrypted", async (t) => {
  const { instance, google, clock, client, owner, ownerId } = await fixture(t);
  assert.deepEqual((await client()("/api/auth/google/device")).data, { enabled: true });

  const car = client();
  const started = await car("/api/auth/google/device/start", {});
  assert.equal(started.status, 201);
  assert.ok(car.cookies.has(GOOGLE_DEVICE_COOKIE));
  assert.equal((await client()("/api/auth/google/device/poll", { id: started.data.id })).status, 403, "another browser cannot poll");
  clock.now += 5000;
  google.tokenReplies.push(granted());
  const refused = await car("/api/auth/google/device/poll", { id: started.data.id });
  assert.equal(refused.status, 403);
  assert.equal(refused.data.code, "google_unlinked");
  assert.match(refused.data.error, /driver@gmail\.com is not linked/);
  assert.equal((await car("/api/auth/status")).data.user, null);
  assert.equal(instance.store.listConnections(ownerId).length, 0, "tokens of unlinked accounts are not kept");

  assert.equal((await owner(`/api/accounts/${ownerId}/google-link`, { email: "Driver@Gmail.com" }, "PUT")).status, 200);
  assert.deepEqual((await owner("/api/accounts/google-links")).data.links.map((l) => [l.accountId, l.email]), [[ownerId, "driver@gmail.com"]]);
  const again = await car("/api/auth/google/device/start", {});
  clock.now += 5000;
  google.tokenReplies.push(granted());
  const signedIn = await car("/api/auth/google/device/poll", { id: again.data.id });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.data.status, "ok");
  assert.equal(signedIn.data.youtube, true);
  assert.equal(signedIn.data.auth.user.id, ownerId);
  assert.ok(!JSON.stringify(signedIn.data).includes("refresh-1"), "no token echo");
  assert.equal((await car("/api/auth/status")).data.user.id, ownerId);
  assert.equal((await car("/api/auth/google/device/poll", { id: again.data.id })).data.status, "expired", "single use");

  const [youtube] = instance.store.listConnections(ownerId, true);
  assert.equal(youtube.type, "youtube");
  assert.deepEqual([youtube.config.authMode, youtube.config.oauthClient, youtube.config.refreshToken, youtube.config.googleSub], ["oauth", "device", "refresh-1", "google-sub-1"]);
  const raw = instance.store.db.prepare("SELECT encrypted_config FROM connections").get().encrypted_config;
  assert.ok(!raw.includes("refresh-1"), "refresh token is encrypted at rest");

  const third = await car("/api/auth/google/device/start", {});
  clock.now += 5000;
  google.tokenReplies.push(granted({ refresh_token: undefined, access_token: "access-2" }));
  assert.equal((await car("/api/auth/google/device/poll", { id: third.data.id })).data.status, "ok");
  const connections = instance.store.listConnections(ownerId, true);
  assert.equal(connections.length, 1);
  assert.deepEqual([connections[0].config.accessToken, connections[0].config.refreshToken], ["access-2", "refresh-1"]);

  const listed = (await owner("/api/connections")).data.connections[0];
  assert.equal(listed.googleDeviceSignIn, true);
  assert.equal((await owner(`/api/connections/${listed.id}`, { name: "My YouTube", config: { authMode: "oauth", clientId: "" } }, "PUT")).status, 200);
  assert.equal(instance.store.listConnections(ownerId, true)[0].config.refreshToken, "refresh-1");

  const noScope = await car("/api/auth/google/device/start", {});
  clock.now += 5000;
  google.tokenReplies.push(granted({ scope: "openid email profile", access_token: "access-3" }));
  const plain = await car("/api/auth/google/device/poll", { id: noScope.data.id });
  assert.equal(plain.data.youtube, false);
  assert.equal(instance.store.listConnections(ownerId, true)[0].config.accessToken, "access-2");
});

test("only the owner manages Google links; emails are unique and disabled accounts are refused", async (t) => {
  const { google, clock, client, owner, ownerId } = await fixture(t);
  const created = await owner("/api/accounts", { name: "Passenger", username: "passenger", password: "member password 123", grants: [] });
  const memberId = created.data.account.id;
  assert.equal((await owner(`/api/accounts/${memberId}/google-link`, { email: "not an email" }, "PUT")).status, 400);
  assert.equal((await owner(`/api/accounts/${memberId}/google-link`, { email: "kid@gmail.com" }, "PUT")).status, 200);
  assert.equal((await owner(`/api/accounts/${ownerId}/google-link`, { email: "KID@gmail.com" }, "PUT")).status, 409);
  assert.equal((await owner("/api/accounts/missing/google-link", { email: "x@gmail.com" }, "PUT")).status, 404);
  const member = client();
  await member("/api/auth/login", { username: "passenger", password: "member password 123" });
  assert.equal((await member("/api/accounts/google-links")).status, 403);
  assert.equal((await member(`/api/accounts/${memberId}/google-link`, { email: "evil@gmail.com" }, "PUT")).status, 403);

  google.email = "kid@gmail.com";
  await owner(`/api/accounts/${memberId}`, { disabled: true }, "PATCH");
  const car = client();
  const started = await car("/api/auth/google/device/start", {});
  clock.now += 5000;
  google.tokenReplies.push(granted());
  const refused = await car("/api/auth/google/device/poll", { id: started.data.id });
  assert.equal(refused.status, 403);
  assert.match(refused.data.error, /disabled/);

  assert.equal((await owner(`/api/accounts/${memberId}/google-link`, undefined, "DELETE")).status, 200);
  assert.equal((await owner(`/api/accounts/${memberId}/google-link`, undefined, "DELETE")).status, 404);
});

test("device sign-in starts are rate limited per IP", async (t) => {
  const { client } = await fixture(t);
  const car = client();
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await car("/api/auth/google/device/start", {})).status);
  assert.deepEqual(statuses, [...Array(10).fill(201), 429]);
});

test("device sign-in is off without a configured client", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "tesplay-google-off-"));
  const instance = await createApp({ dataDir, registerProviders: false, quiet: true, googleDevice: { clientId: "", clientSecret: "" } });
  const server = instance.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => { instance.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await (await fetch(`${base}/api/auth/google/device`)).json(), { enabled: false });
  const start = await fetch(`${base}/api/auth/google/device/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(start.status, 404);
});

test("device-grant YouTube connections refresh with the device client, web ones with theirs", async (t) => {
  const saved = { GOOGLE_DEVICE_CLIENT_ID: process.env.GOOGLE_DEVICE_CLIENT_ID, GOOGLE_DEVICE_CLIENT_SECRET: process.env.GOOGLE_DEVICE_CLIENT_SECRET };
  process.env.GOOGLE_DEVICE_CLIENT_ID = "device-client";
  process.env.GOOGLE_DEVICE_CLIENT_SECRET = "device-secret";
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const bodies = [];
  const connections = {
    a: { id: "a", type: "youtube", config: { authMode: "oauth", oauthClient: "device", refreshToken: "r-a", clientId: "ignored" } },
    b: { id: "b", type: "youtube", config: { authMode: "oauth", clientId: "web-client", clientSecret: "web-secret", refreshToken: "r-b" } },
  };
  const auth = createGoogleAuth({
    fetchData: async (_url, options) => { bodies.push(new URLSearchParams(options.body)); return { access_token: "fresh", expires_in: 3600 }; },
    saveConfig: () => {},
    getConnection: (_req, id) => structuredClone(connections[id]),
  });
  assert.equal(await auth.token({}, connections.a), "fresh");
  assert.equal(await auth.token({}, connections.b), "fresh");
  assert.deepEqual(bodies.map((b) => [b.get("client_id"), b.get("client_secret"), b.get("refresh_token")]), [
    ["device-client", "device-secret", "r-a"],
    ["web-client", "web-secret", "r-b"],
  ]);
});

test("youtubeAccountToken hook: device connections give a cached, single-flight token and the Google sub", async (t) => {
  const saved = { GOOGLE_DEVICE_CLIENT_ID: process.env.GOOGLE_DEVICE_CLIENT_ID, GOOGLE_DEVICE_CLIENT_SECRET: process.env.GOOGLE_DEVICE_CLIENT_SECRET };
  process.env.GOOGLE_DEVICE_CLIENT_ID = "device-client";
  process.env.GOOGLE_DEVICE_CLIENT_SECRET = "device-secret";
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const stored = {
    dev: { id: "dev", type: "youtube", config: { authMode: "oauth", oauthClient: "device", refreshToken: "r", accessToken: "old", expiresAt: 0, googleSub: "sub-7" } },
    web: { id: "web", type: "youtube", config: { authMode: "oauth", clientId: "c", clientSecret: "s", refreshToken: "r" } },
    legacy: { id: "legacy", type: "youtube", config: { authMode: "oauth", oauthClient: "device", refreshToken: "r" } },
  };
  let refreshes = 0;
  const auth = createGoogleAuth({
    fetchData: async () => { refreshes++; await new Promise((r) => setTimeout(r, 5)); return { access_token: "fresh", expires_in: 3600 }; },
    saveConfig: (_req, c, update) => Object.assign(stored[c.id].config, update),
    getConnection: (_req, id) => structuredClone(stored[id]),
  });
  const hook = deviceYouTubeAccount(auth.token);
  const [a, b] = await Promise.all([hook({}, stored.dev), hook({}, stored.dev)]);
  assert.deepEqual(a, { accessToken: "fresh", accountId: "sub-7" });
  assert.deepEqual(b, a);
  assert.equal(refreshes, 1, "parallel callers share one refresh");
  assert.deepEqual(await hook({}, stored.dev), a);
  assert.equal(refreshes, 1, "a valid token is reused");
  assert.equal(await hook({}, stored.web), null, "web OAuth connections keep their own credentials");
  assert.equal(await hook({}, stored.legacy), null, "no Google sub stored yet: the connection's own credentials apply");
  assert.equal(await hook({}, { id: "d", type: "drive", config: { oauthClient: "device", googleSub: "x", refreshToken: "r" } }), null);
});
