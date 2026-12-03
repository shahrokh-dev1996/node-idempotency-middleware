import { createHash } from 'node:crypto';

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export class RequestFingerprintService {
  generate(method: string, path: string, body: JsonValue): string {
    const normalizedRequest = JSON.stringify([
      method.toUpperCase(),
      this.normalizePath(path),
      this.normalizeJson(body),
    ]);

    return createHash('sha256').update(normalizedRequest).digest('hex');
  }

  private normalizeJson(value: JsonValue): JsonValue {
    if (Array.isArray(value)) {
      return value.map((item) => this.normalizeJson(item));
    }

    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([key, nestedValue]) => [key, this.normalizeJson(nestedValue)]),
      );
    }

    return value;
  }

  private normalizePath(path: string): string {
    const url = new URL(path, 'http://idempotency.invalid');
    url.searchParams.sort();
    return `${url.pathname}${url.search}`;
  }
}
