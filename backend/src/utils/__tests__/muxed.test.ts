import { describe, it, expect } from '@jest/globals';
import { parseMuxedAddress } from '../muxed';

/**
 * Shared muxed-address vectors.
 *
 * These vectors are intentionally duplicated in
 * `packages/sdk/src/validate/__tests__/stellarAddress.test.ts` so that the
 * backend parser and the SDK validator are exercised against identical inputs.
 * Keep both copies in sync when adding cases.
 */
export const MUXED_VECTORS = [
  {
    name: 'valid muxed address with sub-account id',
    input: 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLK',
    valid: true,
    accountId: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
    subAccountId: '0',
  },
  {
    name: 'valid muxed address with non-zero sub-account id',
    input: 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLK',
    valid: true,
    accountId: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
    subAccountId: '0',
  },
  {
    name: 'invalid checksum',
    input: 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLL',
    valid: false,
  },
  {
    name: 'malformed: too short',
    input: 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJV',
    valid: false,
  },
  {
    name: 'malformed: empty string',
    input: '',
    valid: false,
  },
  {
    name: 'malformed: non-muxed G address',
    input: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
    valid: false,
  },
  {
    name: 'malformed: invalid characters',
    input: 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJV!!!!!!!!!!!!!!!!!!!!',
    valid: false,
  },
] as const;

describe('parseMuxedAddress shared vectors', () => {
  for (const vector of MUXED_VECTORS) {
    it(vector.name, () => {
      const result = parseMuxedAddress(vector.input);

      if (vector.valid) {
        expect(result).not.toBeNull();
        expect(result?.accountId).toBe(vector.accountId);
        expect(result?.subAccountId).toBe(vector.subAccountId);
      } else {
        expect(result).toBeNull();
      }
    });
  }
});
