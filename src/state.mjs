import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { formatStroops, parseAmountToStroops } from './amount.mjs';

// Daily-usage state file, one JSON document:
//   { "date": "2026-12-19", "totals": { "XLM": "12.5000000", "USDC:G...": "3.0000000" } }
// Totals are per asset and reset when the UTC date rolls over. A missing file
// means "nothing spent today"; a corrupt file is a hard error (fail closed —
// silently resetting the counter would defeat the daily limit).

export function utcDateString(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function emptyState(date) {
  return { date, totals: {} };
}

export async function loadState(path, date) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return emptyState(date);
    throw new Error(`cannot read state file ${path}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`state file ${path} is not valid JSON (refusing to reset daily totals): ${error.message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || typeof parsed.date !== 'string'
      || typeof parsed.totals !== 'object' || parsed.totals === null) {
    throw new Error(`state file ${path} has an unexpected shape (refusing to reset daily totals)`);
  }
  // Validate every total parses, even ones for other assets.
  for (const [asset, total] of Object.entries(parsed.totals)) {
    parseAmountToStroops(total, `state total for ${asset}`);
  }
  if (parsed.date !== date) return emptyState(date);
  return { date, totals: { ...parsed.totals } };
}

export function usedTodayStroops(state, assetCanonical) {
  const total = state.totals[assetCanonical];
  return total === undefined ? 0n : parseAmountToStroops(total, `state total for ${assetCanonical}`);
}

/** Return a new state with `amountStroops` added to the asset's daily total. */
export function withRecordedSpend(state, assetCanonical, amountStroops) {
  const next = usedTodayStroops(state, assetCanonical) + amountStroops;
  return { date: state.date, totals: { ...state.totals, [assetCanonical]: formatStroops(next) } };
}

/** Persist state atomically (write temp file in same dir, then rename). */
export async function saveState(path, state) {
  await mkdir(dirname(path) || '.', { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(tmp, path);
}
