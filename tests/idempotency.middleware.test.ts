import { once } from 'node:events';
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IdempotencyConfig } from '../src/idempotency/idempotency-config.js';
import { IdempotencyMiddleware } from '../src/idempotency/idempotency.middleware.js';
import { IdempotencyService } from '../src/idempotency/idempotency.service.js';
import type { IdempotencyStore } from '../src/idempotency/idempotency-store.js';
import { RequestFingerprintService } from '../src/idempotency/request-fingerprint.js';
import { ResponseReplayService } from '../src/idempotency/response-replay.service.js';
import { validateIdempotencyKey } from '../src/idempotency/validate-idempotency-key.middleware.js';

const unavailableStore: IdempotencyStore = {
  async findByKey() {
    return null;
  },
  async createIfAbsent() {
    storeAttempts += 1;
    throw new Error('Redis unavailable');
  },
  async completeIfOwned() {
    return false;
  },
  async releaseIfOwned() {
    return false;
  },
};

const app = express();
let controllerExecutions = 0;
let storeAttempts = 0;

function createMiddleware(store: IdempotencyStore): IdempotencyMiddleware {
  const config = new IdempotencyConfig();
  return new IdempotencyMiddleware(
    new IdempotencyService(store, config),
    new RequestFingerprintService(),
    new ResponseReplayService(),
    config,
  );
}

app.use(express.json());
app.post(
  '/resource',
  validateIdempotencyKey,
  createMiddleware(unavailableStore).handle,
  (_request, response) => {
    controllerExecutions += 1;
    response.json({ ok: true });
  },
);
const errorHandler: ErrorRequestHandler = (
  _error,
  _request,
  response,
  _next,
) => {
  response.status(503).json({ error: 'Storage unavailable' });
};
app.use(errorHandler);

describe('idempotency middleware storage errors', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = app.listen(0);
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('HTTP test server did not bind to a TCP port');
    }

    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  });

  it('rejects missing and malformed keys before contacting storage', async () => {
    const missing = await fetch(`${baseUrl}/resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: 1 }),
    });
    const malformed = await fetch(`${baseUrl}/resource`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': 'not-a-uuid',
      },
      body: JSON.stringify({ value: 1 }),
    });

    expect(missing.status).toBe(400);
    expect(malformed.status).toBe(400);
    expect(storeAttempts).toBe(0);
    expect(controllerExecutions).toBe(0);
  });

  it('does not execute the controller when storage is unavailable', async () => {
    const response = await fetch(`${baseUrl}/resource`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': '550e8400-e29b-41d4-a716-446655440000',
      },
      body: JSON.stringify({ value: 1 }),
    });

    expect(response.status).toBe(503);
    expect(storeAttempts).toBe(1);
    expect(controllerExecutions).toBe(0);
  });
});
