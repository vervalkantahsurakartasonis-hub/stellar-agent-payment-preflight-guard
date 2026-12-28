import { dirname, isAbsolute, resolve } from 'node:path';
import { EXIT_BLOCK, EXIT_ERROR, EXIT_PASS, checkPaymentIntent } from './guard.mjs';
import { TESTNET_HORIZON_URL } from './horizon.mjs';
import { loadPolicyFile, normalizePolicy } from './policy.mjs';
import { loadState, saveState, utcDateString, withRecordedSpend } from './state.mjs';
import { parseAmountToStroops } from './amount.mjs';
import { parseAsset } from './asset.mjs';

export const HELP = `Agent Payment Pre-flight Guard — Stellar testnet

Checks a payment intent BEFORE an AI agent signs it: destination exists,
trustline + issuer match, SEP-29 memo-required, source balance vs minimum
reserve, and a local policy (per-transaction limit, daily limit, allowlists).
Read-only: it never signs, submits, or touches a secret key. Testnet only.

Usage:
  node bin/preflight.mjs check --from G... --to G... --asset XLM|CODE:ISSUER \\
      --amount N [--memo TEXT] [--policy policy.json] [--state state.json] \\
      [--record] [--fee-stroops 100] [--horizon URL] [--json]

Options:
  --from G...          source account id (required)
  --to G...            destination account id (required)
  --asset ASSET        XLM or CODE:ISSUER (required)
  --amount N           decimal amount, max 7 places (required)
  --memo TEXT          text memo (max 28 bytes)
  --policy FILE        local policy JSON (see policy.example.json)
  --state FILE         daily-usage state file
                       (default: policy.stateFile, else ./.preflight-guard-state.json)
  --record             after a PASS, add the amount to today's usage in the
                       state file (call this once the agent actually pays;
                       a BLOCK never records)
  --fee-stroops N      assumed transaction fee in stroops (default 100)
  --horizon URL        Horizon base URL (default ${TESTNET_HORIZON_URL};
                       non-testnet hosts are refused, loopback allowed for tests)
  --json               machine-readable output
  -h, --help           this help

Exit codes: 0 = PASS, 2 = BLOCK, 1 = error (bad input / cannot verify).
`;

const VALUE_FLAGS = new Set([
  '--from', '--to', '--asset', '--amount', '--memo',
  '--policy', '--state', '--fee-stroops', '--horizon',
]);
const BOOL_FLAGS = new Set(['--json', '--record']);

export function parseCheckArgs(argv) {
  const args = { json: false, record: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (BOOL_FLAGS.has(flag)) {
      args[flag.slice(2)] = true;
    } else if (VALUE_FLAGS.has(flag)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`flag ${flag} needs a value`);
      }
      args[flag.slice(2).replace('-stroops', 'Stroops')] = value;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${flag} (see --help)`);
    }
  }
  for (const required of ['from', 'to', 'asset', 'amount']) {
    if (!args[required]) throw new Error(`missing required --${required} (see --help)`);
  }
  return args;
}

function renderHuman(result, recorded) {
  const { intent } = result;
  const lines = [
    `${result.status} — ${intent.amount} ${intent.asset} from ${intent.from} to ${intent.to}`
    + `${intent.memo ? ` memo=${JSON.stringify(intent.memo)}` : ''} (Stellar testnet, ${result.horizonUrl})`,
  ];
  for (const entry of result.checks) {
    const mark = entry.status === 'pass' ? '✓' : entry.status === 'block' ? '✗' : '⊘';
    lines.push(`  ${mark} ${entry.name}: ${entry.reason}`);
  }
  if (recorded !== undefined) {
    lines.push(recorded
      ? '  recorded: amount added to today\'s usage in the state file'
      : '  recorded: no (only a PASS with --record is recorded)');
  }
  return lines.join('\n');
}

/**
 * CLI entry. Returns the process exit code; injectable io/fetch for tests.
 */
export async function runCli(argv, { stdout = console.log, stderr = console.error, fetchFn, now = new Date(), cwd = process.cwd() } = {}) {
  const wantsJson = argv.includes('--json');
  try {
    if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
      stdout(HELP);
      return EXIT_PASS;
    }
    if (argv[0] !== 'check') {
      throw new Error(`unknown command: ${argv[0]} (expected "check", see --help)`);
    }
    const args = parseCheckArgs(argv.slice(1));

    let policy = normalizePolicy(null);
    let policyDir = cwd;
    if (args.policy) {
      const policyPath = isAbsolute(args.policy) ? args.policy : resolve(cwd, args.policy);
      policy = await loadPolicyFile(policyPath);
      policyDir = dirname(policyPath);
    }

    const statePath = args.state
      ? (isAbsolute(args.state) ? args.state : resolve(cwd, args.state))
      : policy.stateFile
        ? (isAbsolute(policy.stateFile) ? policy.stateFile : resolve(policyDir, policy.stateFile))
        : resolve(cwd, '.preflight-guard-state.json');
    const state = await loadState(statePath, utcDateString(now));

    let feeStroops;
    if (args.feeStroops !== undefined) {
      if (!/^\d+$/.test(args.feeStroops)) {
        throw new Error(`--fee-stroops must be a non-negative integer, got: ${JSON.stringify(args.feeStroops)}`);
      }
      feeStroops = BigInt(args.feeStroops);
    }

    const result = await checkPaymentIntent(
      { from: args.from, to: args.to, asset: args.asset, amount: args.amount, memo: args.memo },
      {
        policy,
        state,
        now,
        horizonUrl: args.horizon ?? process.env.STELLAR_HORIZON_URL ?? TESTNET_HORIZON_URL,
        ...(fetchFn ? { fetchFn } : {}),
        ...(feeStroops !== undefined ? { feeStroops } : {}),
      },
    );

    let recorded;
    if (args.record) {
      recorded = result.status === 'PASS';
      if (recorded) {
        const asset = parseAsset(args.asset);
        const amountStroops = parseAmountToStroops(args.amount);
        await saveState(statePath, withRecordedSpend(state, asset.canonical, amountStroops));
      }
    }

    if (args.json) {
      stdout(JSON.stringify({ ...result, ...(recorded !== undefined ? { recorded, stateFile: statePath } : {}) }, null, 2));
    } else {
      stdout(renderHuman(result, recorded));
    }
    return result.status === 'PASS' ? EXIT_PASS : EXIT_BLOCK;
  } catch (error) {
    if (wantsJson) {
      stdout(JSON.stringify({ status: 'ERROR', error: error.message }, null, 2));
    } else {
      stderr(`ERROR: ${error.message}`);
    }
    return EXIT_ERROR;
  }
}
