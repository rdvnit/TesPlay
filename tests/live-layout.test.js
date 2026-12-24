import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { appFixture } from "./helpers/app-fixture.js";

const load = (path) => "data:text/javascript;base64," + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString("base64");
const live = await import(load("../src/live-tv.ts"));

test("arrange puts ordered keys first and keeps the rest as they came", () => {
  assert.deepEqual(live.arrange(["a", "b", "c", "d"], (x) => x, ["c", "zz", "a"]), ["c", "a", "b", "d"]);
  assert.deepEqual(live.arrange(["a", "b"], (x) => x, []), ["a", "b"]);
});

test("moveKey swaps neighbours and keeps keys that are not on screen", () => {
  assert.deepEqual(live.moveKey(["a", "b", "c"], ["x"], "b", -1), ["b", "a", "c", "x"]);
  assert.deepEqual(live.moveKey(["a", "b", "c"], ["x"], "c", 1), ["x"], "the last one stays");
  assert.deepEqual(live.toggleKey(["a"], "a"), []);
  assert.deepEqual(live.toggleKey([], "a"), ["a"]);
});

test("channels map to the category keys Live TV uses", () => {
  const sources = [{ id: "iptv", type: "xtream" }, { id: "dvr", type: "channels" }];
  assert.equal(live.channelCategoryKey({ connectionId: "iptv", categoryLabel: " Sport " }, sources), "group:sport");
  assert.equal(live.channelCategoryKey({ connectionId: "dvr", category: "x" }, sources), "source:dvr");
});

test("each profile saves its own Live TV layout, and bad layouts are refused", async (t) => {
  const app = await appFixture(t, () => ({}));
  const empty = await app.request("/library/state");
  assert.deepEqual(empty.data.liveLayout, { hiddenCategories: [], hiddenChannels: [], categoryOrder: [], channelOrder: {} });
  const layout = { hiddenCategories: ["group:adult"], hiddenChannels: ["iptv:7"], categoryOrder: ["group:sport", "group:sport"], channelOrder: { all: ["iptv:2", "iptv:1"], empty: [] } };
  const saved = await app.request("/library/live-layout", { liveLayout: layout }, "PUT");
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.liveLayout, { hiddenCategories: ["group:adult"], hiddenChannels: ["iptv:7"], categoryOrder: ["group:sport"], channelOrder: { all: ["iptv:2", "iptv:1"] } });
  assert.deepEqual((await app.request("/library/state")).data.liveLayout, saved.data.liveLayout);
  assert.equal((await app.request("/library/live-layout", { liveLayout: { hiddenChannels: "iptv:7" } }, "PUT")).status, 400);
  assert.equal((await app.request("/library/live-layout", { liveLayout: [] }, "PUT")).status, 400);
});
