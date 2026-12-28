# Testnet Proof — Agent Payment Pre-flight Guard

A real Stellar **testnet** payment transaction, created with throwaway
dummy accounts funded by Friendbot. No mainnet funds were used, and no
secret key is stored in this repository.

## Transaction

| Field | Value |
| --- | --- |
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| Date | 2026-12-19 07:49:25 UTC (14:49 WIB) |
| Sender (dummy, Friendbot-funded) | `GC5WEOB6NYF4F5BUO2CNLJ3M5R256PCDW26KPQ4DGTPV65ITWPWL4LP6` |
| Recipient (dummy, Friendbot-funded) | `GCDR4AQS6LRU7QRKZN7YPGVQZVDSNUSDREB2TIUWNCBLLKBJOGM5JMVG` |
| Operation | `payment`, 1.0000000 XLM (native asset) |
| Memo | `preflight-guard` |
| Fee charged | 100 stroops |
| Ledger | 6328582 |
| Successful | `true` |
| **Tx hash** | `12c280c4b36000d092d2d694943feb13cdd1678c7872a2cc18ceb3c64f85db21` |

- Explorer: https://stellar.expert/explorer/testnet/tx/12c280c4b36000d092d2d694943feb13cdd1678c7872a2cc18ceb3c64f85db21
- Horizon: https://horizon-testnet.stellar.org/transactions/12c280c4b36000d092d2d694943feb13cdd1678c7872a2cc18ceb3c64f85db21
- Operations: https://horizon-testnet.stellar.org/transactions/12c280c4b36000d092d2d694943feb13cdd1678c7872a2cc18ceb3c64f85db21/operations

## How it was produced

1. Two brand-new Ed25519 keypairs were generated locally (sender +
   recipient). They are dummy accounts created solely for this proof;
   the sender secret is kept outside the repo (mode `0600`) and is not
   published anywhere.
2. Both accounts were funded with 10,000 testnet XLM each via
   Friendbot (`https://friendbot.stellar.org/?addr=<public key>`).
3. A single payment operation (1 XLM, memo `preflight-guard`, time
   bounds set, base fee 100 stroops) was built, signed locally, and
   submitted to Horizon testnet
   (`POST https://horizon-testnet.stellar.org/transactions`).
4. The transaction was re-read from Horizon and confirmed
   `successful: true` on ledger 6328582.

## Reproduce it yourself

The demo script is zero-dependency (Node.js >= 18 builtins only; the
XDR envelope is encoded by hand, so there is nothing to install). It
generates its own fresh keypairs every run — no keys are hardcoded —
funds them via Friendbot, sends the payment, and prints the new tx
hash and explorer link:

```bash
node scripts/testnet-demo.mjs
```

Optional environment variables:

```bash
AMOUNT_XLM=2.5 node scripts/testnet-demo.mjs
SAVE_KEY_FILE=~/.stellar-preflight-testnet.key node scripts/testnet-demo.mjs
```

`SAVE_KEY_FILE` persists the sender secret to that path with mode
`0600`; the secret is never printed. Without it, the throwaway keys
exist only in memory for the duration of the run.

The script is hard-wired to the testnet network passphrase and the
testnet Horizon/Friendbot endpoints, so it cannot move mainnet funds.
Submit retries re-send the same signed envelope and check by hash
before retrying, so a network failure mid-submit cannot double-pay.

Expected output (keys and hash will differ on every run):

```
Stellar TESTNET demo — Agent Payment Pre-flight Guard
sender    : G...
recipient : G...
[friendbot] sender funded: G...
[friendbot] recipient funded: G...
[horizon] sender balance 10000.0000000 XLM, next sequence ...
[tx] payment 1 XLM, memo "preflight-guard", expected hash ...
[horizon] submitted OK, ledger ..., successful=true
tx hash   : ...
explorer  : https://stellar.expert/explorer/testnet/tx/...
[verify] confirmed on ledger ... fee charged 100 stroops
```
