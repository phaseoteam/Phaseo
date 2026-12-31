/**
 * JWT Validation Unit Tests
 *
 * Tests for JWT decoding, validation, and public key import
 */

import { describe, it, expect } from 'vitest';
import {
  decodeJWT,
  isJWT,
  validateClaims,
  validateOAuthToken,
  importPublicKey,
  type JWTClaims,
} from '../jwt';
import { importSigningKey, signJws, toPublicJwk } from '../jws';

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function encodeJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function makeEcToken(alg: 'ES256' | 'ES384', kid: string, headerAlg: string = alg) {
  const curve = alg === 'ES256' ? 'P-256' : 'P-384';
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: curve }, true, ['sign', 'verify']) as CryptoKeyPair;
  const privateJwk = { ...(await crypto.subtle.exportKey('jwk', pair.privateKey)), kid, alg } as JsonWebKey;
  const publicJwk = toPublicJwk(privateJwk, alg);
  const privateKey = await importSigningKey(privateJwk, alg);
  const issuer = 'https://proj.supabase.co/auth/v1';
  const now = Math.floor(Date.now() / 1000);
  const signingInput = `${encodeJson({ alg: headerAlg, typ: 'JWT', kid })}.${encodeJson({
    iss: issuer,
    aud: 'authenticated',
    exp: now + 3600,
    iat: now,
    user_id: 'user_1',
    workspace_id: 'ws_1',
    client_id: 'client_1',
  })}`;
  const signature = await signJws(signingInput, privateKey, alg);
  return { token: `${signingInput}.${base64Url(signature)}`, publicJwk, issuer };
}

describe('JWT Utilities', () => {
  describe('isJWT', () => {
    it('returns true for valid JWT format', () => {
      const validJWT = 'eyJhbGc.eyJzdWI.signature';
      expect(isJWT(validJWT)).toBe(true);
    });

    it('returns false for API key format', () => {
      const apiKey = 'phaseo_v1_sk_abc_xyz';
      expect(isJWT(apiKey)).toBe(false);
    });

    it('returns false for invalid format', () => {
      expect(isJWT('invalid')).toBe(false);
      expect(isJWT('only.two')).toBe(false);
      expect(isJWT('too.many.dots.here')).toBe(false);
    });
  });

  describe('decodeJWT', () => {
    it('decodes valid JWT', () => {
      // Sample JWT with test payload
      const header = btoa(JSON.stringify({ alg: 'RS256', kid: 'key1' }));
      const payload = btoa(JSON.stringify({
        sub: 'user123',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }));
      const jwt = `${header}.${payload}.signature`;

      const decoded = decodeJWT(jwt);

      expect(decoded).not.toBeNull();
      expect(decoded?.header.alg).toBe('RS256');
      expect(decoded?.payload.sub).toBe('user123');
    });

    it('returns null for invalid JWT', () => {
      expect(decodeJWT('invalid')).toBeNull();
      expect(decodeJWT('only.two')).toBeNull();
    });

    it('handles URL-safe base64', () => {
      const header = btoa(JSON.stringify({ alg: 'RS256' }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
      const payload = btoa(JSON.stringify({ sub: 'test' }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
      const jwt = `${header}.${payload}.sig`;

      const decoded = decodeJWT(jwt);
      expect(decoded).not.toBeNull();
    });

    it('decodes UTF-8 JSON segments', () => {
      const jwt = `${encodeJson({ alg: 'RS256', kid: 'clé-1' })}.${encodeJson({ sub: 'user-é' })}.sig`;
      const decoded = decodeJWT(jwt);
      expect(decoded?.header.kid).toBe('clé-1');
      expect(decoded?.payload.sub).toBe('user-é');
    });
  });

  describe('validateClaims', () => {
    const now = Math.floor(Date.now() / 1000);
    const expectedIssuer = 'https://project.supabase.co';

    it('validates correct claims', () => {
      const claims: Partial<JWTClaims> = {
        iss: expectedIssuer,
        sub: 'user123',
        aud: 'authenticated',
        exp: now + 3600,
        iat: now,
        user_id: 'user123',
        workspace_id: 'team456',
        client_id: 'oauth789',
      };

      const result = validateClaims(claims, expectedIssuer, 'authenticated');
      expect(result.valid).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('rejects expired token', () => {
      const claims = {
        iss: expectedIssuer,
        exp: now - 100, // Expired
        iat: now - 3700,
        user_id: 'user123',
        workspace_id: 'team456',
        client_id: 'oauth789',
      };

      const result = validateClaims(claims, expectedIssuer);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('expired');
    });

    it('rejects future issued token', () => {
      const claims = {
        iss: expectedIssuer,
        exp: now + 3600,
        iat: now + 120, // Future (beyond 60s skew)
        user_id: 'user123',
        workspace_id: 'team456',
        client_id: 'oauth789',
      };

      const result = validateClaims(claims, expectedIssuer);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('future');
    });

    it('rejects wrong issuer', () => {
      const claims = {
        iss: 'https://evil.com',
        exp: now + 3600,
        iat: now,
        user_id: 'user123',
        workspace_id: 'team456',
        client_id: 'oauth789',
      };

      const result = validateClaims(claims, expectedIssuer);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('issuer');
    });

    it('rejects wrong audience', () => {
      const claims = {
        iss: expectedIssuer,
        aud: 'wrong-audience',
        exp: now + 3600,
        iat: now,
        user_id: 'user123',
        workspace_id: 'team456',
        client_id: 'oauth789',
      };

      const result = validateClaims(claims, expectedIssuer, 'authenticated');
      expect(result.valid).toBe(false);
      expect(result.error).toContain('audience');
    });

    it('rejects missing custom claims', () => {
      const claims = {
        iss: expectedIssuer,
        exp: now + 3600,
        iat: now,
        // Missing user_id, workspace_id, client_id
      };

      const result = validateClaims(claims, expectedIssuer);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('user_id');
    });

    it('accepts array audience', () => {
      const claims = {
        iss: expectedIssuer,
        aud: ['authenticated', 'other'],
        exp: now + 3600,
        iat: now,
        user_id: 'user123',
        workspace_id: 'team456',
        client_id: 'oauth789',
      };

      const result = validateClaims(claims, expectedIssuer, 'authenticated');
      expect(result.valid).toBe(true);
    });
  });

  describe('importPublicKey', () => {
    it('imports RSA public key from JWK', async () => {
      const jwk: JsonWebKey = {
        kty: 'RSA',
        n: 'xGOr-H7A-PWZVmJU5C3Y9Y5c0ufmVVPP0pq6JrXQfzfLHPO6QK_hH5LhV1aH0',
        e: 'AQAB',
        alg: 'RS256',
        use: 'sig',
      };

      const key = await importPublicKey(jwk);
      expect(key).toBeDefined();
      expect(key.type).toBe('public');
    });

    it('throws on invalid JWK', async () => {
      const invalidJWK: JsonWebKey = {
        kty: 'RSA',
        // Missing required fields
      };

      await expect(importPublicKey(invalidJWK)).rejects.toThrow();
    });
  });

  describe('validateOAuthToken algorithm handling', () => {
    it.each(['ES256', 'ES384'] as const)('verifies a %s token from a JWKS', async (alg) => {
      const { token, publicJwk, issuer } = await makeEcToken(alg, 'ec-1');
      const result = await validateOAuthToken(token, [publicJwk], issuer, 'authenticated');
      expect(result.valid).toBe(true);
      expect(result.claims?.user_id).toBe('user_1');
    });

    it('rejects a token whose header algorithm does not match the JWK', async () => {
      const { token, publicJwk, issuer } = await makeEcToken('ES256', 'ec-1');
      const mismatchedJwk = { ...publicJwk, alg: 'ES384' };
      const result = await validateOAuthToken(token, [mismatchedJwk], issuer, 'authenticated');
      expect(result.valid).toBe(false);
      expect(result.error).toBe('JWT algorithm does not match signing key');
    });

    it('rejects an unsupported token algorithm', async () => {
      const token = `${encodeJson({ alg: 'HS256', kid: 'key1' })}.${encodeJson({ sub: 'user_1' })}.sig`;
      const result = await validateOAuthToken(token, [], 'https://proj.supabase.co/auth/v1');
      expect(result.valid).toBe(false);
      expect(result.error).toBe('Unsupported JWT algorithm');
    });

    it('rejects a critical header it does not understand', async () => {
      const token = `${encodeJson({ alg: 'ES256', kid: 'ec-1', crit: ['exp'] })}.${encodeJson({ sub: 'user_1' })}.sig`;
      const result = await validateOAuthToken(token, [], 'https://proj.supabase.co/auth/v1');
      expect(result.valid).toBe(false);
      expect(result.error).toBe('Unsupported JWT critical header');
    });

    it.each([
      ['malformed', 'verify' as unknown as string[]],
      ['wrong-operation', ['sign']],
    ])('rejects a verification key with %s key_ops', async (_label, keyOps) => {
      const { token, publicJwk, issuer } = await makeEcToken('ES256', 'ec-1');
      const result = await validateOAuthToken(token, [{ ...publicJwk, key_ops: keyOps }], issuer, 'authenticated');
      expect(result.valid).toBe(false);
      expect(result.error).toBe('Failed to import public key');
    });
  });
});

describe('Edge Cases', () => {
  it('handles malformed base64', () => {
    const badJWT = 'not-base64.still-not.nope';
    expect(decodeJWT(badJWT)).toBeNull();
  });

  it('handles empty JWT parts', () => {
    const emptyJWT = '..';
    expect(decodeJWT(emptyJWT)).toBeNull();
  });

  it('handles very long tokens', () => {
    const longToken = 'a'.repeat(10000) + '.' + 'b'.repeat(10000) + '.c';
    // Should not crash
    const result = decodeJWT(longToken);
    expect(result).toBeDefined(); // May be null or decoded
  });
});
