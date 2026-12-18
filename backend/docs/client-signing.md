# Client Signing Routes

`backend/src/routes/clientSigning.ts` builds and submits non-custodial transactions. These routes are covered by Supertest tests in `backend/tests/routes/clientSigning.test.ts`.

## Auth and account scoping

All handlers require authentication and are scoped to the authenticated account via `requireAccountMatch`. Requests without a valid session are rejected with the shared error envelope (`401`), and requests targeting another account are rejected with `403`.

## Error envelope

Failure responses use the shared error envelope:

```json
{
  "error": {
    "code": "<STABLE_CODE>",
    "message": "<human readable message>"
  }
}
```

Stable codes asserted by the route tests include validation failures (`400`), authentication failures (`401`), account-scope failures (`403`), and upstream submission failures (`502`).

## Test coverage

Each handler has at least three Supertest cases covering success, validation error, auth failure, and upstream failure where applicable. The account-scoped routes are also listed in the authz matrix.
