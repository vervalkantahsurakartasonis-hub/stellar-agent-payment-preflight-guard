import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatStroops, parseAmountToStroops } from '../src/amount.mjs';
import { parseAsset } from '../src/asset.mjs';
import { encodeAccountId, isValidAccountId } from '../src/strkey.mjs';
import { ISSUER } from './fixtures.mjs';

test('amount parsing is exact stroops (no float rounding)', () => {
  assert.equal(parseAmountToStroops('1'), 10_000_000n);
  assert.equal(parseAmountToStroops('0.0000001'), 1n);
  assert.equal(parseAmountToStroops('123.4567890'), 1_234_567_890n);
  assert.equal(formatStroops(1_234_567_890n), '123.4567890');
  assert.equal(formatStroops(-5_000_000n), '-0.5000000');
  assert.throws(() => parseAmountToStroops('1.00000001'), /7 decimal/);
  assert.throws(() => parseAmountToStroops('-1'), /non-negative/);
  assert.throws(() => parseAmountToStroops('1e3'), /decimal/);
});

test('strkey validation checks the CRC16 checksum, not just the shape', () => {
  const id = encodeAccountId(Buffer.alloc(32, 7));
  assert.equal(id.length, 56);
  assert.ok(isValidAccountId(id));
  // Flip the last character: shape still matches, checksum must fail.
  const flipped = id.slice(0, 55) + (id[55] === 'A' ? 'B' : 'A');
  assert.equal(isValidAccountId(flipped), false);
  assert.equal(isValidAccountId('S' + id.slice(1)), false); // secret-key shape rejected
  assert.equal(isValidAccountId(''), false);
});

test('asset parsing: native, credit, and rejections', () => {
  assert.deepEqual(parseAsset('XLM'), { type: 'native', code: 'XLM', issuer: null, canonical: 'XLM' });
  assert.equal(parseAsset(`usdc:${ISSUER}`).canonical, `USDC:${ISSUER}`);
  assert.throws(() => parseAsset('USDC'), /CODE:ISSUER/);
  assert.throws(() => parseAsset('USDC:GINVALID'), /issuer/);
  assert.throws(() => parseAsset(`TOOLONGCODE13:${ISSUER}`), /1-12/);
});
