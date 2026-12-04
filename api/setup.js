// One-time setup on Hedera testnet, run step by step (each step fits in one serverless call):
//   /api/setup?step=tokens&key=…  -> creates tNGN and tUSDC (HTS), returns their ids
//   /api/setup?step=topic&key=…   -> creates the HCS decision log topic
//   /api/setup?step=pool&key=…    -> deploys ShieldPool and lets it hold both tokens
//   /api/setup?step=seed&key=…&rate=1500 -> funds the pool at that NGN-per-USD rate and approves it
//   /api/setup?step=peg&key=…&rate=1447  -> tops up one side so the pool's price matches the market
// The ids go into Vercel env vars (NGN_TOKEN_ID, USDC_TOKEN_ID, TOPIC_ID, POOL_CONTRACT_ID).
// Protected by SETUP_SECRET; remove the env var afterwards to switch the endpoint off.
import {
  AccountAllowanceApproveTransaction, AccountId, ContractCreateTransaction, ContractExecuteTransaction,
  ContractFunctionParameters, ContractId, TokenCreateTransaction, TokenSupplyType, TokenType,
  TopicCreateTransaction, TransferTransaction,
} from "@hashgraph/sdk";
import { readFileSync } from "node:fs";
import { Hbar } from "@hashgraph/sdk";
import { client, env, evmOfToken, ids, operatorKey } from "../lib/hedera.mjs";
import { poolReserves } from "../lib/market.mjs";

// Token and contract creation cost about $1 each, which is more HBAR than the client default allows.
const BIG_FEE = new Hbar(100);

const pool = JSON.parse(readFileSync(new URL("../contracts/ShieldPool.json", import.meta.url), "utf8"));
const send = (res, code, body) => { res.statusCode = code; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body, null, 2)); };

export default async function handler(req, res) {
  const url = new URL(req.url, "http://x");
  const secret = process.env.SETUP_SECRET;
  if (!secret || url.searchParams.get("key") !== secret) return send(res, 403, { error: "Setup is off or the key is wrong." });
  const step = url.searchParams.get("step");
  let c;
  try {
    c = client();
    const me = AccountId.fromString(env("HEDERA_ACCOUNT_ID"));
    const key = operatorKey();
    if (step === "tokens") {
      const mk = async (name, symbol, decimals, supply) => {
        const tx = await new TokenCreateTransaction()
          .setTokenName(name).setTokenSymbol(symbol).setDecimals(decimals)
          .setInitialSupply(supply).setTreasuryAccountId(me).setTokenType(TokenType.FungibleCommon)
          .setSupplyType(TokenSupplyType.Infinite).setSupplyKey(key.publicKey).setAdminKey(key.publicKey)
          .setTokenMemo("Naira Shield test token (testnet, no value)").setMaxTransactionFee(BIG_FEE)
          .freezeWith(c).sign(key);
        return (await (await tx.execute(c)).getReceipt(c)).tokenId.toString();
      };
      const ngn = await mk("Naira Shield test naira", "tNGN", 2, 50_000_000_000_00); // 50bn NGN
      const usdc = await mk("Naira Shield test dollar", "tUSDC", 6, 10_000_000_000_000); // 10m USD
      return send(res, 200, { NGN_TOKEN_ID: ngn, USDC_TOKEN_ID: usdc });
    }
    if (step === "topic") {
      const tx = await new TopicCreateTransaction().setMaxTransactionFee(BIG_FEE).setTopicMemo("Naira Shield: agent decision log").setSubmitKey(key.publicKey).setAdminKey(key.publicKey).freezeWith(c).sign(key);
      const topic = (await (await tx.execute(c)).getReceipt(c)).topicId.toString();
      return send(res, 200, { TOPIC_ID: topic });
    }
    const { ngn, usdc } = ids();
    if (step === "pool") {
      if (!ngn || !usdc) return send(res, 400, { error: "Set NGN_TOKEN_ID and USDC_TOKEN_ID first." });
      // The bytecode is small enough to send inline (no file upload), so the fee cap can be set on the transaction.
      // Inline initcode = bytecode + ABI-encoded constructor arguments (two addresses, 32 bytes each).
      const arg = (a) => a.slice(2).toLowerCase().padStart(64, "0");
      const initcode = Buffer.from(pool.bytecode + arg(evmOfToken(ngn)) + arg(evmOfToken(usdc)), "hex");
      const create = await new ContractCreateTransaction().setBytecode(initcode).setGas(1_500_000)
        .setMaxAutomaticTokenAssociations(10).setAdminKey(key.publicKey).setMaxTransactionFee(BIG_FEE)
        .freezeWith(c).sign(key);
      const contractId = (await (await create.execute(c)).getReceipt(c)).contractId;
      const init = await new ContractExecuteTransaction().setContractId(contractId).setGas(1_500_000).setFunction("init").setMaxTransactionFee(BIG_FEE).execute(c);
      await init.getReceipt(c);
      return send(res, 200, { POOL_CONTRACT_ID: contractId.toString(), evm: "0x" + contractId.toSolidityAddress() });
    }
    if (step === "seed") {
      const poolId = ids().pool;
      if (!poolId) return send(res, 400, { error: "Set POOL_CONTRACT_ID first." });
      const rate = Number(url.searchParams.get("rate"));
      if (!(rate > 100 && rate < 100000)) return send(res, 400, { error: "Pass rate=<naira per dollar>, e.g. 1500" });
      const usdUnits = 200_000 * 1e6; // $200k of depth
      const ngnUnits = Math.round(200_000 * rate) * 100;
      const poolAcct = AccountId.fromString(poolId);
      const t = await new TransferTransaction()
        .addTokenTransfer(ngn, me, -ngnUnits).addTokenTransfer(ngn, poolAcct, ngnUnits)
        .addTokenTransfer(usdc, me, -usdUnits).addTokenTransfer(usdc, poolAcct, usdUnits)
        .execute(c);
      await t.getReceipt(c);
      const a = await new AccountAllowanceApproveTransaction()
        .approveTokenAllowance(ngn, me, poolAcct, 1_000_000_000_000_00).execute(c); // 1bn NGN allowance
      await a.getReceipt(c);
      return send(res, 200, { seeded: { ngn: ngnUnits / 100, usd: usdUnits / 1e6, rate }, allowance: "1,000,000,000 tNGN" });
    }
    if (step === "peg") {
      // Move the pool's price to the market rate by topping up one side from the treasury.
      // The pool prices from its balances, so a plain token transfer into it shifts the price.
      const poolId = ids().pool;
      const rate = Number(url.searchParams.get("rate"));
      if (!(rate > 100 && rate < 100000)) return send(res, 400, { error: "Pass rate=<naira per dollar>, e.g. 1447" });
      const r = await poolReserves();
      const poolAcct = AccountId.fromString(poolId);
      const t = new TransferTransaction();
      let moved;
      if (r.ngn / r.usd < rate) {
        const units = Math.round((r.usd * rate - r.ngn) * 100);
        t.addTokenTransfer(ngn, me, -units).addTokenTransfer(ngn, poolAcct, units); moved = { tNGN: units / 100 };
      } else {
        const units = Math.round((r.ngn / rate - r.usd) * 1e6);
        t.addTokenTransfer(usdc, me, -units).addTokenTransfer(usdc, poolAcct, units); moved = { tUSDC: units / 1e6 };
      }
      await (await t.execute(c)).getReceipt(c);
      return send(res, 200, { before: r, moved, after: await poolReserves() });
    }
    return send(res, 400, { error: "step must be tokens, topic, pool, seed or peg" });
  } catch (e) {
    return send(res, 500, { error: String(e?.message || e) });
  } finally {
    c?.close();
  }
}
