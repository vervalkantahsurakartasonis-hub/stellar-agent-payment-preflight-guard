import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FROM, MISSING, TO, makeAccount } from './fixtures.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'preflight.mjs');

// Loopback Horizon fixture server: the CLI refuses non-testnet hosts but
// allows loopback, so exit codes are exercised end-to-end with no real network.
let server;
let horizonUrl;
const accounts = {
  [FROM]: makeAccount({ id: FROM, native: '1000.0000000' }),
  [TO]: makeAccount({ id: TO, native: '100.0000000' }),
};

before(async () => {
  server = createServer((req, res) => {
    const id = decodeURIComponent(req.url.split('/accounts/')[1] ?? '');
    const account = accounts[id];
    res.writeHead(account ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(account ?? { title: 'Resource Missing' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  horizonUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

// Async spawn: spawnSync would block this process's event loop and starve
// the fixture HTTP server above.
function cli(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('CLI: PASS exits 0 and --json is machine-readable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  const run = await cli(
    ['check', '--from', FROM, '--to', TO, '--asset', 'XLM', '--amount', '10',
      '--horizon', horizonUrl, '--json'],
    dir,
  );
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.status, 'PASS');
  assert.ok(parsed.checks.length >= 8);
});

test('CLI: BLOCK (missing destination) exits 2', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  const run = await cli(
    ['check', '--from', FROM, '--to', MISSING, '--asset', 'XLM', '--amount', '10',
      '--horizon', horizonUrl],
    dir,
  );
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stdout, /^BLOCK/);
  assert.match(run.stdout, /destination_account_exists/);
});

test('CLI: bad input exits 1', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  const run = await cli(['check', '--from', FROM, '--to', 'nope', '--asset', 'XLM', '--amount', '10'], dir);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /ERROR/);
});

test('CLI: --record persists daily usage; next over-limit check BLOCKs and does not record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  const policyPath = join(dir, 'policy.json');
  const statePath = join(dir, 'state.json');
  await writeFile(policyPath, JSON.stringify({ dailyLimit: '100', stateFile: statePath }));

  const base = ['check', '--from', FROM, '--to', TO, '--asset', 'XLM',
    '--policy', policyPath, '--horizon', horizonUrl, '--json'];

  const first = await cli([...base, '--amount', '60', '--record'], dir);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(JSON.parse(first.stdout).recorded, true);

  const stateAfterFirst = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(stateAfterFirst.totals.XLM, '60.0000000');

  // 60 already used + 60 more > 100 daily limit -> BLOCK, state unchanged.
  const second = await cli([...base, '--amount', '60', '--record'], dir);
  assert.equal(second.status, 2, second.stdout + second.stderr);
  const parsedSecond = JSON.parse(second.stdout);
  assert.equal(parsedSecond.status, 'BLOCK');
  assert.equal(parsedSecond.recorded, false);
  const daily = parsedSecond.checks.find((c) => c.name === 'policy_daily_limit');
  assert.equal(daily.status, 'block');

  const stateAfterSecond = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(stateAfterSecond.totals.XLM, '60.0000000');
});
