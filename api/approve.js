// POST /api/approve { id, approve: true|false, pin } -> the saver approves or rejects a large move.
import { decideOnPending } from "../lib/agent.mjs";
import { timingSafeEqual } from "node:crypto";
import { fail, readBody, send } from "../lib/http.mjs";

// Constant-time compare, and a pause after a wrong PIN so guessing is slow.
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "POST" });
  try {
    const b = await readBody(req);
    const pin = process.env.APPROVER_PIN;
    if (!pin || !same(b.pin ?? "", pin)) { await new Promise((r) => setTimeout(r, 1500)); return send(res, 403, { error: "Wrong PIN." }); }
    send(res, 200, await decideOnPending({ id: String(b.id || ""), approve: b.approve === true }));
  } catch (e) { fail(res, e); }
}
