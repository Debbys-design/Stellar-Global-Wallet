/**
 * Unit tests for the outgoing-payment risk engine (#386).
 *
 * The clock and hash seams are injectable ports, so scoring, velocity
 * windows, and recovery-window behaviour are verified deterministically
 * without any Horizon, Soroban RPC, or Postgres dependency.
 */

import {
  assessRisk,
  recordBuild,
  recordRecoveryOrLimitChange,
  resetRiskState,
  pseudonymize,
  SystemHashProvider,
  SystemTimestampProvider,
  TimestampProvider,
  HashProvider,
  RiskConfig,
  RiskInput,
  RiskReason,
} from "../src/services/riskEngine";

// ---------------------------------------------------------------------------
// Test doubles for the injectable ports
// ---------------------------------------------------------------------------

class MockClock implements TimestampProvider {
  private current: number;
  private offset = 0;

  constructor(start: number) {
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

class MockHash implements HashProvider {
  private readonly mapping = new Map<string, string>();
  private counter = 0;

  hash(value: string): string {
    let key = this.mapping.get(value);
    if (key === undefined) {
      key = `hash_${this.counter++}`;
      this.mapping.set(value, key);
    }
    return key;
  }

  reset(): void {
    this.mapping.clear();
    this.counter = 0;
  }
}

class ThrowingHash implements HashProvider {
  hash(): string {
    throw new Error("hash port failure");
  }
}

class ThrowingClock implements TimestampProvider {
  now(): number {
    throw new Error("clock port failure");
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BASE_TIME = 1_704_067_200_000; // 2024-01-01T00:00:00Z
const ACCOUNT = "G" + "A".repeat(55);
const DEVICE = "device-123";
const DESTINATION = "G" + "B".repeat(55);

const CONFIG: RiskConfig = {
  stepUpThreshold: 60,
  velocityMaxCount: 5,
  velocityWindowMs: 10 * 60 * 1000, // 10 minutes
  unusualAmountThreshold: "10000000000", // 1000 XLM in stroops
  recoveryWindowMs: 24 * 60 * 60 * 1000, // 24 hours
};

const fullInput = (overrides: Partial<RiskInput> = {}): RiskInput => ({
  account: ACCOUNT,
  deviceId: DEVICE,
  destination: DESTINATION,
  amount: "1000000", // well below the unusual threshold
  ...overrides,
});

const signalsOf = (reasons: RiskReason[]): string[] => reasons.map((r) => r.signal);

/** Seed a known destination (and nothing else) for the account under test. */
const seedKnownDestination = (
  clock: MockClock,
  hash: MockHash,
  destination: string = DESTINATION,
): void => {
  recordBuild(
    { account: ACCOUNT, destination, amount: "1" },
    CONFIG,
    clock,
    hash,
  );
};

beforeEach(() => {
  resetRiskState();
});

describe("risk engine (#386)", () => {
  describe("assessRisk", () => {
    it("scores a completely unknown device and destination", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();

      const assessment = assessRisk(fullInput(), CONFIG, clock, hash);

      expect(signalsOf(assessment.reasons)).toEqual(["new_device", "new_destination"]);
      expect(assessment.score).toBe(45); // 25 + 20
      expect(assessment.level).toBe("medium");
      expect(assessment.stepUpRequired).toBe(false);
    });

    it("stops flagging the device and destination once a build is recorded", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();

      recordBuild(fullInput(), CONFIG, clock, hash);
      const assessment = assessRisk(fullInput(), CONFIG, clock, hash);

      expect(assessment.reasons).toEqual([]);
      expect(assessment.score).toBe(0);
      expect(assessment.level).toBe("low");
      expect(assessment.stepUpRequired).toBe(false);
    });

    it("isolates the new_device signal", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();
      seedKnownDestination(clock, hash);

      const assessment = assessRisk(fullInput(), CONFIG, clock, hash);

      expect(signalsOf(assessment.reasons)).toEqual(["new_device"]);
      expect(assessment.score).toBe(25);
      expect(assessment.level).toBe("low");
    });

    it("omits the device signal when no deviceId is supplied", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();

      const assessment = assessRisk(fullInput({ deviceId: undefined }), CONFIG, clock, hash);

      expect(signalsOf(assessment.reasons)).toEqual(["new_destination"]);
      expect(assessment.score).toBe(20);
    });

    it("isolates the new_destination signal for a second destination", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();
      const otherDestination = "G" + "C".repeat(55);
      seedKnownDestination(clock, hash);

      const assessment = assessRisk(
        fullInput({ deviceId: undefined, destination: otherDestination }),
        CONFIG,
        clock,
        hash,
      );

      expect(signalsOf(assessment.reasons)).toEqual(["new_destination"]);
      expect(assessment.score).toBe(20);
    });

    describe("velocity", () => {
      it("flags velocity once builds reach the configured maximum", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();

        for (let i = 0; i < CONFIG.velocityMaxCount; i++) {
          recordBuild(fullInput(), CONFIG, clock, hash);
        }

        const assessment = assessRisk(fullInput(), CONFIG, clock, hash);

        expect(signalsOf(assessment.reasons)).toEqual(["velocity"]);
        expect(assessment.score).toBe(30);
        expect(assessment.level).toBe("medium");
        expect(assessment.reasons[0].detail).toBe("5 builds in the last 10m");
      });

      it("stays silent one build below the velocity maximum", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();

        for (let i = 0; i < CONFIG.velocityMaxCount - 1; i++) {
          recordBuild(fullInput(), CONFIG, clock, hash);
        }

        const assessment = assessRisk(fullInput(), CONFIG, clock, hash);
        expect(signalsOf(assessment.reasons)).toEqual([]);
        expect(assessment.score).toBe(0);
      });

      it("forgets builds once the velocity window has elapsed", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        const tightConfig: RiskConfig = {
          ...CONFIG,
          velocityMaxCount: 2,
          velocityWindowMs: 60 * 1000, // 1 minute
        };

        for (let i = 0; i < 2; i++) {
          recordBuild(fullInput(), tightConfig, clock, hash);
        }
        expect(signalsOf(assessRisk(fullInput(), tightConfig, clock, hash).reasons)).toEqual([
          "velocity",
        ]);

        clock.advance(60_001);
        const assessment = assessRisk(fullInput(), tightConfig, clock, hash);
        expect(signalsOf(assessment.reasons)).toEqual([]);
      });
    });

    describe("unusual amounts", () => {
      it("flags amounts strictly above the threshold", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        seedKnownDestination(clock, hash);
        const config: RiskConfig = { ...CONFIG, unusualAmountThreshold: "1000000000" };

        const above = assessRisk(
          fullInput({ deviceId: undefined, amount: "1000000001" }),
          config,
          clock,
          hash,
        );
        expect(signalsOf(above.reasons)).toEqual(["unusual_amount"]);
        expect(above.score).toBe(15);

        const atThreshold = assessRisk(
          fullInput({ deviceId: undefined, amount: "1000000000" }),
          config,
          clock,
          hash,
        );
        expect(signalsOf(atThreshold.reasons)).toEqual([]);
      });

      it("ignores malformed amounts rather than throwing", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        seedKnownDestination(clock, hash);

        const assessment = assessRisk(
          fullInput({ deviceId: undefined, amount: "not-a-number" }),
          CONFIG,
          clock,
          hash,
        );
        expect(signalsOf(assessment.reasons)).toEqual([]);
      });

      it("never treats a zero amount as unusual", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        seedKnownDestination(clock, hash);

        const assessment = assessRisk(
          fullInput({ deviceId: undefined, amount: "0" }),
          CONFIG,
          clock,
          hash,
        );
        expect(assessment.score).toBe(0);
      });
    });

    describe("recent recovery or limit change", () => {
      it("raises risk inside the recovery window", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        seedKnownDestination(clock, hash);
        recordRecoveryOrLimitChange(ACCOUNT, clock, hash);

        const assessment = assessRisk(fullInput({ deviceId: undefined }), CONFIG, clock, hash);

        expect(signalsOf(assessment.reasons)).toEqual(["recent_recovery_or_limit_change"]);
        expect(assessment.score).toBe(20);
      });

      it("stops raising risk once the recovery window has elapsed", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        seedKnownDestination(clock, hash);

        clock.set(BASE_TIME - 25 * 60 * 60 * 1000); // 25 hours ago
        recordRecoveryOrLimitChange(ACCOUNT, clock, hash);
        clock.set(BASE_TIME);

        const assessment = assessRisk(fullInput({ deviceId: undefined }), CONFIG, clock, hash);
        expect(signalsOf(assessment.reasons)).toEqual([]);
      });

      it("honours a shortened recovery window from config", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        seedKnownDestination(clock, hash);
        const config: RiskConfig = { ...CONFIG, recoveryWindowMs: 60 * 60 * 1000 }; // 1 hour

        clock.set(BASE_TIME - 30 * 60 * 1000);
        recordRecoveryOrLimitChange(ACCOUNT, clock, hash);
        clock.set(BASE_TIME);

        const assessment = assessRisk(fullInput({ deviceId: undefined }), config, clock, hash);
        expect(signalsOf(assessment.reasons)).toEqual(["recent_recovery_or_limit_change"]);
      });
    });

    describe("aggregation and thresholds", () => {
      it("sums concurrent signals and demands step-up at the threshold", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        const config: RiskConfig = { ...CONFIG, unusualAmountThreshold: "100000000" };

        const assessment = assessRisk(fullInput({ amount: "100000001" }), config, clock, hash);

        expect(signalsOf(assessment.reasons)).toEqual([
          "new_device",
          "new_destination",
          "unusual_amount",
        ]);
        expect(assessment.score).toBe(60);
        expect(assessment.level).toBe("high");
        expect(assessment.stepUpRequired).toBe(true);
      });

      it("caps the aggregate score at 100", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        const config: RiskConfig = { ...CONFIG, unusualAmountThreshold: "1" };

        recordRecoveryOrLimitChange(ACCOUNT, clock, hash);
        for (let i = 0; i < CONFIG.velocityMaxCount; i++) {
          // Builds without a deviceId keep the final device signal live.
          recordBuild(
            fullInput({ deviceId: undefined, destination: DESTINATION }),
            config,
            clock,
            hash,
          );
        }

        // Fresh device + fresh destination + velocity + unusual + recovery.
        const assessment = assessRisk(fullInput({ amount: "999999" }), config, clock, hash);

        expect(assessment.score).toBe(100);
        expect(assessment.level).toBe("high");
        expect(assessment.stepUpRequired).toBe(true);
      });

      it("respects a custom step-up threshold", () => {
        const clock = new MockClock(BASE_TIME);
        const hash = new MockHash();
        const config: RiskConfig = { ...CONFIG, stepUpThreshold: 50 };

        const assessment = assessRisk(fullInput(), config, clock, hash);

        expect(assessment.score).toBe(45);
        expect(assessment.level).toBe("low");
        expect(assessment.stepUpRequired).toBe(false);
      });
    });
  });

  describe("recordBuild", () => {
    it("records the device and destination as known", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();

      recordBuild(fullInput(), CONFIG, clock, hash);

      const assessment = assessRisk(fullInput(), CONFIG, clock, hash);
      expect(assessment.reasons).toEqual([]);
    });

    it("skips the device entry when no deviceId is present", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();

      recordBuild(fullInput({ deviceId: undefined }), CONFIG, clock, hash);

      const assessment = assessRisk(fullInput(), CONFIG, clock, hash);
      expect(signalsOf(assessment.reasons)).toEqual(["new_device"]);
    });

    it("purges velocity entries outside the window on every build", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();
      const config: RiskConfig = {
        ...CONFIG,
        velocityMaxCount: 3,
        velocityWindowMs: 60 * 1000,
      };

      for (let i = 0; i < 3; i++) {
        recordBuild(fullInput(), config, clock, hash);
      }
      clock.advance(60_001);
      recordBuild(fullInput(), config, clock, hash);

      const assessment = assessRisk(fullInput(), config, clock, hash);
      expect(signalsOf(assessment.reasons)).toEqual([]);
    });
  });

  describe("recordRecoveryOrLimitChange", () => {
    it("stamps the recovery time through the injected clock", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();
      seedKnownDestination(clock, hash);

      clock.advance(5_000);
      recordRecoveryOrLimitChange(ACCOUNT, clock, hash);

      const assessment = assessRisk(fullInput({ deviceId: undefined }), CONFIG, clock, hash);
      expect(signalsOf(assessment.reasons)).toEqual(["recent_recovery_or_limit_change"]);
    });
  });

  describe("resetRiskState", () => {
    it("drops all previously recorded state", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();

      recordBuild(fullInput(), CONFIG, clock, hash);
      recordRecoveryOrLimitChange(ACCOUNT, clock, hash);

      resetRiskState();

      const assessment = assessRisk(fullInput(), CONFIG, clock, hash);
      expect(assessment.score).toBe(45);
      expect(signalsOf(assessment.reasons)).toEqual(["new_device", "new_destination"]);
    });
  });

  describe("pseudonymize", () => {
    it("is deterministic for identical input", () => {
      expect(pseudonymize("value")).toBe(pseudonymize("value"));
      expect(pseudonymize("value")).not.toBe(pseudonymize("other"));
    });

    it("delegates to the injected hash port", () => {
      const hash = new MockHash();
      expect(pseudonymize("value", hash)).toBe("hash_0");
      expect(pseudonymize("value", hash)).toBe("hash_0");
      expect(pseudonymize("other", hash)).toBe("hash_1");
    });

    it("keys the production HMAC with RISK_HASH_SALT when set", () => {
      const original = process.env.RISK_HASH_SALT;
      try {
        const withDefaultSalt = pseudonymize("value");
        expect(withDefaultSalt).toMatch(/^[a-f0-9]{64}$/);

        process.env.RISK_HASH_SALT = "custom-salt";
        const withCustomSalt = pseudonymize("value");

        expect(withCustomSalt).toMatch(/^[a-f0-9]{64}$/);
        expect(withCustomSalt).not.toBe(withDefaultSalt);
        expect(pseudonymize("value")).toBe(withCustomSalt);
      } finally {
        if (original === undefined) delete process.env.RISK_HASH_SALT;
        else process.env.RISK_HASH_SALT = original;
      }
    });
  });

  describe("production port implementations", () => {
    it("SystemTimestampProvider reads wall time", () => {
      const before = Date.now();
      const now = new SystemTimestampProvider().now();
      expect(now).toBeGreaterThanOrEqual(before);
      expect(now).toBeLessThanOrEqual(Date.now() + 100);
    });

    it("SystemHashProvider is deterministic and salt-sensitive", () => {
      const a = new SystemHashProvider("salt-a");
      const b = new SystemHashProvider("salt-b");

      const digest = a.hash("value");
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
      expect(a.hash("value")).toBe(digest);
      expect(b.hash("value")).not.toBe(digest);
    });
  });

  // -------------------------------------------------------------------------
  // Failure paths, one per injectable dependency
  // -------------------------------------------------------------------------

  describe("failure paths", () => {
    it("propagates hash-port failures instead of scoring on unhashed data", () => {
      const clock = new MockClock(BASE_TIME);
      expect(() => assessRisk(fullInput(), CONFIG, clock, new ThrowingHash())).toThrow(
        "hash port failure",
      );
    });

    it("propagates clock-port failures instead of scoring against stale time", () => {
      const hash = new MockHash();
      expect(() => assessRisk(fullInput(), CONFIG, new ThrowingClock(), hash)).toThrow(
        "clock port failure",
      );
    });

    it("propagates clock-port failures from recordRecoveryOrLimitChange", () => {
      const hash = new MockHash();
      expect(() =>
        recordRecoveryOrLimitChange(ACCOUNT, new ThrowingClock(), hash),
      ).toThrow("clock port failure");
    });
  });

  describe("multi-build lifecycle", () => {
    it("escalates risk as destinations and amounts change, then on velocity", () => {
      const clock = new MockClock(BASE_TIME);
      const hash = new MockHash();
      const config: RiskConfig = {
        ...CONFIG,
        stepUpThreshold: 40,
        velocityMaxCount: 3,
        unusualAmountThreshold: "1000000000",
      };

      const inputs: RiskInput[] = [
        fullInput({ destination: "G" + "C".repeat(55), amount: "500000000" }),
        fullInput({ destination: "G" + "D".repeat(55), amount: "1500000000" }),
        fullInput({ destination: "G" + "E".repeat(55), amount: "2000000000" }),
        fullInput({ destination: "G" + "F".repeat(55), amount: "10000000000" }),
      ];

      for (const input of inputs) {
        const assessment = assessRisk(input, config, clock, hash);
        if (input.destination.startsWith("G" + "C")) {
          // First build: unknown device + unknown destination = 45.
          expect(assessment.score).toBe(45);
          expect(assessment.level).toBe("high");
          expect(assessment.stepUpRequired).toBe(true);
        } else if (input.destination.startsWith("G" + "D")) {
          // Second build: known device, new destination + unusual amount = 35.
          expect(assessment.score).toBe(35);
          expect(assessment.level).toBe("medium");
          expect(assessment.stepUpRequired).toBe(false);
        }
        recordBuild(input, config, clock, hash);
      }

      const finalAssessment = assessRisk(inputs[3], config, clock, hash);
      expect(signalsOf(finalAssessment.reasons)).toEqual(["velocity", "unusual_amount"]);
      expect(finalAssessment.score).toBe(45);
      expect(finalAssessment.stepUpRequired).toBe(true);
    });
  });
});
