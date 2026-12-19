import jwt from "jsonwebtoken";
import { randomUUID } from "crypto";
import { createClient, RedisClientType } from "redis";
import { config } from "../config";
import { getCurrentKey, findKeyByKid } from "./jwtKeys";

export type AuthMethod = "api-key" | "sep10";

interface TokenPayload {
  sub: string;
  type: "access" | "refresh";
  auth_method?: AuthMethod;
  /** Session the token belongs to, checked against the revocation list (#200). */
  session_id?: string;
}

interface RefreshRecord {
  sub: string;
  revoked: boolean;
  sessionId: string;
  /** Carried across rotations so refreshed access tokens keep auth_method. */
  authMethod?: AuthMethod;
}

/**
 * Metadata captured when a refresh token (and therefore a session) is
 * created. `ipHash` is a hash of the client IP, never the raw address, so
 * the session listing can show "where" without storing PII (issue #37).
 */
export interface SessionMetadata {
  userAgent?: string;
  ipHash?: string;
  /** How the session was established; set when the session is created. */
  authMethod?: AuthMethod;
}

/**
 * A first-class session record as exposed to clients via
 * `GET /auth/sessions`. `id` is the session id (not the refresh token),
 * so it is safe to return to the client and to use in
 * `DELETE /auth/sessions/:id`.
 */
export interface SessionInfo {
  id: string;
  userAgent: string | null;
  ipHash: string | null;
  createdAt: string;
  lastUsedAt: string;
}

const ACCESS_EXPIRY = "15m";
const REFRESH_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_KEY_PREFIX = `orbit-wal:${config.STELLAR_NETWORK}:refresh-token:`;
const SESSION_KEY_PREFIX = `orbit-wal:${config.STELLAR_NETWORK}:session:`;
const ACCOUNT_SESSIONS_KEY_PREFIX = `orbit-wal:${config.STELLAR_NETWORK}:account-sessions:`;

export function generateAccessToken(sub: string, authMethod?: AuthMethod, sessionId?: string): string {
  const payload: TokenPayload & { session_id?: string } = { sub, type: "access" };
  if (authMethod) payload.auth_method = authMethod;
  if (sessionId) payload.session_id = sessionId;
  // Sign with the current RSA private key; embed the kid so verifiers can
  // fetch the right public key from the JWKS endpoint (#199).
  const signingKey = getCurrentKey();
  return jwt.sign(payload, signingKey.privateKey.export({ type: "pkcs8", format: "pem" }) as string, {
    algorithm: "RS256",
    expiresIn: ACCESS_EXPIRY,
    keyid: signingKey.kid,
  });
}

export function verifyAccessToken(token: string): TokenPayload {
  // Decode the header to find the kid, then pick the right public key (#199).
  const decoded = jwt.decode(token, { complete: true });
  const header = decoded?.header;
  const kid = typeof header?.kid === "string" ? header.kid : undefined;

  // Reject anything that is not explicitly RS256 before touching keys. This
  // blocks `alg: none` and HS/RS confusion (a token signed with HMAC using the
  // public key as the secret) regardless of what the header claims (#421).
  if (!header || header.alg !== "RS256") {
    throw new jwt.JsonWebTokenError("invalid algorithm");
  }

  // A kid that is present but unknown must not silently fall back to the
  // current key — that would let a token signed by a retired/foreign key be
  // accepted, or mask key-rotation mistakes (#421).
  if (kid !== undefined) {
    const key = findKeyByKid(kid);
    if (!key) {
      throw new jwt.JsonWebTokenError("unknown kid");
    }
    return jwt.verify(
      token,
      key.publicKey.export({ type: "spki", format: "pem" }) as string,
      { algorithms: ["RS256"] }
    ) as TokenPayload;
  }

  // Fallback: try the current key (handles tokens where kid header is missing).
  const currentKey = getCurrentKey();
  return jwt.verify(
    token,
    currentKey.publicKey.export({ type: "spki", format: "pem" }) as string,
    { algorithms: ["RS256"] }
  ) as TokenPayload;
}

/**
 * Redis-backed refresh-token store (issue #74). Replaces the old
 * process-local `Map` so refresh tokens survive restarts/deploys and are
 * visible to every instance sharing the same REDIS_URL — the same
 * cross-instance pattern already established by `RedisAccountLock`
 * (services/locks/redisAccountLock.ts), just applied to session state
 * instead of payment-submission locking.
 *
 * Expiry is modeled with Redis's own TTL (PX) rather than a stored
 * `expiresAt` field plus a manual sweep — Redis reclaims the key itself,
 * so there's no equivalent of the old `setInterval` sweep needed here.
 * Revocation is a `DEL`, but a `revoked` flag is still stored (write-then-
 * check) to keep provenance identical to the read-then-write shape the
 * old code had and to guard a narrow race between GET and DEL.
 *
 * Sessions (issue #37): every refresh token is now linked to a session
 * row keyed by `sessionId`. The session record holds device metadata and
 * is indexed per-account so `GET /auth/sessions` and revoke-all can find
 * every active session for a user. Revoking a session deletes its refresh
 * token, so a revoked session can never rotate again.
 */
export class RedisRefreshTokenStore {
  private connectPromise?: Promise<void>;

  constructor(private readonly client: RedisClientType) {}

  private key(token: string): string {
    return `${REFRESH_KEY_PREFIX}${token}`;
  }

  private sessionKey(sessionId: string): string {
    return `${SESSION_KEY_PREFIX}${sessionId}`;
  }

  private accountSessionsKey(sub: string): string {
    return `${ACCOUNT_SESSIONS_KEY_PREFIX}${sub}`;
  }

  private async ensureConnected(): Promise<void> {
    if (this.client.isOpen) return;
    if (!this.connectPromise) {
      // Clear the cached promise once it settles: a failed connect must not
      // be replayed to every later caller, or one Redis blip at startup
      // would break login/refresh until the process restarts.
      this.connectPromise = this.client
        .connect()
        .then(() => undefined)
        .finally(() => {
          this.connectPromise = undefined;
        });
    }
    await this.connectPromise;
  }

  private async createSession(
    sub: string,
    metadata: SessionMetadata
  ): Promise<{ sessionId: string; token: string }> {
    const sessionId = randomUUID();
    const token = randomUUID();
    const now = new Date().toISOString();
    const record: RefreshRecord = { sub, revoked: false, sessionId, authMethod: metadata.authMethod };
    const session: SessionInfo = {
      id: sessionId,
      userAgent: metadata.userAgent ?? null,
      ipHash: metadata.ipHash ?? null,
      createdAt: now,
      lastUsedAt: now,
    };

    await this.client.set(this.key(token), JSON.stringify(record), {
      PX: REFRESH_EXPIRY_MS,
    });
    await this.client.set(this.sessionKey(sessionId), JSON.stringify(session), {
      PX: REFRESH_EXPIRY_MS,
    });
    await this.client.sAdd(this.accountSessionsKey(sub), sessionId);
    await this.client.pExpire(this.accountSessionsKey(sub), REFRESH_EXPIRY_MS);

    return { sessionId, token };
  }

  async generate(sub: string, metadata: SessionMetadata = {}): Promise<string> {
    return (await this.generateSession(sub, metadata)).token;
  }

  async generateSession(
    sub: string,
    metadata: SessionMetadata = {}
  ): Promise<{ sessionId: string; token: string }> {
    await this.ensureConnected();
    return this.createSession(sub, metadata);
  }

  async rotate(
    oldToken: string,
    metadata: SessionMetadata = {}
  ): Promise<{ sub: string; token: string; sessionId: string; authMethod?: AuthMethod } | null> {
    await this.ensureConnected();
    // GETDEL consumes the token atomically: two concurrent refreshes with
    // the same token can no longer both read it before either deletes it,
    // which would mint two live sessions from one (possibly stolen) token.
    const raw = await this.client.getDel(this.key(oldToken));
    if (!raw) return null;
    const record = JSON.parse(raw) as RefreshRecord;
    if (record.revoked) return null;

    // A session that has been revoked (e.g. via revoke-all) must not be
    // able to rotate even if a stale refresh token still exists.
    const sessionRaw = await this.client.get(this.sessionKey(record.sessionId));
    if (!sessionRaw) return null;

    const token = randomUUID();
    const now = new Date().toISOString();
    const nextRecord: RefreshRecord = {
      sub: record.sub,
      revoked: false,
      sessionId: record.sessionId,
      authMethod: record.authMethod,
    };
    await this.client.set(this.key(token), JSON.stringify(nextRecord), {
      PX: REFRESH_EXPIRY_MS,
    });

    const session = JSON.parse(sessionRaw) as SessionInfo;
    co