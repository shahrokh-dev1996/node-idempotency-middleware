import type { Request } from 'express';

export type IdempotencyConfigOptions = {
  completedRecordTtlMs?: number;
  processingLeaseMs?: number;
  scopeResolver?: (request: Request) => string;
};

export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_PROCESSING_LEASE_MS = 2 * 60 * 1000;

function getDurationSetting(name: string, defaultValue: number): number {
  const configuredValue = process.env[name];

  if (configuredValue === undefined) {
    return defaultValue;
  }

  const duration = Number(configuredValue);
  if (!Number.isSafeInteger(duration) || duration <= 0) {
    throw new Error(
      `${name} must be a positive integer number of milliseconds`,
    );
  }

  return duration;
}

function validateDuration(name: string, duration: number): number {
  if (!Number.isSafeInteger(duration) || duration <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }

  return duration;
}

export class IdempotencyConfig {
  readonly completedRecordTtlMs: number;
  readonly processingLeaseMs: number;
  readonly scopeResolver: ((request: Request) => string) | undefined;

  constructor(options: IdempotencyConfigOptions = {}) {
    this.completedRecordTtlMs = validateDuration(
      'Idempotency TTL',
      options.completedRecordTtlMs ??
        getDurationSetting(
          'IDEMPOTENCY_COMPLETED_TTL_MS',
          DEFAULT_IDEMPOTENCY_TTL_MS,
        ),
    );
    this.processingLeaseMs = validateDuration(
      'Processing lease',
      options.processingLeaseMs ??
        getDurationSetting(
          'IDEMPOTENCY_PROCESSING_LEASE_MS',
          DEFAULT_PROCESSING_LEASE_MS,
        ),
    );
    this.scopeResolver = options.scopeResolver;
  }
}
