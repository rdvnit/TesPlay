import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const load = (path) => "data:text/javascript;base64," + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString("base64");
const { mergeDuplicates, nextCopy } = await import(load("../src/duplicates.ts"));

const film = (id, connectionId, title, year, extra = {}) => ({ id, connectionId, title, year, type: "movie", source: connectionId, ...extra });

test("the same film from several sources becomes one card with the other copies as fallbacks", () => {
  const out = mergeDuplicates([
    film("1", "iptv-a", "Dune", "2021"), film("live", "iptv-a", "NPO 1", "", { type: "live" }), film("2", "plex", "dune", "2021"),
    film("3", "iptv-b", "Dune", "1984"), film("4", "iptv-b", "Dune!", ""), film("5", "jf", "Heat", ""), film("6", "plex", "Heat", ""),
    film("7", "plex", "Gone", "2000", { unavailable: true }), film("8", "jf", "Gone", "2000"),
  ]);
  assert.deepEqual(out.map((i) => [i.id, (i.alternates || []).map((a) => a.id)]), [
    ["1", ["2"]], ["live", []], ["3", []], ["4", []], ["5", ["6"]], ["7", []], ["8", []],
  ]);
});

test("a copy without a year joins the only dated group with its title", () => {
  const out = mergeDuplicates([film("1", "a", "Up", "2009"), film("2", "b", "Up", "")]);
  assert.deepEqual(out.map((i) => [i.id, i.alternates.map((a) => a.id)]), [["1", ["2"]]]);
});

test("the next copy carries the ones after it", () => {
  const [merged] = mergeDuplicates([film("1", "a", "X", "2001"), film("2", "b", "X", "2001"), film("3", "c", "X", "2001")]);
  const second = nextCopy(merged);
  assert.equal(second.id, "2");
  assert.equal(nextCopy(second).id, "3");
  assert.equal(nextCopy(nextCopy(second)), undefined);
});
