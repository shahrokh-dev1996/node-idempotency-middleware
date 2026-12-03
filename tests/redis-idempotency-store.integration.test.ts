import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdempotencyConfig } from '../src/idempotency/idempotency-config.js';
import { IdempotencyService } from '../src/idempotency/idempotency.service.js';
import { RedisIdempotencyStore } from '../src/idempotency/redis-idempotency-store.js';
import { redisClient } from '../src/redis-client.js';
import type { ProcessingIdempotencyRecord } from '../src/idempotency/models.js';

const store = new RedisIdempotencyStore(redisClient);
const service = new IdempotencyService(store, new IdempotencyConfig());
const testKeys = new Set<string>();

function createKey(): string {
  const key = randomUUID();
  testKeys.add(key);
  return key;
}

function createProcessingRecord(
  idempotencyKey: string,
  expiresAt = new Date(Date.now() + 60_000),
): ProcessingIdempotencyRecord {
  return {
    idempotencyKey,
    requestFingerprint: 'fingerprint-1',
    status: 'PROCESSING',
    ownerToken: randomUUID(),
    createdAt: new Date(),
    expiresAt,
    leaseExpiresAt: expiresAt,
  };
}

const storedResponse = {
  statusCode: 201,
  body: { result: 'created' },
  headers: { 'content-type': 'application/json' },
};

describe('Redis idempotency integration', () => {
  beforeAll(async () => {
    await redisClient.connect();
  });

  afterEach(async () => {
    await Promise.all(
      [...testKeys].map((key) =>
        redisClient.del(`idempotency:${encodeURIComponent(key)}`),
      ),
    );
    testKeys.clear();
  });

  afterAll(async () => {
    if (redisClient.isOpen) {
      await redisClient.quit();
    }
  });

  it('creates and retrieves a serialized record', async () => {
    const record = createProcessingRecord(createKey());

    await expect(store.createIfAbsent(record)).resolves.toBe(true);
    await expect(store.findByKey(record.idempotencyKey)).resolves.toEqual(
      record,
    );
  });

  it('atomically creates a key only once', async () => {
    const record = createProcessingRecord(createKey());

    const results = await Promise.all([
      store.createIfAbsent(record),
      store.createIfAbsent(record),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.filter((created) => !created)).toHaveLength(1);
  });

  it('fails closed when a stored record is malformed', async () => {
    const key = createKey();
    await redisClient.set(
      `idempotency:${encodeURIComponent(key)}`,
      '{invalid-json',
      { PX: 60_000 },
    );

    await expect(
      store.createIfAbsent(createProcessingRecord(key)),
    ).resolves.toBe(false);
    await expect(store.findByKey(key)).rejects.toThrow(
      `Invalid JSON for Redis idempotency record "${key}"`,
    );
  });

  it('reclaims an expired processing lease without allowing the old owner to mutate it', async () => {
    const key = createKey();
    const oldRecord = createProcessingRecord(
      key,
      new Date(Date.now() + 60_000),
    );
    oldRecord.leaseExpiresAt = new Date(Date.now() + 200);
    await store.createIfAbsent(oldRecord);

    await new Promise((resolve) => setTimeout(resolve, 300));

    const result = await service.check(key, 'fingerprint-1');
    expect(result.type).toBe('proceed');
    if (result.type !== 'proceed') {
      throw new Error('Expected expired processing lease to be reclaimed');
    }

    await expect(
      service.complete(key, oldRecord.ownerToken, storedResponse),
    ).rejects.toThrow('owned by a different request');
    await expect(service.release(key, oldRecord.ownerToken)).rejects.toThrow(
      'Cannot release',
    );
    await expect(store.findByKey(key)).resolves.toMatchObject({
      status: 'PROCESSING',
      ownerToken: result.record.ownerToken,
    });
  });

  it('completes a record and retains its completed-record expiration', async () => {
    const processingRecord = createProcessingRecord(createKey());

    await store.createIfAbsent(processingRecord);
    const completedRecord = await service.complete(
      processingRecord.idempotencyKey,
      processingRecord.ownerToken,
      storedResponse,
    );

    await expect(
      store.findByKey(completedRecord.idempotencyKey),
    ).resolves.toEqual(completedRecord);
    await expect(
      redisClient.pTTL(
        `idempotency:${encodeURIComponent(completedRecord.idempotencyKey)}`,
      ),
    ).resolves.toBeGreaterThan(0);
  });

  it('applies the processing lease as a Redis TTL', async () => {
    const record = createProcessingRecord(createKey());
    record.leaseExpiresAt = new Date(Date.now() + 5_000);
    record.expiresAt = new Date(Date.now() + 60_000);

    await store.createIfAbsent(record);

    const ttl = await redisClient.pTTL(
      `idempotency:${encodeURIComponent(record.idempotencyKey)}`,
    );
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(5_000);
  });

  it('automatically expires a record using its expiresAt timestamp', async () => {
    const record = createProcessingRecord(createKey());
    record.expiresAt = new Date(Date.now() + 200);
    record.leaseExpiresAt = record.expiresAt;
    await store.createIfAbsent(record);

    await new Promise((resolve) => setTimeout(resolve, 300));

    await expect(store.findByKey(record.idempotencyKey)).resolves.toBeNull();
  });

  it('completes and releases records for their owner', async () => {
    const completionKey = createKey();
    const releaseKey = createKey();
    const completedProcessing = createProcessingRecord(completionKey);
    const releasedProcessing = createProcessingRecord(releaseKey);
    await store.createIfAbsent(completedProcessing);
    await store.createIfAbsent(releasedProcessing);

    const completed = await service.complete(
      completionKey,
      completedProcessing.ownerToken,
      storedResponse,
    );
    await service.release(releaseKey, releasedProcessing.ownerToken);

    await expect(store.findByKey(completionKey)).resolves.toEqual(completed);
    await expect(store.findByKey(releaseKey)).resolves.toBeNull();
    await expect(
      service.release(completionKey, completedProcessing.ownerToken),
    ).rejects.toThrow('Cannot release');
    await expect(store.findByKey(completionKey)).resolves.toEqual(completed);
  });

  it('rejects completion and release attempts with a different owner token', async () => {
    const completionKey = createKey();
    const releaseKey = createKey();
    const completedProcessing = createProcessingRecord(completionKey);
    const releasedProcessing = createProcessingRecord(releaseKey);
    await store.createIfAbsent(completedProcessing);
    await store.createIfAbsent(releasedProcessing);

    await expect(
      service.complete(completionKey, randomUUID(), storedResponse),
    ).rejects.toThrow('owned by a different request');
    await expect(service.release(releaseKey, randomUUID())).rejects.toThrow(
      'Cannot release',
    );
    await expect(store.findByKey(completionKey)).resolves.toMatchObject({
      status: 'PROCESSING',
    });
    await expect(store.findByKey(releaseKey)).resolves.toMatchObject({
      status: 'PROCESSING',
    });
  });

  it('allows only one simultaneous service attempt to claim the same key', async () => {
    const key = createKey();

    const results = await Promise.all(
      Array.from({ length: 10 }, () => service.check(key, 'fingerprint-1')),
    );

    expect(results.filter((result) => result.type === 'proceed')).toHaveLength(
      1,
    );
    expect(
      results.filter((result) => result.type === 'processing'),
    ).toHaveLength(9);
  });

  it('processes different idempotency keys independently', async () => {
    const firstKey = createKey();
    const secondKey = createKey();

    const results = await Promise.all([
      service.check(firstKey, 'fingerprint-1'),
      service.check(secondKey, 'fingerprint-1'),
    ]);

    expect(results.map((result) => result.type)).toEqual([
      'proceed',
      'proceed',
    ]);
  });
});
