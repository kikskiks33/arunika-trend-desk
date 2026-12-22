// Arunika Trend Desk — sandbox side of the entry.
//
// The actual trading happens live on my own machine (node/bot.mjs) against
// predicted.gg. This little program is all the sandbox ever runs: it hands
// the bind receipt (PREDICTED.json, sitting next to it in /bot) over to
// /output so the grader can read which agent to score. Nothing else.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const fromDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const toDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(toDir, { recursive: true });
try {
  copyFileSync(join(fromDir, 'PREDICTED.json'), join(toDir, 'PREDICTED.json'));
} catch (err) {
  console.error(`could not copy PREDICTED.json out of ${fromDir}: ${(err as Error).message}`);
  process.exit(1);
}
