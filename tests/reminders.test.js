import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const load = (path) => "data:text/javascript;base64," + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText).toString("base64");
const { readReminders, writeReminders, toggleReminder, dueReminder, REMINDER_GRACE } = await import(load("../src/reminders.ts"));

const memory = () => { const data = new Map(); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) }; };
const channel = { id: "42", connectionId: "c1", type: "live", title: "NPO 1", source: "IPTV" };
const T = 1_800_000_000;
const later = { start: T + 3600, end: T + 5400, title: "Journaal", description: "not stored" };
const sooner = { start: T + 600, end: T + 1800, title: "Weer" };

test("a programme's reminder toggles on and off, sorted by start", () => {
  let list = toggleReminder([], channel, later);
  list = toggleReminder(list, channel, sooner);
  assert.deepEqual(list.map((r) => r.programme.title), ["Weer", "Journaal"]);
  assert.equal(list[1].programme.description, undefined);
  assert.deepEqual(toggleReminder(list, channel, sooner).map((r) => r.programme.title), ["Journaal"]);
});

test("reminders are saved per profile and old ones drop out", () => {
  const storage = memory();
  writeReminders("u:p1", toggleReminder(toggleReminder([], channel, sooner), channel, later), storage);
  assert.equal(readReminders("u:p2", storage, T).length, 0);
  assert.equal(readReminders("u:p1", storage, T).length, 2);
  assert.deepEqual(readReminders("u:p1", storage, sooner.start + REMINDER_GRACE).map((r) => r.programme.title), ["Journaal"]);
  storage.setItem("tesplay:reminders:u:p3", "{not json");
  assert.deepEqual(readReminders("u:p3", storage, T), []);
});

test("a reminder is due from its start for the grace period", () => {
  const list = toggleReminder([], channel, later);
  assert.equal(dueReminder(list, later.start - 1), undefined);
  assert.equal(dueReminder(list, later.start)?.programme.title, "Journaal");
  assert.equal(dueReminder(list, later.start + REMINDER_GRACE), undefined);
});
