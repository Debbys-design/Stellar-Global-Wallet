import { describe, expect, it } from '@jest/globals';
import { validateConfig, formatConfigSummary } from './config';

describe('config startup validation', () => {
  it('reports unknown prefixed environment variables', () => {
    const result = validateConfig({
      PORT: '4000',
      STELLAR_NETWORK: 'testnet',
      STELLAR_NETWROK: 'testnet',
    });

    expect(result.unknownVars).toContain('STELLAR_NETWROK');
    expect(result.errors.join('\n')).toContain('STELLAR_NETWROK');
  });

  it('redacts sensitive values in the startup summary', () => {
    const summary = formatConfigSummary({
      PORT: '4000',
      STELLAR_NETWORK: 'testnet',
      JWT_SECRET: 'super-secret-value',
      DATABASE_URL: 'postgres://user:password@localhost:5432/wallet',
    });

    expect(summary).toContain('PORT=4000');
    expect(summary).toContain('STELLAR_NETWORK=testnet');
    expect(summary).toContain('JWT_SECRET=[REDACTED]');
    expect(summary).toContain('DATABASE_URL=[REDACTED]');
    expect(summary).not.toContain('super-secret-value');
    expect(summary).not.toContain('password');
  });
});
