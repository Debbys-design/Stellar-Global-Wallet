/**
 * Tests for GET /api/v1/flags (issue #430)
 *
 * flags.ts is unauthenticated by design — clients check feature flags before
 * the user has signed in. Tests verify the response shape, that defaults are
 * present, and that FEATURE_FLAGS env overrides are respected.
 */

import express from "express";
import request from "supertest";
import { errorHandler } from "../../src/middleware/errorHandler";
import { DEFAULT_FEATURE_FLAGS } from "../../src/services/featureFlags";

function buildApp(featureFlagsEnv?: string) {
  jest.resetModules();
  jest.doMock("../../src/config", () => ({
    config: { FEATURE_FLAGS: featureFlagsEnv },
  }));
  const { flagsRouter } = require("../../src/routes/flags") as typeof import("../../src/routes/flags");
  const app = express();
  app.use("/api/v1/flags", flagsRouter);
  app.use(errorHandler);
  return app;
}

describe("GET /api/v1/flags", () => {
  afterEach(() => jest.resetModules());

  it("returns 200 with a flags object", async () => {
    const app = buildApp();
    const res = await request(app).get("/api/v1/flags").expect(200);
    expect(res.body).toHaveProperty("flags");
    expect(typeof res.body.flags).toBe("object");
  });

  it("returns all default flag keys", async () => {
    const app = buildApp();
    const res = await request(app).get("/api/v1/flags").expect(200);
    for (const key of Object.keys(DEFAULT_FEATURE_FLAGS)) {
      expect(res.body.flags).toHaveProperty(key);
      expect(typeof res.body.flags[key]).toBe("boolean");
    }
  });

  it("default flags match DEFAULT_FEATURE_FLAGS when no env override is set", async () => {
    const app = buildApp(undefined);
    const res = await request(app).get("/api/v1/flags").expect(200);
    expect(res.body.flags).toEqual(DEFAULT_FEATURE_FLAGS);
  });

  it("applies a valid env override (disable multisig)", async () => {
    const app = buildApp("multisig:false");
    const res = await request(app).get("/api/v1/flags").expect(200);
    expect(res.body.flags.multisig).toBe(false);
    // other flags stay at defaults
    expect(res.body.flags.feeBump).toBe(DEFAULT_FEATURE_FLAGS.feeBump);
  });

  it("applies multiple overrides at once", async () => {
    const app = buildApp("multisig:false,feeBump:false");
    const res = await request(app).get("/api/v1/flags").expect(200);
    expect(res.body.flags.multisig).toBe(false);
    expect(res.body.flags.feeBump).toBe(false);
    expect(res.body.flags.pathPayments).toBe(DEFAULT_FEATURE_FLAGS.pathPayments);
  });

  it("ignores unknown flag names in the env override", async () => {
    const app = buildApp("nonExistentFlag:true");
    const res = await request(app).get("/api/v1/flags").expect(200);
    expect(res.body.flags).not.toHaveProperty("nonExistentFlag");
    expect(res.body.flags).toEqual(DEFAULT_FEATURE_FLAGS);
  });

  it("does not require authentication", async () => {
    const app = buildApp();
    // No Authorization header — must still succeed
    await request(app).get("/api/v1/flags").expect(200);
  });
});
