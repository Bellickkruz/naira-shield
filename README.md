# Naira Shield

**An AI agent that saves your naira into dollars on a plan, checks every move before it spends, and writes every decision on-chain.**

Live: **https://naira-shield-ten.vercel.app** · ENS: **[nairashield.eth](https://sepolia.app.ens.domains/nairashield.eth)** (Sepolia, ENSv2) · Decision log: **[HCS topic 0.0.11727190](https://hashscan.io/testnet/topic/0.0.11727190)**

Built for ETHGlobal **Agentic Markets** (Dec 2026). Tracks: Hedera, ENS, Uniswap Foundation.

---

## The problem

The naira has lost most of its value against the dollar in a few years. Nigerians who save do it by hand: watch the P2P rate, guess the day, buy dollars, repeat. Most people either buy at bad moments or don't do it at all.

An AI agent could do this "Smart DCA" for them. But nobody should hand an AI their savings unless:

- it **can't overspend** (a weekly budget and a per-move cap it can't change),
- it **can't be fooled by a bad price** (two independent sources must agree, and the pool price must be fair),
- **big moves wait for a human**, and
- **every decision is public and permanent**, with the AI's own reasoning.

Naira Shield is that agent.

## How it works

```
                ┌──────────── nairashield.eth (ENSv2, Sepolia) ────────────┐
                │ plan records (owner only):  weekly budget, per-move cap,  │
                │   approve-above, max price gap, max source gap, slippage │
                │ agent-context, agent-endpoint[web|api]  (ENSIP-26)       │
                │ com.nairashield.status  ← the ONLY record the agent may  │
                │                            write (ENSv2 per-key role)     │
                └───────────────┬──────────────────────────────▲──────────┘
                     reads plan │                               │ posts status after each buy
                                ▼                               │
 Quidax USDT/NGN ──┐      ┌─────────────┐   ┌───────────────┐   │
 (rate + 7d hourly)├────► │  AI (Gemini)│──►│  THE SHIELD   │───┤
 Uniswap Trading   │      │ buy or hold,│   │ 1 weekly budget│   │
 API: USDC→cNGN on ├────► │ how much,   │   │ 2 per-move cap │   │
 Base (2nd source) │      │ and why     │   │ 3 sources agree│   │
 Hedera pool quote ┘      └─────────────┘   │ 4 fair price   │   │
                                            │ 5 human > limit│   │
                                            └──────┬────────┘   │
                          blocked / held / waiting │ ready       │
                                            ┌──────▼────────┐   │
                                            │ swap tNGN→tUSDC│───┘
                                            │ ShieldPool on  │
                                            │ Hedera (EVM)   │
                                            └──────┬────────┘
                                                   ▼
                           Hedera Consensus Service: every decision, the AI's reason,
                           each guard result and the swap tx, in order, forever
```

1. **Reads the plan from ENS.** Before every decision the agent resolves `nairashield.eth` through the ENSv2 Universal Resolver and reads its limits from text records. Nothing about the budget is hard-coded: change a record in the ENS app and the next run follows it. Missing or out-of-range records fall back to safe defaults, and the dashboard shows which source is live.
2. **Reads the market.** The naira rate and its 7-day hourly history come from **Quidax**, a Nigerian exchange whose USDT/NGN book tracks what people actually pay (close to P2P). CoinGecko is the backup. A second, independent rate comes from the **Uniswap Trading API**: a live USDC→cNGN quote on Base.
3. **Asks the AI.** Gemini gets the rate, the 24-hour move, the distance from the 7-day average, volatility, the budget left and the days left. It answers in JSON: buy or hold, how much, how confident, and a one-line reason with the numbers behind it. If the AI is down, simple backup rules decide, and the log says so.
4. **Runs the shield.** Every answer passes five guards in order:
   | Guard | What it stops |
   |---|---|
   | Weekly budget | Spending more than the week allows (Mon–Sun, UTC) |
   | Per-move cap | Any single buy above the cap (it's cut down, not blocked) |
   | Sources agree | Quidax and Uniswap more than 3% apart: one of them is wrong or the market is broken |
   | Fair price | Swapping when the pool's quote is more than 2.5% worse than the market |
   | Your approval | Anything above ₦20,000 waits up to an hour for the saver's PIN, and prices are checked again at approval time |
5. **Swaps on Hedera.** A small constant-product pool (`contracts/ShieldPool.sol`) on Hedera's EVM swaps test naira (tNGN) for test dollars (tUSDC), both HTS tokens, with a minimum-out based on the slippage limit.
6. **Logs everything to HCS.** Each decision, approval and rejection is a message on a Hedera Consensus Service topic: the market numbers, the AI's words and model, each guard's result, and the swap transaction. The dashboard is just a view of that topic.
7. **Posts its status to ENS.** After a buy, the agent writes one line to `com.nairashield.status` on its own name. It's allowed that one record and nothing else.

## Why ENS matters here (not cosmetic)

The agent's **identity and its rules live in the same place**, and ENSv2's Enhanced Access Control makes the rules binding:

- The saver owns `nairashield.eth`. The plan is in its text records, so **only the saver can change the plan**.
- The saver granted the agent's key a **per-key role** (`grantSetterRoles`) for `com.nairashield.status` only. We checked this on Sepolia: the agent's `setText` on `com.nairashield.status` succeeds; the same call on `com.nairashield.weekly-budget-ngn` reverts with an access error. **The AI cannot raise its own budget**, and ENS enforces it, not our code.
- Anyone can discover and verify the agent from its name alone: `agent-context` and `agent-endpoint[web]` / `agent-endpoint[api]` (ENSIP-26) point to its live state, and `com.nairashield.hcs-topic` and `com.nairashield.hedera-account` point to its full public track record on Hedera.

The saver sets all of this up from **[/ens.html](https://naira-shield-ten.vercel.app/ens.html)**: connect the owner wallet, save the plan (`setText` calls on the name's Permissioned Resolver, batched with `multicall` when the wallet allows it), and grant the agent its one record.

## Uniswap

The Uniswap Trading API (`POST /v1/quote`, USDC → cNGN on Base) is the agent's **second opinion** on the naira rate. It's what lets the "sources agree" guard exist: if the exchange rate and the on-chain cNGN rate drift apart by more than 3%, the agent refuses to trade. The live quote is shown on the dashboard and recorded in every decision (`m.uni`). Developer feedback is in [FEEDBACK.md](FEEDBACK.md).

## Hedera

- **HTS**: tNGN (2 decimals) and tUSDC (6 decimals), created by the agent's account.
- **Smart contracts**: `ShieldPool` deployed with `ContractCreateTransaction`. It associates itself with both tokens through the HTS precompile (`0x167`) and swaps through their ERC-20 facades.
- **HCS**: the decision log and the agent's memory. The weekly spend and pending approvals are computed by reading the topic back from the mirror node, so the agent has no database.
- **Mirror node**: free reads for pool quotes (`/api/v1/contracts/call`), reserves and topic messages.
- A Vercel cron runs the agent once a day. "Run agent now" on the dashboard runs it on demand, at most once every 10 minutes.

| | Testnet id |
|---|---|
| Agent account | [0.0.11673475](https://hashscan.io/testnet/account/0.0.11673475) |
| tNGN | [0.0.11727188](https://hashscan.io/testnet/token/0.0.11727188) |
| tUSDC | [0.0.11727189](https://hashscan.io/testnet/token/0.0.11727189) |
| Decision log (HCS) | [0.0.11727190](https://hashscan.io/testnet/topic/0.0.11727190) |
| ShieldPool | [0.0.11727257](https://hashscan.io/testnet/contract/0.0.11727257) |

## Code map

| Path | What it does |
|---|---|
| `lib/agent.mjs` | Gathers data, asks the AI, runs the shield, swaps, logs; handles approvals |
| `lib/ens.mjs` | Reads the plan from ENS, builds the profile, posts the agent's status |
| `lib/market.mjs` | Quidax / CoinGecko rate and history, Uniswap quote, pool quote and reserves |
| `lib/log.mjs` | HCS read and write, weekly spend, pending approvals |
| `lib/hedera.mjs` | Hedera client, ids, mirror node helpers |
| `lib/plan.mjs` | Safe defaults for the plan (overridden by ENS) |
| `contracts/ShieldPool.sol` | The constant-product pool (0.3% fee) |
| `api/state.js` | Everything the dashboard shows |
| `api/run.js` | One decision now (also the daily cron) |
| `api/approve.js` | Saver approves or rejects a waiting move with a PIN |
| `api/health.js` | Is each outside service answering (AI, rates, ENS)? |
| `api/setup.js` | One-time testnet setup: tokens, topic, pool, seed, peg. Off unless `SETUP_SECRET` is set |
| `public/index.html` | Dashboard |
| `public/ens.html` | Saver's ENS setup page |

## Run it yourself

Requirements: Node 22, a Hedera testnet account (ECDSA key) from portal.hedera.com, and a Sepolia ENS name.

```bash
npm install
npm run compile   # builds contracts/ShieldPool.json
npm test          # offline checks of the budget window and approvals
```

Copy `.env.example` to `.env` (never commit it) or set the same variables in Vercel:
`HEDERA_ACCOUNT_ID`, `HEDERA_PRIVATE_KEY`, `GEMINI_API_KEY`, `UNISWAP_API_KEY`, `APPROVER_PIN`, and optionally `SEPOLIA_RPC_URL` and `GEMINI_MODEL`.

To create your own tokens, topic and pool, set `SETUP_SECRET` and call `/api/setup?step=tokens|topic|pool|seed&key=…` in order, put the printed ids in `lib/config.mjs`, and then remove `SETUP_SECRET`. Set `ens` in `lib/plan.mjs` to your name, then use `/ens.html` to write the plan and grant the agent its status record.

## Honest limits

- Testnet only: tNGN and tUSDC are test tokens, and the pool is ours. On mainnet the swap would route through a real NGN stablecoin venue, and the rest of the design stays the same.
- The approval PIN is a simple shared secret for the demo, not a wallet signature.
- The AI only proposes. It never touches keys or limits. If Gemini is down, backup rules decide and the log says so.

## License

MIT
