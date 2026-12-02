import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import validateIdempotencyKey from '../src/idempotency/validate-idempotency-key.middleware.js';

const app = express();

app.get('/test', validateIdempotencyKey, (_request, response) => {
  response.status(204).end();
});

describe('validateIdempotencyKey', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = app.listen(0);
    await once(server, 'listening');

    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Test server did not bind to a TCP port');
    }

    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  });

  it('rejects a missing Idempotency-Key header', async () => {
    const response = await fetch(`${baseUrl}/test`);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'A valid UUID Idempotency-Key header is required',
    });
  });

  it('rejects an empty Idempotency-Key header', async () => {
    const response = await fetch(`${baseUrl}/test`, {
      headers: { 'Idempotency-Key': '' },
    });

    expect(response.status).toBe(400);
  });

  it('rejects an invalid UUID', async () => {
    const response = await fetch(`${baseUrl}/test`, {
      headers: { 'Idempotency-Key': 'not-a-uuid' },
    });

    expect(response.status).toBe(400);
  });

  it('allows a valid UUID to continue', async () => {
    const response = await fetch(`${baseUrl}/test`, {
      headers: { 'Idempotency-Key': '550e8400-e29b-41d4-a716-446655440000' },
    });

    expect(response.status).toBe(204);
  });
});
