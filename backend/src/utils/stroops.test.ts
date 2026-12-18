import { describe, expect, it } from '@jest/globals';
import {
  amountToStroops,
  stroopsToAmount,
  MAX_STROOPS,
  MIN_STROOPS,
} from './stroops';

/**
 * Property-based tests for stroops conversion utilities.
 *
 * Rounding bugs move money, so we assert:
 *  - round-trip: stroopsToAmount(amountToStroops(x)) === x for valid inputs
 *  - boundary values: max/min representable amounts convert without overflow
 *  - invalid strings: rejected with a thrown error rather than silently coerced
 */

describe('stroops utils', () => {
  describe('round-trip property', () => {
    it('holds for random valid amounts', () => {
      // Deterministic PRNG so failures are reproducible in CI.
      let seed = 0x2f6e2b1;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 0xffffffff;
      };

      for (let i = 0; i < 500; i++) {
        // Generate amounts with up to 7 decimal places (Stellar precision).
        const whole = Math.floor(rand() * 1_000_000);
        const frac = Math.floor(rand() * 10_000_000);
        const amount = `${whole}.${String(frac).padStart(7, '0')}`;

        const stroops = amountToStroops(amount);
        const back = stroopsToAmount(stroops);

        expect(back).toBe(amount);
      }
    });

    it('holds for integer amounts', () => {
      for (const amount of ['0', '1', '42', '1000000']) {
        expect(stroopsToAmount(amountToStroops(amount))).toBe(amount);
      }
    });
  });

  describe('max/min values', () => {
    it('converts the maximum representable amount', () => {
      const maxAmount = stroopsToAmount(MAX_STROOPS);
      expect(amountToStroops(maxAmount)).toBe(MAX_STROOPS);
    });

    it('converts the minimum representable amount', () => {
      const minAmount = stroopsToAmount(MIN_STROOPS);
      expect(amountToStroops(minAmount)).toBe(MIN_STROOPS);
    });

    it('rejects amounts above the maximum', () => {
      const tooBig = `${BigInt(MAX_STROOPS) + 1n}`;
      expect(() => amountToStroops(tooBig)).toThrow();
    });
  });

  describe('invalid strings', () => {
    const invalid = [
      '',
      'abc',
      '1.2.3',
      '1,000',
      ' 1',
      '1 ',
      '-1',
      '1e5',
      'NaN',
      'Infinity',
      '.',
      '1.',
      '.1',
    ];

    it.each(invalid)('rejects %p', (input) => {
      expect(() => amountToStroops(input)).toThrow();
    });

    it('rejects more than 7 decimal places', () => {
      expect(() => amountToStroops('0.00000001')).toThrow();
    });
  });
});
