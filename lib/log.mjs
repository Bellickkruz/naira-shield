// The HCS topic is both the audit trail and the agent's memory: every decision, approval and
// rejection is one message, and the weekly budget is worked out from what the log says was spent.
import { TopicMessageSubmitTransaction } from "@hashgraph/sdk";
import { client, ids, mirror, topicId } from "./hedera.mjs";

export async function readLog(limit = 100) {
  const { topic } = ids();
  const j = await mirror(`/api/v1/topics/${topic}/messages?order=desc&limit=${limit}`);
  return (j.messages || []).map((m) => {
    let body = null;
    try { body = JSON.parse(Buffer.from(m.message, "base64").toString("utf8")); } catch {}
    return body && { ...body, seq: m.sequence_number, ts: m.consensus_timestamp };
  }).filter(Boolean);
}

export async function writeLog(entry) {
  const text = JSON.stringify(entry);
  if (Buffer.byteLength(text) > 1000) throw new Error("Log entry too long for one HCS message");
  const c = client();
  try {
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topicId(ids().topic)).setMessage(text).execute(c);
    const r = await tx.getReceipt(c);
    return { seq: Number(r.topicSequenceNumber), txId: tx.transactionId.toString() };
  } finally { c.close(); }
}

// Monday 00:00 UTC of the current week.
export const weekStart = (now = Date.now()) => {
  const d = new Date(now);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
};
const tsMs = (ts) => Number(String(ts).split(".")[0]) * 1000;

export function spentThisWeek(log, now = Date.now()) {
  const start = weekStart(now);
  return log.filter((e) => tsMs(e.ts) >= start && e.o?.s === "executed").reduce((s, e) => s + (e.o.ngn || 0), 0);
}

// Decisions still waiting for the saver (not yet approved, rejected or expired).
export function pending(log, now = Date.now()) {
  const closed = new Set(log.filter((e) => e.k === "approval" || e.k === "rejection").map((e) => e.ref));
  return log.filter((e) => e.k === "decision" && e.o?.s === "awaiting_approval" && !closed.has(e.id) && now - tsMs(e.ts) < 3600e3);
}
export { tsMs };
