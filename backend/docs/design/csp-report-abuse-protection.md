# CSP Report Route — Design Note

Scope: `backend/src/routes/cspReport.ts` (issue #428).

## Threat model

- **Unauthenticated, public endpoint.** Browsers POST CSP violation reports without credentials, so the route cannot rely on `requireAccountMatch` or any account-scoped auth. It must be safe to expose publicly.
- **Abuse / flooding.** A hostile client can spam reports. Mitigations: strict body-size limit, schema validation that rejects unknown/oversized fields, and rate limiting at the edge. Reports are logged, not persisted, so there is no unbounded storage growth.
- **Log injection.** Report fields are attacker-controlled. They are structured-logged (not string-concatenated into log lines) and truncated to bounded lengths before logging.
- **No account data.** The route does not read or mutate account state, so it is intentionally **not** part of the authz matrix (no account-scoped authorization applies).

## Data model

- Input: a CSP report payload (`document-uri`, `violated-directive`, `blocked-uri`, `source-file`, `line-number`, etc.), validated at the edge.
- Output: `204 No Content` on accepted reports; shared error envelope on rejection.
- No persistence; reports are emitted to the application logger only.

## Failure modes

| Condition | Status | Error code |
| --- | --- | --- |
| Malformed / invalid report body | `400` | validation error code from shared envelope |
| Oversized payload | `413` | payload-too-large |
| Rate limit exceeded | `429` | rate-limited |
| Logger / downstream failure | `500` | internal error code from shared envelope |

All failure responses use the shared error envelope (`{ error: { code, message } }`) with stable codes so clients and tests can assert on them.

## Test plan (route coverage)

Supertest cases in `backend/tests/routes` for `cspReport.ts`:

1. **Success** — valid report returns `204`.
2. **Validation error** — malformed body returns `400` with the shared error envelope and stable code.
3. **Auth failure** — not applicable (public endpoint); documented here and covered by asserting the route does not require credentials.
4. **Upstream failure** — simulated logger failure returns `500` with the shared error envelope and stable code.

Every handler has ≥3 cases; unauthenticated requests are accepted by design (no auth required).
