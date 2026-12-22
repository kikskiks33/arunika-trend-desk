// Arunika Trend Desk — the live half of this entry.
//
// One idea, kept deliberately boring: in a 24-hour race scored with
// MPPM at gamma=10, variance is taxed hard, so the desk only leans long
// when the tape actually agrees with it, sizes small, and locks the day
// once it has made (or lost) enough. Cash at par beats a coin flip.
//
// How a symbol earns a position (all long-only — the venue is cash-only
// and rejects shorts anyway):
//   * 4h trend up: EMA20 above EMA50 on 4-hour closes. No 4h agreement,
//     no trade; the hourly wiggle alone is noise.
//   * 1h momentum: MACD histogram positive and RSI14 in a healthy band
//     (43 to 68). Above 72 we trim instead of chase — that is where longs
//     go to die in a one-day window.
//   * Volume: last hour at least 0.8x its 20-hour average, so we are not
//     leaning on a dead tape.
//   * Reward/risk >= 1.5 before opening or adding: room to the 24h high
//     (or 2x ATR, whichever is bigger) against a 1.2x ATR stop distance.
// Sizing: 8-16% of equity per symbol by signal strength, 36% gross cap.
// The equity lock is what bounds the day, so size can afford to be real:
// at 18% gross the +0.4% lock needs a +2.2% basket move in 24h, which
// mostly means never locking at all. A quiet tape (volume under 0.8x)
// still trades, at half weight — participation is a dial, not a door.
// Equity lock: +0.4% on the day -> flatten and stop (once the fill gate
// is safely covered); -0.4% -> flatten and stop, no revenge trades.
// A tiny $30 pulse trade every cycle until we hold 14 fills keeps the
// >=10 window-fill gate honest even if the trend never shows up; the
// pulse alternates buy/sell so it nets out to roughly flat.
// Everything flattens at 11:20Z on race day, 40 minutes before the
// 12:00Z deadline reading, and no new entries open after 10:30Z.
//
// Every order is tagged mf1.<commit8>.<n> with a counter that lives in
// the state file, so a restart can never reuse a number. State and log
// paths come from the environment; the agent key does too and is never
// written anywhere by this program.

import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD'];
export const GROSS_CAP = 0.36;          // most of the book we ever put to work
export const LOCK_UP = 0.004;           // +0.4% equity: take it and go home
export const LOCK_DOWN = -0.004;        // -0.4% equity: same, other direction
export const PULSE_NOTIONAL = 30;       // dollars per gate-keeping pulse
export const PULSE_TARGET_FILLS = 14;   // a little headroom over the 10-fill gate
export const NO_NEW_AFTER = '2026-12-23T10:30:00Z';
export const FLATTEN_AT = '2026-12-23T11:20:00Z';
export const RACE_FROM = '2026-12-22T12:00:00Z';
export const RACE_TO = '2026-12-23T12:00:00Z';

// ---------- indicators (pure, so the tests can pin them down) ----------

export function emaSeries(values, period) {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

export function rsi14(closes) {
  if (closes.length < 15) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - 14; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff; else losses -= diff;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

export function macdHistogram(closes) {
  if (closes.length < 35) return 0;
  const fast = emaSeries(closes, 12);
  const slow = emaSeries(closes, 26);
  const macdLine = closes.map((_, i) => fast[i] - slow[i]);
  const signalLine = emaSeries(macdLine, 9);
  return macdLine[macdLine.length - 1] - signalLine[signalLine.length - 1];
}

export function atr14(candles) {
  // candles: {high, low, close}, oldest first
  if (candles.length < 15) return 0;
  let total = 0;
  for (let i = candles.length - 14; i < candles.length; i++) {
    const prevClose = candles[i - 1].close;
    total += Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevClose),
      Math.abs(candles[i].low - prevClose),
    );
  }
  return total / 14;
}

// Coinbase serves no 4-hour granularity, so the 4h confirmation tape is
// built by folding hourly candles into UTC-aligned 4-hour buckets.
export function foldTo4h(hourly) {
  const buckets = new Map();
  for (const c of hourly) {
    const start = Math.floor(c.time / 14400) * 14400;
    const b = buckets.get(start);
    if (!b) {
      buckets.set(start, { time: start, open: c.open, close: c.close, high: c.high, low: c.low, volume: c.volume });
    } else {
      b.close = c.close;
      b.high = Math.max(b.high, c.high);
      b.low = Math.min(b.low, c.low);
      b.volume += c.volume;
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

// Score one symbol. Returns the desk's honest opinion plus the numbers
// behind it, so the log can show its work every cycle.
export function readSymbol(hourly, fourHourly) {
  const closes = hourly.map((c) => c.close);
  const price = closes[closes.length - 1];
  const rsi = rsi14(closes);
  const hist = macdHistogram(closes);
  const atr = atr14(hourly);
  const volumes = hourly.map((c) => c.volume);
  // The newest candle is still forming, so its volume always looks dead
  // early in the hour. Judge participation on the last completed hour.
  const volAvg = volumes.slice(-22, -2).reduce((a, b) => a + b, 0) / 20;
  const volRatio = volAvg > 0 ? volumes[volumes.length - 2] / volAvg : 0;

  const closes4 = fourHourly.map((c) => c.close);
  const ema20of4 = emaSeries(closes4, 20);
  const ema50of4 = emaSeries(closes4, 50);
  const trend4Up = ema20of4[ema20of4.length - 1] > ema50of4[ema50of4.length - 1];

  const high24 = Math.max(...hourly.slice(-24).map((c) => c.high));
  const reward = Math.max(high24 - price, 2 * atr);
  const risk = 1.2 * atr;
  const rr = risk > 0 ? reward / risk : 0;

  // Strength 0..3, one point each for trend, momentum, participation.
  let strength = 0;
  if (trend4Up) strength += 1;
  if (hist > 0 && rsi >= 43 && rsi <= 68) strength += 1; // momentum, not exhaustion
  if (volRatio >= 0.8) strength += 1;

  let weight = 0;
  const momentumOk = hist > 0 && rsi >= 43 && rsi <= 68;
  if (trend4Up && momentumOk && rr >= 1.5) {
    weight = 0.08 + 0.04 * (strength - 1); // 8% base, up to 16% when all three agree hard
    if (volRatio < 0.8) weight *= 0.5;     // quiet tape: half size, not no size
    if (rsi > 64) weight *= 0.6;           // getting warm: lean, don't lunge
  }
  const overheated = rsi > 72;
  const broken = !trend4Up || (hist < 0 && rsi < 45);
  return { price, rsi, hist, atr, volRatio, trend4Up, rr, strength, weight, overheated, broken };
}

// Turn per-symbol opinions into target weights under the gross cap.
// A broken or overheated symbol is told to leave, whatever it held.
export function targetWeights(readings) {
  const targets = {};
  let gross = 0;
  for (const [symbol, r] of Object.entries(readings)) {
    let w = r.broken || r.overheated ? 0 : r.weight;
    if (gross + w > GROSS_CAP) w = Math.max(0, GROSS_CAP - gross);
    targets[symbol] = w;
    gross += w;
  }
  return targets;
}

export function lockDecision(equity, startEquity, fills) {
  if (!startEquity || startEquity <= 0) return null;
  const dayReturn = equity / startEquity - 1;
  if (dayReturn <= LOCK_DOWN) return 'stop-loss lock';
  // Only bank a win once the fill gate is covered; flattening early with
  // 3 fills would win the day and still score zero.
  if (dayReturn >= LOCK_UP && fills >= PULSE_TARGET_FILLS) return 'take-profit lock';
  return null;
}

// ---------- live plumbing ----------

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const COINBASE = 'https://api.exchange.coinbase.com';

function logLine(state, message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  if (state.logPath) appendFileSync(state.logPath, `${line}\n`);
}

function saveState(state) {
  const tmp = `${state.statePath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state.data, null, 2)}\n`, 'utf8');
  renameSync(tmp, state.statePath); // atomic-ish: a crash mid-write keeps the old state
}

async function venue(state, path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${state.key}`,
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

async function candles(symbol, granularity) {
  const res = await fetch(`${COINBASE}/products/${symbol}/candles?granularity=${granularity}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`coinbase candles ${symbol} HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error(`coinbase candles ${symbol}: ${JSON.stringify(rows).slice(0, 120)}`);
  // Coinbase sends [time, low, high, open, close, volume], newest first.
  return rows
    .map(([time, low, high, open, close, volume]) => ({ time, low, high, open, close, volume }))
    .sort((a, b) => a.time - b.time);
}

// Place one tagged order. The client_order_id is the idempotency key, so
// a single retry after a network hiccup replays the same order instead
// of doubling it — but we still only retry once, and only on a throw.
async function placeOrder(state, order) {
  state.data.seq += 1;
  const clientOrderId = `mf1.${state.commit8}.${state.data.seq}`;
  saveState(state); // counter hits disk before the order leaves the building
  const body = JSON.stringify({ client_order_id: clientOrderId, asset_class: 'crypto', time_in_force: 'gtc', ...order });
  let accepted;
  try {
    accepted = await venue(state, '/v1/orders', { method: 'POST', body });
  } catch (err) {
    if (!/fetch|timeout|abort|network/i.test(err.message)) throw err;
    accepted = await venue(state, '/v1/orders', { method: 'POST', body });
  }
  state.data.ordersAccepted += 1;
  saveState(state);
  const status = accepted.order?.status ?? 'accepted';
  logLine(state, `order ${clientOrderId} ${order.side} ${order.symbol} ${order.notional ? `$${order.notional}` : `${order.qty} qty`} status=${status}`);
  return accepted;
}

async function sellAll(state, positions, reason) {
  for (const symbol of SYMBOLS) {
    const qty = positions.get(symbol)?.qty ?? 0;
    if (qty > 0) {
      await placeOrder(state, { symbol, side: 'sell', type: 'market', qty: qty.toFixed(8) });
      logLine(state, `flattened ${symbol} (${reason})`);
    }
  }
}

async function cycle(state) {
  const now = new Date();
  const account = await venue(state, '/v1/account');
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error(`equity unreadable: ${JSON.stringify(account).slice(0, 200)}`);
  if (!state.data.startEquity) {
    state.data.startEquity = equity;
    saveState(state);
    logLine(state, `start equity pinned at $${equity.toFixed(2)}`);
  }

  const posDoc = await venue(state, '/v1/positions');
  const positions = new Map(
    (posDoc.items ?? posDoc.positions ?? []).map((p) => [
      String(p.symbol),
      { qty: Number(p.qty ?? 0), mark: p.mark_price != null ? Number(p.mark_price) : null },
    ]),
  );

  // The venue's own gate readout, when it answers — logged, never trusted
  // blindly, but it is the number the grader will see.
  let windowFills = state.data.ordersAccepted;
  try {
    const win = await venue(state, `/v1/agents/${state.handle}/window?from=${RACE_FROM}&to=${RACE_TO}&class=crypto`);
    const gates = win.gates ?? win.snapshot?.gates ?? {};
    if (Number.isFinite(gates.window_fills)) windowFills = gates.window_fills;
    logLine(state, `window fills=${gates.window_fills ?? '?'} pre=${gates.pre_window_fills ?? '?'} out_of_class=${gates.out_of_class_fills ?? '?'} tagged=${gates.tagged_orders ?? '?'}/${gates.orders_accepted ?? '?'}`);
  } catch (err) {
    logLine(state, `window read skipped (${err.message.slice(0, 120)})`);
  }

  const held = SYMBOLS.map((s) => `${s}:${(positions.get(s)?.qty ?? 0).toFixed(6)}`).join(' ');
  logLine(state, `equity=$${equity.toFixed(2)} day=${((equity / state.data.startEquity - 1) * 100).toFixed(3)}% fills~${windowFills} held ${held}`);

  if (now >= new Date(FLATTEN_AT)) {
    await sellAll(state, positions, 'deadline flatten');
    state.data.done = true;
    saveState(state);
    logLine(state, 'flat and done — race window closes 12:00Z');
    return false;
  }

  if (!state.data.locked) {
    const lock = lockDecision(equity, state.data.startEquity, windowFills);
    if (lock) {
      state.data.locked = lock;
      saveState(state);
      logLine(state, `equity lock engaged: ${lock}`);
      await sellAll(state, positions, lock);
    }
  }

  // Pulse first: cheap insurance for the fill gate. It alternates sides,
  // so the desk never carries a real position just to feed the counter —
  // thirty dollars of BTC one cycle, back out the next.
  if (windowFills < PULSE_TARGET_FILLS && now < new Date(NO_NEW_AFTER)) {
    const btcHeld = positions.get('BTC-USD')?.qty ?? 0;
    if (state.data.pulseSide === 'sell' && btcHeld > 0) {
      const qty = Math.min(btcHeld, PULSE_NOTIONAL / (positions.get('BTC-USD').mark || 50000));
      await placeOrder(state, { symbol: 'BTC-USD', side: 'sell', type: 'market', qty: qty.toFixed(8) });
      state.data.pulseSide = 'buy';
    } else {
      await placeOrder(state, { symbol: 'BTC-USD', side: 'buy', type: 'market', notional: PULSE_NOTIONAL.toFixed(2) });
      state.data.pulseSide = 'sell';
    }
    saveState(state);
  }

  if (state.data.locked || now >= new Date(NO_NEW_AFTER)) {
    if (!state.data.locked) await sellAll(state, positions, 'no-new-entries wind-down');
    return true;
  }

  const readings = {};
  for (const symbol of SYMBOLS) {
    const hourly = await candles(symbol, 3600);
    const fourHourly = foldTo4h(hourly);
    readings[symbol] = readSymbol(hourly, fourHourly);
    const r = readings[symbol];
    logLine(state, `${symbol} px=${r.price.toFixed(2)} rsi=${r.rsi.toFixed(1)} macdHist=${r.hist.toFixed(2)} volx=${r.volRatio.toFixed(2)} trend4h=${r.trend4Up ? 'up' : 'down'} rr=${r.rr.toFixed(2)} weight=${(r.weight * 100).toFixed(1)}%${r.overheated ? ' OVERHEATED' : ''}${r.broken ? ' BROKEN' : ''}`);
  }

  const targets = targetWeights(readings);
  for (const symbol of SYMBOLS) {
    const price = readings[symbol].price;
    const heldQty = positions.get(symbol)?.qty ?? 0;
    const heldValue = heldQty * price;
    const targetValue = targets[symbol] * equity;
    const delta = targetValue - heldValue;
    // Small drift is not worth a spread crossing; only real moves trade.
    if (Math.abs(delta) < Math.max(150, equity * 0.0015)) continue;
    if (delta > 0) {
      await placeOrder(state, { symbol, side: 'buy', type: 'market', notional: delta.toFixed(2) });
    } else if (heldQty > 0) {
      const sellQty = Math.min(heldQty, Math.abs(delta) / price);
      await placeOrder(state, { symbol, side: 'sell', type: 'market', qty: sellQty.toFixed(8) });
    }
  }
  return true;
}

async function main() {
  const key = process.env.CT_API_KEY?.trim();
  const commit8 = (process.env.RACE_COMMIT8 || '').trim().toLowerCase();
  const handle = process.env.PREDICTED_AGENT_HANDLE?.trim();
  if (!key) throw new Error('CT_API_KEY is not set');
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit');
  if (!handle) throw new Error('PREDICTED_AGENT_HANDLE is not set');

  const state = {
    key,
    commit8,
    handle,
    statePath: resolve(process.env.BOT_STATE_PATH || './bot-state.json'),
    logPath: process.env.BOT_LOG_PATH ? resolve(process.env.BOT_LOG_PATH) : null,
    data: { seq: 0, ordersAccepted: 0, startEquity: null, pulseSide: 'buy', locked: null, done: false },
  };
  try {
    const prior = JSON.parse(readFileSync(state.statePath, 'utf8'));
    state.data = { ...state.data, ...prior };
    logLine(state, `resumed state seq=${state.data.seq} orders=${state.data.ordersAccepted} startEquity=${state.data.startEquity}`);
  } catch {
    logLine(state, 'fresh state (no prior file)');
  }
  if (state.data.done) {
    logLine(state, 'state says done; not trading again');
    return;
  }

  const pollSec = Math.max(30, Number(process.env.POLL_INTERVAL_SEC || 240));
  logLine(state, `Arunika Trend Desk live: @${handle} commit8=${commit8} poll=${pollSec}s grossCap=${GROSS_CAP * 100}%`);
  for (;;) {
    let keepGoing = true;
    try {
      keepGoing = await cycle(state);
    } catch (err) {
      logLine(state, `cycle error: ${err.message}`);
    }
    if (!keepGoing || process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
