# Uniswap developer feedback: Naira Shield

What we built with Uniswap: the **Trading API** (`POST https://trade-api.gateway.uniswap.org/v1/quote`) gives our savings agent a second, on-chain opinion of the naira rate, from a live USDC → cNGN quote on Base. If it disagrees with the exchange rate by more than 3%, the agent refuses to trade. Code: `lib/market.mjs` → `uniswapRate()`.

## What worked well

- **One call, real answer.** An `EXACT_INPUT` quote for $100 of USDC into cNGN came back with `routing: CLASSIC` and a sensible rate (about ₦1,447/$) on the first try. It matches Nigerian exchange and P2P rates far better than global aggregators, which is exactly why it's useful as a sanity check.
- **Long-tail token support.** cNGN is a small regional stablecoin, and the API found a route for it with no extra setup.
- **Fast enough for a serverless function.** The quote returns well within our 9-second timeout, alongside the other data calls.

## What slowed us down

1. **Output decimals aren't stated in the response.** To turn `quote.output.amount` into a rate, we had to know cNGN's decimals from elsewhere. We ended up checking both 6 and 18 and keeping the one that gives a plausible naira rate. Returning `decimals` (and `symbol`) for `tokenIn` and `tokenOut` in the quote would remove that guesswork.
2. **Where the amount lives.** We read `quote.output.amount` but also guard for `quote.amountOut`, because the shape differs by routing type and the docs examples didn't make the CLASSIC shape obvious to us. One consistent field for "amount out" across routing types would help.
3. **`swapper` is needed even for a price-only quote.** We only wanted a price, not a transaction, but still had to pass a wallet address. A lightweight "indicative price" mode without `swapper` would suit agents that use Uniswap as a price source.
4. **A mid-price endpoint would fit agents well.** Many agents want "what is X worth in Y right now, and how deep is it?" rather than a full quote. A small endpoint with mid price, best route and price impact at a few sizes would be ideal for guardrails like ours.

## Suggestions for agent builders

- An official example of "use Uniswap as an oracle-style second source" (quote both directions, compare to an off-chain rate, refuse to act on a gap) would be a useful pattern to put in the docs.
- Clear error codes for "no route" versus "bad request" versus "rate limited" let an agent tell the user what happened instead of failing silently.

Thanks for the API. It made the most important guard in Naira Shield possible.
