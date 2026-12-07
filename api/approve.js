// POST /api/approve { id, approve: true|false, pin } -> the saver approves or rejects a large move.
import { decideOnPending } from "../lib/agent.mjs";
import { fail, readBody, send } from "../lib/http.mjs";

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "POST" });
  try {
    const b = await readBody(req);
    const pin = process.env.APPROVER_PIN;
    if (!pin || String(b.pin ?? "") !== pin) return send(res, 403, { error: "Wrong PIN." });
    send(res, 200, await decideOnPending({ id: String(b.id || ""), approve: b.approve === true }));
  } catch (e) { fail(res, e); }
}
