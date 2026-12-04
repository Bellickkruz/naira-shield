// GET /api/health -> is each outside service answering? (AI, rates, ENS). No secrets in the output.
import { pingAI } from "../lib/agent.mjs";
import { nairaRate, uniswapRate } from "../lib/market.mjs";
import { loadPlan } from "../lib/ens.mjs";
import { fail, send } from "../lib/http.mjs";

const safe = (p) => p.then((v) => v, (e) => ({ ok: false, error: String(e.message).slice(0, 200) }));

export default async function handler(req, res) {
  try {
    const [ai, rate, uniswap, ens] = await Promise.all([safe(pingAI()), safe(nairaRate()), safe(uniswapRate()), safe(loadPlan())]);
    send(res, 200, { ai, rate: { source: rate.source, now: rate.now, error: rate.error }, uniswap: { now: uniswap.now, error: uniswap.error }, ens });
  } catch (e) { fail(res, e); }
}
