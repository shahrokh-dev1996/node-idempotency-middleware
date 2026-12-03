import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IdempotencyConfig } from '../src/idempotency/idempotency-config.js';
import {
  DEFAULT_IDEMPOTENCY_SCOPE,
  IdempotencyMiddleware,
} from '../src/idempotency/idempotency.middleware.js';
import { IdempotencyService } from '../src/idempotency/idempotency.service.js';
import { RedisIdempotencyStore } from '../src/idempotency/redis-idempotency-store.js';
import { RequestFingerprintService } from '../src/idempotency/request-fingerprint.js';
import { ResponseReplayService } from '../src/idempotency/response-replay.service.js';
import { validateIdempotencyKey } from '../src/idempotency/validate-idempotency-key.middleware.js';
import { redisClient } from '../src/redis-client.js';

const store = new RedisIdempotencyStore(redisClient);
const testKeys = new Set<string>();
const activeServers = new Set<Server>();
const requestBody = { productId: 'item-123', quantity: 2 };
let executionCount = 0;
let failBeforeSideEffect = false;

function redisKeyFor(scope: string, key: string): string {
  return `idempotency:${encodeURIComponent(JSON.stringify([scope, key]))}`;
}

function createKey(scope = DEFAULT_IDEMPOTENCY_SCOPE): string {
  const key = randomUUID();
  testKeys.add(redisKeyFor(scope, key));
  return key;
}

function createIdempotencyMiddleware(
  options: {
    processingLeaseMs?: number;
    scopeResolver?: (request: express.Request) => string;
  } = {},
): IdempotencyMiddleware {
  const config = new IdempotencyConfig(options);
  return new IdempotencyMiddleware(
    new IdempotencyService(store, config),
    new RequestFingerprintService(),
    new ResponseReplayService(),
    config,
  );
}

function createTestApp(
  processingLeaseMs?: number,
  scopeResolver?: (request: express.Request) => string,
): express.Express {
  const app = express();

  app.use(express.json());
  app.post(
    '/resource',
    validateIdempotencyKey,
    createIdempotencyMiddleware({ processingLeaseMs, scopeResolver }).handle,
    (_request, response, next) => {
      if (failBeforeSideEffect) {
        failBeforeSideEffect = false;
        next(new Error('Simulated failure before side effect'));
        return;
      }

      executionCount += 1;
      response.status(201).json({
        operationId: `operation-${executionCount}`,
        accepted: true,
      });
    },
  );

  const errorHandler: ErrorRequestHandler = (
    _error,
    _request,
    response,
    _next,
  ) => {
    response.status(500).json({ error: 'Request failed' });
  };
  app.use(errorHandler);

  return app;
}

async function listen(
  application: express.Express,
): Promise<{ server: Server; baseUrl: string }> {
  const server = application.listen(0);
  activeServers.add(server);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('HTTP test server did not bind to a TCP port');
  }

  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
    activeServers.delete(server);
  });
}

describe('Idempotency HTTP integration', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    await redisClient.connect();
    const listening = await listen(createTestApp());
    server = listening.server;
    baseUrl = listening.baseUrl;
  });

  afterEach(async () => {
    await Promise.all([...testKeys].map((key) => redisClient.del(key)));
    testKeys.clear();
    executionCount = 0;
    failBeforeSideEffect = false;
  });

  afterAll(async () => {
    await Promise.all([...activeServers].map(close));
    if (redisClient.isOpen) {
      await redisClient.quit();
    }
  });

  async function sendRequest(
    url: string,
    key?: string,
    body: unknown = requestBody,
    scope?: string,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (key !== undefined) {
      headers['Idempotency-Key'] = key;
    }
    if (scope !== undefined) {
      headers['x-test-scope'] = scope;
    }

    return fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  }

  it('rejects missing and invalid idempotency keys', async () => {
    const missing = await sendRequest(`${baseUrl}/resource`);
    const invalid = await sendRequest(`${baseUrl}/resource`, 'not-a-uuid');

    expect(missing.status).toBe(400);
    expect(invalid.status).toBe(400);
    expect(executionCount).toBe(0);
  });

  it('executes a new request and replays its original response', async () => {
    const key = createKey();
    const first = await sendRequest(`${baseUrl}/resource`, key);
    const firstBody: unknown = await first.json();
    const replay = await sendRequest(`${baseUrl}/resource`, key);

    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    await expect(replay.json()).resolves.toEqual(firstBody);
    expect(replay.headers.get('content-type')).toContain('application/json');
    expect(executionCount).toBe(1);
  });

  it('returns HTTP 409 when a key is reused with a different payload', async () => {
    const key = createKey();
    await sendRequest(`${baseUrl}/resource`, key);

    const response = await sendRequest(`${baseUrl}/resource`, key, {
      ...requestBody,
      quantity: 3,
    });
    const body = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(409);
    expect(body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(executionCount).toBe(1);
  });

  it('replays the same operation when query parameters are reordered', async () => {
    const key = createKey();
    const first = await sendRequest(
      `${baseUrl}/resource?first=1&second=2`,
      key,
    );
    const firstBody: unknown = await first.json();
    const replay = await sendRequest(
      `${baseUrl}/resource?second=2&first=1`,
      key,
    );

    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    await expect(replay.json()).resolves.toEqual(firstBody);
    expect(executionCount).toBe(1);
  });

  it('executes different keys independently', async () => {
    const firstKey = createKey();
    const secondKey = createKey();

    const responses = await Promise.all([
      sendRequest(`${baseUrl}/resource`, firstKey),
      sendRequest(`${baseUrl}/resource`, secondKey),
    ]);

    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    expect(executionCount).toBe(2);
  });

  it('keeps identical keys and fingerprints independent across scopes', async () => {
    const scopedApp = createTestApp(
      undefined,
      (request) => request.get('x-test-scope') ?? DEFAULT_IDEMPOTENCY_SCOPE,
    );
    const scopedServer = await listen(scopedApp);
    const key = createKey('tenant-a');
    testKeys.add(redisKeyFor('tenant-b', key));

    const tenantA = await sendRequest(
      `${scopedServer.baseUrl}/resource`,
      key,
      requestBody,
      'tenant-a',
    );
    const tenantAResponse: unknown = await tenantA.json();
    const tenantB = await sendRequest(
      `${scopedServer.baseUrl}/resource`,
      key,
      requestBody,
      'tenant-b',
    );
    const tenantBResponse: unknown = await tenantB.json();
    const tenantAReplay = await sendRequest(
      `${scopedServer.baseUrl}/resource`,
      key,
      requestBody,
      'tenant-a',
    );
    const tenantBReplay = await sendRequest(
      `${scopedServer.baseUrl}/resource`,
      key,
      requestBody,
      'tenant-b',
    );

    expect(tenantA.status).toBe(201);
    expect(tenantB.status).toBe(201);
    expect(tenantAResponse).not.toEqual(tenantBResponse);
    await expect(tenantAReplay.json()).resolves.toEqual(tenantAResponse);
    await expect(tenantBReplay.json()).resolves.toEqual(tenantBResponse);
    expect(executionCount).toBe(2);
    await close(scopedServer.server);
  });

  it('rejects a concurrent duplicate while the first request is processing', async () => {
    const key = createKey();
    let markControllerStarted: () => void = () => {
      throw new Error('Controller start signal was not initialized');
    };
    const controllerStarted = new Promise<void>((resolve) => {
      markControllerStarted = resolve;
    });
    let releaseController: () => void = () => {
      throw new Error('Controller release signal was not initialized');
    };
    const controllerRelease = new Promise<void>((resolve) => {
      releaseController = resolve;
    });
    const app = express();
    app.use(express.json());
    app.post(
      '/resource',
      validateIdempotencyKey,
      createIdempotencyMiddleware().handle,
      async (_request, response) => {
        executionCount += 1;
        markControllerStarted();
        await controllerRelease;
        response.status(201).json({
          operationId: `operation-${executionCount}`,
          accepted: true,
        });
      },
    );
    const controlledServer = await listen(app);

    const firstRequest = sendRequest(
      `${controlledServer.baseUrl}/resource`,
      key,
    );
    await controllerStarted;
    const secondResponse = await sendRequest(
      `${controlledServer.baseUrl}/resource`,
      key,
    );
    const secondBody = (await secondResponse.json()) as {
      error: { code: string };
    };

    expect(secondResponse.status).toBe(409);
    expect(secondBody.error.code).toBe('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    expect(executionCount).toBe(1);

    releaseController();
    const firstResponse = await firstRequest;
    const firstBody: unknown = await firstResponse.json();

    expect(firstResponse.status).toBe(201);
    expect(firstBody).toEqual({ operationId: 'operation-1', accepted: true });
    expect(executionCount).toBe(1);
    await close(controlledServer.server);
  });

  it('replays a response after a new Express app instance starts', async () => {
    const key = createKey();
    const first = await sendRequest(`${baseUrl}/resource`, key);
    const firstBody: unknown = await first.json();

    await close(server);
    const restarted = await listen(createTestApp());
    server = restarted.server;
    baseUrl = restarted.baseUrl;

    const replay = await sendRequest(`${baseUrl}/resource`, key);

    expect(replay.status).toBe(201);
    await expect(replay.json()).resolves.toEqual(firstBody);
    expect(executionCount).toBe(1);
  });

  it('does not store or replay unsafe response headers', async () => {
    const app = express();
    app.use(express.json());
    app.post(
      '/headers',
      validateIdempotencyKey,
      createIdempotencyMiddleware().handle,
      (_request, response) => {
        response.setHeader('Set-Cookie', 'session=secret; HttpOnly');
        response.setHeader('Connection', 'keep-alive');
        response.setHeader('ETag', '"safe-etag"');
        response.status(202).json({ accepted: true });
      },
    );

    const headerServer = await listen(app);
    const key = createKey();
    const first = await sendRequest(`${headerServer.baseUrl}/headers`, key);
    await first.body?.cancel();
    const replay = await sendRequest(`${headerServer.baseUrl}/headers`, key);

    expect(replay.status).toBe(202);
    expect(replay.headers.get('etag')).toBe('"safe-etag"');
    expect(replay.headers.get('set-cookie')).toBeNull();
    const record = await store.findByKey(
      JSON.stringify([DEFAULT_IDEMPOTENCY_SCOPE, key]),
    );
    expect(record?.status).toBe('COMPLETED');
    if (record?.status !== 'COMPLETED') {
      throw new Error('Expected completed response record');
    }
    expect(record.storedResponse.headers).not.toHaveProperty('connection');
    expect(record.storedResponse.headers).not.toHaveProperty('set-cookie');
    await close(headerServer.server);
  });

  it('keeps processing after an uncertain error and allows reclaim after lease expiry', async () => {
    const shortLeaseApp = createTestApp(100);
    const failedAttemptServer = await listen(shortLeaseApp);
    const key = createKey();
    failBeforeSideEffect = true;

    const failedResponse = await sendRequest(
      `${failedAttemptServer.baseUrl}/resource`,
      key,
    );
    expect(failedResponse.status).toBe(500);
    expect(executionCount).toBe(0);

    await new Promise((resolve) => setTimeout(resolve, 150));
    const retry = await sendRequest(`${baseUrl}/resource`, key);

    expect(retry.status).toBe(201);
    expect(executionCount).toBe(1);
    await close(failedAttemptServer.server);
  });
});
