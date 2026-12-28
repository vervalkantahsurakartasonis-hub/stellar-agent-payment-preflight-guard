import { isValidAccountId } from './strkey.mjs';

// Asset syntax: "XLM" (native) or "CODE:ISSUER" where CODE is 1-12
// alphanumeric characters and ISSUER is a checksum-valid G... account id.

const CODE_RE = /^[A-Za-z0-9]{1,12}$/;

/** Parse an asset string into { type, code, issuer, canonical }. */
export function parseAsset(text, label = 'asset') {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new Error(`${label} must be "XLM" or "CODE:ISSUER", got: ${JSON.stringify(text)}`);
  }
  const trimmed = text.trim();
  if (trimmed.toUpperCase() === 'XLM' || trimmed.toLowerCase() === 'native') {
    return { type: 'native', code: 'XLM', issuer: null, canonical: 'XLM' };
  }
  const parts = trimmed.split(':');
  if (parts.length !== 2) {
    throw new Error(`${label} must be "XLM" or "CODE:ISSUER", got: ${JSON.stringify(text)}`);
  }
  const [rawCode, issuer] = parts;
  if (!CODE_RE.test(rawCode)) {
    throw new Error(`${label} code must be 1-12 alphanumeric characters, got: ${JSON.stringify(rawCode)}`);
  }
  if (!isValidAccountId(issuer)) {
    throw new Error(`${label} issuer is not a valid Stellar account id (G...): ${JSON.stringify(issuer)}`);
  }
  const code = rawCode.toUpperCase();
  return { type: 'credit', code, issuer, canonical: `${code}:${issuer}` };
}
