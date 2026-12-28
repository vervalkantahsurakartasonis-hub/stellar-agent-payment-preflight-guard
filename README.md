# Agent Payment Pre-flight Guard

**Check a Stellar payment intent before an AI agent signs it.** An autonomous
agent with a funded wallet can lose money to mistakes a human would catch:
paying a non-existent account, an asset with the wrong issuer, a destination
that requires a memo (SEP-29) the agent forgot, draining below the minimum
reserve, or blowing through a daily budget. This guard runs those checks
against Horizon and a local policy file, and answers **PASS** or **BLOCK**
with a reason for every check — before anything is signed.

Built for **Stellar Hacks: Full Orbit 2026**. Testnet only, zero
dependencies (Node.js ≥ 18 standard library), no private keys anywhere:
the guard never signs or submits a transaction.

## What it checks

1. Source and destination accounts exist on testnet (StrKey checksum
   validated, not just address shape)
2. Destination trustline for issued assets — exact issuer match,
   authorization, and trustline-limit headroom
3. SEP-29 `config.memo_required` on the destination vs. the memo provided
4. Source balance covers amount + fee and stays above the minimum reserve
   `0.5 XLM × (2 + subentries)`, adjusted for sponsoring/sponsored entries;
   exact stroop arithmetic (BigInt, no floats)
5. Local policy: per-transaction limit, daily limit (local state file,
   per asset per UTC day), destination allowlist, asset/issuer allowlist

Network or input problems are reported as **error** (exit 1), never as a
silent PASS. Non-testnet Horizon endpoints are refused.

## Run the CLI

```bash
git clone <this-repo> && cd preflight-guard

# PASS example (funded testnet accounts from docs/testnet-proof.md)
node bin/preflight.mjs check \
  --from GC5WEOB6NYF4F5BUO2CNLJ3M5R256PCDW26KPQ4DGTPV65ITWPWL4LP6 \
  --to   GCDR4AQS6LRU7QRKZN7YPGVQZVDSNUSDREB2TIUWNCBLLKBJOGM5JMVG \
  --asset XLM --amount 1 --memo preflight-guard

# Issued asset with a policy file, machine-readable output
node bin/preflight.mjs check --from G... --to G... \
  --asset USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 \
  --amount 5 --policy policy.example.json --json
```

Exit codes: `0` PASS, `2` BLOCK, `1` error. Add `--record` on the call
that actually pays so the daily-limit state is updated once, only after a
PASS. See `policy.example.json` for the policy format (replace the
placeholder destination with your own allowlist).

## Run the web demo

```bash
cd web && python3 -m http.server 8000
# open http://localhost:8000
```

Vanilla JS, no build step. The page checks the same rules in the browser
against Horizon testnet and ships with a PASS preset and a BLOCK preset.

## Run the tests

```bash
npm test   # 22 tests, no network needed (mock Horizon fixtures)
```

## Testnet proof

A real testnet payment made with the demo script (fresh Friendbot-funded
dummy accounts, 1 XLM, memo `preflight-guard`):

- Tx hash: `12c280c4b36000d092d2d694943feb13cdd1678c7872a2cc18ceb3c64f85db21`
- Explorer: https://stellar.expert/explorer/testnet/tx/12c280c4b36000d092d2d694943feb13cdd1678c7872a2cc18ceb3c64f85db21
- Details and reproduction: [docs/testnet-proof.md](docs/testnet-proof.md)
- Reproduce it yourself: `node scripts/testnet-demo.mjs` (creates its own
  throwaway testnet keypairs, funds them via Friendbot, sends a payment,
  prints the tx hash — no keys hardcoded)

## Project layout

```
bin/preflight.mjs        CLI entry point
src/                     guard core, Horizon client, policy, state, amounts
test/                    node:test suite with mock Horizon fixtures
web/                     static browser demo (no build step)
scripts/testnet-demo.mjs end-to-end testnet payment proof
docs/testnet-proof.md    recorded tx hash + reproduction steps
policy.example.json      example agent payment policy
```

## Limitations (honest)

- Testnet only by design; mainnet Horizon is refused.
- The guard checks a payment *intent* (from/to/asset/amount/memo), not an
  arbitrary unsigned XDR envelope.
- Daily-limit state is a local JSON file — one agent process per state
  file; it is a budget guardrail, not an accounting system.

## License

MIT
