import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPaymentIntent } from '../src/guard.mjs';
import {
  FROM, ISSUER, MISSING, OTHER_ISSUER, TO,
  checkByName, creditBalance, makeAccount, mockHorizon,
} from './fixtures.mjs';

const NOW = new Date('2026-12-19T00:00:00.000Z');
const POLICY = {
  maxPerTransaction: '100',
  dailyLimit: '500',
  allowlistDestinations: [TO],
  allowlistAssets: ['XLM', `USDC:${ISSUER}`],
};

function run(intent, accounts, options = {}) {
  return checkPaymentIntent(
    { from: FROM, to: TO, asset: 'XLM', amount: '10', ...intent },
    { policy: POLICY, fetchFn: mockHorizon(accounts), now: NOW, ...options },
  );
}

const richSource = () => makeAccount({ id: FROM, native: '1000.0000000' });
const plainDest = () => makeAccount({ id: TO, native: '100.0000000' });

test('PASS: native XLM payment within policy', async () => {
  const result = await run({}, { [FROM]: richSource(), [TO]: plainDest() });
  assert.equal(result.status, 'PASS');
  assert.ok(result.checks.every((c) => c.status === 'pass'), JSON.stringify(result.checks, null, 2));
  assert.equal(result.intent.amount, '10.0000000');
  assert.equal(result.network, 'testnet');
});

test('PASS: credit asset with matching trustline and issuer', async () => {
  const source = makeAccount({ id: FROM, balances: [creditBalance({ balance: '80.0000000' })] });
  const dest = makeAccount({ id: TO, balances: [creditBalance({ balance: '5.0000000' })] });
  const result = await run(
    { asset: `USDC:${ISSUER}`, amount: '25' },
    { [FROM]: source, [TO]: dest },
  );
  assert.equal(result.status, 'PASS', JSON.stringify(result.checks, null, 2));
});

test('BLOCK: destination account does not exist on testnet', async () => {
  const result = await run({ to: MISSING }, { [FROM]: richSource() });
  assert.equal(result.status, 'BLOCK');
  assert.equal(checkByName(result, 'destination_account_exists').status, 'block');
  assert.equal(checkByName(result, 'destination_trustline').status, 'skipped');
});

test('BLOCK: SEP-29 memo-required destination with empty memo, PASS with memo', async () => {
  const dest = makeAccount({
    id: TO,
    data: { 'config.memo_required': Buffer.from('1', 'utf8').toString('base64') },
  });
  const accounts = { [FROM]: richSource(), [TO]: dest };

  const noMemo = await run({}, accounts);
  assert.equal(noMemo.status, 'BLOCK');
  assert.equal(checkByName(noMemo, 'memo_required').status, 'block');
  assert.match(checkByName(noMemo, 'memo_required').reason, /SEP-29/);

  const withMemo = await run({ memo: 'invoice-42' }, accounts);
  assert.equal(withMemo.status, 'PASS');
  assert.equal(checkByName(withMemo, 'memo_required').status, 'pass');
});

test('BLOCK: destination has no trustline for the asset', async () => {
  const source = makeAccount({ id: FROM, balances: [creditBalance({})] });
  const result = await run(
    { asset: `USDC:${ISSUER}`, amount: '5' },
    { [FROM]: source, [TO]: plainDest() },
  );
  assert.equal(result.status, 'BLOCK');
  const entry = checkByName(result, 'destination_trustline');
  assert.equal(entry.status, 'block');
  assert.match(entry.reason, /no trustline/);
});

test('BLOCK: trustline exists but issuer does not match', async () => {
  const source = makeAccount({ id: FROM, balances: [creditBalance({})] });
  const dest = makeAccount({ id: TO, balances: [creditBalance({ issuer: OTHER_ISSUER })] });
  const result = await run(
    { asset: `USDC:${ISSUER}`, amount: '5' },
    { [FROM]: source, [TO]: dest },
  );
  assert.equal(result.status, 'BLOCK');
  const entry = checkByName(result, 'destination_trustline');
  assert.equal(entry.status, 'block');
  assert.match(entry.reason, /different issuer/);
});

test('BLOCK: payment would exceed destination trustline limit', async () => {
  const source = makeAccount({ id: FROM, balances: [creditBalance({ balance: '500.0000000' })] });
  const dest = makeAccount({
    id: TO,
    balances: [creditBalance({ balance: '95.0000000', limit: '100.0000000' })],
  });
  const result = await run(
    { asset: `USDC:${ISSUER}`, amount: '10' },
    { [FROM]: source, [TO]: dest },
  );
  assert.equal(result.status, 'BLOCK');
  assert.match(checkByName(result, 'destination_trustline').reason, /trustline limit/);
});

test('BLOCK: over the daily limit given prior usage in state', async () => {
  const result = await run(
    { amount: '20' },
    { [FROM]: richSource(), [TO]: plainDest() },
    { state: { date: '2026-12-19', totals: { XLM: '490.0000000' } } },
  );
  assert.equal(result.status, 'BLOCK');
  const entry = checkByName(result, 'policy_daily_limit');
  assert.equal(entry.status, 'block');
  assert.equal(entry.details.usedToday, '490.0000000');
  assert.equal(entry.details.limit, '500.0000000');
});

test('BLOCK: payment would drop source below minimum reserve', async () => {
  // Balance 10 XLM, 4 subentries -> min reserve 0.5 * (2 + 4) = 3 XLM.
  // Paying 8 leaves ~2 XLM after fee, below the 3 XLM reserve.
  const source = makeAccount({ id: FROM, native: '10.0000000', subentries: 4 });
  const result = await run({ amount: '8' }, { [FROM]: source, [TO]: plainDest() });
  assert.equal(result.status, 'BLOCK');
  const entry = checkByName(result, 'source_balance_and_reserve');
  assert.equal(entry.status, 'block');
  assert.equal(entry.details.minReserve, '3.0000000');
});

test('PASS at the exact reserve boundary (amount + fee leaves exactly min reserve)', async () => {
  const source = makeAccount({ id: FROM, native: '10.0000000', subentries: 4 });
  // 10 - 6.99999 - 0.00001 fee = 3.0000000 = min reserve.
  const result = await run({ amount: '6.99999' }, { [FROM]: source, [TO]: plainDest() });
  assert.equal(checkByName(result, 'source_balance_and_reserve').status, 'pass');
  assert.equal(result.status, 'PASS');
});

test('BLOCK: over per-transaction limit', async () => {
  const result = await run({ amount: '150' }, { [FROM]: richSource(), [TO]: plainDest() });
  assert.equal(result.status, 'BLOCK');
  assert.equal(checkByName(result, 'policy_per_transaction_limit').status, 'block');
});

test('BLOCK: destination not on allowlist', async () => {
  const other = makeAccount({ id: MISSING });
  const result = await run(
    { to: MISSING },
    { [FROM]: richSource(), [MISSING]: other },
  );
  assert.equal(result.status, 'BLOCK');
  assert.equal(checkByName(result, 'policy_destination_allowlist').status, 'block');
  // The account itself exists; only the policy blocks it.
  assert.equal(checkByName(result, 'destination_account_exists').status, 'pass');
});

test('BLOCK: asset not on allowlist', async () => {
  const source = makeAccount({ id: FROM, balances: [creditBalance({ code: 'EURC' })] });
  const dest = makeAccount({ id: TO, balances: [creditBalance({ code: 'EURC' })] });
  const result = await run(
    { asset: `EURC:${ISSUER}`, amount: '5' },
    { [FROM]: source, [TO]: dest },
  );
  assert.equal(result.status, 'BLOCK');
  assert.equal(checkByName(result, 'policy_asset_allowlist').status, 'block');
});

test('error (not BLOCK): malformed address, amount, and non-testnet Horizon', async () => {
  const accounts = { [FROM]: richSource(), [TO]: plainDest() };
  await assert.rejects(run({ to: 'GNOTREAL' }, accounts), /not a valid Stellar account id/);
  await assert.rejects(run({ amount: '1.00000001' }, accounts), /at most 7 decimal places/);
  await assert.rejects(run({ amount: '0' }, accounts), /greater than zero/);
  await assert.rejects(
    run({}, accounts, { horizonUrl: 'https://horizon.stellar.org' }),
    /testnet-only/,
  );
});

test('error (not BLOCK): Horizon 5xx means cannot verify', async () => {
  const fetchFn = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(
    checkPaymentIntent(
      { from: FROM, to: TO, asset: 'XLM', amount: '1' },
      { policy: POLICY, fetchFn, now: NOW },
    ),
    /HTTP 503/,
  );
});
