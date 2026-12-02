import { describe, expect, it } from 'vitest';
import {
  checkIdempotency,
  completeIdempotency,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  releaseIdempotency,
} from '../src/idempotency/idempotency.service.js';
import { InMemoryIdempotencyStore } from '../src/idempotency/in-memory-idempotency-store.js';
import type {
  CompletedIdempotencyRecord,
  ProcessingIdempotencyRecord,
} from '../src/idempotency/models.js';

const idempotencyKey = 'key-1';
const requestFingerprint = 'fingerprint-1';

const createProcessingRecord = (): ProcessingIdempotencyRecord => ({
  idempotencyKey,
  requestFingerprint,
  status: 'PROCESSING',
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + DEFAULT_IDEMPOTENCY_TTL_MS),
});

const storedResponse = {
  statusCode: 201,
  body: { result: 'created' },
  headers: { 'content-type': 'application/json' },
};

describe('checkIdempotency', () => {
  it('creates a processing record and allows a new key to proceed', async () => {
    const store = new InMemoryIdempotencyStore();

    const result = await checkIdempotency(
      store,
      idempotencyKey,
      requestFingerprint,
    );

    expect(result.type).toBe('proceed');
    if (result.type !== 'proceed') {
      throw new Error('Expected the new request to proceed');
    }

    expect(result.record).toMatchObject({
      idempotencyKey,
      requestFingerprint,
      status: 'PROCESSING',
    });
    expect(result.record.expiresAt.getTime() - result.record.createdAt.getTime())
      .toBe(DEFAULT_IDEMPOTENCY_TTL_MS);
    await expect(store.findByKey(idempotencyKey)).resolves.toEqual(
      result.record,
    );
  });

  it('uses a supplied TTL when creating a record', async () => {
    const store = new InMemoryIdempotencyStore();
    const ttlMs = 60 * 60 * 1000;

    const result = await checkIdempotency(
      store,
      idempotencyKey,
      requestFingerprint,
      ttlMs,
    );

    expect(result.type).toBe('proceed');
    if (result.type !== 'proceed') {
      throw new Error('Expected the new request to proceed');
    }

    expect(result.record.expiresAt.getTime() - result.record.createdAt.getTime())
      .toBe(ttlMs);
  });

  it('returns a conflict for an existing key with a different fingerprint', async () => {
    const store = new InMemoryIdempotencyStore();
    await store.save(createProcessingRecord());

    await expect(
      checkIdempotency(store, idempotencyKey, 'different-fingerprint'),
    ).resolves.toEqual({ type: 'conflict' });
  });

  it('returns the stored response for a matching completed record', async () => {
    const store = new InMemoryIdempotencyStore();
    const completedRecord: CompletedIdempotencyRecord = {
      ...createProcessingRecord(),
      status: 'COMPLETED',
      storedResponse: {
        statusCode: 201,
        body: { result: 'created' },
        headers: { 'content-type': 'application/json' },
      },
    };
    await store.save(completedRecord);

    await expect(
      checkIdempotency(store, idempotencyKey, requestFingerprint),
    ).resolves.toEqual({
      type: 'completed',
      storedResponse: completedRecord.storedResponse,
    });
  });

  describe('releaseIdempotency', () => {
    it('deletes a processing record', async () => {
      const store = new InMemoryIdempotencyStore();
      await store.save(createProcessingRecord());

      await releaseIdempotency(store, idempotencyKey);

      await expect(store.findByKey(idempotencyKey)).resolves.toBeNull();
    });

    it('rejects release of a completed record without deleting it', async () => {
      const store = new InMemoryIdempotencyStore();
      const completedRecord: CompletedIdempotencyRecord = {
        ...createProcessingRecord(),
        status: 'COMPLETED',
        storedResponse,
      };
      await store.save(completedRecord);

      await expect(
        releaseIdempotency(store, idempotencyKey),
      ).rejects.toThrow(
        `Cannot release idempotency record that is already completed: ${idempotencyKey}`,
      );
      await expect(store.findByKey(idempotencyKey)).resolves.toEqual(
        completedRecord,
      );
    });

    it('rejects release when the record does not exist', async () => {
      const store = new InMemoryIdempotencyStore();

      await expect(
        releaseIdempotency(store, idempotencyKey),
      ).rejects.toThrow(
        `Cannot release missing idempotency record: ${idempotencyKey}`,
      );
    });
  });

  describe('completeIdempotency', () => {
    it('completes a processing record and stores its response', async () => {
      const store = new InMemoryIdempotencyStore();
      const processingRecord = createProcessingRecord();
      await store.save(processingRecord);

      const completedRecord = await completeIdempotency(
        store,
        idempotencyKey,
        storedResponse,
      );

      expect(completedRecord).toMatchObject({
        idempotencyKey,
        requestFingerprint,
        status: 'COMPLETED',
        storedResponse,
      });
      expect(completedRecord.expiresAt).toEqual(processingRecord.expiresAt);
      await expect(store.findByKey(idempotencyKey)).resolves.toEqual(
        completedRecord,
      );
    });

    it('rejects completion when the record does not exist', async () => {
      const store = new InMemoryIdempotencyStore();

      await expect(
        completeIdempotency(store, idempotencyKey, storedResponse),
      ).rejects.toThrow(
        `Cannot complete missing idempotency record: ${idempotencyKey}`,
      );
    });

    it('rejects completion when the record is already completed', async () => {
      const store = new InMemoryIdempotencyStore();
      const completedRecord: CompletedIdempotencyRecord = {
        ...createProcessingRecord(),
        status: 'COMPLETED',
        storedResponse: {
          statusCode: 202,
          body: { result: 'original' },
          headers: { 'content-type': 'application/json' },
        },
      };
      await store.save(completedRecord);

      await expect(
        completeIdempotency(store, idempotencyKey, storedResponse),
      ).rejects.toThrow(
        `Cannot complete idempotency record that is already completed: ${idempotencyKey}`,
      );
      await expect(store.findByKey(idempotencyKey)).resolves.toEqual(
        completedRecord,
      );
    });
  });

  it('reports an in-progress result for a matching processing record', async () => {
    const store = new InMemoryIdempotencyStore();
    await store.save(createProcessingRecord());

    await expect(
      checkIdempotency(store, idempotencyKey, requestFingerprint),
    ).resolves.toEqual({ type: 'processing' });
  });
});
