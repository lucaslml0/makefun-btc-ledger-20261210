// BTC Ledger bot — dual-EMA trend following with drawdown control.
//
// Strategy (see STRATEGY.md): per asset, ride confirmed uptrends in the
// asset/BTC ratio and exit fast on reversal or drawdown. A shadow ledger
// (exact BigInt arithmetic, mirroring the harness rules) tracks the real
// BTC balance, positions and pending fills so sizing never asks for BTC
// that is not there. No network, no clock, no randomness: the same lines
// always produce the same decisions.
import * as readline from "node:readline";

// ---- Tunable constants -------------------------------------------------
const FAST_SPAN = 4; // 1 h EMA of log close
const SLOW_SPAN = 12; // 3 h EMA of log close
const MOM_LOOKBACK = 12; // 3 h momentum window (steps)
const WARMUP = 12; // closes of history before any entry
const ENTRY_TREND = 0.001; // fast EMA must beat slow EMA by this (log)
const ENTRY_MOM = 0.018; // 3 h log return must beat this to enter
const BUY_PCT = 50; // % of total holdings per entry (flat sizing)
const MAX_INVESTED = 1; // never invest more than this fraction of E
const EXIT_MOM = -0.02; // 3 h log return below this -> exit
const TRAIL = 0.05; // sell when close falls this far below the peak since entry
const HARD_STOP = 0.06; // sell when close falls this far below the fill price
const COOLDOWN_SELL = 4; // steps after a sell before the same asset may re-enter
const MIN_HOLD = 2; // steps a fresh position is held before a signal exit
const CB_DRAWDOWN = 0.03; // equity drawdown from peak that triggers the breaker
const CB_PAUSE = 12; // steps the breaker blocks new entries
const STOP_BUYS_AFTER_STEP = 284; // no new entries in the last few steps

// ---- Exact shadow ledger ----------------------------------------------
// Mirrors the harness: fills happen at the next candle's open, 0.3% fee,
// amounts are exact integers in pBTC (1e-12 BTC) and 1e-12 units.
const PBTC = 10n ** 12n;
const START = PBTC;
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const valueOf = (q: bigint, p: bigint): bigint => (q * p) / PBTC;

interface PendingOrder {
  asset: string;
  side: "buy" | "sell";
  amount: bigint; // buy: spend in pBTC; sell: quantity in 1e-12 units
  step: number;
}

interface AssetState {
  closes: number[]; // log closes, most recent last
  fast: number; // fast EMA of log close
  slow: number; // slow EMA of log close
  seen: number; // closes observed
  lastStep: number;
  entryStep: number; // step the current position was filled, -1 if flat
  entryPrice: number; // fill price (pBTC per unit) of the current position
  peakLog: number; // highest log close since the current position filled
  cooldownUntil: number; // step before which no new entry for this asset
}

const ASSETS = ["ETH", "SOL", "RAY"] as const;
type Asset = (typeof ASSETS)[number];

const state = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  state.set(a, {
    closes: [],
    fast: 0,
    slow: 0,
    seen: 0,
    lastStep: -1,
    entryStep: -1,
    entryPrice: 0,
    peakLog: -Infinity,
    cooldownUntil: -1,
  });
}

let btc = START; // BTC balance in pBTC (fills applied as their opens arrive)
const qty = new Map<Asset, bigint>(ASSETS.map((a) => [a, 0n] as const));
const latestClose = new Map<Asset, bigint>();
const pending: PendingOrder[] = [];
let step = -1;
let firstT = -1;
let peakEquity = START;
let breakerUntil = -1;

function equity(): bigint {
  // Exactly the engine's E: BTC balance plus every position at its latest
  // close. A pending order changes nothing yet — a waiting buy's BTC is
  // still in the balance, a waiting sell's units are still in the
  // position — so no pending adjustment belongs here. (An earlier version
  // credited pending sells on top of the position and double-counted.)
  let e = btc;
  for (const a of ASSETS) {
    const q = qty.get(a)!;
    if (q > 0n) e += valueOf(q, latestClose.get(a)!);
  }
  return e;
}

function investedValue(): bigint {
  let v = 0n;
  for (const a of ASSETS) {
    const q = qty.get(a)!;
    if (q > 0n) v += valueOf(q, latestClose.get(a)!);
  }
  return v;
}

function waitingBuys(): bigint {
  let s = 0n;
  for (const p of pending) if (p.side === "buy") s += p.amount;
  return s;
}

// Apply the pending fill for `asset` at this line's open, exactly as the
// harness does. Returns true when a buy filled (so the entry can be marked).
function applyFill(asset: Asset, open: bigint, stepNow: number): boolean {
  const i = pending.findIndex((p) => p.asset === asset);
  if (i < 0) return false;
  const p = pending[i];
  pending.splice(i, 1);
  if (p.side === "buy") {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q === 0n) return false;
    btc -= p.amount;
    qty.set(asset, qty.get(asset)! + q);
    const st = state.get(asset)!;
    st.entryStep = stepNow;
    st.entryPrice = Number(open);
    st.peakLog = Math.log(Number(open));
    return true;
  }
  const gross = valueOf(p.amount, open);
  btc += afterFee(gross);
  qty.set(asset, qty.get(asset)! - p.amount);
  const st = state.get(asset)!;
  if (qty.get(asset)! === 0n) {
    st.entryStep = -1;
    st.entryPrice = 0;
    st.peakLog = -Infinity;
  }
  return false;
}

function decide(line: string): string {
  let msg: {
    asset: string;
    t: number;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
  };
  try {
    msg = JSON.parse(line);
  } catch {
    return '{"action":"hold"}';
  }
  if (!msg || typeof msg !== "object" || !ASSETS.includes(msg.asset as Asset)) {
    return '{"action":"hold"}';
  }
  const asset = msg.asset as Asset;
  const st = state.get(asset)!;
  if (firstT < 0) firstT = msg.t;
  const stepNow = Math.round((msg.t - firstT) / 900000);
  if (stepNow !== step) {
    step = stepNow;
  }
  const open = BigInt(msg.open);
  const close = BigInt(msg.close);
  const logClose = Math.log(Number(close));
  latestClose.set(asset, close);

  // Fill anything decided on the previous step for this asset.
  applyFill(asset, open, stepNow);

  // Update trend state from this close.
  const aFast = 2 / (FAST_SPAN + 1);
  const aSlow = 2 / (SLOW_SPAN + 1);
  if (st.seen === 0) {
    st.fast = logClose;
    st.slow = logClose;
  } else {
    st.fast += aFast * (logClose - st.fast);
    st.slow += aSlow * (logClose - st.slow);
  }
  st.closes.push(logClose);
  if (st.closes.length > MOM_LOOKBACK + 1) st.closes.shift();
  st.seen += 1;
  st.lastStep = stepNow;

  const holding = qty.get(asset)! > 0n;
  if (holding && logClose > st.peakLog) st.peakLog = logClose;

  // Equity peak / circuit breaker: a deep portfolio drawdown sells
  // everything and pauses entries, because the score multiplies the
  // final BTC by (1 - worst drawdown).
  const e = equity();
  if (e > peakEquity) peakEquity = e;
  if (stepNow <= breakerUntil) {
    // Breaker active: only allow exits, no entries.
  } else if (e < peakEquity - (peakEquity * BigInt(Math.round(CB_DRAWDOWN * 1e6))) / 1000000n) {
    breakerUntil = stepNow + CB_PAUSE;
  }
  const breakerActive = stepNow <= breakerUntil;

  const trend = st.fast - st.slow;
  const mom =
    st.closes.length > MOM_LOOKBACK
      ? logClose - st.closes[st.closes.length - 1 - MOM_LOOKBACK]
      : 0;

  if (holding) {
    const heldSteps = stepNow - st.entryStep;
    const belowPeak = st.peakLog - logClose;
    const belowEntry = st.entryPrice > 0 ? Math.log(st.entryPrice) - logClose : 0;
    let exit = false;
    if (breakerActive) exit = true; // circuit breaker: de-risk everything
    else if (belowEntry >= HARD_STOP) exit = true; // hard stop, any time
    else if (heldSteps >= MIN_HOLD) {
      if (trend < 0) exit = true; // trend reversed
      else if (mom < EXIT_MOM) exit = true; // momentum gone negative
      else if (belowPeak >= TRAIL) exit = true; // trailing stop
    }
    if (exit) {
      st.cooldownUntil = stepNow + COOLDOWN_SELL;
      pending.push({ asset, side: "sell", amount: qty.get(asset)!, step: stepNow });
      return '{"action":"sell","pct":100}';
    }
    return '{"action":"hold"}';
  }

  // Flat: consider an entry.
  if (breakerActive) return '{"action":"hold"}';
  if (stepNow > STOP_BUYS_AFTER_STEP) return '{"action":"hold"}';
  if (stepNow < st.cooldownUntil) return '{"action":"hold"}';
  if (st.seen < WARMUP) return '{"action":"hold"}';
  if (trend < ENTRY_TREND) return '{"action":"hold"}';
  if (mom < ENTRY_MOM) return '{"action":"hold"}';

  const pct = BUY_PCT;
  const spend = (e * BigInt(pct)) / 100n;
  // No pyramiding into a buy that has not filled yet.
  if (pending.some((p) => p.asset === asset && p.side === "buy")) {
    return '{"action":"hold"}';
  }
  if (investedValue() + spend > (e * BigInt(Math.round(MAX_INVESTED * 100))) / 100n) {
    return '{"action":"hold"}';
  }
  // Never ask for BTC that is not in the balance (engine rejects it).
  const available = btc - waitingBuys();
  if (spend > available) return '{"action":"hold"}';
  pending.push({ asset, side: "buy", amount: spend, step: stepNow });
  return `{"action":"buy","pct":${pct}}`;
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line: string) => {
  process.stdout.write(decide(line) + "\n");
});
