export type IdempotencyStatus = 'PROCESSING' | 'COMPLETED';

export type StoredResponse = {
  statusCode: number;
  body: unknown;
  headers: Readonly<Record<string, string | readonly string[]>>;
};

type IdempotencyRecordBase = {
  idempotencyKey: string;
  requestFingerprint: string;
  createdAt: Date;
  expiresAt: Date;
};

export type ProcessingIdempotencyRecord = IdempotencyRecordBase & {
  status: 'PROCESSING';
};

export type CompletedIdempotencyRecord = IdempotencyRecordBase & {
  status: 'COMPLETED';
  storedResponse: StoredResponse;
};

export type IdempotencyRecord =
  | ProcessingIdempotencyRecord
  | CompletedIdempotencyRecord;
