# Backend Performance & Observability

## Database connection pool metrics

The DB layer exposes gauge metrics for the PostgreSQL connection pool so that
pool exhaustion is observable before it causes request failures:

| Metric | Description |
| --- | --- |
| `db_pool_total` | Total connections in the pool (idle + active). |
| `db_pool_idle` | Connections currently idle and available. |
| `db_pool_waiting` | Requests waiting for a connection. |

These gauges are sampled from the pool on each scrape/interval. A sustained
`db_pool_waiting > 0` or `db_pool_idle == 0` indicates pool exhaustion and
should be alerted on.

## Slow query logging

Queries whose execution time exceeds a configurable threshold are logged with
their duration and SQL text. Configure the threshold via the environment:

```bash
# milliseconds; queries slower than this are logged
DB_SLOW_QUERY_THRESHOLD_MS=200
```

Slow query logs include the elapsed time and the query so that regressions can
be traced back to specific statements. Keep the threshold above normal query
latency to avoid log noise.
