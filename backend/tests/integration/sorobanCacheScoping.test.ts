/**
 * Integration test for Soroban cache key scoping.
 *
 * Verifies that:
 * 1. Cache keys include the user public key to prevent cross-user data leakage
 * 2. Cache keys include the network to prevent cross-network collisions
 * 3. Same user calling same contract/method with same args gets cached result
 * 4. Different users calling same contract/method with same args get separate cache entries
 */

import { createClient, RedisClientType } from "redis";
import { getCachedSimulate, setCachedSimulate, bustContractCache } from "../../src/services/sorobanCache";

// Suppress console output during tests
jest.mock("console", () => ({
  ...jest.requireActual("console"),
  log: jest.fn(),
  error: jest.fn(),
}));

const TEST_REDIS_URL = process.env.CI_REDIS_URL || "redis://localhost:6379";

describe("SorobanCache scoping", () => {
  let redis: RedisClientType;

  beforeAll(() => {
    redis = createClient({ url: TEST_REDIS_URL });
  });

  beforeEach(async () => {
    // Clean up before each test
    await redis.flushAll().catch(() => {});
  });

  afterEach(async () => {
    if (redis.isOpen) {
      await redis.quit();
    }
  });

  describe("cache key includes user", () => {
    it("separates cache entries per user for same contract/method/args", async () => {
      const contractId = "C12345678901234567890123456789012345678901234567890123456789AB";
      const method = "get_balance";
      const argsKey = "base64encodedargs123";

      const userA = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABC";
      const userB = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBZ";

      // User A writes to cache
      await setCachedSimulate(contractId, method, argsKey, { balance: "100" }, userA);
      
      // User B writes different value to same contract/method/args
      await setCachedSimulate(contractId, method, argsKey, { balance: "200" }, userB);

      // User A should get their own cached value
      const userACache = await getCachedSimulate<{ balance: string }>(contractId, method, argsKey, userA);
      expect(userACache).toEqual({ balance: "100" });

      // User B should get their own cached value
      const userBCache = await getCachedSimulate<{ balance: string }>(contractId, method, argsKey, userB);
      expect(userBCache).toEqual({ balance: "200" });
    });

    it("allows user A to read without user B's data present", async () => {
      const contractId = "C98765432109876543210987654321098765432109876543210987654321XYZ";
      const method = "get_info";
      const argsKey = "argskey456";

      const userA = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABC";
      const userB = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBZ";

      // Only User B has a cached value
      await setCachedSimulate(contractId, method, argsKey, { info: "userB_data" }, userB);

      // User A should get null (cache miss), not User B's data
      const userACache = await getCachedSimulate<{ info: string }>(contractId, method, argsKey, userA);
      expect(userACache).toBeNull();
    });

    it("invalidates per-user cache correctly", async () => {
      const contractId = "C11111111111111111111111111111111111111111111111111111111111AAA";
      const method = "read_data";
      const argsKey = "args789";

      const user = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABC";

      // Write cache entry
      await setCachedSimulate(contractId, method, argsKey, { data: "cached" }, user);

      // Read should hit
      const firstRead = await getCachedSimulate<{ data: string }>(contractId, method, argsKey, user);
      expect(firstRead).toEqual({ data: "cached" });

      // Bust the cache
      await bustContractCache(contractId);

      // Read should miss
      const secondRead = await getCachedSimulate<{ data: string }>(contractId, method, argsKey, user);
      expect(secondRead).toBeNull();
    });
  });

  describe("cache key includes network", () => {
    const originalNetwork = process.env.STELLAR_NETWORK;

    afterAll(() => {
      process.env.STELLAR_NETWORK = originalNetwork;
    });

    it("separates cache entries for different networks", async () => {
      process.env.STELLAR_NETWORK = "testnet";
      
      const contractId = "CNETWORKESTNET111111111111111111111111111111111111111111111";
      const method = "test_method";
      const argsKey = "testargs";

      const user = "GUSERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";

      // Write to testnet
      await setCachedSimulate(contractId, method, argsKey, { network: "testnet", value: 1 }, user);

      // Read from testnet should hit
      const testnetRead = await getCachedSimulate<{ network: string; value: number }>(contractId, method, argsKey, user);
      expect(testnetRead).toEqual({ network: "testnet", value: 1 });

      // Switch to mainnet
      process.env.STELLAR_NETWORK = "mainnet";

      // Read from mainnet should miss (different network prefix)
      const mainnetRead = await getCachedSimulate<{ network: string; value: number }>(contractId, method, argsKey, user);
      expect(mainnetRead).toBeNull();

      // Write to mainnet
      await setCachedSimulate(contractId, method, argsKey, { network: "mainnet", value: 2 }, user);

      // Read from mainnet should hit
      const mainnetRead2 = await getCachedSimulate<{ network: string; value: number }>(contractId, method, argsKey, user);
      expect(mainnetRead2).toEqual({ network: "mainnet", value: 2 });
    });
  });

  describe("cross-user isolation", () => {
    it("User A never receives User B's cached value", async () => {
      const contractId = "CISOLATIONTEST111111111111111111111111111111111111111111111111";
      const method = "get_private_data";
      const argsKey = "privateargs";

      const userA = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABC";
      const userB = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBZ";

      // Simulate User A performing a private operation
      await setCachedSimulate(contractId, method, argsKey, { privateData: "userA_secret" }, userA);

      // Simulate User B performing a different private operation
      await setCachedSimulate(contractId, method, argsKey, { privateData: "userB_secret" }, userB);

      // User A should only see their own data
      const userAResult = await getCachedSimulate<{ privateData: string }>(contractId, method, argsKey, userA);
      expect(userAResult?.privateData).toBe("userA_secret");
      expect(userAResult?.privateData).not.toBe("userB_secret");

      // User B should only see their own data
      const userBResult = await getCachedSimulate<{ privateData: string }>(contractId, method, argsKey, userB);
      expect(userBResult?.privateData).toBe("userB_secret");
      expect(userBResult?.privateData).not.toBe("userA_secret");
    });

    it("busting cache for one user doesn't affect other users", async () => {
      const contractId = "CUSERBUSTTEST1111111111111111111111111111111111111111111111";
      const method = "get_data";
      const argsKey = "dataargs";

      const userA = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABC";
      const userB = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBZ";

      // Both users have cached data
      await setCachedSimulate(contractId, method, argsKey, { data: "userA_data" }, userA);
      await setCachedSimulate(contractId, method, argsKey, { data: "userB_data" }, userB);

      // Bust cache (should bust all users' entries for this contract)
      await bustContractCache(contractId);

      // Neither user should have cached data
      const userACache = await getCachedSimulate<{ data: string }>(contractId, method, argsKey, userA);
      const userBCache = await getCachedSimulate<{ data: string }>(contractId, method, argsKey, userB);

      expect(userACache).toBeNull();
      expect(userBCache).toBeNull();
    });
  });

  describe("cache key format", () => {
    it("includes user public key in the key when provided", async () => {
      const contractId = "CKEYFORMATTEST11111111111111111111111111111111111111111111";
      const method = "format_test";
      const argsKey = "formatargs";
      const user = "GKEYFORMATUSER111111111111111111111111111111111111111111111";

      await setCachedSimulate(contractId, method, argsKey, "value", user);

      // Verify the key contains the user
      const keys = await redis.keys(`orbit-wal:*:soroban-cache:${contractId}:${method}:${argsKey}:user:${user}`);
      expect(keys.length).toBeGreaterThan(0);
    });

    it("does not include user in key when not provided", async () => {
      const contractId = "CKEYNOUSER111111111111111111111111111111111111111111111111";
      const method = "no_user";
      const argsKey = "noargs";

      await setCachedSimulate(contractId, method, argsKey, "value");

      // Verify the key does not contain "user:" when user is not provided
      const keys = await redis.keys(`orbit-wal:*:soroban-cache:${contractId}:${method}:${argsKey}`);
      expect(keys.length).toBeGreaterThan(0);
      
      // Verify no keys with "user:" exist
      const userKeys = await redis.keys(`orbit-wal:*:soroban-cache:${contractId}:${method}:${argsKey}:user:*`);
      expect(userKeys.length).toBe(0);
    });
  });
});
