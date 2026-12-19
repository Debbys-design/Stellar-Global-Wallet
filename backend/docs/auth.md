# JWT Authentication

This document describes how the backend signs and verifies JWTs (`backend/src/utils/jwt.ts` and `backend/src/utils/jwtKeys.ts`).

## Threat model

JWTs are bearer credentials. The verifier must reject any token that was not signed by a trusted key using the expected algorithm, even if the token is otherwise well-formed.

## Verification rules

- **Algorithm pinning**: the verifier only accepts the configured signing algorithm (e.g. `RS256`). Tokens with `alg: none` or any unexpected `alg` value are rejected before signature verification.
- **No HS/RS confusion**: an RSA public key is never used as an HMAC secret. Tokens signed with `HS256` (or any HMAC algorithm) are rejected when the verifier is configured for an asymmetric algorithm, and vice versa.
- **`kid` handling**: the `kid` header must resolve to a known key in the key set. Tokens with a missing or unknown `kid` are rejected; the verifier never falls back to an arbitrary key.
- **Expiry**: tokens with an `exp` in the past are rejected. Tokens missing a required `exp` claim are rejected.

## Failure modes

All verification failures return a generic authentication error to the caller. The specific reason (bad algorithm, unknown `kid`, expired, invalid signature) is logged server-side but not exposed in the response, to avoid leaking key or configuration details.

## Tests

The JWT utility test suite covers negative cases for each rule above:

- `alg: none` tokens are rejected.
- HS/RS algorithm confusion tokens are rejected.
- Tokens with an unknown or missing `kid` are rejected.
- Expired tokens are rejected.
