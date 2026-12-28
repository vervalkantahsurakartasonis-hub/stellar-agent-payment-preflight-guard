import { readFile } from 'node:fs/promises';
import { parseAmountToStroops } from './amount.mjs';
import { parseAsset } from './asset.mjs';
import { isValidAccountId } from './strkey.mjs';

// Local policy shape (all fields optional; an absent/empty allowlist means
// "allow all", an absent limit means "no limit"):
//
// {
//   "maxPerTransaction": "100",          // in units of the paid asset
//   "dailyLimit": "500",                 // per asset, per UTC day
//   "allowlistDestinations": ["G..."],   // exact destination account ids
//   "allowlistAssets": ["XLM", "USDC:G..."],
//   "stateFile": ".preflight-guard-state.json"
// }

export const EMPTY_POLICY = Object.freeze({
  maxPerTransactionStroops: null,
  dailyLimitStroops: null,
  allowlistDestinations: [],
  allowlistAssets: [],
  stateFile: null,
});

function optionalLimit(value, label) {
  if (value === undefined || value === null) return null;
  const stroops = parseAmountToStroops(value, label);
  if (stroops <= 0n) throw new Error(`${label} must be greater than zero`);
  return stroops;
}

function stringArray(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${label} must be an array of strings`);
  }
  return value;
}

/** Validate + normalize a parsed policy object. Throws on bad input. */
export function normalizePolicy(raw) {
  if (raw === undefined || raw === null) return { ...EMPTY_POLICY };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('policy must be a JSON object');
  }
  const allowlistDestinations = stringArray(raw.allowlistDestinations, 'policy.allowlistDestinations');
  for (const destination of allowlistDestinations) {
    if (!isValidAccountId(destination)) {
      throw new Error(`policy.allowlistDestinations entry is not a valid account id: ${JSON.stringify(destination)}`);
    }
  }
  const allowlistAssets = stringArray(raw.allowlistAssets, 'policy.allowlistAssets').map(
    (entry) => parseAsset(entry, 'policy.allowlistAssets entry').canonical,
  );
  if (raw.stateFile !== undefined && raw.stateFile !== null && typeof raw.stateFile !== 'string') {
    throw new Error('policy.stateFile must be a string path');
  }
  return {
    maxPerTransactionStroops: optionalLimit(raw.maxPerTransaction, 'policy.maxPerTransaction'),
    dailyLimitStroops: optionalLimit(raw.dailyLimit, 'policy.dailyLimit'),
    allowlistDestinations,
    allowlistAssets,
    stateFile: raw.stateFile ?? null,
  };
}

/** Read + normalize a policy JSON file. */
export async function loadPolicyFile(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new Error(`cannot read policy file ${path}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`policy file ${path} is not valid JSON: ${error.message}`);
  }
  return normalizePolicy(parsed);
}
