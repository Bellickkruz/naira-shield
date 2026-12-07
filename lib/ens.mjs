// ENS identity and the saver's plan, on ENSv2 (Sepolia).
// The plan's limits live as text records on the agent's ENS name. The saver owns the name and is
// the only one who can change them. The agent reads them live before every decision, and the
// saver grants it one record of its own (com.nairashield.status) through ENSv2 per-key roles.
import { createPublicClient, createWalletClient, http, toHex, parseAbi, encodeFunctionData, decodeFunctionResult, namehash } from "viem";
import { sepolia } from "viem/chains";
import { normalize, packetToBytes } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { PLAN } from "./plan.mjs";

export const ENS_UR = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"; // ENSv2 Universal Resolver (Sepolia)
const RPC = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
export const ENS_APP = "https://sepolia.app.ens.domains";

// Plan field -> ENS text record key, with sane bounds so a bad record can't unlock anything wild.
export const PLAN_KEYS = {
  weeklyBudgetNgn: ["com.nairashield.weekly-budget-ngn", 0, 10_000_000],
  maxPerRunNgn: ["com.nairashield.max-per-move-ngn", 0, 5_000_000],
  approvalAboveNgn: ["com.nairashield.approve-above-ngn", 0, 5_000_000],
  maxDeviationPct: ["com.nairashield.max-price-gap-pct", 0, 10],
  maxSourceGapPct: ["com.nairashield.max-source-gap-pct", 0, 10],
  slippagePct: ["com.nairashield.slippage-pct", 0, 5],
};
export const STATUS_KEY = "com.nairashield.status";
export const INFO_KEYS = ["description", "url", "agent-context", "agent-endpoint[web]", "agent-endpoint[api]", "com.nairashield.saver", "com.nairashield.hedera-account", "com.nairashield.hcs-topic", STATUS_KEY];

// The name's own resolver (ENSv2 Permissioned Resolver). We ask it directly first, because the shared
// Universal Resolver on Sepolia can change under us; the Universal Resolver is the fallback.
export const ENS_RESOLVER = process.env.ENS_RESOLVER || "0x8665A8866E0550C42672d6ec265Ce2f498C68dA1";
const pub = () => createPublicClient({ chain: sepolia, transport: http(RPC, { timeout: 8000 }) });
const EXT = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes)"]);
const REC = parseAbi(["function text(bytes32 node, string key) view returns (string)", "function addr(bytes32 node) view returns (address)"]);
async function direct(c, name, fn, args) {
  const inner = encodeFunctionData({ abi: REC, functionName: fn, args: [namehash(name), ...args] });
  const raw = await c.readContract({ address: ENS_RESOLVER, abi: EXT, functionName: "resolve", args: [toHex(packetToBytes(name)), inner] });
  return decodeFunctionResult({ abi: REC, functionName: fn, data: raw });
}
const text = async (c, name, key) => {
  try { const v = await direct(c, name, "text", [key]); if (v) return v; } catch {}
  return c.getEnsText({ name, key, universalResolverAddress: ENS_UR }).catch(() => null);
};
const address = async (c, name) => {
  try { const a = await direct(c, name, "addr", []); if (a && !/^0x0{40}$/.test(a)) return a; } catch {}
  return c.getEnsAddress({ name, universalResolverAddress: ENS_UR }).catch(() => null);
};

// Reads the plan from ENS into PLAN (in place, so every module sees it). Falls back to the
// built-in defaults per field when a record is missing or out of bounds.
let cache = null;
export async function loadPlan() {
  if (cache && Date.now() - cache.at < 30_000) return cache.info;
  const name = normalize(PLAN.ens);
  const c = pub();
  const fields = Object.entries(PLAN_KEYS);
  const vals = await Promise.all([...fields.map(([, [k]]) => text(c, name, k)), text(c, name, "com.nairashield.saver")]);
  const fromEns = [], missing = [];
  fields.forEach(([f, [k, lo, hi]], i) => {
    const n = Number(vals[i]);
    if (vals[i] != null && vals[i] !== "" && Number.isFinite(n) && n >= lo && n <= hi) { PLAN[f] = n; fromEns.push(f); }
    else missing.push(k);
  });
  const saver = vals.at(-1);
  if (saver) PLAN.saver = String(saver).slice(0, 40);
  const info = { source: fromEns.length === fields.length ? "ens" : fromEns.length ? "ens+defaults" : "defaults", fromEns, missing };
  cache = { at: Date.now(), info };
  return info;
}

// The name's public profile, for the dashboard.
export async function ensProfile() {
  const name = normalize(PLAN.ens);
  const c = pub();
  const [addr, resolver, ...vals] = await Promise.all([
    address(c, name),
    Promise.resolve(ENS_RESOLVER),
    ...INFO_KEYS.map((k) => text(c, name, k)),
  ]);
  return { name: PLAN.ens, owner: addr, resolver, records: Object.fromEntries(INFO_KEYS.map((k, i) => [k, vals[i]])), agent: agentAddress(), app: `${ENS_APP}/${PLAN.ens}` };
}

function agentKey() {
  const raw = (process.env.HEDERA_PRIVATE_KEY || "").trim().replace(/^0x/, "");
  return /^[0-9a-fA-F]{64}$/.test(raw) ? "0x" + raw : null;
}
export function agentAddress() { const k = agentKey(); return k ? privateKeyToAccount(k).address : null; }

const RESOLVER_ABI = parseAbi(["function setText(bytes name, string key, string value)"]);

// The agent posts a one-line status to the single record the saver let it write.
// Best effort: a missing role or no Sepolia ETH must never stop a swap.
export async function postStatus(line) {
  const k = agentKey();
  if (!k) return { ok: false, error: "no agent key" };
  try {
    const c = pub();
    const resolver = ENS_RESOLVER;
    const account = privateKeyToAccount(k);
    const args = [toHex(packetToBytes(PLAN.ens)), STATUS_KEY, String(line).slice(0, 200)];
    await c.simulateContract({ account, address: resolver, abi: RESOLVER_ABI, functionName: "setText", args });
    const w = createWalletClient({ account, chain: sepolia, transport: http(RPC, { timeout: 8000 }) });
    const hash = await w.writeContract({ address: resolver, abi: RESOLVER_ABI, functionName: "setText", args });
    return { ok: true, hash, link: `https://sepolia.etherscan.io/tx/${hash}` };
  } catch (e) {
    return { ok: false, error: String(e.shortMessage || e.message).slice(0, 160) };
  }
}
