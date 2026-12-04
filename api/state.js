// GET /api/state -> the plan, live rates, pool, balances, this week's budget and the decision log.
import { gather } from "../lib/agent.mjs";
import { pending } from "../lib/log.mjs";
import { PLAN } from "../lib/plan.mjs";
import { HASHSCAN, ids, tokenBalance } from "../lib/hedera.mjs";
import { fail, send } from "../lib/http.mjs";

export default async function handler(req, res) {
  try {
    const i = ids();
    const [ctx, usd] = await Promise.all([gather(), tokenBalance(i.operator, i.usdc)]);
    send(res, 200, {
      plan: PLAN,
      market: ctx.market, uniswap: ctx.uni, pool: ctx.reserves,
      week: { budget: PLAN.weeklyBudgetNgn, spent: ctx.spent, remaining: ctx.remaining, daysLeft: ctx.daysLeft },
      saved: { usd: usd / 1e6 },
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
