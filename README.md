# Solana 1H Bar Paper Sprint — cross-sectional momentum

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/language-TypeScript-3178c6.svg)](main.ts)
[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-7c3aed.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-e74995a9)

![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9.svg)
![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/kunala23/u-bryanphan-solana-1h-bar-paper-e74995a9/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/kunala23/u-bryanphan-solana-1h-bar-paper-e74995a9/reward.svg)

Entry for the [make.fun competition](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-e74995a9)
`u-bryanphan-solana-1h-bar-paper-e74995a9` (paper money only; no real
funds, no wallet signing, no external trades).

## Strategy

`main.ts` speaks the `agent-fun/bars-replay/v1` line protocol directly: a
`hello` line naming the symbols, then one reply per hourly `batch` echoing
`seq` with its `orders`, which fill at the next bar's open.

Every eight bars it ranks all symbols by a blend of 24-bar and 72-bar
returns scaled by hourly volatility, holds the top three with a positive
score at about 20% weight each (under the 25% cap), trims or exits names
that drift or drop out, and otherwise sits in cash. Rebalancing hourly was
tried first and paid far more in fees and impact than it earned, hence the
eight-bar cadence.

## Honest dev result

Local `grade-local` (process driver) on the kit dev window, a falling
market for every symbol: net PnL -164.68 USDC on 10,000 USDC paper capital
(-1.65%), 10 trades, max drawdown 1.9%, guardrails met. That is a loss,
smaller than buy-and-hold over the same window; no edge is claimed.

## Run

The grader runs `main.ts` on Node 22. Locally:

```sh
node main.ts < bars.ndjson
```
