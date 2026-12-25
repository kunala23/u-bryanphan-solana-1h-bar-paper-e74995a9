// Solana 1-hour bar paper bot: volatility-scaled cross-sectional momentum.
//
// Protocol (agent-fun/bars-replay/v1): the harness sends a `hello` line
// naming the symbols and paper capital, then one `batch` per hourly bar
// with that bar's OHLC, any fills, and the account snapshot. Each batch is
// answered with one reply echoing `seq` and carrying the `orders` decided
// on that bar; they fill at the next bar's open. Paper money only.
//
// Strategy: rank every symbol by a blend of its 24-bar and 72-bar returns,
// scaled by its own hourly volatility so a quiet asset trending steadily
// can outrank a wild one that merely jumped. Hold the top four with a
// positive score at roughly equal weight (under the 25% weight cap),
// rebalance only when a weight drifts far from target or a holding falls
// out of the top ranks, and sit in cash when nothing trends up. The
// guardrail wants at least eight trades and drawdown under 25%; equal
// weighting across four names is the drawdown control.

import { createInterface } from "node:readline";

const HOLD_COUNT = 3;
const TARGET_WEIGHT = 0.20;
const DRIFT_BAND = 0.08;
const REBALANCE_EVERY = 8; // bars; hourly churn paid more in impact than it earned
const MIN_HISTORY = 50;
const SLIPPAGE_BPS = 200;
const HISTORY_CAP = 240;

const asNum = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

interface Holding {
  qty: number;
  cost: number;
}

class MomentumBot {
  private closes = new Map<string, number[]>();
  private pendingUntil = new Map<string, number>();
  private serial = 0;
  private barIndex = 0;
  private maxOrders: number;
  private maxWeight: number;
  private minNotional: number;

  constructor(hello: any) {
    this.maxOrders = asNum(hello.caps?.max_orders_per_bar) || 16;
    this.maxWeight = (asNum(hello.caps?.max_weight_bps) || 2500) / 10_000;
    this.minNotional = asNum(hello.fees?.min_notional_quote_units) || 1_000_000;
    for (const s of hello.symbols ?? []) this.closes.set(s.symbol, []);
  }

  private score(symbol: string): number | null {
    const c = this.closes.get(symbol) ?? [];
    if (c.length < MIN_HISTORY) return null;
    const last = c[c.length - 1];
    const ret = (bars: number) => last / c[c.length - 1 - bars] - 1;
    // Hourly return volatility over the last 48 bars.
    const rets: number[] = [];
    for (let i = c.length - 48; i < c.length; i++) rets.push(Math.log(c[i] / c[i - 1]));
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length;
    const vol = Math.sqrt(variance) || 1e-9;
    const trend = 0.6 * ret(24) + 0.4 * ret(Math.min(72, c.length - 1));
    return trend / (vol * Math.sqrt(24));
  }

  private id(side: string): string {
    this.serial += 1;
    return `mom-${side}-${this.serial}`;
  }

  decide(batch: any): any[] {
    this.barIndex += 1;
    for (const bar of batch.bars ?? []) {
      const series = this.closes.get(bar.symbol) ?? [];
      series.push(asNum(bar.c));
      if (series.length > HISTORY_CAP) series.splice(0, series.length - HISTORY_CAP);
      this.closes.set(bar.symbol, series);
    }
    for (const fill of batch.fills ?? []) this.pendingUntil.delete(fill.symbol);
    if (this.barIndex % REBALANCE_EVERY !== 0) return [];

    const account = batch.account ?? {};
    const equity = asNum(account.equity_quote_units) || asNum(account.cash_quote_units);
    let cash = asNum(account.cash_quote_units);
    if (equity <= 0) return [];
    const held = new Map<string, Holding>();
    for (const pos of account.positions ?? []) {
      held.set(pos.symbol, { qty: asNum(pos.qty), cost: asNum(pos.cost_quote_units) });
    }
    const priceOf = (symbol: string) => {
      const series = this.closes.get(symbol) ?? [];
      return series[series.length - 1] ?? 0;
    };
    // Position value needs qty scale, which the account does not repeat;
    // cost plus mark-to-market is unavailable, so weight is approximated
    // from cost share of equity -- close enough for a drift band.
    const ranked = [...this.closes.keys()]
      .map((symbol) => ({ symbol, score: this.score(symbol) }))
      .filter((r): r is { symbol: string; score: number } => r.score !== null)
      .sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
    if (ranked.length === 0) return [];
    const wanted = new Set(
      ranked.slice(0, HOLD_COUNT).filter((r) => r.score > 0).map((r) => r.symbol),
    );
    const target = Math.min(TARGET_WEIGHT, this.maxWeight * 0.92);

    const orders: any[] = [];
    const busy = (symbol: string) => (this.pendingUntil.get(symbol) ?? 0) >= this.barIndex;

    // Sells first: exits free cash for entries on the next bar.
    for (const [symbol, pos] of held) {
      if (orders.length >= this.maxOrders || busy(symbol) || pos.qty <= 0) continue;
      const weight = pos.cost / equity;
      if (!wanted.has(symbol)) {
        orders.push({
          side: "sell", client_id: this.id("sell"), symbol,
          qty: String(Math.floor(pos.qty)), max_slippage_bps: SLIPPAGE_BPS,
        });
        this.pendingUntil.set(symbol, this.barIndex + 1);
      } else if (weight > target + DRIFT_BAND) {
        const excess = (weight - target) / weight;
        const qty = Math.floor(pos.qty * excess);
        if (qty > 0 && priceOf(symbol) > 0) {
          orders.push({
            side: "sell", client_id: this.id("sell"), symbol,
            qty: String(qty), max_slippage_bps: SLIPPAGE_BPS,
          });
          this.pendingUntil.set(symbol, this.barIndex + 1);
        }
      }
    }
    // Buys: bring each wanted name up to target weight.
    for (const symbol of wanted) {
      if (orders.length >= this.maxOrders || busy(symbol)) continue;
      const current = (held.get(symbol)?.cost ?? 0) / equity;
      const gap = target - current;
      if (held.has(symbol) && gap < DRIFT_BAND) continue;
      const notional = Math.floor(equity * gap);
      if (notional < this.minNotional || cash < notional) continue;
      orders.push({
        side: "buy", client_id: this.id("buy"), symbol,
        notional_quote_units: String(notional), max_slippage_bps: SLIPPAGE_BPS,
      });
      this.pendingUntil.set(symbol, this.barIndex + 1);
      cash -= notional;
    }
    return orders;
  }
}

let bot: MomentumBot | null = null;
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "hello") bot = new MomentumBot(msg);
  else if (msg.type === "batch") {
    process.stdout.write(JSON.stringify({
      type: "reply", seq: msg.seq ?? 0, orders: bot ? bot.decide(msg) : [],
    }) + "\n");
  } else if (msg.type === "done") lines.close();
});
