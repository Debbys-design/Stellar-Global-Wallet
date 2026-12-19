import jwt from 'jsonwebtoken';
import {
  signAccessToken,
  verifyAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../jwt';
import { getKeyPair, getPublicKey, rotateKeys } from '../jwtKeys';

describe('JWT utils negative tests', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.JWT_SECRET = 'test-secret-value';
    process.env.JWT_ACCESS_EXPIRES_IN = '15m';
    process.env.JWT_REFRESH_EXPIRES_IN = '7d';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('alg: none rejection', () => {
    it('rejects an unsigned token with alg none', () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(
        JSON.stringify({ sub: 'user-1', type: 'access', iat: Math.floor(Date.now() / 1000) })
      ).toString('base64url');
      const token = `${header}.${payload}.`;

      expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects alg none even when a signature segment is present', () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(
        JSON.stringify({ sub: 'user-1', type: 'access', iat: Math.floor(Date.now() / 1000) })
      ).toString('base64url');
      const token = `${header}.${payload}.ZmFrZQ`;

      expect(() => verifyAccessToken(token)).toThrow();
    });
  });

  describe('HS/RS algorithm confusion', () => {
    it('rejects an RS256 token signed with the public key as an HMAC secret', () => {
      const { publicKey } = getKeyPair();
      const token = jwt.sign({ sub: 'user-1', type: 'access' }, publicKey, {
        algorithm: 'RS256',
        expiresIn: '15m',
      });

      expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an HS256 token when verification expects RS256', () => {
      const token = jwt.sign({ sub: 'user-1', type: 'access' }, 'attacker-secret', {
        algorithm: 'HS256',
        expiresIn: '15m',
      });

      expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token signed with a mismatched key', () => {
      const token = jwt.sign({ sub: 'user-1', type: 'access' }, 'wrong-secret', {
        algorithm: 'HS256',
        expiresIn: '15m',
      });

      expect(() => verifyAccessToken(token)).toThrow();
    });
  });

  describe('unknown kid handling', () => {
    it('rejects a token whose kid is not in the key set', () => {
      const token = jwt.sign({ sub: 'user-1', type: 'access' }, 'test-secret-value', {
        algorithm: 'HS256',
        expiresIn: '15m',
        keyid: 'unknown-kid',
      });

      expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects a token with a kid after key rotation removes the old key', () => {
      const { kid } = getKeyPair();
      const token = jwt.sign({ sub: 'user-1', type: 'access' }, 'test-secret-value', {
        algorithm: 'HS256',
        expiresIn: '15m',
        keyid: kid,
      });

      rotateKeys();

      expect(() => verifyAccessToken(token)).toThrow();
    });
  });

  describe('expired tokens', () => {
    it('rejects an expired access token', () => {
      const token = jwt.sign(
        { sub: 'user-1', type: 'access', iat: Math.floor(Date.now() / 1000) - 3600 },
        'test-secret-value',
        { algorithm: 'HS256', expiresIn: '-1s' }
      );

      expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an expired refresh token', () => {
      const token = jwt.sign(
        { sub: 'user-1', type: 'refresh', iat: Math.floor(Date.now() / 1000) - 3600 },
        'test-secret-value',
        { algorithm: 'HS256', expiresIn: '-1s' }
      );

      expect(() => verifyRefreshToken(token)).toThrow();
    });
  });

  describe('token type confusion', () => {
    it('rejects a refresh token presented as an access token', () => {
      const token = signRefreshToken({ sub: 'user-1' });

      expect(() => verifyAccessToken(token)).toThrow();
    });

    it('rejects an access token presented as a refresh token', () => {
      const token = signAccessToken({ sub: 'user-1' });

      expect(() => verifyRefreshToken(token)).toThrow();
    });
  });

  describe('valid tokens still verify', () => {
    it('verifies a freshly signed access token', () => {
      const token = signAccessToken({ sub: 'user-1' });
      const decoded = verifyAccessToken(token);

      expect(decoded.sub).toBe('user-1');
    });

    it('verifies a freshly signed refresh token', () => {
      const token = signRefreshToken({ sub: 'user-1' });
      const decoded = verifyRefreshToken(token);

      expect(decoded.sub).toBe('user-1');
    });
  });
});
