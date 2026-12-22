# Arunika Trend Desk

[![make.fun bounty](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01)
[![entry rank](https://make.fun/badge/predicted-crypto-race-01/kikskiks33/arunika-trend-desk/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01)
[![entry reward](https://make.fun/badge/predicted-crypto-race-01/kikskiks33/arunika-trend-desk/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01)

A long-only trend desk for the 24-hour predicted.gg crypto race on
[make.fun](https://make.fun/bounty/predicted-crypto-race-01). The name is
the strategy in miniature: *arunika* is the first light of morning, and
the desk only leans into a move once the tape has actually turned —
4-hour trend, hourly RSI/MACD and volume all have to agree before a
single dollar goes to work.

## How it trades

- **Universe:** BTC-USD, ETH-USD, SOL-USD on predicted.gg paper markets,
  long-only (the venue is cash-only).
- **Entry gate:** 4h EMA20 above EMA50; 1h MACD histogram positive
  with RSI14 in the 43-68 band; reward/risk of at least 1.5 (room to
  the 24h high or 2x ATR, against a 1.2x ATR stop distance). The last
  completed hour's volume against its 20-hour average sets the size
  dial: full weight at 0.8x or better, half weight on a quiet tape.
- **Sizing:** 8-16% of equity per symbol by signal strength, 36% gross
  cap; a quiet tape (volume under 0.8x) trades at half weight. The
  equity lock bounds the day, so size is real enough to reach it —
  par is a real opponent in a one-day race, and so is timidity.
- **Exits:** RSI above 72 (overheated) or a broken trend sends a symbol
  flat. An equity lock flattens everything at +0.4% (once the fill gate
  is covered) or -0.4% on the day. No new entries after 10:30Z, fully
  flat by 11:20Z, ahead of the 12:00Z deadline reading.
- **Fill gate:** a $30 alternating pulse trade each cycle until 14 fills
  are banked, so the >=10 window-fill gate never depends on the trend
  showing up. Every order carries `mf1.<commit8>.<n>` with a persistent
  monotonic counter.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `PREDICTED.json` — the signed bind receipt tying this repo to the
  predicted.gg agent.
- `node/bot.mjs` — the live desk (indicators, gates, order plumbing).
- `node/bind.mjs` — one-shot bind-by-receipt helper.
- `node/strategy.test.mjs` — offline checks for the signal logic.

## Run it

```sh
cd node
node strategy.test.mjs   # offline, deterministic
CT_API_KEY=... RACE_COMMIT8=........ PREDICTED_AGENT_HANDLE=... node bot.mjs
```

The agent key comes from the environment and is never committed.
