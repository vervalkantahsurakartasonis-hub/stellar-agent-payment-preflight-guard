// Stellar amounts are int64 "stroops": 1 unit = 10^7 stroops, max 7 decimals.
// All amount math here is BigInt so policy/reserve comparisons never hit
// floating-point rounding.

export const STROOPS_PER_UNIT = 10_000_000n;
export const BASE_RESERVE_STROOPS = 5_000_000n; // 0.5 XLM
export const DEFAULT_FEE_STROOPS = 100n; // 0.00001 XLM, Stellar base fee

const AMOUNT_RE = /^(0|[1-9]\d*)(\.\d{1,7})?$/;

/** Parse a decimal string (or finite number) into stroops (BigInt). */
export function parseAmountToStroops(value, label = 'amount') {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !AMOUNT_RE.test(text.trim())) {
    throw new Error(
      `${label} must be a non-negative decimal with at most 7 decimal places, got: ${JSON.stringify(value)}`,
    );
  }
  const [whole, frac = ''] = text.trim().split('.');
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(frac.padEnd(7, '0') || '0');
}

/** Format stroops (BigInt) as a canonical decimal string with 7 places. */
export function formatStroops(stroops) {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / STROOPS_PER_UNIT;
  const frac = String(abs % STROOPS_PER_UNIT).padStart(7, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}
