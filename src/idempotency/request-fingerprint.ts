import { createHash } from 'node:crypto';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

function normalizeJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(normalizeJson);
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nestedValue]) => [key, normalizeJson(nestedValue)]),
    );
  }

  return value;
}

export function generateRequestFingerprint(
  method: string,
  path: string,
  body: JsonValue,
): string {
  const normalizedRequest = JSON.stringify([
    method,
    path,
    normalizeJson(body),
  ]);

  return createHash('sha256').update(normalizedRequest).digest('hex');
}
