import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { IdempotencyConfig } from '../src/idempotency/idempotency-config.js';
import { IdempotencyService } from '../src/idempotency/idempotency.service.js';
import type { IdempotencyStore } from '../src/idempotency/idempotency-store.js';
import type {
  IdempotencyRecord,
  ProcessingIdempotencyRecord,
} from '../src/idempotency/models.js';

const storedResponse = {
  statusCode: 201,
  body: { created: true },
  headers: { 'content-type': 'application/json' },
};

function createStore(): IdempotencyStore {
  const records = new Map<string, IdempotencyRecord>();

  return {
    async findByKey(key) {
      return records.get(key) ?? null;
    },
    async createIfAbsent(record) {
      if (records.has(record.idempotencyKey)) {
        return false;
      }
      records.set(record.idempotencyKey, record);
      return true;
    },
    async completeIfOwned(record, ownerToken) {
      const current = records.get(record.idempotencyKey);
      if (
        !current ||
        current.status !== 'PROCESSING' ||
        current.ownerToken !== ownerToken
      ) {
        return false;
      }
      records.set(record.idempotencyKey, record);
      return true;
    },
    async releaseIfOwned(key, ownerToken) {
      const current = records.get(key);
      if (
        !current ||
        current.status !== 'PROCESSING' ||
        current.ownerToken !== ownerToken
      ) {
        return false;
      }
      records.delete(key);
      return true;
    },
  };
}

function processingRecord(
  idempotencyKey: string,
  requestFingerprint: string,
): ProcessingIdempotencyRecord {
  const now = new Date();
  return {
    idempotencyKey,
    requestFingerprint,
    status: 'PROCESSING',
    ownerToken: randomUUID(),
    createdAt: now,
    expiresAt: new Date(now.getTime() + 60_000),
    leaseExpiresAt: new Date(now.getTime() + 60_000),
  };
}

describe('idempotency service', () => {
  it('claims a new key and allows the request to proceed', async () => {
    const service = new IdempotencyService(
      createStore(),
      new IdempotencyConfig(),
    );
    const result = await service.check('key-1', 'fingerprint');

    expect(result.type).toBe('proceed');
    if (result.type === 'proceed') {
      expect(result.record.status).toBe('PROCESSING');
      expect(result.record.requestFingerprint).toBe('fingerprint');
    }
  });

  it('rejects a reused key with a different fingerprint', async () => {
    const store = createStore();
    const service = new IdempotencyService(store, new IdempotencyConfig());
    const record = processingRecord('key-1', 'original');
    await store.createIfAbsent(record);

    await expect(service.check('key-1', 'different')).resolves.toEqual({
      type: 'conflict',
    });
  });

  it('reports an existing matching processing request', async () => {
    const store = createStore();
    const service = new IdempotencyService(store, new IdempotencyConfig());
    await store.createIfAbsent(processingRecord('key-1', 'same'));

    await expect(service.check('key-1', 'same')).resolves.toEqual({
      type: 'processing',
    });
  });

  it('replays the stored response for an existing completed request', async () => {
    const store = createStore();
    const service = new IdempotencyService(store, new IdempotencyConfig());
    const record = processingRecord('key-1', 'same');
    await store.createIfAbsent(record);
    await service.complete('key-1', record.ownerToken, storedResponse);

    await expect(service.check('key-1', 'same')).resolves.toEqual({
      type: 'completed',
      storedResponse,
    });
  });

  it('completes and releases only the active owner record', async () => {
    const store = createStore();
    const service = new IdempotencyService(store, new IdempotencyConfig());
    const claim = await service.check('key-1', 'same');
    if (claim.type !== 'proceed') {
      throw new Error('Expected request to claim the key');
    }

    const completed = await service.complete(
      'key-1',
      claim.record.ownerToken,
      storedResponse,
    );
    expect(completed.status).toBe('COMPLETED');

    await expect(
      service.release('key-1', claim.record.ownerToken),
    ).rejects.toThrow('Cannot release');
  });

  it('releases a processing record when its owner confirms failure', async () => {
    const store = createStore();
    const service = new IdempotencyService(store, new IdempotencyConfig());
    const claim = await service.check('key-1', 'same');
    if (claim.type !== 'proceed') {
      throw new Error('Expected request to claim the key');
    }

    await expect(
      service.release('key-1', claim.record.ownerToken),
    ).resolves.toBeUndefined();
    await expect(service.check('key-1', 'same')).resolves.toMatchObject({
      type: 'proceed',
    });
  });

  it('does not complete a record with an unsuccessful HTTP status', async () => {
    const store = createStore();
    const service = new IdempotencyService(store, new IdempotencyConfig());
    const claim = await service.check('key-1', 'same');
    if (claim.type !== 'proceed') {
      throw new Error('Expected request to claim the key');
    }

    await expect(
      service.complete('key-1', claim.record.ownerToken, {
        ...storedResponse,
        statusCode: 500,
      }),
    ).rejects.toThrow('Only successful HTTP responses');
  });
});
