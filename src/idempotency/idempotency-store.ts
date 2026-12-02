import type { IdempotencyRecord } from './models.js';

export interface IdempotencyStore {
  findByKey(idempotencyKey: string): Promise<IdempotencyRecord | null>;
  save(record: IdempotencyRecord): Promise<void>;
  update(record: IdempotencyRecord): Promise<void>;
  delete(idempotencyKey: string): Promise<void>;
}
