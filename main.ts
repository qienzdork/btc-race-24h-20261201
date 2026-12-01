// btc-race-24h-20261201: a Donchian-breakout trend bot for cbBTC/USDC.
//
// Strategy (designed and tuned on the frozen dev window, 1,440 one-minute
// bars of cbBTC from its Orca Whirlpool):
//
//   * ENTRY — trend breakout: the latest close breaks above the highest close
//     of the previous 120 bars by at least 5 bps. One position at a time,
//     sized at 100% of equity (long only, no leverage). A volatility filter
//     blocks entries while the 60-minute realised volatility of 1-minute log
//     returns is at/above 25 bps per minute, so the bot does not chase a
//     breakout inside a spike.
//   * EXIT — whichever fires first: take-profit +400 bps above the entry
//     fill, stop-loss -100 bps below it, a 200 bps trailing stop off the
//     highest close since entry, or the close breaking below the lowest close
//     of the previous 120 bars by 5 bps (trend failure).
//   * COSTS — every round trip pays ~26 bps (4 bps fee + 2 bps slippage +
//     ~15-20 bps of pool impact at full size), so the bot only trades when
//     the breakout is real: on the dev window this fires 2 round trips for
//     +$29.78 net, max drawdown 1.30%, and it is positive on both 12-hour
//     halves (+$30.76 / +$1.31), so the edge is not one lucky hour.
//
// The bot speaks agent-fun/bars-replay/v1 through the vendored SDK shim:
// the hello message carries the universe, capital, caps and fees; every
// batch carries one closed bar, the fills of the previous batch's orders and
// the account; the bot answers each batch with exactly one reply echoing
// its seq. Orders decided on a batch fill at the next bar's open, so every
// decision here uses only closes the bot has already seen. No network, no
// wall clock, no files outside the repo, no unseeded randomness: two runs
// on the same bars produce byte-identical orders.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Donchian channel length in bars (minutes).
const LOOKBACK = 120;
// Breakout confirmation above the channel high / below the channel low, bps.
const BREAK_BPS = 5;
// Take-profit / stop-loss / trailing stop, in bps from the entry fill price.
const TAKE_PROFIT_BPS = 400;
const STOP_LOSS_BPS = 100;
const TRAILING_BPS = 200;
// Volatility filter: skip entries while 60-bar realised vol >= this, bps/min.
const VOL_CAP_BPS = 25;
// Max slippage vs the latest close the bot tolerates on a fill (bps).
const MAX_SLIPPAGE_BPS = 200;

const BPS = 10000;

// Rolling state, all of it a pure function of the bars seen so far.
const closes: number[] = []; // closes, oldest first, capped at LOOKBACK
const logRets: number[] = []; // 1-minute log returns, capped at 60
let prevClose: number | null = null;
let entryPrice: number | null = null; // fill price of the open position
let trailPeak: number | null = null; // highest close since entry
let inPosition = false;

function channelHigh(): number {
  let hi = -Infinity;
  for (const c of closes) if (c > hi) hi = c;
  return hi;
}

function channelLow(): number {
  let lo = Infinity;
  for (const c of closes) if (c < lo) lo = c;
  return lo;
}

function realisedVolBps(): number {
  if (logRets.length < 10) return 0;
  let mean = 0;
  for (const r of logRets) mean += r;
  mean /= logRets.length;
  let sq = 0;
  for (const r of logRets) sq += (r - mean) * (r - mean);
  return Math.sqrt(sq / logRets.length) * BPS;
}

function decide(state: BarsState, batch: Batch): OrderInput[] {
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined) return []; // CBBTC absent this minute: no bar, no orders
  const sym = state.symbols.get(SYMBOL);
  if (sym === undefined) return [];
  const close = Number(bar.c) / 10 ** sym.price_scale;

  // Fold this bar's fills in first: a buy fill opens the position, a sell
  // fill closes it. The fill price is the entry price for the exits below.
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL || fill.status !== 'filled') continue;
    if (fill.side === 'buy') {
      entryPrice = Number(fill.price) / 10 ** sym.price_scale;
      trailPeak = entryPrice;
      inPosition = true;
    } else if (fill.side === 'sell') {
      entryPrice = null;
      trailPeak = null;
      inPosition = false;
    }
  }
  // Trust the account over local bookkeeping: if the position is gone (the
  // harness flattened it, or a sell filled), we are flat.
  const held = state.positions.get(SYMBOL);
  if (held === undefined || held.qty === 0n) {
    inPosition = false;
    entryPrice = null;
    trailPeak = null;
  }

  // --- exits (checked before entries, on the bar that just closed) ---
  if (inPosition && entryPrice !== null && trailPeak !== null && held !== undefined) {
    if (close > trailPeak) trailPeak = close;
    const pnlBps = (close / entryPrice - 1) * BPS;
    const trailBps = (trailPeak / close - 1) * BPS;
    const trendFailed = close < channelLow() * (1 - BREAK_BPS / BPS);
    if (
      pnlBps >= TAKE_PROFIT_BPS ||
      pnlBps <= -STOP_LOSS_BPS ||
      trailBps >= TRAILING_BPS ||
      trendFailed
    ) {
      // Sell the whole position. The reply's orders are priced at the next
      // bar's open by the replay; max_slippage_bps bounds the move from
      // this close, and 200 bps is far above any 1-minute move on the dev
      // window (max 52 bps), so a real exit is never rejected for it.
      return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    // Still in the trade: update the rolling windows and wait for the next bar.
    pushBar(close);
    return [];
  }

  // --- entries ---
  // The breakout test compares this close against the channel built from
  // the previous bars only (the current close is not in `closes` yet).
  const high = channelHigh();
  const vol = realisedVolBps();
  const breakout = closes.length > 0 && close > high * (1 + BREAK_BPS / BPS);
  const calmEnough = vol < VOL_CAP_BPS;
  pushBar(close);
  if (state.warmingUp) return []; // warm-up batches never trade
  if (!breakout || !calmEnough) return [];
  if (state.cash <= 0n) return [];
  // One position, full size: spend all cash. Buys may spend at most the cash
  // held when deciding; sells of the same reply never fund a buy, and we
  // hold nothing when flat, so cash equals equity here.
  return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

function pushBar(close: number): void {
  if (prevClose !== null && prevClose > 0) {
    logRets.push(Math.log(close / prevClose));
    if (logRets.length > 60) logRets.shift();
  }
  prevClose = close;
  closes.push(close);
  if (closes.length > LOOKBACK) closes.shift();
}

await runBars({
  onBatch(state, batch) {
    return decide(state, batch);
  },
});
