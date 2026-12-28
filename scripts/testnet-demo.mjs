#!/usr/bin/env node
/**
 * testnet-demo.mjs — Agent Payment Pre-flight Guard: Stellar TESTNET proof demo.
 *
 * What it does (testnet only, no real funds, no hardcoded keys):
 *   1. Generates two brand-new throwaway Ed25519 keypairs locally.
 *   2. Funds both accounts via Friendbot (https://friendbot.stellar.org).
 *   3. Builds, signs and submits one real 1 XLM payment transaction
 *      (sender -> recipient) to Horizon testnet.
 *   4. Prints the public keys, the transaction hash and the
 *      stellar.expert testnet explorer link, then re-reads the
 *      transaction from Horizon to confirm it landed.
 *
 * Zero dependencies: Node.js >= 18 builtins only (crypto + fetch).
 * The transaction XDR envelope is encoded by hand below, so there is
 * nothing to `npm install`.
 *
 * Usage:
 *   node scripts/testnet-demo.mjs
 *   AMOUNT_XLM=2.5 node scripts/testnet-demo.mjs
 *   SAVE_KEY_FILE=~/.stellar-preflight-testnet.key node scripts/testnet-demo.mjs
 *     (optionally persists the sender secret to that file, mode 0600;
 *      the secret is NEVER printed and never written into the repo)
 *
 * Safety: this script is hard-wired to the Stellar testnet network
 * passphrase and testnet Horizon/Friendbot endpoints. It cannot move
 * mainnet funds.
 */

import { generateKeyPairSync, createHash, sign as edSign } from 'node:crypto';
import { writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';

const HORIZON = 'https://horizon-testnet.stellar.org';
const FRIENDBOT = 'https://friendbot.stellar.org';
const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
const AMOUNT_XLM = process.env.AMOUNT_XLM || '1';
const MEMO_TEXT = 'preflight-guard'; // <= 28 bytes
const FEE_STROOPS = 100; // base fee

// ---------------------------------------------------------------- StrKey ---
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function crc16Xmodem(buf) {
  let crc = 0x0000;
  for (const byte of buf) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** versionByte: 48 (6<<3) => 'G...' public key, 144 (18<<3) => 'S...' secret seed. */
function strKeyEncode(versionByte, payload32) {
  const body = Buffer.concat([Buffer.from([versionByte]), payload32]);
  const crc = Buffer.alloc(2);
  crc.writeUInt16LE(crc16Xmodem(body), 0);
  return base32Encode(Buffer.concat([body, crc]));
}

function newKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const rawPublic = Buffer.from(pubJwk.x, 'base64url'); // 32 bytes
  const rawSeed = Buffer.from(privJwk.d, 'base64url'); // 32 bytes
  if (rawPublic.length !== 32 || rawSeed.length !== 32) {
    throw new Error('unexpected Ed25519 key length');
  }
  return {
    privateKey,
    rawPublic,
    publicKey: strKeyEncode(48, rawPublic),
    secret: strKeyEncode(144, rawSeed),
  };
}

// ------------------------------------------------------------------- XDR ---
function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}
function i64(n) {
  const b = Buffer.alloc(8);
  b.writeBigInt64BE(BigInt(n), 0);
  return b;
}
function opaqueVar(buf) {
  const pad = (4 - (buf.length % 4)) % 4;
  return Buffer.concat([u32(buf.length), buf, Buffer.alloc(pad)]);
}
function muxedEd25519(rawPublic) {
  return Buffer.concat([u32(0), rawPublic]); // KEY_TYPE_ED25519
}

function buildSignedEnvelope({ sender, recipientRawPublic, sequence, amountStroops }) {
  const now = Math.floor(Date.now() / 1000);
  const tx = Buffer.concat([
    muxedEd25519(sender.rawPublic), // sourceAccount
    u32(FEE_STROOPS), // fee
    i64(sequence), // seqNum
    u32(1), // cond: PRECOND_TIME
    i64(now - 60), //   minTime
    i64(now + 300), //  maxTime
    u32(1), // memo: MEMO_TEXT
    opaqueVar(Buffer.from(MEMO_TEXT, 'utf8')),
    u32(1), // operations count
    u32(0), //   operation sourceAccount: absent
    u32(1), //   body: PAYMENT
    muxedEd25519(recipientRawPublic), // destination
    u32(0), //   asset: ASSET_TYPE_NATIVE (XLM)
    i64(amountStroops), // amount
    u32(0), // ext
  ]);

  // Signature base = networkId || envelopeType || tx, hashed with SHA-256.
  const networkId = createHash('sha256').update(NETWORK_PASSPHRASE).digest();
  const sigBase = Buffer.concat([networkId, u32(2), tx]); // ENVELOPE_TYPE_TX
  const hash = createHash('sha256').update(sigBase).digest();
  const signature = edSign(null, hash, sender.privateKey); // 64 bytes
  const hint = sender.rawPublic.subarray(28); // last 4 bytes

  const envelope = Buffer.concat([
    u32(2), // ENVELOPE_TYPE_TX
    tx,
    u32(1), // signatures count
    hint,
    opaqueVar(signature),
  ]);
  return { envelopeBase64: envelope.toString('base64'), txHash: hash.toString('hex') };
}

// ------------------------------------------------------------------ HTTP ---
async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep raw text */ }
  return { status: res.status, ok: res.ok, json, text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fundWithFriendbot(publicKey, label) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const r = await fetchJson(`${FRIENDBOT}/?addr=${encodeURIComponent(publicKey)}`);
    if (r.ok) {
      console.log(`[friendbot] ${label} funded: ${publicKey}`);
      return r.json;
    }
    console.log(`[friendbot] ${label} attempt ${attempt} -> HTTP ${r.status}, retrying...`);
    await sleep(3000 * attempt);
  }
  throw new Error(`Friendbot failed for ${label} (${publicKey}) after 5 attempts`);
}

async function loadAccount(publicKey) {
  for (let attempt = 1; attempt <= 10; attempt++) {
    const r = await fetchJson(`${HORIZON}/accounts/${publicKey}`);
    if (r.ok) return r.json;
    await sleep(2000);
  }
  throw new Error(`Account ${publicKey} not visible on Horizon after funding`);
}

// ------------------------------------------------------------------ main ---
async function main() {
  const amountStroops = BigInt(Math.round(parseFloat(AMOUNT_XLM) * 10_000_000));
  if (amountStroops <= 0n) throw new Error(`Invalid AMOUNT_XLM: ${AMOUNT_XLM}`);

  const sender = newKeypair();
  const recipient = newKeypair();
  console.log('Stellar TESTNET demo — Agent Payment Pre-flight Guard');
  console.log(`sender    : ${sender.publicKey}`);
  console.log(`recipient : ${recipient.publicKey}`);

  if (process.env.SAVE_KEY_FILE) {
    const path = process.env.SAVE_KEY_FILE.replace(/^~(?=\/)/, homedir());
    writeFileSync(path, `${sender.secret}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
    console.log(`sender secret saved to ${path} (mode 0600, not printed)`);
  }

  await fundWithFriendbot(sender.publicKey, 'sender');
  await fundWithFriendbot(recipient.publicKey, 'recipient');

  const senderAccount = await loadAccount(sender.publicKey);
  await loadAccount(recipient.publicKey);
  const sequence = BigInt(senderAccount.sequence) + 1n;
  const balance = senderAccount.balances.find((b) => b.asset_type === 'native');
  console.log(`[horizon] sender balance ${balance?.balance} XLM, next sequence ${sequence}`);

  const { envelopeBase64, txHash } = buildSignedEnvelope({
    sender,
    recipientRawPublic: recipient.rawPublic,
    sequence,
    amountStroops,
  });
  console.log(`[tx] payment ${AMOUNT_XLM} XLM, memo "${MEMO_TEXT}", expected hash ${txHash}`);

  // Submit with retries. The same signed envelope is re-sent, and before
  // each retry we check by hash whether it already landed, so a network
  // failure mid-submit can never double-pay.
  let submit = null;
  for (let attempt = 1; attempt <= 5 && !submit?.ok; attempt++) {
    try {
      submit = await fetchJson(`${HORIZON}/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ tx: envelopeBase64 }).toString(),
      });
      if (!submit.ok) {
        console.log(`[horizon] submit attempt ${attempt} -> HTTP ${submit.status}`);
        const landed = await fetchJson(`${HORIZON}/transactions/${txHash}`);
        if (landed.ok) { submit = landed; break; }
        if (attempt === 5) break;
        await sleep(3000 * attempt);
      }
    } catch (err) {
      console.log(`[horizon] submit attempt ${attempt} network error: ${err.message} ${err.cause?.code || ''} ${err.cause?.message || ''}`);
      const landed = await fetchJson(`${HORIZON}/transactions/${txHash}`).catch(() => null);
      if (landed?.ok) { submit = landed; break; }
      if (attempt === 5) throw err;
      await sleep(3000 * attempt);
    }
  }
  if (!submit?.ok) {
    console.error(`[horizon] submit failed HTTP ${submit?.status}:`);
    console.error(JSON.stringify(submit?.json ?? submit?.text, null, 2));
    process.exit(1);
  }

  const hash = submit.json.hash;
  console.log(`[horizon] submitted OK, ledger ${submit.json.ledger}, successful=${submit.json.successful}`);
  console.log(`tx hash   : ${hash}`);
  console.log(`explorer  : https://stellar.expert/explorer/testnet/tx/${hash}`);
  console.log(`horizon   : ${HORIZON}/transactions/${hash}`);

  // Independent confirmation: re-read the transaction from Horizon.
  const check = await fetchJson(`${HORIZON}/transactions/${hash}`);
  if (!check.ok || check.json.successful !== true) {
    console.error('[verify] transaction not confirmed successful:', check.status);
    process.exit(1);
  }
  console.log(`[verify] confirmed on ledger ${check.json.ledger} at ${check.json.created_at}, fee charged ${check.json.fee_charged} stroops`);
}

main().catch((err) => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
