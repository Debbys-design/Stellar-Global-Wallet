/**
 * Unit tests for the SEP-30 recovery client (#385).
 *
 * Every HTTP interaction goes through an injectable HttpClient port, so these
 * tests exercise the full request/response/error surface without a live
 * recovery server, Horizon, Soroban RPC, or Postgres.
 */

import {
  Sep30RecoveryClient,
  Sep30Error,
  combineRecoverySigners,
  createIdentityVerificationNonce,
  validateAddress,
  HttpResponse,
  HttpClient,
  TimestampProvider,
  SystemTimestampProvider,
} from "../src/services/sep30Recovery";

// ---------------------------------------------------------------------------
// Test doubles for the injectable ports
// ---------------------------------------------------------------------------

interface MockRoute {
  ok: boolean;
  status: number;
  statusText: string;
  body?: unknown;
  /** Raw (possibly non-JSON) payload used when no `body` is set. */
  errorBody?: string;
}

/** Routes requests to canned responses and records every call. */
class MockHttpClient {
  private readonly routes = new Map<string, MockRoute>();
  readonly requests: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
  }> = [];

  route(method: string, url: string, route: MockRoute): void {
    this.routes.set(`${method}:${url}`, route);
  }

  fetch: HttpClient = async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = String(input);
    this.requests.push({
      url,
      method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body as string | undefined,
    });

    const route = this.routes.get(`${method}:${url}`);
    if (!route) {
      throw new Error(`No mock response found for ${method} ${url}`);
    }

    const response: HttpResponse = {
      ok: route.ok,
      status: route.status,
      statusText: route.statusText,
      json: async () => {
        if (route.body !== undefined) return route.body;
        if (route.errorBody !== undefined) return JSON.parse(route.errorBody);
        throw new Error("no body");
      },
    };
    return response;
  };
}

class MockTimestampProvider implements TimestampProvider {
  private current: number;
  private offset = 0;

  constructor(start = Date.now()) {
    this.current = start;
  }

  advance(ms: number): void {
    this.offset += ms;
  }

  set(time: number): void {
    this.current = time;
    this.offset = 0;
  }

  now(): number {
    return this.current + this.offset;
  }
}

// G + 55 base32 characters: syntactically valid StrKey account IDs.
const ADDRESS = "G" + "A".repeat(55);
const OTHER_ADDRESS = "G" + "B".repeat(55);
const AUTH = { token: "test-auth-token", expiresAt: "2026-12-31T23:59:59Z" };
const BASE = "https://recovery.example.com";

const accountRoute = (address: string): MockRoute => ({
  ok: true,
  status: 200,
  statusText: "OK",
  body: {
    address,
    identities: [{ role: "owner", authenticated: true }],
    signers: [{ key: address, weight: 1 }],
  },
});

describe("SEP-30 recovery client (#385)", () => {
  describe("constructor", () => {
    it("rejects a missing serverUrl with sep30_invalid_config", () => {
      expect(() => new Sep30RecoveryClient({ serverUrl: "" })).toThrow(Sep30Error);
      expect(() => new Sep30RecoveryClient({ serverUrl: "" })).toThrow("serverUrl is required");
    });

    it("strips trailing slashes from serverUrl", () => {
      const client = new Sep30RecoveryClient({ serverUrl: `${BASE}///` });
      expect((client as unknown as { serverUrl: string }).serverUrl).toBe(BASE);
    });

    it("applies the default 15s timeout and the injected clock and transport", () => {
      const clock = new MockTimestampProvider();
      const http = new MockHttpClient();
      const client = new Sep30RecoveryClient({
        serverUrl: BASE,
        fetchImpl: http.fetch,
        timestampProvider: clock,
      });

      const internals = client as unknown as {
        timeoutMs: number;
        timestampProvider: TimestampProvider;
        fetchImpl: HttpClient;
      };
      expect(internals.timeoutMs).toBe(15_000);
      expect(internals.timestampProvider).toBe(clock);
      expect(internals.fetchImpl).toBe(http.fetch);
    });

    it("honours a custom timeout", () => {
      const client = new Sep30RecoveryClient({ serverUrl: BASE, timeoutMs: 5000 });
      expect((client as unknown as { timeoutMs: number }).timeoutMs).toBe(5000);
    });
  });

  describe("validateAddress", () => {
    it("accepts well-formed G... StrKeys and rejects everything else", () => {
      expect(() => validateAddress(ADDRESS)).not.toThrow();
      expect(() => validateAddress(OTHER_ADDRESS)).not.toThrow();

      expect(() => validateAddress("invalid-address")).toThrow(Sep30Error);
      expect(() => validateAddress("")).toThrow("invalid Stellar address");
      expect(() => validateAddress("GABC")).toThrow("invalid Stellar address");
      expect(() => validateAddress("G" + "a".repeat(55))).toThrow("invalid Stellar address"); // lowercase
      expect(() => validateAddress("G" + "A".repeat(54))).toThrow("invalid Stellar address"); // too short
      expect(() => validateAddress("S" + "A".repeat(55))).toThrow("invalid Stellar address"); // wrong prefix
      // @ts-expect-error callers must not pass non-strings through this edge
      expect(() => validateAddress(123 as unknown as string)).toThrow("invalid Stellar address");
    });
  });

  describe("registerAccount", () => {
    it("POSTs the validated payload with bearer auth and returns the account", async () => {
      const http = new MockHttpClient();
      http.route("POST", `${BASE}/accounts`, {
        ok: true,
        status: 201,
        statusText: "Created",
        body: accountRoute(ADDRESS).body,
      });
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      const result = await client.registerAccount(
        {
          address: ADDRESS,
          identities: [{ role: "owner" }, { role: "backup" }],
          signers: [
            { key: ADDRESS, weight: 1 },
            { key: OTHER_ADDRESS, weight: 1 },
          ],
        },
        AUTH,
      );

      expect(result.address).toBe(ADDRESS);
      expect(result.identities).toHaveLength(2);
      expect(result.signers).toHaveLength(2);

      expect(http.requests).toHaveLength(1);
      expect(http.requests[0].method).toBe("POST");
      expect(http.requests[0].url).toBe(`${BASE}/accounts`);
      expect(http.requests[0].headers["Authorization"]).toBe(`Bearer ${AUTH.token}`);
      expect(http.requests[0].headers["Content-Type"]).toBe("application/json");
      expect(http.requests[0].body).toContain(ADDRESS);
    });

    it("rejects empty identities and empty signers before any request is made", async () => {
      const http = new MockHttpClient();
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });
      const signers = [{ key: ADDRESS, weight: 1 }];
      const identities = [{ role: "owner" }];

      await expect(
        client.registerAccount(
          { address: ADDRESS, identities: [], signers },
          AUTH,
        ),
      ).rejects.toThrow("identities are required");
      await expect(
        client.registerAccount(
          { address: ADDRESS, identities, signers: [] },
          AUTH,
        ),
      ).rejects.toThrow("signers are required");
      expect(http.requests).toHaveLength(0);
    });
  });

  describe("getAccount", () => {
    it("GETs the encoded account path and returns the parsed account", async () => {
      const http = new MockHttpClient();
      http.route("GET", `${BASE}/accounts/${encodeURIComponent(ADDRESS)}`, accountRoute(ADDRESS));
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      const result = await client.getAccount(ADDRESS, AUTH);

      expect(result.address).toBe(ADDRESS);
      expect(result.identities).toHaveLength(1);
      expect(result.signers).toHaveLength(1);
      expect(http.requests[0].method).toBe("GET");
      // The URL the client built is exactly the encoded form of the address.
      expect(http.requests[0].url).toBe(`${BASE}/accounts/${encodeURIComponent(ADDRESS)}`);
    });

    it("rejects malformed addresses instead of calling the server", async () => {
      const http = new MockHttpClient();
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      await expect(client.getAccount("not-an-address", AUTH)).rejects.toThrow(
        "invalid Stellar address",
      );
      expect(http.requests).toHaveLength(0);
    });
  });

  describe("updateAccount", () => {
    it("PUTs the partial payload to the encoded account path", async () => {
      const http = new MockHttpClient();
      http.route("PUT", `${BASE}/accounts/${encodeURIComponent(ADDRESS)}`, accountRoute(ADDRESS));
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      const result = await client.updateAccount(ADDRESS, { signers: [] }, AUTH);

      expect(result.address).toBe(ADDRESS);
      expect(http.requests[0].method).toBe("PUT");
      expect(http.requests[0].headers["Authorization"]).toBe(`Bearer ${AUTH.token}`);
      expect(http.requests[0].body).toBe(JSON.stringify({ signers: [] }));
    });
  });

  describe("deleteAccount", () => {
    it("DELETEs the registration and swallows the 204 body", async () => {
      const http = new MockHttpClient();
      http.route("DELETE", `${BASE}/accounts/${encodeURIComponent(ADDRESS)}`, {
        ok: true,
        status: 204,
        statusText: "No Content",
      });
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      await expect(client.deleteAccount(ADDRESS, AUTH)).resolves.toBeUndefined();
      expect(http.requests[0].method).toBe("DELETE");
      expect(http.requests[0].url).toBe(`${BASE}/accounts/${encodeURIComponent(ADDRESS)}`);
      expect(http.requests[0].body).toBeUndefined();
    });
  });

  describe("signTransaction", () => {
    const signUrl = `${BASE}/accounts/${encodeURIComponent(
      ADDRESS,
    )}/sign/${encodeURIComponent(OTHER_ADDRESS)}`;

    it("POSTs the transaction to the encoded sign path", async () => {
      const http = new MockHttpClient();
      http.route("POST", signUrl, {
        ok: true,
        status: 200,
        statusText: "OK",
        body: { transaction: "AAAA-signed" },
      });
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      const result = await client.signTransaction(
        { address: ADDRESS, signingAddress: OTHER_ADDRESS, transaction: "AAAA-unsigned" },
        AUTH,
      );

      expect(result.transaction).toBe("AAAA-signed");
      expect(http.requests[0].url).toBe(signUrl);
      expect(http.requests[0].body).toBe(JSON.stringify({ transaction: "AAAA-unsigned" }));
    });

    it("rejects a missing transaction and malformed addresses before any request", async () => {
      const http = new MockHttpClient();
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      await expect(
        client.signTransaction(
          { address: ADDRESS, signingAddress: OTHER_ADDRESS, transaction: "" },
          AUTH,
        ),
      ).rejects.toThrow("transaction is required");
      await expect(
        client.signTransaction(
          { address: "bad", signingAddress: OTHER_ADDRESS, transaction: "x" },
          AUTH,
        ),
      ).rejects.toThrow("invalid Stellar address");
      await expect(
        client.signTransaction(
          { address: ADDRESS, signingAddress: "bad", transaction: "x" },
          AUTH,
        ),
      ).rejects.toThrow("invalid Stellar address");
      expect(http.requests).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Failure paths, one per external dependency / failure mode
  // -------------------------------------------------------------------------

  describe("failure paths", () => {
    const accountUrl = `${BASE}/accounts/${encodeURIComponent(ADDRESS)}`;

    it("maps transport failures to sep30_network_error", async () => {
      const client = new Sep30RecoveryClient({
        serverUrl: BASE,
        fetchImpl: async () => {
          throw new Error("Network request failed");
        },
      });

      await expect(client.getAccount(ADDRESS, AUTH)).rejects.toMatchObject({
        name: "Sep30Error",
        code: "sep30_network_error",
        status: 0,
      });
      await expect(client.getAccount(ADDRESS, AUTH)).rejects.toBeInstanceOf(Sep30Error);
    });

    it("maps aborted (timeout) requests to sep30_network_error", async () => {
      const client = new Sep30RecoveryClient({
        serverUrl: BASE,
        timeoutMs: 100,
        fetchImpl: async () => {
          throw new Error("The user aborted a request.");
        },
      });

      await expect(client.getAccount(ADDRESS, AUTH)).rejects.toMatchObject({
        code: "sep30_network_error",
      });
      await expect(client.getAccount(ADDRESS, AUTH)).rejects.toThrow(
        "The user aborted a request.",
      );
    });

    it("rejects missing or empty auth tokens with sep30_unauthorized", async () => {
      const http = new MockHttpClient();
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      await expect(
        client.getAccount(ADDRESS, { token: "", expiresAt: AUTH.expiresAt }),
      ).rejects.toMatchObject({ code: "sep30_unauthorized", status: 401 });
      // @ts-expect-error auth must be present for privileged endpoints
      await expect(client.getAccount(ADDRESS, undefined)).rejects.toThrow("missing auth token");
      expect(http.requests).toHaveLength(0);
    });

    it("surfaces the server error message on 4xx/5xx with JSON bodies", async () => {
      const cases: Array<[MockRoute, string, number]> = [
        [
          {
            ok: false,
            status: 401,
            statusText: "Unauthorized",
            errorBody: '{"error":"Invalid or expired token"}',
          },
          "Invalid or expired token",
          401,
        ],
        [
          {
            ok: false,
            status: 404,
            statusText: "Not Found",
            errorBody: '{"error":"Account not found"}',
          },
          "Account not found",
          404,
        ],
        [
          {
            ok: false,
            status: 500,
            statusText: "Internal Server Error",
            errorBody: '{"error":"Internal server error"}',
          },
          "Internal server error",
          500,
        ],
      ];

      for (const [route, message, status] of cases) {
        const http = new MockHttpClient();
        http.route("GET", accountUrl, route);
        const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

        await expect(client.getAccount(ADDRESS, AUTH)).rejects.toMatchObject({
          code: "sep30_request_failed",
          status,
        });
        await expect(client.getAccount(ADDRESS, AUTH)).rejects.toThrow(message);
      }
    });

    it("falls back to a status-derived message when the error body is not JSON", async () => {
      const http = new MockHttpClient();
      http.route("GET", accountUrl, {
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        errorBody: "Not JSON",
      });
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      await expect(client.getAccount(ADDRESS, AUTH)).rejects.toThrow(
        "SEP-30 request failed with status 503",
      );
    });

    it("fails closed when no route exists for the requested endpoint", async () => {
      const http = new MockHttpClient(); // no routes registered
      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      await expect(client.getAccount(ADDRESS, AUTH)).rejects.toMatchObject({
        code: "sep30_network_error",
      });
    });
  });

  describe("clock port", () => {
    it("SystemTimestampProvider tracks wall time", () => {
      const before = Date.now();
      const now = new SystemTimestampProvider().now();
      expect(now).toBeGreaterThanOrEqual(before);
      expect(now).toBeLessThanOrEqual(Date.now() + 100);
    });

    it("MockTimestampProvider advances and rewinds deterministically", () => {
      const clock = new MockTimestampProvider(1000);
      expect(clock.now()).toBe(1000);
      clock.advance(500);
      expect(clock.now()).toBe(1500);
      clock.set(5000);
      expect(clock.now()).toBe(5000);
      clock.advance(100);
      expect(clock.now()).toBe(5100);
    });
  });

  describe("combineRecoverySigners", () => {
    it("unions both sets de-duplicated by key, keeping the highest weight", () => {
      const guardian = [
        { key: "G1", weight: 1 },
        { key: "G2", weight: 2 },
      ];
      const sep30 = [
        { key: "S1", weight: 1 },
        { key: "G1", weight: 5 },
      ];

      const merged = combineRecoverySigners(guardian, sep30);

      expect(merged).toHaveLength(3);
      expect(merged).toContainEqual({ key: "G1", weight: 5 });
      expect(merged).toContainEqual({ key: "G2", weight: 2 });
      expect(merged).toContainEqual({ key: "S1", weight: 1 });
    });

    it("keeps the guardian weight when it is the higher duplicate", () => {
      const merged = combineRecoverySigners(
        [{ key: "SAME", weight: 3 }],
        [{ key: "SAME", weight: 1 }],
      );
      expect(merged).toEqual([{ key: "SAME", weight: 3 }]);
    });

    it("skips malformed signer entries instead of throwing", () => {
      // @ts-expect-error guardian payloads may contain junk rows
      const merged = combineRecoverySigners([{ key: "", weight: 1 }, null], [
        { key: "VALID", weight: 1 },
      ]);
      expect(merged).toEqual([{ key: "VALID", weight: 1 }]);
    });

    it("returns empty for two empty inputs and preserves single-sided inputs", () => {
      expect(combineRecoverySigners([], [])).toEqual([]);
      expect(combineRecoverySigners([{ key: "G1", weight: 1 }], [])).toEqual([
        { key: "G1", weight: 1 },
      ]);
      expect(combineRecoverySigners([], [{ key: "S1", weight: 1 }])).toEqual([
        { key: "S1", weight: 1 },
      ]);
    });
  });

  describe("createIdentityVerificationNonce", () => {
    it("returns a fresh 32-character hex nonce per call", () => {
      const first = createIdentityVerificationNonce();
      const second = createIdentityVerificationNonce();

      expect(first).toMatch(/^[a-f0-9]{32}$/);
      expect(second).toMatch(/^[a-f0-9]{32}$/);
      expect(first).not.toBe(second);
    });
  });

  describe("full account lifecycle", () => {
    it("walks register -> get -> update -> sign -> delete against the mock transport", async () => {
      const http = new MockHttpClient();
      const accountUrl = `${BASE}/accounts/${encodeURIComponent(ADDRESS)}`;
      const signUrl = `${accountUrl}/sign/${encodeURIComponent(OTHER_ADDRESS)}`;
      const registerBody = {
        address: ADDRESS,
        identities: [
          { role: "owner", authenticated: true },
          { role: "backup", authenticated: false },
        ],
        signers: [
          { key: ADDRESS, weight: 1 },
          { key: OTHER_ADDRESS, weight: 1 },
        ],
      };

      http.route("POST", `${BASE}/accounts`, {
        ok: true,
        status: 201,
        statusText: "Created",
        body: registerBody,
      });
      http.route("GET", accountUrl, { ok: true, status: 200, statusText: "OK", body: registerBody });
      http.route("PUT", accountUrl, { ok: true, status: 200, statusText: "OK", body: registerBody });
      http.route("POST", signUrl, {
        ok: true,
        status: 200,
        statusText: "OK",
        body: { transaction: "AAAA-signed" },
      });
      http.route("DELETE", accountUrl, { ok: true, status: 204, statusText: "No Content" });

      const client = new Sep30RecoveryClient({ serverUrl: BASE, fetchImpl: http.fetch });

      const registered = await client.registerAccount(
        {
          address: ADDRESS,
          identities: [{ role: "owner" }, { role: "backup" }],
          signers: [
            { key: ADDRESS, weight: 1 },
            { key: OTHER_ADDRESS, weight: 1 },
          ],
        },
        AUTH,
      );
      expect(registered.address).toBe(ADDRESS);

      const fetched = await client.getAccount(ADDRESS, AUTH);
      expect(fetched.identities).toHaveLength(2);

      const updated = await client.updateAccount(
        ADDRESS,
        { identities: [{ role: "owner" }, { role: "backup" }] },
        AUTH,
      );
      expect(updated.signers).toHaveLength(2);

      const signed = await client.signTransaction(
        { address: ADDRESS, signingAddress: OTHER_ADDRESS, transaction: "AAAA-unsigned" },
        AUTH,
      );
      expect(signed.transaction).toBe("AAAA-signed");

      await expect(client.deleteAccount(ADDRESS, AUTH)).resolves.toBeUndefined();

      expect(http.requests.map((r) => r.method)).toEqual([
        "POST",
        "GET",
        "PUT",
        "POST",
        "DELETE",
      ]);
      expect(new Set(http.requests.map((r) => r.headers["Authorization"]))).toEqual(
        new Set([`Bearer ${AUTH.token}`]),
      );
    });
  });
});
