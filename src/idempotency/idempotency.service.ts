import { randomUUID } from 'node:crypto';
import type { IdempotencyStore } from './idempotency-store.js';
import type { IdempotencyConfig } from './idempotency-config.js';
export {
  DEFAULT_IDEMPOTENCY_TTL_MS,
  DEFAULT_PROCESSING_LEASE_MS,
} from './idempotency-config.js';
import type {
  CompletedIdempotencyRecord,
  ProcessingIdempotencyRecord,
  StoredResponse,
} from './models.js';

export type IdempotencyCheckResult =
  | { type: 'proceed'; record: ProcessingIdempotencyRecord }
  | { type: 'conflict' }
  | { type: 'completed'; storedResponse: StoredResponse }
  | { type: 'processing' };

export class IdempotencyService {
  constructor(
    private readonly store: IdempotencyStore,
    private readonly config: IdempotencyConfig,
  ) {}

  async check(
    storageKey: string,
    requestFingerprint: string,
  ): Promise<IdempotencyCheckResult> {
    while (true) {
      const createdAt = new Date();
      const record: ProcessingIdempotencyRecord = {
        idempotencyKey: storageKey,
        requestFingerprint,
        status: 'PROCESSING',
        ownerToken: randomUUID(),
        createdAt,
        expiresAt: new Date(
          createdAt.getTime() + this.config.completedRecordTtlMs,
        ),
        leaseExpiresAt: new Date(
          createdAt.getTime() + this.config.processingLeaseMs,
        ),
      };

      if (await this.store.createIfAbsent(record)) {
        return { type: 'proceed', record };
      }

      const existingRecord = await this.store.findByKey(storageKey);

      if (!existingRecord) {
        continue;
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
  }

  async complete(
    storageKey: string,
    ownerToken: string,
    storedResponse: StoredResponse,
  ): Promise<CompletedIdempotencyRecord> {
    if (
      !Number.isInteger(storedResponse.statusCode) ||
      storedResponse.statusCode < 200 ||
      storedResponse.statusCode >= 300
    ) {
      throw new Error(
        'Only successful HTTP responses can complete an idempotency record',
      );
    }

    const existingRecord = await this.store.findByKey(storageKey);

    if (!existingRecord) {
      throw new Error(
        `Cannot complete missing idempotency record: ${storageKey}`,
      );
    }

    if (existingRecord.status !== 'PROCESSING') {
      throw new Error(
        `Cannot complete idempotency record that is already completed: ${storageKey}`,
      );
    }

    if (existingRecord.ownerToken !== ownerToken) {
      throw new Error(
        `Cannot complete idempotency record owned by a different request: ${storageKey}`,
      );
    }

    const completedRecord: CompletedIdempotencyRecord = {
      idempotencyKey: existingRecord.idempotencyKey,
      requestFingerprint: existingRecord.requestFingerprint,
      createdAt: existingRecord.createdAt,
      expiresAt: existingRecord.expiresAt,
      status: 'COMPLETED',
      storedResponse,
    };

    const completed = await this.store.completeIfOwned(
      completedRecord,
      ownerToken,
    );
    if (!completed) {
      throw new Error(
        `Cannot complete idempotency record that is no longer owned by this request: ${storageKey}`,
      );
    }

    return completedRecord;
  }

  async release(storageKey: string, ownerToken: string): Promise<void> {
    const released = await this.store.releaseIfOwned(storageKey, ownerToken);
    if (!released) {
      throw new Error(
        `Cannot release missing, completed, expired, or differently owned idempotency record: ${storageKey}`,
      );
    }
  }
}
