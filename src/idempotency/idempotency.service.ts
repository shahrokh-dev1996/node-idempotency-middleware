import type { IdempotencyStore } from './idempotency-store.js';
import type {
  CompletedIdempotencyRecord,
  ProcessingIdempotencyRecord,
  StoredResponse,
} from './models.js';

export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export type IdempotencyCheckResult =
  | { type: 'proceed'; record: ProcessingIdempotencyRecord }
  | { type: 'conflict' }
  | { type: 'completed'; storedResponse: StoredResponse }
  | { type: 'processing' };

export async function checkIdempotency(
  store: IdempotencyStore,
  idempotencyKey: string,
  requestFingerprint: string,
  ttlMs = DEFAULT_IDEMPOTENCY_TTL_MS,
): Promise<IdempotencyCheckResult> {
  const existingRecord = await store.findByKey(idempotencyKey);

  if (!existingRecord) {
    const createdAt = new Date();
    const record: ProcessingIdempotencyRecord = {
      idempotencyKey,
      requestFingerprint,
      status: 'PROCESSING',
      createdAt,
      expiresAt: new Date(createdAt.getTime() + ttlMs),
    };

    await store.save(record);

    return { type: 'proceed', record };
  }

  if (existingRecord.requestFingerprint !== requestFingerprint) {
    return { type: 'conflict' };
  }

  if (existingRecord.status === 'COMPLETED') {
    return {
      type: 'completed',
      storedResponse: existingRecord.storedResponse,
    };
  }

  return { type: 'processing' };
}

export async function completeIdempotency(
  store: IdempotencyStore,
  idempotencyKey: string,
  storedResponse: StoredResponse,
): Promise<CompletedIdempotencyRecord> {
  const existingRecord = await store.findByKey(idempotencyKey);

  if (!existingRecord) {
    throw new Error(
      `Cannot complete missing idempotency record: ${idempotencyKey}`,
    );
  }

  if (existingRecord.status !== 'PROCESSING') {
    throw new Error(
      `Cannot complete idempotency record that is already completed: ${idempotencyKey}`,
    );
  }

  const completedRecord: CompletedIdempotencyRecord = {
    ...existingRecord,
    status: 'COMPLETED',
    storedResponse,
  };

  await store.update(completedRecord);

  return completedRecord;
}

export async function releaseIdempotency(
  store: IdempotencyStore,
  idempotencyKey: string,
): Promise<void> {
  const existingRecord = await store.findByKey(idempotencyKey);

  if (!existingRecord) {
    throw new Error(
      `Cannot release missing idempotency record: ${idempotencyKey}`,
    );
  }

  if (existingRecord.status !== 'PROCESSING') {
    throw new Error(
      `Cannot release idempotency record that is already completed: ${idempotencyKey}`,
    );
  }

  await store.delete(idempotencyKey);
}
