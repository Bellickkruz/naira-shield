// Hedera client + small helpers. All keys come from env vars (never from the repo).
import { CONFIG } from "./config.mjs";
import { AccountId, Client, ContractId, Hbar, PrivateKey, TokenId, TopicId } from "@hashgraph/sdk";

export const MIRROR = "https://testnet.mirrornode.hedera.com";
export const HASHSCAN = "https://hashscan.io/testnet";

export function env(name, required = true) {
  const v = process.env[name];
  if (required && !v) throw Object.assign(new Error(`Missing env var ${name}`), { status: 500 });
  return v;
}

export function operatorKey() {
  const raw = env("HEDERA_PRIVATE_KEY").trim().replace(/^0x/, "");
  // The portal shows the key two ways: raw hex (0x + 64 hex characters, ECDSA) or DER (longer, starts 30…).
  return raw.length === 64 ? PrivateKey.fromStringECDSA(raw) : PrivateKey.fromStringDer(raw);
}

export function client() {
  const c = Client.forTestnet();
  c.setOperator(AccountId.fromString(env("HEDERA_ACCOUNT_ID")), operatorKey());
  c.setDefaultMaxTransactionFee(new Hbar(20)); // contract deploys cost more than the default cap (the SDK checks this as a 32-bit int, so stay under ~21 HBAR)
  return c;
}

export const ids = () => ({
  operator: env("HEDERA_ACCOUNT_ID"),
  ngn: env("NGN_TOKEN_ID", false) || CONFIG.ngnToken,
  usdc: env("USDC_TOKEN_ID", false) || CONFIG.usdcToken,
  pool: env("POOL_CONTRACT_ID", false) || CONFIG.pool,
  topic: env("TOPIC_ID", false) || CONFIG.topic,
});

export const evmOfToken = (id) => "0x" + TokenId.fromString(id).toSolidityAddress();
export const evmOfContract = (id) => "0x" + ContractId.fromString(id).toSolidityAddress();
export const topicId = (id) => TopicId.fromString(id);

export async function mirror(path) {
  const r = await fetch(MIRROR + path, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Mirror node ${r.status} for ${path}`);
  return r.json();
}

// Read-only contract call through the mirror node (no fee, no signature).
export async function mirrorCall(to, data) {
  const r = await fetch(MIRROR + "/api/v1/contracts/call", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, data, estimate: false, block: "latest" }),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Mirror call failed: ${JSON.stringify(j).slice(0, 200)}`);
  return j.result;
}

export async function tokenBalance(account, token) {
  const j = await mirror(`/api/v1/accounts/${account}/tokens?token.id=${token}`);
  return Number(j.tokens?.[0]?.balance ?? 0);
}
