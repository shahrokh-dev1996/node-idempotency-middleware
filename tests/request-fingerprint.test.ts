import { describe, expect, it } from 'vitest';
import { generateRequestFingerprint } from '../src/idempotency/request-fingerprint.js';

describe('generateRequestFingerprint', () => {
  const method = 'POST';
  const path = '/purchases';
  const body = { productId: 'item-123', quantity: 2 };

  it('returns the same fingerprint for the same method, path, and body', () => {
    expect(generateRequestFingerprint(method, path, body)).toBe(
      generateRequestFingerprint(method, path, body),
    );
  });

  it('returns different fingerprints for different bodies', () => {
    expect(generateRequestFingerprint(method, path, body)).not.toBe(
      generateRequestFingerprint(method, path, { ...body, quantity: 3 }),
    );
  });

  it('returns different fingerprints for different methods', () => {
    expect(generateRequestFingerprint(method, path, body)).not.toBe(
      generateRequestFingerprint('PUT', path, body),
    );
  });

  it('returns different fingerprints for different paths', () => {
    expect(generateRequestFingerprint(method, path, body)).not.toBe(
      generateRequestFingerprint(method, '/orders', body),
    );
  });

  it('normalizes equivalent nested JSON objects regardless of property order', () => {
    expect(
      generateRequestFingerprint(method, path, {
        customer: { name: 'Ada', id: 7 },
        items: [{ sku: 'A1', quantity: 2 }],
      }),
    ).toBe(
      generateRequestFingerprint(method, path, {
        items: [{ quantity: 2, sku: 'A1' }],
        customer: { id: 7, name: 'Ada' },
      }),
    );
  });
});
