// Offline checks for the desk's brain. No network, no keys: synthetic
// tapes in, opinions out. Run twice and diff — the output must be
// byte-identical, because a strategy you cannot reproduce is a rumor.

import assert from 'node:assert/strict';
import { atr14, emaSeries, foldTo4h, lockDecision, macdHistogram, readSymbol, rsi14, targetWeights } from './bot.mjs';
import { bindNonce } from './bind.mjs';

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

// A seeded random walk with drift: realistic chop, same tape every run.
function walkTape(n, start, drift, swing, seed, volume = 100) {
  let s = seed;
  let price = start;
  return Array.from({ length: n }, (_, i) => {
    s = (s * 1103515245 + 12345) % 2147483648;
    price += drift + (s / 2147483648 - 0.5) * swing;
    return { time: i * 3600, open: price, close: price, high: price * 1.002, low: price * 0.998, volume };
  });
}
function climbingTape(n, start, step, volume = 100) {
  return Array.from({ length: n }, (_, i) => {
    const close = start + step * i + Math.sin(i / 3) * step;
    return { time: i * 3600, open: close, close, high: close * 1.002, low: close * 0.998, volume };
  });
}
function fallingTape(n, start, step) {
  return climbingTape(n, start, -step);
}

check('ema tracks a ramp', () => {
  const ema = emaSeries([1, 2, 3, 4, 5], 3);
  assert.ok(ema[4] > 4 && ema[4] < 5);
});

check('rsi saturates on a one-way tape and sits mid on chop', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  assert.equal(rsi14(up), 100);
  const chop = Array.from({ length: 30 }, (_, i) => 100 + (i % 2 ? 1 : -1));
  const r = rsi14(chop);
  assert.ok(r > 35 && r < 65, `chop rsi ${r}`);
});

check('macd histogram is positive while momentum builds', () => {
  const closes = climbingTape(80, 100, 0.6).map((c) => c.close);
  assert.ok(macdHistogram(closes) > 0);
});

check('atr is positive and sane on a quiet tape', () => {
  const atr = atr14(climbingTape(40, 100, 0.1));
  assert.ok(atr > 0 && atr < 2, `atr ${atr}`);
});

check('hourly candles fold into UTC 4-hour buckets', () => {
  const folded = foldTo4h(climbingTape(40, 100, 0.25));
  assert.equal(folded.length, 10);
  assert.equal(folded[0].volume, 400);
  assert.ok(folded[9].close > folded[0].close);
});

check('a healthy uptrend earns a position', () => {
  const hourly = walkTape(300, 100, 0.06, 0.55, 4);
  const r = readSymbol(hourly, foldTo4h(hourly));
  assert.equal(r.trend4Up, true);
  assert.ok(r.weight > 0, `weight ${r.weight} rsi ${r.rsi} hist ${r.hist} rr ${r.rr}`);
  assert.ok(r.weight <= 0.16);
});

check('a downtrend earns nothing and reads broken', () => {
  const hourly = fallingTape(300, 200, 0.4);
  const r = readSymbol(hourly, foldTo4h(hourly));
  assert.equal(r.weight, 0);
  assert.equal(r.broken, true);
});

check('dead volume halves the size instead of vetoing the trade', () => {
  const loud = walkTape(300, 100, 0.06, 0.55, 4);
  const quiet = walkTape(300, 100, 0.06, 0.55, 4);
  quiet[quiet.length - 2].volume = 10; // last completed hour went quiet
  const rLoud = readSymbol(loud, foldTo4h(loud));
  const rQuiet = readSymbol(quiet, foldTo4h(quiet));
  assert.ok(rLoud.weight > 0);
  // Quiet tape loses the volume strength point AND takes the half-weight
  // dial, so it lands well under half of loud — but it still trades.
  assert.ok(rQuiet.weight > 0 && rQuiet.weight < rLoud.weight / 2,
    `loud ${rLoud.weight} quiet ${rQuiet.weight}`);
});

check('gross cap trims the third symbol, never the first two', () => {
  const strong = { weight: 0.16, broken: false, overheated: false };
  const targets = targetWeights({ 'BTC-USD': strong, 'ETH-USD': strong, 'SOL-USD': strong });
  const gross = Object.values(targets).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(gross - 0.36) < 1e-9, `gross ${gross}`);
  assert.equal(targets['BTC-USD'], 0.16);
  assert.ok(Math.abs(targets['SOL-USD'] - 0.04) < 1e-9);
});

check('overheated and broken symbols are sent to zero', () => {
  const targets = targetWeights({
    'BTC-USD': { weight: 0.08, broken: false, overheated: true },
    'ETH-USD': { weight: 0.08, broken: true, overheated: false },
  });
  assert.equal(targets['BTC-USD'], 0);
  assert.equal(targets['ETH-USD'], 0);
});

check('equity lock banks wins only after the fill gate, cuts losses at once', () => {
  assert.equal(lockDecision(100500, 100000, 3), null);            // win, but fills short
  assert.equal(lockDecision(100500, 100000, 14), 'take-profit lock');
  assert.equal(lockDecision(99500, 100000, 0), 'stop-loss lock');
  assert.equal(lockDecision(100100, 100000, 20), null);           // inside the band: keep working
});

check('bind nonce has the exact wire shape and is stable', () => {
  const nonce = bindNonce('predicted-crypto-race-01', 'acct-1', 'agt_1');
  assert.match(nonce, /^mf1:[a-z2-7]{40}$/);
  assert.equal(nonce, bindNonce('predicted-crypto-race-01', 'acct-1', 'agt_1'));
  assert.notEqual(nonce, bindNonce('predicted-crypto-race-01', 'acct-1', 'agt_2'));
});

console.log(`\n${passed} checks passed`);
