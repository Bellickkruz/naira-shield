// GET /api/state -> the plan, live rates, pool, balances, this week's budget and the decision log.
import { gather } from "../lib/agent.mjs";
import { pending } from "../lib/log.mjs";
import { PLAN } from "../lib/plan.mjs";
import { HASHSCAN, ids } from "../lib/hedera.mjs";
import { fail, send } from "../lib/http.mjs";
import { ensProfile } from "../lib/ens.mjs";

export default async function handler(req, res) {
  try {
    const i = ids();
    const [ctx, ens] = await Promise.all([gather(), ensProfile().catch((e) => ({ error: String(e.message).slice(0, 160) }))]);
    // Dollars the agent has bought for the saver, from the log (the account itself also holds the test-token treasury).
    const bought = ctx.log.filter((e) => e.o?.s === "executed");
    const usd = bought.reduce((s, e) => s + (e.o.usd || 0), 0);
    const ngn = bought.reduce((s, e) => s + (e.o.ngn || 0), 0);
    send(res, 200, {
      plan: PLAN, planInfo: ctx.planInfo, ens,
      market: ctx.market, uniswap: ctx.uni, pool: ctx.reserves,
      week: { budget: PLAN.weeklyBudgetNgn, spent: ctx.spent, remaining: ctx.remaining, daysLeft: ctx.daysLeft },
      saved: { usd: +usd.toFixed(2), ngn, moves: bought.length },
      pending: pending(ctx.log),
      log: ctx.log.slice(0, 40),
      links: {
        account: `${HASHSCAN}/account/${i.operator}`, topic: `${HASHSCAN}/topic/${i.topic}`, pool: `${HASHSCAN}/contract/${i.pool}`,
        ngn: `${HASHSCAN}/token/${i.ngn}`, usdc: `${HASHSCAN}/token/${i.usdc}`, hashscan: HASHSCAN,
      },
      ids: i,
    });
  } catch (e) { fail(res, e); }
}
