import test from "node:test";
import assert from "node:assert/strict";
import { ratingAge, isAdult, allowed, filterPayload, validateParental, hashCode, codeMatches } from "../server/parental.js";
import { appFixture } from "./helpers/app-fixture.js";

test("ratings become ages", () => {
  for (const [rating, age] of [["PG-13", 13], ["TV-MA", 17], ["FSK 12", 12], ["de/12", 12], ["12A", 12], ["16", 16], ["AL", 0], ["G", 0], ["NR", undefined], ["", undefined], ["TV-Y7", 7]])
    assert.equal(ratingAge(rating), age, rating);
});

test("adult content is recognised by rating, category and name", () => {
  assert.ok(isAdult({ contentRating: "NC-17" }));
  assert.ok(isAdult({ categoryLabel: "XXX | Adults" }));
  assert.ok(isAdult({ category: "FOR ADULTS 18+" }));
  assert.ok(!isAdult({ title: "Sport Season 1" }));
  assert.ok(!isAdult({ categoryLabel: "News", title: "Paddington" }));
});

test("an age limit hides films above it; a kids profile also hides unrated ones", () => {
  const rules = validateParental({ maxAge: 12 });
  assert.ok(allowed({ type: "movie", contentRating: "PG" }, rules));
  assert.ok(!allowed({ type: "movie", contentRating: "R" }, rules));
  assert.ok(allowed({ type: "movie" }, rules));
  assert.ok(allowed({ type: "live", title: "NPO Zapp" }, rules));
  const kids = validateParental({ kids: true });
  assert.deepEqual([kids.maxAge, kids.hideAdult], [12, true]);
  assert.ok(!allowed({ type: "movie" }, kids));
  assert.ok(!allowed({ type: "live", categoryLabel: "Adult" }, kids));
});

test("lists inside any payload are filtered, and adult categories leave the menu", () => {
  const rules = validateParental({ kids: true });
  const body = { items: [{ id: "1", type: "movie", title: "A", contentRating: "G" }, { id: "2", type: "movie", title: "B", contentRating: "R" }],
    hubs: [{ id: "h", title: "Row", items: [{ id: "3", type: "series", title: "C", contentRating: "TV-MA" }] }],
    categories: [{ id: "live:1", name: "Kids" }, { id: "live:2", name: "XXX" }], total: 2 };
  const out = filterPayload(body, rules);
  assert.deepEqual(out.items.map((i) => i.id), ["1"]);
  assert.deepEqual(out.hubs[0].items, []);
  assert.deepEqual(out.categories.map((c) => c.name), ["Kids"]);
});

test("household codes are hashed and checked", () => {
  const stored = hashCode("2468");
  assert.ok(!stored.includes("2468"));
  assert.ok(codeMatches(stored, "2468"));
  assert.ok(!codeMatches(stored, "1357"));
  assert.throws(() => hashCode("12"));
});

test("profiles: avatars freely, parental control and locks with the household code", async (t) => {
  const f = await appFixture(t, () => ({}));
  const first = (await f.request("/profiles")).data;
  const parent = first.activeProfileId;
  const kids = (await f.request("/profiles", { name: "Kids", color: "#ff9f0a" })).data.profiles.find((p) => p.name === "Kids").id;
  assert.equal((await f.request(`/profiles/${kids}`, { avatar: "rocket" }, "PATCH")).data.profiles.find((p) => p.id === kids).avatar, "rocket");
  assert.equal((await f.request(`/profiles/${kids}`, { kids: true }, "PATCH")).status, 400, "needs a household code first");
  assert.equal((await f.request("/account/household-code", { code: "2468" }, "PUT")).data.householdCode, true);
  assert.equal((await f.request("/account/household-code", { code: "1111", current: "0000" }, "PUT")).status, 403);
  assert.equal((await f.request(`/profiles/${kids}`, { kids: true, code: "0000" }, "PATCH")).status, 403);
  const set = (await f.request(`/profiles/${kids}`, { kids: true, code: "2468" }, "PATCH")).data.profiles.find((p) => p.id === kids);
  assert.deepEqual([set.kids, set.maxAge, set.hideAdult], [true, 12, true]);
  assert.equal((await f.request(`/profiles/${parent}`, { locked: true, code: "2468" }, "PATCH")).status, 200);
  assert.equal((await f.request(`/profiles/${kids}/select`, {})).status, 200, "a kids profile opens without the code");
  assert.equal((await f.request("/profiles", { name: "Sneaky", color: "#ff9f0a" })).status, 403, "kids cannot add profiles");
  assert.equal((await f.request(`/profiles/${parent}/select`, {})).status, 403, "leaving kids needs the code");
  assert.equal((await f.request(`/profiles/${parent}/select`, { code: "2468" })).status, 200);
});

test("a kids profile cannot change sources, accounts or server settings", async (t) => {
  const f = await appFixture(t, () => ({}));
  const kids = (await f.request("/profiles", { name: "Kids", color: "#ff9f0a" })).data.profiles.find((p) => p.name === "Kids").id;
  await f.request("/account/household-code", { code: "2468" }, "PUT");
  await f.request(`/profiles/${kids}`, { kids: true, code: "2468" }, "PATCH");
  await f.request(`/profiles/${kids}/select`, {});
  const blocked = await f.request("/connections", { type: "m3u", name: "x", config: { content: "#EXTM3U\n" } });
  assert.equal(blocked.status, 403);
  assert.equal((await f.request("/settings/tmdb", { key: "" }, "PUT")).status, 403);
  for (const name of ["tmdb", "opensubtitles"]) assert.equal((await f.request(`/settings/${name}/test`, { key: "0123456789abcdef0123" })).status, 403);
  assert.equal((await f.request("/connections")).status, 200, "reading the list still works");
});
