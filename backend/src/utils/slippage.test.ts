import { computeMinAmount, computeMaxAmount, MAX_SLIPPAGE_BPS } from './slippage';

describe('slippage utils', () => {
  describe('bounds', () => {
    it('rejects slippage above the configured maximum', () => {
      expect(() => computeMinAmount('1000', MAX_SLIPPAGE_BPS + 1)).toThrow();
      expect(() => computeMaxAmount('1000', MAX_SLIPPAGE_BPS + 1)).toThrow();
    });

    it('rejects 100% slippage (10000 bps), which would accept zero', () => {
      expect(() => computeMinAmount('1000', 10000)).toThrow();
      expect(() => computeMaxAmount('1000', 10000)).toThrow();
    });

    it('rejects negative slippage', () => {
      expect(() => computeMinAmount('1000', -1)).toThrow();
      expect(() => computeMaxAmount('1000', -1)).toThrow();
    });

    it('rejects non-finite slippage values', () => {
      expect(() => computeMinAmount('1000', Number.NaN)).toThrow();
      expect(() => computeMinAmount('1000', Number.POSITIVE_INFINITY)).toThrow();
      expect(() => computeMaxAmount('1000', Number.NaN)).toThrow();
      expect(() => computeMaxAmount('1000', Number.POSITIVE_INFINITY)).toThrow();
    });

    it('accepts slippage at the configured maximum', () => {
      expect(() => computeMinAmount('1000', MAX_SLIPPAGE_BPS)).not.toThrow();
      expect(() => computeMaxAmount('1000', MAX_SLIPPAGE_BPS)).not.toThrow();
    });

    it('accepts zero slippage', () => {
      expect(computeMinAmount('1000', 0)).toBe('1000');
      expect(computeMaxAmount('1000', 0)).toBe('1000');
    });
  });
});
