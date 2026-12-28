// Thin Horizon client over global fetch (Node >= 18). Testnet only: the guard
// refuses any Horizon host other than the public testnet instance, except
// loopback so unit/integration tests can serve fixtures locally.

export const TESTNET_HORIZON_URL = 'https://horizon-testnet.stellar.org';

export class HorizonError extends Error {
  constructor(message) {
    super(message);
    this.name = 'HorizonError';
  }
}

export function assertTestnetHorizonUrl(urlText) {
  let url;
  try {
    url = new URL(urlText);
  } catch {
    throw new HorizonError(`invalid Horizon URL: ${JSON.stringify(urlText)}`);
  }
  const isTestnet = url.protocol === 'https:' && url.hostname === 'horizon-testnet.stellar.org';
  const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (!isTestnet && !isLoopback) {
    throw new HorizonError(
      `refusing non-testnet Horizon URL ${url.origin} — this guard is testnet-only `
      + `(expected ${TESTNET_HORIZON_URL})`,
    );
  }
  return url.origin + url.pathname.replace(/\/$/, '');
}

/**
 * Fetch one account from Horizon.
 * Returns the account object, or null when Horizon answers 404 (account does
 * not exist on testnet). Any other failure throws HorizonError: if we cannot
 * verify, the caller must error out rather than guess PASS/BLOCK.
 */
export async function fetchAccount(accountId, { horizonUrl = TESTNET_HORIZON_URL, fetchFn = globalThis.fetch, timeoutMs = 10_000 } = {}) {
  const base = assertTestnetHorizonUrl(horizonUrl);
  const url = `${base}/accounts/${encodeURIComponent(accountId)}`;
  let response;
  try {
    response = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new HorizonError(`cannot reach Horizon testnet (${url}): ${error.message}`);
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new HorizonError(`Horizon testnet answered HTTP ${response.status} for account ${accountId}`);
  }
  try {
    return await response.json();
  } catch (error) {
    throw new HorizonError(`Horizon testnet returned invalid JSON for account ${accountId}: ${error.message}`);
  }
}
