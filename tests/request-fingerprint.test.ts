import { describe, expect, it } from 'vitest';
import { RequestFingerprintService } from '../src/idempotency/request-fingerprint.js';

describe('RequestFingerprintService', () => {
  const service = new RequestFingerprintService();
  const method = 'POST';
  const path = '/purchases';
  const body = { productId: 'item-123', quantity: 2 };

  it('returns the same fingerprint for the same method, path, and body', () => {
    expect(service.generate(method, path, body)).toBe(
      service.generate(method, path, body),
    );
  });

  it('returns different fingerprints for different bodies', () => {
    expect(service.generate(method, path, body)).not.toBe(
      service.generate(method, path, { ...body, quantity: 3 }),
    );
  });

  it('returns different fingerprints for different methods', () => {
    expect(service.generate(method, path, body)).not.toBe(
      service.generate('PUT', path, body),
    );
  });

  it('returns different fingerprints for different paths', () => {
    expect(service.generate(method, path, body)).not.toBe(
      service.generate(method, '/orders', body),
    );
  });

  it('normalizes query parameter order without changing repeated-value order', () => {
    expect(service.generate(method, '/purchases?b=2&a=1', body)).toBe(
      service.generate(method, '/purchases?a=1&b=2', body),
    );
    expect(service.generate(method, '/purchases?a=1&a=2', body)).not.toBe(
      service.generate(method, '/purchases?a=2&a=1', body),
    );
  });

  it('normalizes equivalent nested JSON objects regardless of property order', () => {
    expect(
      service.generate(method, path, {
        customer: { name: 'Ada', id: 7 },
        items: [{ sku: 'A1', quantity: 2 }],
      }),
    ).toBe(
      service.generate(method, path, {
        items: [{ quantity: 2, sku: 'A1' }],
        customer: { id: 7, name: 'Ada' },
      }),
    );
  });
});
