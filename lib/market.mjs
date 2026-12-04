// Live data the agent decides from: the naira's market rate (Quidax, CoinGecko as backup), a second onchain
// rate from Uniswap (USDC -> cNGN on Base, via the Uniswap Trading API), and our pool's price.
import { encodeFunctionData, decodeFunctionResult } from "viem";
import { readFileSync } from "node:fs";
import { evmOfContract, evmOfToken, ids, mirrorCall } from "./hedera.mjs";

const POOL_ABI = JSON.parse(readFileSync(new URL("../contracts/ShieldPool.json", import.meta.url), "utf8")).abi;
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const CNGN_BASE = "0x46C85152bFe9f96829aA94755D9f915F9B10EF5F";

const get = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(9000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}: ${JSON.stringify(j).slice(0, 160)}`);
  return j;
};

// Naira per dollar now, plus 7 days of hourly history for trend and volatility.
// Main source: Quidax, a Nigerian exchange with a live USDT/NGN order book, so it tracks the
// rate people actually trade at (close to P2P). CoinGecko is the backup.
function stats(pts, source) {
  if (pts.length < 24) throw new Error(`Not enough rate history from ${source}`);
  const now = pts.at(-1).p;
  const dayAgo = pts.find((x) => x.t >= pts.at(-1).t - 864e5)?.p ?? pts[0].p;
  const avg7 = pts.reduce((s, x) => s + x.p, 0) / pts.length;
  const rets = pts.slice(1).map((x, i) => Math.log(x.p / pts[i].p));
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const hourlyVol = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / rets.length);
  return {
    source,
    now: +now.toFixed(2),
    change24hPct: +(((now - dayAgo) / dayAgo) * 100).toFixed(3),
    vsAvg7dPct: +(((now - avg7) / avg7) * 100).toFixed(3),
    dailyVolPct: +(hourlyVol * Math.sqrt(24) * 100).toFixed(3),
    low7: +Math.min(...pts.map((x) => x.p)).toFixed(2),
    high7: +Math.max(...pts.map((x) => x.p)).toFixed(2),
  };
}

async function quidax() {
  const [k, t] = await Promise.all([
    get("https://app.quidax.io/api/v1/markets/usdtngn/k?period=60&limit=168"),
    get("https://app.quidax.io/api/v1/markets/tickers/usdtngn"),
  ]);
  // candles: [time (s), open, high, low, close, volume]
  const pts = (k.data || []).map((c) => ({ t: c[0] * 1000, p: Number(c[4]) })).filter((x) => x.p > 0);
  const last = Number(t.data?.ticker?.last);
  if (last > 0) pts.push({ t: Date.now(), p: last });
  return stats(pts, "Quidax");
}

async function coingecko() {
  const j = await get("https://api.coingecko.com/api/v3/coins/tether/market_chart?vs_currency=ngn&days=7");
  return stats((j.prices || []).map(([t, p]) => ({ t, p })).filter((x) => x.p > 0), "CoinGecko");
}

export async function nairaRate() {
  try { return await quidax(); } catch (e) {
    const m = await coingecko();
    return { ...m, note: `Quidax unavailable (${String(e.message).slice(0, 80)})` };
  }
}

// A second, onchain opinion: what $100 of USDC buys in cNGN on Base, quoted by the Uniswap Trading API.
export async function uniswapRate() {
  const key = process.env.UNISWAP_API_KEY;
  if (!key) return { source: "Uniswap", error: "no API key" };
  try {
    const j = await get("https://trade-api.gateway.uniswap.org/v1/quote", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key },
      body: JSON.stringify({
        type: "EXACT_INPUT", amount: String(100 * 1e6), tokenInChainId: 8453, tokenOutChainId: 8453,
        tokenIn: USDC_BASE, tokenOut: CNGN_BASE, swapper: "0x0659490828dceb35eae07f1024ecdfd28fcde8b1",
      }),
    });
    const out = Number(j.quote?.output?.amount ?? j.quote?.amountOut ?? NaN);
    // cNGN uses 6 decimals; fall back to 18 if the number only makes sense that way.
    let rate = out / 1e6 / 100;
    if (!(rate > 300 && rate < 10000)) rate = out / 1e18 / 100;
    if (!(rate > 300 && rate < 10000)) return { source: "Uniswap USDC→cNGN (Base)", error: "unexpected quote", routing: j.routing };
    return { source: "Uniswap USDC→cNGN (Base)", now: +rate.toFixed(2), routing: j.routing ?? null };
  } catch (e) {
    return { source: "Uniswap USDC→cNGN (Base)", error: String(e.message).slice(0, 160) };
  }
}

// Our pool on Hedera: how many tUSDC a given naira amount buys right now.
export async function poolQuote(ngn) {
  const { pool, ngn: ngnToken } = ids();
  const data = encodeFunctionData({ abi: POOL_ABI, functionName: "quote", args: [evmOfToken(ngnToken), BigInt(Math.round(ngn * 100))] });
  const out = decodeFunctionResult({ abi: POOL_ABI, functionName: "quote", data: await mirrorCall(evmOfContract(pool), data) });
  const usd = Number(out) / 1e6;
  return { ngn, usd, rate: usd > 0 ? +(ngn / usd).toFixed(2) : null };
}

export async function poolReserves() {
  const { pool } = ids();
  const data = encodeFunctionData({ abi: POOL_ABI, functionName: "reserves" });
  const [a, b] = decodeFunctionResult({ abi: POOL_ABI, functionName: "reserves", data: await mirrorCall(evmOfContract(pool), data) });
  const ngn = Number(a) / 100, usd = Number(b) / 1e6;
  return { ngn, usd, mid: usd > 0 ? +(ngn / usd).toFixed(2) : null };
}
