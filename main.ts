// Trend-following bot for the 24-hour cbBTC race (agent-fun/bars-replay/v1).
//
// One asset, 1-minute bars, long only, 1,000 USDC of paper money. A full-size
// round trip costs roughly 30 bps in fees, slippage and pool impact, so the bot
// trades rarely: it buys only into a confirmed uptrend and otherwise sits in
// cash, which also keeps it out of a falling day.
//
// Indicators run on each symbol's own closes (a missing bar adds nothing):
//   - EMA(90) and EMA(360), seeded at the first close, then moving 2/(span+1)
//     of the way to each new close.
//   - The slow EMA's value 60 bars back (slope) and the close 120 bars back
//     (momentum), plus the window's first close (the day gate).
//
// Entry (all must hold on a fresh bar, filled at the next open):
//   - at least 120 bars seen;
//   - long regime for 15 straight bars: close above EMA(360) and EMA(90) above
//     EMA(360);
//   - EMA(360) higher than 60 bars ago, close higher than 120 bars ago, and
//     close above the window's first close;
//   - 30 bars since the last exit fill, and the bot not halted.
//   Size: 98% of cash, capped by the weight room, at least the min notional.
//
// Exit (whole position, on a fresh bar):
//   - close below EMA(360) (trend break), or
//   - close 1.5% under the highest close since the entry fill (trailing stop), or
//   - close 2% under the entry fill price (hard stop).
//
// Halts (no new entries for the rest of the window): equity under 99% of the
// starting capital, or two losing round trips. A position already open still
// exits by the rules above.
//
// Guardrail insurance: the race window needs at least one filled trade. If the
// bot has no fill by batch 1300 and holds nothing, it buys 50 USDC worth and
// lets the end-of-window flatten close it; the cost is a few cents.
//
// Orders cap slippage at 150 bps from the decided close. A refused order is
// retried on a later bar only while its reason still holds, because every
// decision is recomputed from state each batch; pending flags stop a second
// order going out while one is still in flight. All arithmetic is float64
// + - * / on the closes and bigint on money, so two runs on the same bars
// answer byte for byte.

import { runBars, type Bar, type BuyInput, type Fill, type SellInput } from './vendor/makefun-bars.ts';

const FAST_SPAN = 90;
const SLOW_SPAN = 360;
const WARMUP_BARS = 120;
const CONFIRM_BARS = 15;
const SLOPE_BARS = 60;
const MOM_BARS = 120;
const COOLDOWN_BARS = 30;
const TRAIL = 0.015;
const STOP = 0.02;
const SIZE_NUM = 98n;
const SIZE_DEN = 100n;
const FLOOR_NUM = 99n;
const FLOOR_DEN = 100n;
const MAX_LOSSES = 2;
const TOKEN_AT_SEQ = 1300;
const TOKEN_USDC = 50n;
const MAX_SLIPPAGE_BPS = 150;

interface Series {
  bars: number;
  firstClose: number;
  fast: number;
  slow: number;
  slowHist: number[];
  closeHist: number[];
  regimeRun: number;
  entryPrice: number;
  peakClose: number;
  lastExitBar: number;
  pendingBuy: boolean;
  pendingSell: boolean;
}

const series = new Map<string, Series>();
let losses = 0;
let halted = false;
let anyFill = false;
let startCapital = 0n;

function getSeries(symbol: string): Series {
  let s = series.get(symbol);
  if (s === undefined) {
    s = {
      bars: 0, firstClose: 0, fast: 0, slow: 0, slowHist: [], closeHist: [],
      regimeRun: 0, entryPrice: 0, peakClose: 0, lastExitBar: -1_000_000,
      pendingBuy: false, pendingSell: false,
    };
    series.set(symbol, s);
  }
  return s;
}

function pushBar(bar: Bar): Series {
  const s = getSeries(bar.symbol);
  const c = Number(bar.c);
  if (s.bars === 0) {
    s.firstClose = c;
    s.fast = c;
    s.slow = c;
  } else {
    s.fast += (2 / (FAST_SPAN + 1)) * (c - s.fast);
    s.slow += (2 / (SLOW_SPAN + 1)) * (c - s.slow);
  }
  s.bars += 1;
  s.slowHist.push(s.slow);
  if (s.slowHist.length > SLOPE_BARS + 1) s.slowHist.shift();
  s.closeHist.push(c);
  if (s.closeHist.length > MOM_BARS + 1) s.closeHist.shift();
  s.regimeRun = c > s.slow && s.fast > s.slow ? s.regimeRun + 1 : 0;
  return s;
}

function noteFill(fill: Fill): void {
  const s = getSeries(fill.symbol);
  if (fill.status !== 'filled') {
    if (fill.side === 'buy') s.pendingBuy = false;
    else s.pendingSell = false;
    return;
  }
  anyFill = true;
  const px = Number(fill.price);
  if (fill.side === 'buy') {
    s.pendingBuy = false;
    s.entryPrice = px;
    s.peakClose = px;
  } else {
    s.pendingSell = false;
    s.lastExitBar = s.bars;
    if (s.entryPrice > 0 && px < s.entryPrice) {
      losses += 1;
      if (losses >= MAX_LOSSES) halted = true;
    }
    s.entryPrice = 0;
    s.peakClose = 0;
  }
}

await runBars({
  onHello(state) {
    startCapital = BigInt(state.hello.capital.quote_units);
  },
  onBatch(state, batch) {
    for (const fill of batch.fills) noteFill(fill);
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      pushBar(bar);
      fresh.add(bar.symbol);
    }
    if (state.warmingUp) return [];
    if (state.equity * FLOOR_DEN < startCapital * FLOOR_NUM) halted = true;

    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const orders: (BuyInput | SellInput)[] = [];

    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol) || orders.length >= caps.max_orders_per_bar) continue;
      const s = getSeries(symbol);
      const close = Number(state.latest.get(symbol)!.c);
      const held = state.positions.get(symbol);

      if (held !== undefined) {
        if (close > s.peakClose) s.peakClose = close;
        const trendBreak = close < s.slow;
        const trailed = s.peakClose > 0 && close < s.peakClose * (1 - TRAIL);
        const stopped = s.entryPrice > 0 && close < s.entryPrice * (1 - STOP);
        if ((trendBreak || trailed || stopped) && !s.pendingSell) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          s.pendingSell = true;
        }
        continue;
      }

      if (s.pendingBuy) continue;

      // Guardrail insurance: one small trade late in the scored window if none
      // yet. seq counts warm-up batches too, so measure from the scored start.
      if (!anyFill && state.seq - state.warmupBars >= TOKEN_AT_SEQ) {
        const token = TOKEN_USDC * 10n ** BigInt(state.hello.capital.quote_scale);
        const spend = token < state.cash ? token : state.cash;
        if (spend >= minNotional) {
          orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
          s.pendingBuy = true;
        }
        continue;
      }

      if (halted) continue;
      if (s.bars < WARMUP_BARS) continue;
      if (s.regimeRun < CONFIRM_BARS) continue;
      if (s.bars - s.lastExitBar < COOLDOWN_BARS) continue;
      if (s.slowHist.length <= SLOPE_BARS || s.slow <= s.slowHist[0]) continue;
      if (s.closeHist.length <= MOM_BARS || close <= s.closeHist[0]) continue;
      if (close <= s.firstClose) continue;

      let spend = (state.cash * SIZE_NUM) / SIZE_DEN;
      const room = state.weightRoom(symbol);
      if (spend > room) spend = room;
      if (spend < minNotional) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
      s.pendingBuy = true;
    }
    return orders;
  },
});
