// Offline tests for the bookkeeping the shield relies on: the weekly budget window and
// which decisions are still waiting for the saver. Run: npm test
import assert from "node:assert/strict";
import { pending, spentThisWeek, weekStart } from "../lib/log.mjs";

const at = (iso) => Date.parse(iso);
const ts = (iso) => `${at(iso) / 1000}.000000000`;

// The week starts Monday 00:00 UTC.
assert.equal(weekStart(at("2026-12-04T13:00:00Z")), at("2026-11-30T00:00:00Z")); // Friday -> Monday
assert.equal(weekStart(at("2026-11-30T00:00:00Z")), at("2026-11-30T00:00:00Z")); // Monday stays
assert.equal(weekStart(at("2026-12-06T23:59:00Z")), at("2026-11-30T00:00:00Z")); // Sunday night

// Only executed moves from this week count against the budget.
const log = [
  { k: "approval", ref: "d1", ts: ts("2026-12-04T11:09:00Z"), o: { s: "executed", ngn: 30000 } },
  { k: "decision", id: "d2", ts: ts("2026-12-04T12:00:00Z"), o: { s: "executed", ngn: 15000 } },
  { k: "decision", id: "d3", ts: ts("2026-12-04T12:30:00Z"), o: { s: "blocked", ngn: 30000 } },
  { k: "decision", id: "d0", ts: ts("2026-11-29T20:00:00Z"), o: { s: "executed", ngn: 50000 } }, // last week
];
assert.equal(spentThisWeek(log, at("2026-12-04T13:00:00Z")), 45000);

// A big move waits for the saver for one hour, unless it was approved or rejected.
const now = at("2026-12-04T13:00:00Z");
const waiting = [
  { k: "decision", id: "a", ts: ts("2026-12-04T12:30:00Z"), o: { s: "awaiting_approval", ngn: 25000 } },
  { k: "decision", id: "b", ts: ts("2026-12-04T12:40:00Z"), o: { s: "awaiting_approval", ngn: 25000 } },
  { k: "rejection", ref: "b", ts: ts("2026-12-04T12:45:00Z"), o: { s: "rejected", ngn: 0 } },
  { k: "decision", id: "c", ts: ts("2026-12-04T11:00:00Z"), o: { s: "awaiting_approval", ngn: 25000 } }, // expired
];
assert.deepEqual(pending(waiting, now).map((e) => e.id), ["a"]);

console.log("ok: weekly window, budget spent, pending approvals");
