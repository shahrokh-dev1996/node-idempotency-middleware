import type { IdempotencyStore } from './idempotency-store.js';
import type { IdempotencyRecord } from './models.js';

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>();

  async findByKey(
    idempotencyKey: string,
  ): Promise<IdempotencyRecord | null> {
    const record = this.records.get(idempotencyKey);

    if (!record) {
      return null;
    }

    if (record.expiresAt.getTime() <= Date.now()) {
      this.records.delete(idempotencyKey);
      return null;
    }

    return record;
  }

  async save(record: IdempotencyRecord): Promise<void> {
    this.records.set(record.idempotencyKey, record);
  }

  async update(record: IdempotencyRecord): Promise<void> {
    if (!this.records.has(record.idempotencyKey)) {
      throw new Error(
        `Cannot update missing idempotency record: ${record.idempotencyKey}`,
      );
    }

    this.records.set(record.idempotencyKey, record);
  }

  async delete(idempotencyKey: string): Promise<void> {
    this.records.delete(idempotencyKey);
  }
}
