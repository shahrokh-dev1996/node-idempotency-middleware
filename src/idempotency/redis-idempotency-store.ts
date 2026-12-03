import type { RedisClientType } from 'redis';
import type { IdempotencyStore } from './idempotency-store.js';
import type {
  CompletedIdempotencyRecord,
  IdempotencyRecord,
  StoredResponse,
} from './models.js';

type JsonRecord = Record<string, unknown>;

const KEY_PREFIX = 'idempotency:';

const COMPLETE_IF_OWNED_SCRIPT = `
local value = redis.call('GET', KEYS[1])
if not value then
  return 0
end
local record = cjson.decode(value)
if record.status ~= 'PROCESSING' or record.ownerToken ~= ARGV[1] then
  return 0
end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
return 1
`;

const RELEASE_IF_OWNED_SCRIPT = `
local value = redis.call('GET', KEYS[1])
if not value then
  return 0
end
local record = cjson.decode(value)
if record.status ~= 'PROCESSING' or record.ownerToken ~= ARGV[1] then
  return 0
end
return redis.call('DEL', KEYS[1])
`;

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getRecordTtl(record: IdempotencyRecord): number {
  const expiresAt =
    record.status === 'PROCESSING'
      ? Math.min(record.leaseExpiresAt.getTime(), record.expiresAt.getTime())
      : record.expiresAt.getTime();
  const ttlMs = expiresAt - Date.now();

  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new Error('Cannot store an expired idempotency record');
  }

  return ttlMs;
}

function isResponseHeaders(value: unknown): value is StoredResponse['headers'] {
  if (!isJsonRecord(value)) {
    return false;
  }

  return Object.values(value).every(
    (header) =>
      typeof header === 'string' ||
      (Array.isArray(header) &&
        header.every((headerValue) => typeof headerValue === 'string')),
  );
}

function deserializeRecord(
  serializedRecord: string,
  expectedKey: string,
): IdempotencyRecord {
  let value: unknown;

  try {
    value = JSON.parse(serializedRecord);
  } catch (error) {
    throw new Error(
      `Invalid JSON for Redis idempotency record "${expectedKey}"`,
      { cause: error },
    );
  }

  if (!isJsonRecord(value)) {
    throw new Error(`Invalid Redis idempotency record "${expectedKey}"`);
  }

  const createdAt = parseDate(value.createdAt);
  const expiresAt = parseDate(value.expiresAt);
  const leaseExpiresAt = parseDate(value.leaseExpiresAt);

  if (
    value.idempotencyKey !== expectedKey ||
    typeof value.requestFingerprint !== 'string' ||
    !createdAt ||
    !expiresAt
  ) {
    throw new Error(`Invalid Redis idempotency record "${expectedKey}"`);
  }

  const baseRecord = {
    idempotencyKey: expectedKey,
    requestFingerprint: value.requestFingerprint,
    createdAt,
    expiresAt,
  };

  if (
    value.status === 'PROCESSING' &&
    typeof value.ownerToken === 'string' &&
    value.ownerToken.length > 0 &&
    leaseExpiresAt
  ) {
    return {
      ...baseRecord,
      status: 'PROCESSING',
      ownerToken: value.ownerToken,
      leaseExpiresAt,
    };
  }

  if (
    value.status === 'COMPLETED' &&
    isJsonRecord(value.storedResponse) &&
    typeof value.storedResponse.statusCode === 'number' &&
    Number.isInteger(value.storedResponse.statusCode) &&
    value.storedResponse.statusCode >= 200 &&
    value.storedResponse.statusCode < 300 &&
    Object.hasOwn(value.storedResponse, 'body') &&
    isResponseHeaders(value.storedResponse.headers)
  ) {
    return {
      ...baseRecord,
      status: 'COMPLETED',
      storedResponse: {
        statusCode: value.storedResponse.statusCode,
        body: value.storedResponse.body,
        headers: value.storedResponse.headers,
      },
    };
  }

  throw new Error(`Invalid Redis idempotency record "${expectedKey}"`);
}

function serializeRecord(record: IdempotencyRecord): string {
  return JSON.stringify({
    ...record,
    createdAt: record.createdAt.toISOString(),
    expiresAt: record.expiresAt.toISOString(),
    ...(record.status === 'PROCESSING'
      ? { leaseExpiresAt: record.leaseExpiresAt.getTime() }
      : {}),
  });
}

function redisKey(idempotencyKey: string): string {
  return `${KEY_PREFIX}${encodeURIComponent(idempotencyKey)}`;
}

export class RedisIdempotencyStore implements IdempotencyStore {
  constructor(private readonly client: RedisClientType) {}

  async findByKey(idempotencyKey: string): Promise<IdempotencyRecord | null> {
    const serializedRecord = await this.client.get(redisKey(idempotencyKey));
    return typeof serializedRecord !== 'string'
      ? null
      : deserializeRecord(serializedRecord, idempotencyKey);
  }

  async createIfAbsent(record: IdempotencyRecord): Promise<boolean> {
    const result = await this.client.set(
      redisKey(record.idempotencyKey),
      serializeRecord(record),
      { NX: true, PX: getRecordTtl(record) },
    );

    return result === 'OK';
  }

  async completeIfOwned(
    record: CompletedIdempotencyRecord,
    ownerToken: string,
  ): Promise<boolean> {
    const result = await this.client.eval(COMPLETE_IF_OWNED_SCRIPT, {
      keys: [redisKey(record.idempotencyKey)],
      arguments: [
        ownerToken,
        serializeRecord(record),
        String(getRecordTtl(record)),
      ],
    });

    return result === 1;
  }

  async releaseIfOwned(
    idempotencyKey: string,
    ownerToken: string,
  ): Promise<boolean> {
    const result = await this.client.eval(RELEASE_IF_OWNED_SCRIPT, {
      keys: [redisKey(idempotencyKey)],
      arguments: [ownerToken],
    });

    return result === 1;
  }
}
