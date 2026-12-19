/**
 * Tests for /api/v1/me/email (issue #429)
 *
 * email.ts manages POST, POST /verify, GET, PUT, and DELETE for email
 * notification settings. All service calls and DB interactions are mocked.
 */

import express from "express";
import request from "supertest";
import { errorHandler } from "../../src/middleware/errorHandler";

jest.mock("../../src/middleware/jwtAuth", () => ({
  jwtAuth: (req: any, _res: any, next: any) => {
    req.user = { sub: req.header("x-test-sub") ?? "test-account" };
    req.locale = "en";
    next();
  },
}));

jest.mock("../../src/db", () => ({
  withAccountContext: async (_account: string, fn: (tx: unknown) => unknown) => fn({}),
}));

const mockSendVerificationEmail = jest.fn();
const mockVerifyToken = jest.fn();
const mockGetEmailStatus = jest.fn();
const mockRequestEmailChange = jest.fn();
const mockRemoveEmail = jest.fn();

jest.mock("../../src/services/emailVerification", () => ({
  sendVerificationEmail: (...args: unknown[]) => mockSendVerificationEmail(...args),
  verifyToken: (...args: unknown[]) => mockVerifyToken(...args),
  getEmailStatus: (...args: unknown[]) => mockGetEmailStatus(...args),
  requestEmailChange: (...args: unknown[]) => mockRequestEmailChange(...args),
  removeEmail: (...args: unknown[]) => mockRemoveEmail(...args),
}));

import { emailRouter } from "../../src/routes/email";

const ACCOUNT = "G".padEnd(56, "B");
const auth = { "x-test-sub": ACCOUNT };

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/me/email", emailRouter);
  app.use(errorHandler);
  return app;
}

describe("POST /api/v1/me/email", () => {
  beforeEach(() => jest.clearAllMocks());

  it("sends a verification email and returns 202", async () => {
    mockSendVerificationEmail.mockResolvedValue(undefined);
    const res = await request(buildApp())
      .post("/api/v1/me/email")
      .set(auth)
      .send({ email: "user@example.com" })
      .expect(202);
    expect(res.body.message).toMatch(/verification email sent/i);
    expect(mockSendVerificationEmail).toHaveBeenCalledWith(
      ACCOUNT, "user@example.com", "en", {}
    );
  });

  it("returns 400 for an invalid email address", async () => {
    const res = await request(buildApp())
      .post("/api/v1/me/email")
      .set(auth)
      .send({ email: "not-an-email" })
      .expect(400);
    expect(res.body.error).toBeDefined();
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  it("returns 400 when email field is missing", async () => {
    await request(buildApp())
      .post("/api/v1/me/email")
      .set(auth)
      .send({})
      .expect(400);
  });

  it("returns 401 without authentication", async () => {
    jest.resetModules();
    const { emailRouter: realRouter } = require("../../src/routes/email");
    const app2 = express();
    app2.use(express.json());
    app2.use("/api/v1/me/email", realRouter);
    app2.use(errorHandler);
    await request(app2).post("/api/v1/me/email").send({ email: "a@b.com" }).expect(401);
  });
});

describe("POST /api/v1/me/email/verify", () => {
  beforeEach(() => jest.clearAllMocks());

  it("verifies a token and returns the email", async () => {
    mockVerifyToken.mockResolvedValue({ email: "user@example.com" });
    const res = await request(buildApp())
      .post("/api/v1/me/email/verify")
      .set(auth)
      .send({ token: "abc123token" })
      .expect(200);
    expect(res.body.email).toBe("user@example.com");
    expect(res.body.message).toMatch(/verified successfully/i);
  });

  it("returns 400 when token is missing", async () => {
    await request(buildApp())
      .post("/api/v1/me/email/verify")
      .set(auth)
      .send({})
      .expect(400);
    expect(mockVerifyToken).not.toHaveBeenCalled();
  });

  it("propagates service errors through the error handler", async () => {
    const { AppError } = require("../../src/errors/appError");
    mockVerifyToken.mockRejectedValue(
      new AppError("Token expired", { code: "EMAIL_TOKEN_EXPIRED", status: 410 })
    );
    const res = await request(buildApp())
      .post("/api/v1/me/email/verify")
      .set(auth)
      .send({ token: "expired-token" })
      .expect(410);
    expect(res.body.error.code).toBe("EMAIL_TOKEN_EXPIRED");
  });
});

describe("GET /api/v1/me/email", () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns the email status", async () => {
    mockGetEmailStatus.mockResolvedValue({ email: "user@example.com", verified: true });
    const res = await request(buildApp())
      .get("/api/v1/me/email")
      .set(auth)
      .expect(200);
    expect(res.body.email).toBe("user@example.com");
    expect(res.body.verified).toBe(true);
  });

  it("returns null when no email is on file", async () => {
    mockGetEmailStatus.mockResolvedValue({ email: null, verified: false });
    const res = await request(buildApp())
      .get("/api/v1/me/email")
      .set(auth)
      .expect(200);
    expect(res.body.email).toBeNull();
  });
});

describe("PUT /api/v1/me/email", () => {
  beforeEach(() => jest.clearAllMocks());

  it("initiates an email change and returns 202 with pendingEmail", async () => {
    mockRequestEmailChange.mockResolvedValue({ pendingEmail: "new@example.com" });
    const res = await request(buildApp())
      .put("/api/v1/me/email")
      .set(auth)
      .send({ email: "new@example.com" })
      .expect(202);
    expect(res.body.pendingEmail).toBe("new@example.com");
    expect(res.body.message).toMatch(/verification email sent/i);
  });

  it("returns 400 for an invalid email", async () => {
    const res = await request(buildApp())
      .put("/api/v1/me/email")
      .set(auth)
      .send({ email: "bad-email" })
      .expect(400);
    expect(res.body.error).toBeDefined();
    expect(mockRequestEmailChange).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/v1/me/email", () => {
  beforeEach(() => jest.clearAllMocks());

  it("removes the email and returns confirmation", async () => {
    mockRemoveEmail.mockResolvedValue(true);
    const res = await request(buildApp())
      .delete("/api/v1/me/email")
      .set(auth)
      .expect(200);
    expect(res.body.message).toMatch(/removed/i);
    expect(res.body.email).toBeNull();
  });

  it("returns 404 when no email is on file", async () => {
    mockRemoveEmail.mockResolvedValue(false);
    const res = await request(buildApp())
      .delete("/api/v1/me/email")
      .set(auth)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });
});
