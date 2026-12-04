// The saver's plan and the shield's rules. The AI decides inside these limits; it can't change them.
export const PLAN = {
  saver: "Bellick",
  ens: "nairashield.eth",
  weeklyBudgetNgn: 100_000,   // naira the agent may move into dollars each week (Mon–Sun, UTC)
  maxPerRunNgn: 30_000,       // most it may move in one go
  approvalAboveNgn: 20_000,   // anything bigger waits for the saver's approval
  maxSourceGapPct: 3, maxDeviationPct: 2.5,       // block if the pool price is this much worse than the market rate
  slippagePct: 1,             // minimum-out protection on the swap itself
  minRunGapMin: 10,           // don't decide again within this many minutes
};
