# Environment Variables

All backend configuration is loaded and validated at startup by `backend/src/config.ts`.

## Startup validation

On boot the backend:

1. **Validates every known variable** against its expected type and constraints. Invalid values fail fast with a clear error instead of silently falling back to defaults.
2. **Detects unknown prefixed variables.** Any environment variable using the project's expected prefix that is not part of the known schema (for example a typo such as `STELLAR_NETWROK`) is reported and the process exits with a non-zero status. This prevents typos from silently falling back to defaults.
3. **Prints a redacted startup summary** of the resolved configuration. Sensitive values (secrets, tokens, private keys, passwords) are masked so misconfiguration is visible in logs without leaking credentials.

## Fixing a startup failure

- **Unknown variable reported:** check the variable name for typos against `.env.example` and the schema in `backend/src/config.ts`, then remove or correct it.
- **Invalid value reported:** update the variable to a value matching the documented type/constraints.

## Local development

Copy `.env.example` to `.env` for testnet defaults. The startup summary will show the resolved values (with secrets masked) so you can confirm the backend picked up your configuration.
