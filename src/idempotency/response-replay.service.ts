import type { Response } from 'express';
import type { JsonValue } from './request-fingerprint.js';
import type { StoredResponse } from './models.js';

const REPLAYABLE_HEADERS = new Set([
  'cache-control',
  'content-language',
  'content-type',
  'etag',
  'last-modified',
  'location',
  'vary',
]);

export class ResponseReplayService {
  capture(response: Response, body: unknown): StoredResponse | null {
    if (
      response.statusCode < 200 ||
      response.statusCode >= 300 ||
      !this.isJsonValue(body)
    ) {
      return null;
    }

    return {
      statusCode: response.statusCode,
      body,
      headers: this.captureReplayableHeaders(response),
    };
  }

  replay(response: Response, storedResponse: StoredResponse): void {
    for (const [name, value] of Object.entries(storedResponse.headers)) {
      if (REPLAYABLE_HEADERS.has(name.toLowerCase())) {
        response.setHeader(name, value);
      }
    }

    response.status(storedResponse.statusCode).json(storedResponse.body);
  }

  isJsonValue(value: unknown): value is JsonValue {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      return true;
    }

    if (Array.isArray(value)) {
      return value.every((item) => this.isJsonValue(item));
    }

    if (typeof value !== 'object') {
      return false;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }

    return Object.values(value).every((item) => this.isJsonValue(item));
  }

  private captureReplayableHeaders(
    response: Response,
  ): StoredResponse['headers'] {
    const headers: Record<string, string | readonly string[]> = {
      'content-type':
        response.getHeader('content-type')?.toString() ??
        'application/json; charset=utf-8',
    };

    for (const [name, value] of Object.entries(response.getHeaders())) {
      const normalizedName = name.toLowerCase();
      if (!REPLAYABLE_HEADERS.has(normalizedName)) {
        continue;
      }

      if (typeof value === 'string') {
        headers[normalizedName] = value;
      } else if (
        Array.isArray(value) &&
        value.every((headerValue) => typeof headerValue === 'string')
      ) {
        headers[normalizedName] = value;
      }
    }

    return headers;
  }
}
