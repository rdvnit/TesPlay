import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, proxyWarning } from "../server/index.js";

const password = "test password for limits";
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), "tesplay-limits-"));
  const instance = await createApp({ dataDir, setupToken: "fixture-owner-setup", registerProviders: false, quiet: true });
  const server = instance.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.mock.method(console, "warn", () => {});
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); instance.close(); await rm(dataDir, { recursive: true, force: true }); });
  const post = async (path, body, cookie = "") => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  };
  const owner = await post("/api/auth/setup", { name: "Owner", username: "owner_name", password, setupToken: "fixture-owner-setup" });
  assert.equal(owner.status, 201);
  return { post, owner, login: (username, secret = "wrong password here") => post("/api/auth/login", { username, password: secret }) };
}

test("wrong passwords for one name leave other people at the same address able to sign in", async (t) => {
  const f = await fixture(t);
  const answers = {};
  for (const name of ["owner_name", "nobody_here"]) {
    answers[name] = [];
    for (let i = 0; i < 22; i++) answers[name].push(await f.login(i % 2 ? ` ${name.toUpperCase()} ` : name));
    assert.deepEqual(answers[name].map((r) => r.status), [...Array(20).fill(401), 429, 429]);
    assert.equal(answers[name][20].data.error, "Too many sign-in attempts. Try again in 15 minutes.");
  }
  assert.deepEqual(answers.owner_name.map((r) => r.data), answers.nobody_here.map((r) => r.data), "known and unknown names look the same");
  assert.equal((await f.login("owner_name", password)).status, 429);
  const member = await f.post("/api/accounts", { name: "Passenger", username: "passenger", password, grants: [] }, f.owner.cookie);
  assert.equal(member.status, 201);
  for (let i = 0; i < 70; i++) await f.login("nobody_here");
  assert.equal((await f.login("passenger", password)).status, 200, "refused attempts on one name do not use up the address limit");
});

test("one address can fail a hundred times in total across names", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 100; i++) assert.equal((await f.login(`guess_${i}`)).status, 401);
  assert.equal((await f.login("owner_name", password)).status, 429);
});

test("wrong current passwords count for the account that typed them", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.post("/api/accounts", { name: "Passenger", username: "passenger", password, grants: [] }, f.owner.cookie)).status, 201);
  assert.equal((await f.post("/api/account/password", {})).status, 401);
  const member = await f.login("passenger", password);
  for (let i = 0; i < 11; i++) await f.post("/api/account/password", { currentPassword: "wrong password here", newPassword: "another password 1" }, member.cookie);
  assert.equal((await f.post("/api/account/password", { currentPassword: "wrong password here", newPassword: "another password 1" }, member.cookie)).status, 429);
  assert.equal((await f.post("/api/account/password", { currentPassword: password, newPassword: "another password 1" }, f.owner.cookie)).status, 200);
});

test("start-up warns about a missing TRUST_PROXY only behind HTTPS", () => {
  for (const TRUST_PROXY of [undefined, "", " ", "0"])
    assert.match(proxyWarning({ PUBLIC_URL: "https://media.example.com", TRUST_PROXY }), /TRUST_PROXY=1/);
  for (const env of [{}, { PUBLIC_URL: "http://192.0.2.1:4174" }, { PUBLIC_URL: "https://media.example.com", TRUST_PROXY: "1" }, { PUBLIC_URL: "https://media.example.com", TRUST_PROXY: "loopback" }])
    assert.equal(proxyWarning(env), null);
});
