import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/index.js";
import { createSetupCodes, normalizeSetupCode, SETUP_CODE_ALPHABET } from "../server/phone-setup.js";

const OWNER = { name: "Owner", email: "owner@tesplay.test", password: "owner password 123" };

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "tesplay-phone-setup-"));
  const clock = { now: Date.now() };
  const instance = await createApp({ dataDir, setupToken: "private-setup-token", registerProviders: false, quiet: true, setupCodeClock: () => clock.now, ...options });
  const server = instance.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { instance.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(dataDir, { recursive: true, force: true }); });
  const client = () => {
    const cookies = new Map();
    return async (path, body, { method = body === undefined ? "GET" : "POST", headers = {} } = {}) => {
      const response = await fetch(base + path, { method, headers: { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "), ...(method === "GET" ? {} : { "Content-Type": "application/json" }), ...headers }, ...(method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body ?? {}) }) });
      for (const header of response.headers.getSetCookie()) {
        const pair = header.split(";", 1)[0], index = pair.indexOf("=");
        if (pair.slice(index + 1)) cookies.set(pair.slice(0, index), pair.slice(index + 1)); else cookies.delete(pair.slice(0, index));
      }
      return { status: response.status, data: await response.json().catch(() => null) };
    };
  };
  const owner = client();
  const setup = await owner("/api/auth/setup", { ...OWNER, setupToken: "private-setup-token" });
  return { instance, clock, client, owner, ownerId: setup.data.user.id, profileId: setup.data.activeProfileId };
}

test("setup codes are 8 unambiguous characters, one per screen, and burn after repeated failures", () => {
  let now = 0;
  const codes = createSetupCodes({ now: () => now });
  const first = codes.create({ userId: "u", profileId: "p", sessionId: "s" });
  assert.match(first.code, new RegExp(`^[${SETUP_CODE_ALPHABET}]{8}$`));
  assert.ok(!/[01ILO]/.test(SETUP_CODE_ALPHABET));
  assert.equal(normalizeSetupCode(` ${first.code.slice(0, 4).toLowerCase()}-${first.code.slice(4)} `), first.code);
  assert.equal(normalizeSetupCode("ABCDEFG0"), null);
  const second = codes.create({ userId: "u", profileId: "p", sessionId: "s" });
  assert.equal(codes.waiting(first.code), null, "a new code replaces the screen's previous one");
  for (let i = 0; i < 4; i++) codes.fail(second.code);
  assert.ok(codes.waiting(second.code));
  codes.fail(second.code);
  assert.equal(codes.waiting(second.code), null);
  const third = codes.create({ userId: "u", profileId: "p", sessionId: "s" });
  now += 10 * 60_000;
  assert.equal(codes.waiting(third.code), null, "codes expire after ten minutes");
});

test("an owner's code lets a signed-out phone add one source; screens poll it; secrets are never echoed", async (t) => {
  const { instance, clock, client, owner, ownerId } = await fixture(t);
  assert.equal((await client()("/api/setup-codes", {})).status, 401);
  const created = await owner("/api/setup-codes", {});
  assert.equal(created.status, 201);
  const { code } = created.data;
  assert.ok(created.data.url.endsWith(`/connect?c=${code}`));
  assert.equal(created.data.canAddConnections, true);

  const phone = client();
  const peek = await phone("/api/connect/peek", { code: code.toLowerCase() });
  assert.equal(peek.status, 200);
  assert.equal(peek.data.canAddConnections, true);
  for (const type of ["xtream", "m3u", "plex"]) assert.ok(peek.data.types.includes(type));
  assert.ok(!peek.data.types.includes("local"));
  assert.equal((await phone("/api/connect/peek", { code: "ZZZZZZZZ" })).status, 410);
  assert.equal((await phone("/api/connect/peek", { code: "nope" })).status, 410);
  assert.equal((await phone("/api/connect/submit", { code, type: "xtream", config: {} }, { headers: { Origin: "https://evil.example" } })).status, 403, "cross-site POSTs are refused");
  assert.equal((await phone("/api/connect/submit", `code=${code}`, { headers: { "Content-Type": "application/x-www-form-urlencoded" } })).status, 415, "form posts are refused");
  assert.equal((await phone("/api/connect/submit", { code, type: "local", config: { rootPath: "/" } })).status, 400);
  assert.equal((await phone("/api/connect/submit", { code, type: "xtream", config: { url: "file:///etc/passwd", username: "u", password: "p" } })).status, 400);
  const missing = await phone("/api/connect/submit", { code, type: "xtream", config: { url: "http://iptv.example", username: "me" } });
  assert.equal(missing.status, 400);
  assert.equal((await owner(`/api/setup-codes/${code}`)).data.status, "waiting", "a failed submit does not use the code");

  const saved = await phone("/api/connect/submit", { code, type: "xtream", name: "Living room", config: { url: "http://iptv.example", username: "me", password: "iptv-secret", profileTokens: { x: 1 }, content: "#EXTM3U" } });
  assert.equal(saved.status, 201);
  assert.deepEqual(Object.keys(saved.data.connection).sort(), ["id", "name", "type"]);
  assert.ok(!JSON.stringify(saved.data).includes("iptv-secret"));
  const [stored] = instance.store.listConnections(ownerId, true);
  assert.deepEqual(stored.config, { url: "http://iptv.example", username: "me", password: "iptv-secret" }, "only allow-listed fields are stored");
  assert.equal((await phone("/api/connect/submit", { code, type: "m3u", config: { url: "http://x.example/a.m3u" } })).status, 410, "single use");
  assert.equal((await phone("/api/connect/peek", { code })).status, 410);

  const status = await owner(`/api/setup-codes/${code}`);
  assert.deepEqual(status.data, { status: "done", connection: saved.data.connection });
  const otherScreen = client();
  await otherScreen("/api/auth/login", { email: OWNER.email, password: OWNER.password });
  assert.deepEqual((await otherScreen(`/api/setup-codes/${code}`)).data, { status: "expired" }, "only the creating screen sees the result");

  const late = (await owner("/api/setup-codes", {})).data.code;
  clock.now += 10 * 60_000 + 1;
  assert.equal((await phone("/api/connect/peek", { code: late })).status, 410);
  assert.deepEqual((await owner(`/api/setup-codes/${late}`)).data, { status: "expired" });
});

test("member codes cannot add connections, and owner codes die with the screen's session", async (t) => {
  const { client, owner } = await fixture(t);
  await owner("/api/accounts", { name: "Passenger", username: "passenger", password: "member password 123", grants: [] });
  const member = client();
  await member("/api/auth/login", { username: "passenger", password: "member password 123" });
  const memberCode = (await member("/api/setup-codes", {})).data;
  assert.equal(memberCode.canAddConnections, false);
  const phone = client();
  const peek = await phone("/api/connect/peek", { code: memberCode.code });
  assert.deepEqual([peek.data.canAddConnections, peek.data.types], [false, []]);
  const refused = await phone("/api/connect/submit", { code: memberCode.code, type: "m3u", config: { url: "http://x.example/a.m3u" } });
  assert.equal(refused.status, 403);
  assert.match(refused.data.error, /Only the server owner/);

  const ownerCode = (await owner("/api/setup-codes", {})).data.code;
  await owner("/api/auth/logout", {});
  assert.equal((await phone("/api/connect/submit", { code: ownerCode, type: "m3u", config: { url: "http://x.example/a.m3u" } })).status, 403);
});

test("phone setup rate-limits failed guesses per IP", async (t) => {
  const { client } = await fixture(t);
  const phone = client();
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await phone("/api/connect/peek", { code: "ZZZZZZZZ" })).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(410));
  assert.equal(statuses[10], 429);
});

test("Plex sign-in finishes on the phone with forwardUrl, server choice and the code's profile", async (t) => {
  let authorized = false;
  const servers = [
    { name: "Home", clientIdentifier: "machine1", provides: "server", accessToken: "home-resource-secret", connections: [{ uri: "http://192.168.1.10:32400", local: true, protocol: "http" }] },
    { name: "Cabin", clientIdentifier: "machine2", provides: "server", accessToken: "cabin-resource-secret", connections: [{ uri: "http://192.168.2.10:32400", local: true, protocol: "http" }] },
  ];
  const remoteData = async (input, options = {}) => {
    const u = new URL(input);
    let data;
    if (u.pathname === "/api/v2/pins" && options.method === "POST") data = { id: 321, code: "pin-code" };
    else if (u.pathname === "/api/v2/pins/321") data = { id: 321, ...(authorized ? { authToken: "plex-account-secret" } : {}) };
    else if (u.pathname === "/api/v2/resources") data = servers;
    else throw new Error(`Unexpected request ${u}`);
    return options.text ? JSON.stringify(data) : data;
  };
  const { instance, clock, client, owner, ownerId, profileId } = await fixture(t, { registerProviders: true, providerDependencies: { remoteData } });
  const { code } = (await owner("/api/setup-codes", {})).data;
  const phone = client();
  assert.equal((await phone("/api/connect/peek", { code })).data.plexSignIn, true);
  assert.equal((await phone("/api/connect/plex/check", { code })).status, 409, "PIN must be started first");
  const pin = await phone("/api/connect/plex/pin", { code });
  assert.equal(pin.status, 200);
  const params = new URLSearchParams(pin.data.url.split("#?")[1]);
  const forward = new URL(params.get("forwardUrl"));
  assert.deepEqual([forward.pathname, forward.searchParams.get("c"), forward.searchParams.get("plex")], ["/connect", code, "1"]);

  assert.deepEqual((await phone("/api/connect/plex/check", { code })).data, { status: "pending" });
  authorized = true;
  assert.deepEqual((await phone("/api/connect/plex/check", { code })).data, { status: "pending" }, "plex.tv is not polled faster than every two seconds");
  clock.now += 2000;
  const choose = await phone("/api/connect/plex/check", { code });
  assert.deepEqual(choose.data, { status: "choose", servers: [{ id: "machine1", name: "Home" }, { id: "machine2", name: "Cabin" }] });
  assert.ok(!JSON.stringify(choose.data).includes("secret"));
  assert.equal((await phone("/api/connect/plex/server", { code, serverId: "other" })).status, 400);
  const done = await phone("/api/connect/plex/server", { code, serverId: "machine2" });
  assert.equal(done.data.status, "done");
  assert.ok(!JSON.stringify(done.data).includes("secret"));
  const [plex] = instance.store.listConnections(ownerId, true);
  assert.deepEqual([plex.config.url, plex.config.token, plex.config.userToken, plex.config.ownerProfileId], ["http://192.168.2.10:32400", "cabin-resource-secret", "plex-account-secret", profileId]);
  assert.equal(plex.config.profileTokens[profileId].token, "cabin-resource-secret");
  assert.equal((await phone("/api/connect/plex/server", { code, serverId: "machine1" })).status, 410, "single use");
  assert.equal((await owner(`/api/setup-codes/${code}`)).data.status, "done");

  servers.pop();
  authorized = false;
  const second = (await owner("/api/setup-codes", {})).data.code;
  await phone("/api/connect/plex/pin", { code: second });
  authorized = true;
  clock.now += 2000;
  const direct = await phone("/api/connect/plex/check", { code: second });
  assert.equal(direct.data.status, "done");
  assert.equal(instance.store.listConnections(ownerId).length, 2);
});

test("Jellyfin from the phone: form fields match the provider, Quick Connect saves a token-only connection; Channels DVR too", async (t) => {
  let approved = false;
  const HOST = "http://10.20.30.20:8096", USER = "e".repeat(32);
  const remoteData = async (input, options = {}) => {
    const u = new URL(input);
    assert.equal(u.origin, HOST);
    if (u.pathname === "/QuickConnect/Initiate") return { Secret: "quick-secret-value", Code: "654321" };
    if (u.pathname === "/QuickConnect/Connect") return { Authenticated: approved };
    if (u.pathname === "/Users/AuthenticateWithQuickConnect") return { AccessToken: "jf-token-secret", User: { Id: USER }, ServerId: "s1" };
    throw new Error(`Unexpected request ${options.method || "GET"} ${u}`);
  };
  const { instance, clock, client, owner, ownerId } = await fixture(t, { registerProviders: true, providerDependencies: { remoteData } });
  const phone = client();
  const first = (await owner("/api/setup-codes", {})).data.code;
  const peek = await phone("/api/connect/peek", { code: first });
  for (const type of ["jellyfin", "emby", "silo", "channels"]) assert.ok(peek.data.types.includes(type));
  assert.equal(peek.data.jellyfinQuickConnect, true);
  assert.equal((await phone("/api/connect/submit", { code: first, type: "jellyfin", config: { url: HOST } })).status, 400, "the form needs a username (or Quick Connect)");
  const form = await phone("/api/connect/submit", { code: first, type: "jellyfin", config: { url: HOST, username: "viewer", password: "pw", apiKey: "dropped" } });
  assert.equal(form.status, 201);
  assert.deepEqual(instance.store.listConnections(ownerId, true)[0].config, { url: HOST, username: "viewer", password: "pw" });

  for (const type of ["emby", "silo"]) {
    const code = (await owner("/api/setup-codes", {})).data.code;
    const added = await phone("/api/connect/submit", { code, type, config: { url: HOST, username: "viewer", password: "pw", apiKey: "dropped" } });
    assert.deepEqual([added.status, added.data.connection.type], [201, type]);
    assert.deepEqual(instance.store.listConnections(ownerId, true).find((c) => c.type === type).config, { url: HOST, username: "viewer", password: "pw" });
  }

  const second = (await owner("/api/setup-codes", {})).data.code;
  assert.equal((await phone("/api/connect/jellyfin/quickconnect/check", { code: second })).status, 409, "start first");
  assert.equal((await phone("/api/connect/jellyfin/quickconnect", { code: second, url: "file:///etc/passwd" })).status, 400);
  const started = await phone("/api/connect/jellyfin/quickconnect", { code: second, url: HOST + "/" });
  assert.equal(started.status, 200);
  assert.equal(started.data.code, "654321");
  assert.ok(!JSON.stringify(started.data).includes("quick-secret"));
  assert.deepEqual((await phone("/api/connect/jellyfin/quickconnect/check", { code: second })).data, { status: "pending" });
  approved = true;
  assert.deepEqual((await phone("/api/connect/jellyfin/quickconnect/check", { code: second })).data, { status: "pending" }, "Jellyfin is not polled faster than every two seconds");
  clock.now += 2000;
  const done = await phone("/api/connect/jellyfin/quickconnect/check", { code: second });
  assert.equal(done.data.status, "done");
  assert.equal(done.data.connection.type, "jellyfin");
  assert.ok(!JSON.stringify(done.data).includes("jf-token-secret"));
  const saved = instance.store.listConnections(ownerId, true).find((c) => c.id === done.data.connection.id).config;
  assert.deepEqual([saved.url, saved.accessToken, saved.userId, saved.password], [HOST, "jf-token-secret", USER, ""]);
  assert.match(saved.deviceId, /^[a-f0-9]{32}$/);
  assert.equal((await owner(`/api/setup-codes/${second}`)).data.status, "done");
  assert.equal((await phone("/api/connect/jellyfin/quickconnect/check", { code: second })).status, 410, "single use");

  const third = (await owner("/api/setup-codes", {})).data.code;
  assert.equal((await phone("/api/connect/submit", { code: third, type: "channels", config: { url: "http://10.20.30.30:8089", maxQuality: "8k" } })).status, 400);
  const dvr = await phone("/api/connect/submit", { code: third, type: "channels", config: { url: "http://10.20.30.30:8089", maxQuality: "4000-720" } });
  assert.equal(dvr.status, 201);
  assert.deepEqual(instance.store.listConnections(ownerId, true).find((c) => c.id === dvr.data.connection.id).config, { url: "http://10.20.30.30:8089", maxQuality: "4000-720" });
});
