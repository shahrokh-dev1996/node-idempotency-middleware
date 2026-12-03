import type {
  CompletedIdempotencyRecord,
  IdempotencyRecord,
} from './models.js';

export interface IdempotencyStore {
  findByKey(idempotencyKey: string): Promise<IdempotencyRecord | null>;
  createIfAbsent(record: IdempotencyRecord): Promise<boolean>;
  completeIfOwned(
    record: CompletedIdempotencyRecord,
    ownerToken: string,
  ): Promise<boolean>;
  releaseIfOwned(idempotencyKey: string, ownerToken: string): Promise<boolean>;
}
