# Backend

API service for the Stellar Global Wallet preview. Runs on Node + Express and
serves read endpoints against a live testnet contract.

## Getting started

```bash
cp .env.example .env          # testnet defaults + a live demo contract ID
npm install
npm run dev                   # API on http://localhost:4000
npm test                      # Jest suite
npm run type-check
```

The `.env.example` points at a real testnet contract with a demo user, so read
endpoints work without deploying anything.

## Startup configuration validation

On startup the service validates every environment variable against a schema
and prints a redacted summary of the resolved configuration (secrets and
tokens are masked).

- **Unknown variables fail fast.** Any variable using the project's expected
  prefix that is not part of the schema (for example a typo such as
  `STELLAR_CONTRACT_IDD`) is reported with a clear error and the process exits
  instead of silently falling back to defaults.
- **Redacted summary.** Validated values are logged at startup with sensitive
  fields masked, so misconfiguration is visible without leaking secrets.

## Database observability

The DB layer (`src/db.ts`) exposes connection pool metrics and logs slow
queries so pool exhaustion and pathological queries are visible in production.

### Pool metrics

Pool gauges are reported for the connection pool:

- `db_pool_total` — total connections in the pool.
- `db_pool_idle` — idle connections available for checkout.
- `db_pool_waiting` — requests waiting for a connection (non-zero indicates
  pool exhaustion).

### Slow query logging

Queries whose execution time exceeds a configurable threshold are logged with
their duration and query text. Configure the threshold via the
`DB_SLOW_QUERY_THRESHOLD_MS` environment variable (defaults to `500` ms).

## Testnet reset handling

Testnet is periodically reset, which wipes deployed contracts and funded
accounts. When that happens the preview API breaks until the contract is
redeployed and the demo wallet is reseeded. The backend detects this and
recovers automatically.

### Detection

On startup and on a periodic interval the service compares the live chain
state against the recorded deployment in `contract/deployments/testnet.json`:

- **Ledger sequence drop** — the current ledger sequence is lower than the
  sequence recorded in the manifest, which only happens after a reset.
- **Missing contract** — the contract ID in the manifest no longer exists on
  chain (or its instance storage is gone).

Either condition marks the deployment as stale and triggers recovery.

### Recovery pipeline

1. Redeploy the contract to testnet.
2. Reseed the demo wallet (fund the account and recreate demo state).
3. Write the new contract ID and ledger sequence back to
   `contract/deployments/testnet.json`.
4. Notify connected clients so they reload against the new deployment.

Recovery is idempotent and guarded so concurrent triggers do not race; a
failed run leaves the manifest untouched and is retried on the next check.

### Runbook

If automatic recovery does not complete:

1. Check the service logs for the reset detection and recovery steps.
2. Confirm the live ledger sequence and contract state against
   `contract/deployments/testnet.json`.
3. Manually redeploy the contract and reseed the demo wallet using the
   contract tooling.
4. Update `contract/deployments/testnet.json` with the new contract ID and
   ledger sequence.
5. Restart the backend so clients pick up the new manifest, or wait for the
   next notification cycle.

### Tests

A simulated reset (ledger sequence drop or missing contract) should trigger
the redeploy and reseed pipeline in staging.
