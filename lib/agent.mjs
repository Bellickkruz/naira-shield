// The Naira Shield agent: reads live data, asks the AI how much naira to move into dollars now,
// checks that answer against the shield's rules, then swaps on Hedera or waits for approval.
// Every step lands in the HCS log, including the AI's own words.
import { ContractExecuteTransaction, ContractFunctionParameters, Hbar } from "@hashgraph/sdk";
import { client, evmOfToken, ids, HASHSCAN } from "./hedera.mjs";
import { nairaRate, poolQuote, poolReserves, uniswapRate } from "./market.mjs";
import { pending, readLog, spentThisWeek, tsMs, writeLog } from "./log.mjs";
import { PLAN } from "./plan.mjs";
import { loadPlan, postStatus } from "./ens.mjs";

let MODEL = process.env.GEMINI_MODEL || "";

// Pick the newest Flash model this key can use (model names change over time).
async function pickModel(key) {
  if (MODEL) return MODEL;
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${key}&pageSize=200`, { signal: AbortSignal.timeout(8000) });
  const j = await r.json().catch(() => ({}));
  const names = (j.models || [])
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => /flash/.test(n) && !/lite|image|tts|audio|live|thinking|exp|preview/.test(n));
  names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  MODEL = names[0] || "gemini-2.5-flash";
  return MODEL;
}
// Health check for the AI: which model was picked, and Google's own error if any.
export async function pingAI() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return { ok: false, error: "GEMINI_API_KEY is not set" };
  const list = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${key}&pageSize=200`, { signal: AbortSignal.timeout(8000) });
  const lj = await list.json().catch(() => ({}));
  if (!list.ok) return { ok: false, step: "list models", status: list.status, error: String(lj.error?.message || "").slice(0, 200) };
  const flash = (lj.models || []).filter((m) => m.supportedGenerationMethods?.includes("generateContent")).map((m) => m.name.replace(/^models\//, "")).filter((n) => /flash/.test(n));
  const model = await pickModel(key);
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: 'Reply with JSON only: {"ok":true}' }] }], generationConfig: { responseMimeType: "application/json" } }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, model, status: r.status, error: r.ok ? undefined : String(j.error?.message || "").slice(0, 200), flashModels: flash.slice(0, 15) };
}

const round = (n, step = 100) => Math.max(0, Math.round(n / step) * step);

export async function gather() {
  // The plan's limits are read live from the saver's ENS name before anything else.
  const [planInfo, market, uni, reserves, log] = await Promise.all([loadPlan().catch((e) => ({ source: "defaults", error: String(e.message).slice(0, 120) })), nairaRate(), uniswapRate(), poolReserves(), readLog()]);
  const spent = spentThisWeek(log);
  const now = new Date();
  const daysLeft = 7 - ((now.getUTCDay() + 6) % 7); // including today
  return { planInfo, market, uni, reserves, log, spent, remaining: Math.max(0, PLAN.weeklyBudgetNgn - spent), daysLeft };
}

async function askAI(ctx) {
  const key = process.env.GEMINI_API_KEY;
  const evenSlice = round(ctx.remaining / ctx.daysLeft);
  const prompt = `You are Naira Shield, a savings agent for a Nigerian saver. Each week the saver lets you move up to ₦${PLAN.weeklyBudgetNgn.toLocaleString()} of naira into US dollars, to protect savings from the naira losing value. Decide how much to move RIGHT NOW (this is one of several checks per week).

Smart DCA rules of thumb:
- An even split would be about ₦${evenSlice.toLocaleString()} now (₦${ctx.remaining.toLocaleString()} left this week, ${ctx.daysLeft} day(s) left).
- Buy MORE when dollars are cheap in naira terms (rate below its 7-day average, or the naira strengthened in the last 24h).
- Buy LESS or HOLD when dollars are expensive (rate well above average) or the market is unusually volatile, unless few days are left.
- Never exceed ₦${Math.min(PLAN.maxPerRunNgn, ctx.remaining).toLocaleString()} in one go. Amounts are whole naira, rounded to the nearest 100.

Live data (naira per US dollar):
- Market rate now: ${ctx.market.now} (${ctx.market.source} USDT/NGN). 24h change: ${ctx.market.change24hPct}%. Versus 7-day average: ${ctx.market.vsAvg7dPct}%. 7-day range: ${ctx.market.low7}–${ctx.market.high7}. Daily volatility: ${ctx.market.dailyVolPct}%.
- Uniswap onchain rate (USDC→cNGN on Base): ${ctx.uni.now ?? "unavailable"}.
- Our Hedera pool mid price: ${ctx.reserves.mid}.

Reply with JSON only: {"action":"buy" or "hold","amount_ngn":integer,"confidence":number 0-1,"reason":"one or two plain sentences, under 240 characters, citing the numbers that drove the choice"}`;
  if (!key) throw new Error("no GEMINI_API_KEY");
  const model = await pickModel(key);
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.2 } }),
    signal: AbortSignal.timeout(25000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 404 && !process.env.GEMINI_MODEL) MODEL = ""; throw new Error(`Gemini ${r.status} (${model}): ${String(j.error?.message || "").slice(0, 120)}`); }
  const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") ?? "";
  const out = JSON.parse(text.replace(/^```json|```$/g, "").trim());
  return { action: out.action === "buy" ? "buy" : "hold", ngn: round(Number(out.amount_ngn) || 0), confidence: +(Number(out.confidence) || 0).toFixed(2), why: String(out.reason || "").slice(0, 240), model };
}

// Used only if the AI can't be reached: the same idea in plain rules, labelled as such in the log.
function rulesFallback(ctx, err) {
  const base = ctx.remaining / ctx.daysLeft;
  const tilt = ctx.market.vsAvg7dPct < -0.3 ? 1.4 : ctx.market.vsAvg7dPct > 0.8 ? 0.5 : 1;
  const ngn = round(base * tilt);
  return { action: ngn >= 1000 ? "buy" : "hold", ngn, confidence: 0.5, why: `AI offline, so the backup rules decided: the week's remaining budget spread over the days left${tilt > 1 ? ", bigger today because the naira is weaker than its 7-day average" : tilt < 1 ? ", smaller today because the naira is stronger than its 7-day average" : ""}.`, model: "rules", err: String(err.message).slice(0, 80) };
}

// The shield: every rule the AI's answer must pass. Returns the checks and the final outcome.
export async function shield(ctx, ai) {
  const checks = [];
  let ngn = ai.ngn;
  const add = (rule, ok, note) => checks.push({ r: rule, ok, n: note });
  if (ai.action !== "buy" || ngn < 1000) return { checks: [{ r: "ai", ok: true, n: "AI chose to hold" }], status: "held", ngn: 0 };
  if (ngn > ctx.remaining) { add("weekly budget", false, `cut ₦${ngn} to ₦${ctx.remaining} left this week`); ngn = round(ctx.remaining, 1); } else add("weekly budget", true, `₦${ctx.remaining} left`);
  if (ngn > PLAN.maxPerRunNgn) { add("per-move cap", false, `cut to ₦${PLAN.maxPerRunNgn}`); ngn = PLAN.maxPerRunNgn; } else add("per-move cap", true, `≤ ₦${PLAN.maxPerRunNgn}`);
  if (ngn < 1000) return { checks, status: "held", ngn: 0 };
  if (ctx.uni.now) {
    const gap = Math.abs(ctx.uni.now - ctx.market.now) / ctx.market.now * 100;
    if (gap > PLAN.maxSourceGapPct) { add("sources agree", false, `${ctx.market.source} ${ctx.market.now} vs Uniswap ${ctx.uni.now} differ ${gap.toFixed(1)}%`); return { checks, status: "blocked", ngn }; }
    add("sources agree", true, `${ctx.market.source} vs Uniswap ${gap.toFixed(1)}% apart`);
  } else add("sources agree", true, `Uniswap unavailable; ${ctx.market.source} only`);
  const q = await poolQuote(ngn);
  const worse = ((q.rate - ctx.market.now) / ctx.market.now) * 100;
  if (worse > PLAN.maxDeviationPct) { add("fair price", false, `pool gives ₦${q.rate}/$ vs market ₦${ctx.market.now}/$ (${worse.toFixed(2)}% worse)`); return { checks, status: "blocked", ngn, quote: q }; }
  add("fair price", true, `pool ₦${q.rate}/$ vs market ₦${ctx.market.now}/$`);
  if (ngn > PLAN.approvalAboveNgn) { add("human approval", false, `over ₦${PLAN.approvalAboveNgn}: needs the saver`); return { checks, status: "awaiting_approval", ngn, quote: q }; }
  add("human approval", true, `≤ ₦${PLAN.approvalAboveNgn}: auto`);
  return { checks, status: "ready", ngn, quote: q };
}

export async function swap(ngn, quoteUsd) {
  const { pool, ngn: ngnToken } = ids();
  const units = Math.round(ngn * 100);
  const minOut = Math.floor(quoteUsd * (1 - PLAN.slippagePct / 100) * 1e6);
  const c = client();
  try {
    const tx = await new ContractExecuteTransaction().setContractId(pool).setGas(400_000).setMaxTransactionFee(new Hbar(5))
      .setFunction("swap", new ContractFunctionParameters().addAddress(evmOfToken(ngnToken)).addUint256(units).addUint256(minOut))
      .execute(c);
    const rec = await tx.getRecord(c);
    const out = Number(rec.contractFunctionResult.getUint256(0)) / 1e6;
    const id = tx.transactionId.toString();
    return { usd: +out.toFixed(2), tx: id, link: `${HASHSCAN}/transaction/${id}` };
  } finally { c.close(); }
}

// One line the agent writes to its own ENS record after each buy, so anyone resolving the name sees it.
function statusLine(ctx, usdNow, seq) {
  const saved = ctx.log.filter((e) => e.o?.s === "executed").reduce((s, e) => s + (e.o.usd || 0), 0) + (usdNow || 0);
  return `$${saved.toFixed(2)} saved · last buy $${Number(usdNow).toFixed(2)} at ₦${ctx.market.now}/$ · HCS #${seq} · ${new Date().toISOString().slice(0, 16)}Z`;
}

export async function runAgent({ trigger = "manual" } = {}) {
  const ctx = await gather();
  const last = ctx.log.find((e) => e.k === "decision");
  if (last && Date.now() - tsMs(last.ts) < PLAN.minRunGapMin * 60e3) {
    return { skipped: `The agent decided ${Math.round((Date.now() - tsMs(last.ts)) / 60e3)} min ago; it waits ${PLAN.minRunGapMin} min between decisions.` };
  }
  if (pending(ctx.log).length) return { skipped: "A move is waiting for your approval. Approve or reject it first." };
  let ai;
  try { ai = await askAI(ctx); } catch (e) { ai = rulesFallback(ctx, e); }
  const g = await shield(ctx, ai);
  const id = `d${Date.now().toString(36)}`;
  let o = { s: g.status, ngn: g.status === "held" ? 0 : g.ngn };
  if (g.status === "ready") {
    const done = await swap(g.ngn, g.quote.usd);
    o = { s: "executed", ngn: g.ngn, usd: done.usd, tx: done.tx };
  } else if (g.status === "awaiting_approval") o.usd = g.quote.usd;
  const entry = {
    v: 1, k: "decision", id, by: PLAN.ens, trig: trigger, plan: ctx.planInfo.source,
    m: { cg: ctx.market.now, d24: ctx.market.change24hPct, v7: ctx.market.vsAvg7dPct, vol: ctx.market.dailyVolPct, uni: ctx.uni.now ?? null, pool: ctx.reserves.mid },
    ai: { a: ai.action, ngn: ai.ngn, c: ai.confidence, why: ai.why, model: ai.model },
    g: g.checks.map((c) => ({ r: c.r, ok: c.ok })),
    o,
  };
  const logged = await writeLog(entry);
  const ens = o.s === "executed" ? await postStatus(statusLine(ctx, o.usd, logged.seq)) : undefined;
  return { ...entry, checks: g.checks, logged, uniswap: ctx.uni, ens, aiError: ai.err };
}

export async function decideOnPending({ id, approve }) {
  const log = await readLog();
  const p = pending(log).find((e) => e.id === id);
  if (!p) throw Object.assign(new Error("Nothing waiting with that id (it may have expired after an hour)."), { status: 404 });
  if (!approve) {
    const logged = await writeLog({ v: 1, k: "rejection", ref: id, by: "saver", o: { s: "rejected", ngn: 0 } });
    return { status: "rejected", logged };
  }
  // Re-check price and budget at approval time: the market may have moved since the agent asked.
  const ctx = await gather();
  const g = await shield(ctx, { action: "buy", ngn: p.o.ngn });
  if (!["ready", "awaiting_approval"].includes(g.status)) {
    const logged = await writeLog({ v: 1, k: "approval", ref: id, by: "saver", o: { s: "blocked", ngn: 0 }, g: g.checks.map((c) => ({ r: c.r, ok: c.ok })) });
    return { status: "blocked", checks: g.checks, logged };
  }
  const done = await swap(g.ngn, g.quote.usd);
  const logged = await writeLog({ v: 1, k: "approval", ref: id, by: "saver", o: { s: "executed", ngn: g.ngn, usd: done.usd, tx: done.tx } });
  const ens = await postStatus(statusLine(ctx, done.usd, logged.seq));
  return { status: "executed", ...done, ngn: g.ngn, logged, ens };
}
