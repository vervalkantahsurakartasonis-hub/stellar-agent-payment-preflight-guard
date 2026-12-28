import { encodeAccountId } from '../src/strkey.mjs';

// Deterministic checksum-valid public account ids for fixtures. These are
// derived from fixed byte patterns; no secret key exists for them here.
export const FROM = encodeAccountId(Buffer.alloc(32, 1));
export const TO = encodeAccountId(Buffer.alloc(32, 2));
export const ISSUER = encodeAccountId(Buffer.alloc(32, 3));
export const OTHER_ISSUER = encodeAccountId(Buffer.alloc(32, 4));
export const MISSING = encodeAccountId(Buffer.alloc(32, 9));

export function makeAccount({ id, native = '1000.0000000', subentries = 0, balances = [], data = {} }) {
  return {
    account_id: id,
    subentry_count: subentries,
    num_sponsoring: 0,
    num_sponsored: 0,
    balances: [
      {
        asset_type: 'native',
        balance: native,
        buying_liabilities: '0.0000000',
        selling_liabilities: '0.0000000',
      },
      ...balances,
    ],
    data,
  };
}

export function creditBalance({ code = 'USDC', issuer = ISSUER, balance = '50.0000000', limit = '1000.0000000', authorized = true }) {
  return {
    asset_type: 'credit_alphanum4',
    asset_code: code,
    asset_issuer: issuer,
    balance,
    limit,
    buying_liabilities: '0.0000000',
    selling_liabilities: '0.0000000',
    is_authorized: authorized,
  };
}

/** Mock fetch serving Horizon-shaped account fixtures; unknown id -> 404. */
export function mockHorizon(accountsById) {
  return async (url) => {
    const id = decodeURIComponent(String(url).split('/accounts/')[1] ?? '');
    const account = accountsById[id];
    if (!account) {
      return { ok: false, status: 404, json: async () => ({ title: 'Resource Missing' }) };
    }
    return { ok: true, status: 200, json: async () => account };
  };
}

export function checkByName(result, name) {
  const entry = result.checks.find((c) => c.name === name);
  if (!entry) throw new Error(`check ${name} missing from result`);
  return entry;
}
