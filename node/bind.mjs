// One-shot bind: prove this repo belongs to our predicted.gg agent.
//
// The trick the bounty uses is neat — no OAuth, just a receipt. We hash
// (slug + make.fun account id + agent id) into a nonce, park a resting
// limit buy so far below the market it will never fill, and stamp that
// nonce on it as the client_order_id. The signed receipt that comes back
// is the proof, and PREDICTED.json at the repo root is where it lives.
//
// Env in, nothing secret ever written to the repo:
//   CT_API_KEY            predicted.gg agent key
//   MAKEFUN_ACCOUNT_ID    our make.fun account id
//   PREDICTED_AGENT_ID    agt_... id of the fresh agent
//   PREDICTED_AGENT_HANDLE  its handle (the API resolves agents by handle)
//   PREDICTED_OUT         where to write PREDICTED.json (default ../PREDICTED.json)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SLUG = 'predicted-crypto-race-01';
const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');

// RFC 4648 base32, lowercase, no padding — the nonce alphabet.
export function base32Lower(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = '';
  let carry = 0;
  let carryBits = 0;
  for (const byte of bytes) {
    carry = (carry << 8) | byte;
    carryBits += 8;
    while (carryBits >= 5) {
      carryBits -= 5;
      out += alphabet[(carry >>> carryBits) & 31];
    }
  }
  if (carryBits > 0) out += alphabet[(carry << (5 - carryBits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`set ${name} first`);
  return value;
}

async function main() {
  const key = need('CT_API_KEY');
  const accountId = need('MAKEFUN_ACCOUNT_ID');
  const agentId = need('PREDICTED_AGENT_ID');
  const handle = need('PREDICTED_AGENT_HANDLE');
  const outPath = resolve(process.env.PREDICTED_OUT || '../PREDICTED.json');

  const nonce = bindNonce(SLUG, accountId, agentId);

  // BTC at a $1 limit: resting forever, fills never, still counts as the
  // one untagged accepted order — the bot's tagged orders cover the ratio.
  const res = await fetch(`${API}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`bind order refused: HTTP ${res.status} ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt) {
    throw new Error('bind order came back without order/receipt — not writing PREDICTED.json');
  }

  const payload = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`bound @${handle} nonce=${nonce} order=${accepted.receipt.order_id ?? accepted.order.id} -> ${outPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
