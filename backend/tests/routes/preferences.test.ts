/**
 * Tests for GET/PUT /api/v1/me/preferences (issue #431)
 *
 * preferences.ts reads and writes user preferences through an injected
 * PreferencesStore, so tests use an in-memory stub and never touch Postgres.
 */

import express from "express";
import request from "supertest";
import { createPreferencesRouter, PreferencesStore, Preferences } from "../../src/routes/preferences";
import { errorHandler } from "../../src/middleware/errorHandler";

jest.mock("../../src/middleware/jwtAuth", () => ({
  jwtAuth: (req: any, _res: any, next: any) => {
    req.user = { sub: req.header("x-test-sub") ?? "default-account" };
    next();
  },
}));

const ACCOUNT = "G".padEnd(56, "A");
const auth = { "x-test-sub": ACCOUNT };

class MemoryPreferencesStore implements PreferencesStore {
  private data = new Map<string, Preferences>();

  async get(account: string): Promise<Preferences> {
    return this.data.get(account) ?? {};
  }

  async merge(account: string, patch: Preferences): Promise<Preferences> {
    const current = this.data.get(account) ?? {};
    const merged = { ...current, ...patch } as Preferences;
    this.data.set(account, merged);
    return merged;
  }
}

function buildApp(store = new MemoryPreferencesStore()) {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/me/preferences", createPreferencesRouter(store));
  app.use(errorHandler);
  return { app, store };
}

describe("GET /api/v1/me/preferences", () => {
  it("returns an empty object when no preferences are stored", async () => {
    const { app } = buildApp();
    const res = await request(app).get("/api/v1/me/preferences").set(auth).expect(200);
    expect(res.body).toEqual({ preferences: {} });
  });

  it("returns stored preferences", async () => {
    const store = new MemoryPreferencesStore();
    await store.merge(ACCOUNT, { currency: "EUR", language: "fr" });
    const { app } = buildApp(store);
    const res = await request(app).get("/api/v1/me/preferences").set(auth).expect(200);
    expect(res.body.preferences.currency).toBe("EUR");
    expect(res.body.preferences.language).toBe("fr");
  });

  it("returns 401 without authentication", async () => {
    jest.resetModules();
    const { createPreferencesRouter: realCreate } = require("../../src/routes/preferences");
    const app2 = express();
    app2.use(express.json());
    app2.use("/api/v1/me/preferences", realCreate(new MemoryPreferencesStore()));
    app2.use(errorHandler);
    await request(app2).get("/api/v1/me/preferences").expect(401);
  });
});

describe("PUT /api/v1/me/preferences", () => {
  it("saves and returns updated preferences", async () => {
    const { app } = buildApp();
    const payload: Preferences = { currency: "USD", language: "en" };
    const res = await request(app)
      .put("/api/v1/me/preferences")
      .set(auth)
      .send(payload)
      .expect(200);
    expect(res.body.preferences.currency).toBe("USD");
    expect(res.body.preferences.language).toBe("en");
  });

  it("merges patch into existing preferences", async () => {
    const { app, store } = buildApp();
    await store.merge(ACCOUNT, { currency: "EUR", language: "fr" });

    const res = await request(app)
      .put("/api/v1/me/preferences")
      .set(auth)
      .send({ currency: "GBP" })
      .expect(200);

    expect(res.body.preferences.currency).toBe("GBP");
    expect(res.body.preferences.language).toBe("fr");
  });

  it("accepts a valid notifications object", async () => {
    const { app } = buildApp();
    const res = await request(app)
      .put("/api/v1/me/preferences")
      .set(auth)
      .send({ notifications: { email: true, push: false } })
      .expect(200);
    expect(res.body.preferences.notifications.email).toBe(true);
    expect(res.body.preferences.notifications.push).toBe(false);
  });

  it("accepts a hiddenAssets array", async () => {
    const { app } = buildApp();
    const hiddenAssets = ["USDC:GABC...", "XLM"];
    const res = await request(app)
      .put("/api/v1/me/preferences")
      .set(auth)
      .send({ hiddenAssets })
      .expect(200);
    expect(res.body.preferences.hiddenAssets).toEqual(hiddenAssets);
  });

  it("rejects unknown preference keys (strict schema)", async () => {
    const { app } = buildApp();
    const res = await request(app)
      .put("/api/v1/me/preferences")
      .set(auth)
      .send({ unknownKey: "value" })
      .expect(400);
    expect(res.body.error).toBeDefined();
  });

  it("rejects a currency that is too long", async () => {
    const { app } = buildApp();
    const res = await request(app)
      .put("/api/v1/me/preferences")
      .set(auth)
      .send({ currency: "X".repeat(17) })
      .expect(400);
    expect(res.body.error).toBeDefined();
  });

  it("rejects unknown keys nested inside notifications (strict)", async () => {
    const { app } = buildApp();
    const res = await request(app)
      .put("/api/v1/me/preferences")
      .set(auth)
      .send({ notifications: { sms: true } })
      .expect(400);
    expect(res.body.error).toBeDefined();
  });

  it("returns 401 without authentication", async () => {
    jest.resetModules();
    const { createPreferencesRouter: realCreate } = require("../../src/routes/preferences");
    const app2 = express();
    app2.use(express.json());
    app2.use("/api/v1/me/preferences", realCreate(new MemoryPreferencesStore()));
    app2.use(errorHandler);
    await request(app2).put("/api/v1/me/preferences").send({ currency: "USD" }).expect(401);
  });
});
