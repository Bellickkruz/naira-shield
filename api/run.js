// POST /api/run -> one agent decision now. Also runs daily from Vercel Cron (GET with the cron header).
import { runAgent } from "../lib/agent.mjs";
import { fail, send } from "../lib/http.mjs";

export default async function handler(req, res) {
  const cron = req.headers["user-agent"]?.includes("vercel-cron");
  if (req.method !== "POST" && !cron) return send(res, 405, { error: "POST to run the agent" });
  try { send(res, 200, await runAgent({ trigger: cron ? "schedule" : "manual" })); } catch (e) { fail(res, e); }
}
