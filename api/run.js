// POST /api/run -> one agent decision now. Also runs daily from Vercel Cron (GET with the cron header).
import { runAgent } from "../lib/agent.mjs";
import { fail, send } from "../lib/http.mjs";

export default async function handler(req, res) {
  // Vercel Cron sends "Authorization: Bearer $CRON_SECRET" when that variable is set; fall back to its user agent.
  const secret = process.env.CRON_SECRET;
  const cron = req.method === "GET" && (secret ? req.headers.authorization === `Bearer ${secret}` : req.headers["user-agent"]?.includes("vercel-cron"));
  if (req.method !== "POST" && !cron) return send(res, 405, { error: "POST to run the agent" });
  try { send(res, 200, await runAgent({ trigger: cron ? "schedule" : "manual" })); } catch (e) { fail(res, e); }
}
