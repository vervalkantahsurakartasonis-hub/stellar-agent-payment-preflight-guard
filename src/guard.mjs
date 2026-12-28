import {
  BASE_RESERVE_STROOPS,
  DEFAULT_FEE_STROOPS,
  formatStroops,
  parseAmountToStroops,
} from './amount.mjs';
import { parseAsset } from './asset.mjs';
import { TESTNET_HORIZON_URL, fetchAccount } from './horizon.mjs';
import { EMPTY_POLICY, normalizePolicy } from './policy.mjs';
import { emptyState, usedTodayStroops, utcDateString } from './state.mjs';
import { isValidAccountId } from './strkey.mjs';

// Core pre-flight check: given a payment intent an AI agent is about to sign,
// verify it against Stellar testnet (Horizon) + a local policy, and return
// PASS/BLOCK with a per-check reason. This module never signs, never submits,
// and never touches a secret key — it only reads public account state.

export const EXIT_PASS = 0;
export const EXIT_ERROR = 1;
export const EXIT_BLOCK = 2;

function check(name, status, reason, details = undefined) {
  return details === undefined ? { name, status, reason } : { name, status, reason, details };
}
const pass = (name, reason, details) => check(name, 'pass', reason, details);
const block = (name, reason, details) => check(name, 'block', reason, details);
const skipped = (name, reason) => check(name, 'skipped', reason);

function balanceEntry(account, asset) {
  const balances = Array.isArray(account?.balances) ? account.balances : [];
  if (asset.type === 'native') {
    return balances.find((entry) => entry.asset_type === 'native') ?? null;
  }
  return balances.find(
    (entry) => entry.asset_code === asset.code && entry.asset_issuer === asset.issuer,
  ) ?? null;
}

function stroopsOf(entry, field) {
  if (!entry || entry[field] === undefined) return 0n;
  return parseAmountToStroops(entry[field], `Horizon balance field ${field}`);
}

// SEP-29: destination sets data entry "config.memo_required" = "1"
// (Horizon exposes account data base64-encoded under `data`, older payloads
// under `data_attr`).
function memoRequired(account) {
  const raw = account?.data?.['config.memo_required'] ?? account?.data_attr?.['config.memo_required'];
  if (raw === undefined || raw === null) return false;
  try {
    return Buffer.from(String(raw), 'base64').toString('utf8') === '1';
  } catch {
    return false;
  }
}

function trustlineCheck(destination, asset, amountStroops) {
  const name = 'destination_trustline';
  if (asset.type === 'native') {
    return pass(name, 'native XLM needs no trustline');
  }
  const entry = balanceEntry(destination, asset);
  if (!entry) {
    const sameCode = (destination.balances ?? []).filter((b) => b.asset_code === asset.code);
    if (sameCode.length > 0) {
      return block(
        name,
        `destination has a ${asset.code} trustline but for a different issuer `
        + `(${sameCode.map((b) => b.asset_issuer).join(', ')}), not ${asset.issuer}`,
        { asset: asset.canonical, issuersFound: sameCode.map((b) => b.asset_issuer) },
      );
    }
    return block(name, `destination has no trustline for ${asset.canonical}`, { asset: asset.canonical });
  }
  if (entry.is_authorized === false) {
    return block(name, `destination trustline for ${asset.canonical} is not authorized by the issuer`);
  }
  if (entry.limit !== undefined) {
    const limit = stroopsOf(entry, 'limit');
    const projected = stroopsOf(entry, 'balance') + stroopsOf(entry, 'buying_liabilities') + amountStroops;
    if (projected > limit) {
      return block(
        name,
        `payment would exceed destination trustline limit for ${asset.canonical}: `
        + `balance+liabilities+amount ${formatStroops(projected)} > limit ${formatStroops(limit)}`,
        { limit: formatStroops(limit), projectedBalance: formatStroops(projected) },
      );
    }
  }
  return pass(name, `destination trustline for ${asset.canonical} exists and has room`, {
    balance: entry.balance,
    limit: entry.limit ?? null,
  });
}

function reserveCheck(source, asset, amountStroops, feeStroops) {
  const name = 'source_balance_and_reserve';
  const subentries = Number(source.subentry_count ?? 0);
  const sponsoring = Number(source.num_sponsoring ?? 0);
  const sponsored = Number(source.num_sponsored ?? 0);
  // Minimum balance = base reserve (0.5 XLM) x (2 + subentries), adjusted for
  // sponsored reserves: sponsoring others raises it, being sponsored lowers it.
  const reserveUnits = 2 + subentries + sponsoring - sponsored;
  const minReserve = BASE_RESERVE_STROOPS * BigInt(Math.max(reserveUnits, 0));

  const nativeEntry = balanceEntry(source, { type: 'native' });
  const nativeBalance = stroopsOf(nativeEntry, 'balance');
  const nativeAvailable = nativeBalance - stroopsOf(nativeEntry, 'selling_liabilities');
  const details = {
    nativeBalance: formatStroops(nativeBalance),
    subentryCount: subentries,
    minReserve: formatStroops(minReserve),
    fee: formatStroops(feeStroops),
  };

  if (asset.type === 'native') {
    const after = nativeAvailable - amountStroops - feeStroops;
    details.amount = formatStroops(amountStroops);
    details.nativeBalanceAfter = formatStroops(after);
    if (after < minReserve) {
      return block(
        name,
        `insufficient XLM after payment+fee: ${formatStroops(after)} would remain, `
        + `below minimum reserve ${formatStroops(minReserve)} `
        + `(0.5 XLM x (2 + ${subentries} subentries${sponsoring || sponsored ? ` + ${sponsoring} sponsoring - ${sponsored} sponsored` : ''}))`,
        details,
      );
    }
    return pass(name, `XLM balance covers amount + fee and stays above minimum reserve ${formatStroops(minReserve)}`, details);
  }

  const assetEntry = balanceEntry(source, asset);
  if (!assetEntry) {
    return block(name, `source has no trustline/balance for ${asset.canonical}`, details);
  }
  const assetAvailable = stroopsOf(assetEntry, 'balance') - stroopsOf(assetEntry, 'selling_liabilities');
  details.assetBalance = formatStroops(stroopsOf(assetEntry, 'balance'));
  details.amount = formatStroops(amountStroops);
  if (assetAvailable < amountStroops) {
    return block(
      name,
      `insufficient ${asset.code} balance: available ${formatStroops(assetAvailable)} < amount ${formatStroops(amountStroops)}`,
      details,
    );
  }
  const nativeAfterFee = nativeAvailable - feeStroops;
  details.nativeBalanceAfterFee = formatStroops(nativeAfterFee);
  if (nativeAfterFee < minReserve) {
    return block(
      name,
      `paying the fee would drop XLM to ${formatStroops(nativeAfterFee)}, below minimum reserve ${formatStroops(minReserve)}`,
      details,
    );
  }
  return pass(name, `${asset.code} balance covers the amount and XLM stays above minimum reserve after the fee`, details);
}

/**
 * Run all pre-flight checks for one payment intent.
 *
 * @param {object} intent
 * @param {string} intent.from   source account id (G...)
 * @param {string} intent.to     destination account id (G...)
 * @param {string} intent.asset  "XLM" or "CODE:ISSUER"
 * @param {string} intent.amount decimal string, max 7 places, > 0
 * @param {string} [intent.memo] text memo (max 28 bytes)
 * @param {object} [options]
 * @param {object} [options.policy]     raw or normalized policy (see policy.mjs)
 * @param {object} [options.state]      daily-usage state (see state.mjs)
 * @param {Date}   [options.now]        clock injection for tests
 * @param {string} [options.horizonUrl] testnet Horizon base URL
 * @param {Function} [options.fetchFn]  fetch injection for tests/fixtures
 * @param {bigint} [options.feeStroops] assumed transaction fee
 * @returns {Promise<{status:'PASS'|'BLOCK', checks:object[], intent:object, ...}>}
 * Throws on malformed intent/policy or unverifiable Horizon state (the CLI
 * maps that to exit code 1); a verifiable-but-unsafe intent returns BLOCK.
 */
export async function checkPaymentIntent(intent, options = {}) {
  const {
    now = new Date(),
    horizonUrl = TESTNET_HORIZON_URL,
    fetchFn = globalThis.fetch,
    feeStroops = DEFAULT_FEE_STROOPS,
  } = options;
  const policy = options.policy === undefined
    ? { ...EMPTY_POLICY }
    : ('maxPerTransactionStroops' in options.policy ? options.policy : normalizePolicy(options.policy));
  const state = options.state ?? emptyState(utcDateString(now));

  const { from, to, memo } = intent ?? {};
  if (!isValidAccountId(from)) throw new Error(`--from is not a valid Stellar account id (G...): ${JSON.stringify(from)}`);
  if (!isValidAccountId(to)) throw new Error(`--to is not a valid Stellar account id (G...): ${JSON.stringify(to)}`);
  const asset = parseAsset(intent.asset);
  const amountStroops = parseAmountToStroops(intent.amount);
  if (amountStroops <= 0n) throw new Error(`amount must be greater than zero, got: ${JSON.stringify(intent.amount)}`);
  if (memo !== undefined && memo !== null && typeof memo !== 'string') {
    throw new Error('memo must be a string');
  }
  const fee = BigInt(feeStroops);
  if (fee < 0n) throw new Error('fee must not be negative');

  const [source, destination] = await Promise.all([
    fetchAccount(from, { horizonUrl, fetchFn }),
    fetchAccount(to, { horizonUrl, fetchFn }),
  ]);

  const checks = [];

  checks.push(source
    ? pass('source_account_exists', `source account exists on testnet (${from})`)
    : block('source_account_exists', `source account ${from} does not exist on testnet Horizon (unfunded?)`));

  checks.push(destination
    ? pass('destination_account_exists', `destination account exists on testnet (${to})`)
    : block('destination_account_exists', `destination account ${to} does not exist on testnet Horizon — payment would fail / funds could be stranded`));

  checks.push(destination
    ? trustlineCheck(destination, asset, amountStroops)
    : skipped('destination_trustline', 'destination account missing, trustline cannot be verified'));

  if (!destination) {
    checks.push(skipped('memo_required', 'destination account missing, SEP-29 memo requirement cannot be verified'));
  } else if (memo !== undefined && memo !== null && memo !== '' && Buffer.byteLength(memo, 'utf8') > 28) {
    checks.push(block('memo_required', `text memo is ${Buffer.byteLength(memo, 'utf8')} bytes, over the 28-byte Stellar limit`));
  } else if (memoRequired(destination) && (memo === undefined || memo === null || memo === '')) {
    checks.push(block(
      'memo_required',
      'destination requires a memo (SEP-29 config.memo_required=1) but the payment intent has no memo — '
      + 'exchanges/custodians use the memo to credit the right account',
    ));
  } else {
    checks.push(pass(
      'memo_required',
      memoRequired(destination)
        ? 'destination requires a memo (SEP-29) and one is present'
        : 'destination does not require a memo (SEP-29)',
    ));
  }

  checks.push(source
    ? reserveCheck(source, asset, amountStroops, fee)
    : skipped('source_balance_and_reserve', 'source account missing, balance/reserve cannot be verified'));

  // ---- local policy -------------------------------------------------------
  if (policy.maxPerTransactionStroops === null) {
    checks.push(pass('policy_per_transaction_limit', 'no per-transaction limit configured'));
  } else if (amountStroops > policy.maxPerTransactionStroops) {
    checks.push(block(
      'policy_per_transaction_limit',
      `amount ${formatStroops(amountStroops)} ${asset.code} exceeds per-transaction limit `
      + `${formatStroops(policy.maxPerTransactionStroops)}`,
      { limit: formatStroops(policy.maxPerTransactionStroops), amount: formatStroops(amountStroops) },
    ));
  } else {
    checks.push(pass(
      'policy_per_transaction_limit',
      `amount within per-transaction limit ${formatStroops(policy.maxPerTransactionStroops)}`,
    ));
  }

  const usedToday = usedTodayStroops(state, asset.canonical);
  if (policy.dailyLimitStroops === null) {
    checks.push(pass('policy_daily_limit', 'no daily limit configured', {
      usedToday: formatStroops(usedToday), date: state.date,
    }));
  } else if (usedToday + amountStroops > policy.dailyLimitStroops) {
    checks.push(block(
      'policy_daily_limit',
      `daily limit exceeded for ${asset.canonical} on ${state.date}: already used `
      + `${formatStroops(usedToday)} + amount ${formatStroops(amountStroops)} > limit `
      + `${formatStroops(policy.dailyLimitStroops)}`,
      {
        date: state.date,
        usedToday: formatStroops(usedToday),
        amount: formatStroops(amountStroops),
        limit: formatStroops(policy.dailyLimitStroops),
      },
    ));
  } else {
    checks.push(pass(
      'policy_daily_limit',
      `within daily limit for ${asset.canonical} (${formatStroops(usedToday)} used today, `
      + `limit ${formatStroops(policy.dailyLimitStroops)})`,
      { date: state.date, usedToday: formatStroops(usedToday), limit: formatStroops(policy.dailyLimitStroops) },
    ));
  }

  if (policy.allowlistDestinations.length === 0) {
    checks.push(pass('policy_destination_allowlist', 'no destination allowlist configured'));
  } else if (policy.allowlistDestinations.includes(to)) {
    checks.push(pass('policy_destination_allowlist', 'destination is on the allowlist'));
  } else {
    checks.push(block(
      'policy_destination_allowlist',
      `destination ${to} is not on the policy allowlist (${policy.allowlistDestinations.length} allowed)`,
    ));
  }

  if (policy.allowlistAssets.length === 0) {
    checks.push(pass('policy_asset_allowlist', 'no asset allowlist configured'));
  } else if (policy.allowlistAssets.includes(asset.canonical)) {
    checks.push(pass('policy_asset_allowlist', `asset ${asset.canonical} is on the allowlist`));
  } else {
    checks.push(block(
      'policy_asset_allowlist',
      `asset ${asset.canonical} is not on the policy allowlist (${policy.allowlistAssets.join(', ')})`,
    ));
  }

  const blocked = checks.some((entry) => entry.status === 'block');
  return {
    status: blocked ? 'BLOCK' : 'PASS',
    network: 'testnet',
    horizonUrl,
    checkedAt: now.toISOString(),
    intent: {
      from,
      to,
      asset: asset.canonical,
      amount: formatStroops(amountStroops),
      memo: memo ?? null,
    },
    checks,
  };
}
