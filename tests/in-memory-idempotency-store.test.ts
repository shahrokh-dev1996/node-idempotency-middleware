import { describe, expect, it } from 'vitest';
import { InMemoryIdempotencyStore } from '../src/idempotency/in-memory-idempotency-store.js';
import type {
  CompletedIdempotencyRecord,
  ProcessingIdempotencyRecord,
} from '../src/idempotency/models.js';

const createProcessingRecord = (
  idempotencyKey = 'key-1',
): ProcessingIdempotencyRecord => ({
  idempotencyKey,
  requestFingerprint: 'fingerprint-1',
  status: 'PROCESSING',
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + 60_000),
});

describe('InMemoryIdempotencyStore', () => {
  it('saves and retrieves a record by idempotency key', async () => {
    const store = new InMemoryIdempotencyStore();
    const record = createProcessingRecord();

    await store.save(record);

    await expect(store.findByKey(record.idempotencyKey)).resolves.toEqual(
      record,
    );
  });

  it('updates an existing record', async () => {
    const store = new InMemoryIdempotencyStore();
    const processingRecord = createProcessingRecord();
    const completedRecord: CompletedIdempotencyRecord = {
      ...processingRecord,
      status: 'COMPLETED',
      storedResponse: {
        statusCode: 201,
        body: { result: 'created' },
        headers: { 'content-type': 'application/json' },
      },
    };

    await store.save(processingRecord);
    await store.update(completedRecord);

    await expect(
      store.findByKey(completedRecord.idempotencyKey),
    ).resolves.toEqual(completedRecord);
  });

  it('deletes a record', async () => {
    const store = new InMemoryIdempotencyStore();
    const record = createProcessingRecord();

    await store.save(record);
    await store.delete(record.idempotencyKey);

    await expect(store.findByKey(record.idempotencyKey)).resolves.toBeNull();
  });

  it('returns null when a record does not exist', async () => {
    const store = new InMemoryIdempotencyStore();

    await expect(store.findByKey('missing-key')).resolves.toBeNull();
  });

  it('deletes an expired record and returns null', async () => {
    const store = new InMemoryIdempotencyStore();
    const expiredRecord: ProcessingIdempotencyRecord = {
      ...createProcessingRecord('expired-key'),
      expiresAt: new Date(0),
    };
    await store.save(expiredRecord);

    await expect(store.findByKey(expiredRecord.idempotencyKey)).resolves
      .toBeNull();
    await expect(store.findByKey(expiredRecord.idempotencyKey)).resolves
      .toBeNull();
  });

  it('does not create a record when updating a missing key', async () => {
    const store = new InMemoryIdempotencyStore();
    const record = createProcessingRecord('missing-key');

    await expect(store.update(record)).rejects.toThrow(
      'Cannot update missing idempotency record: missing-key',
    );
    await expect(store.findByKey(record.idempotencyKey)).resolves.toBeNull();
  });
});
