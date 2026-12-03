# Express Idempotency Middleware

A small TypeScript project demonstrating how an Express API can use Redis to
prevent repeated execution of the same logical HTTP operation.

## The problem

Networks fail after a server may already have completed a request. A client
that retries a payment-like or resource-creation operation could otherwise
cause the server to execute it twice.

An idempotency key identifies one logical attempt. The client generates a
unique key (typically a UUID) when the operation begins, then reuses that
same key for every retry. A new intentional operation gets a new key. The
server does not generate keys.

```http
POST /api/resources
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
Content-Type: application/json
```

The middleware fingerprints the method, normalized path and query parameters,
and JSON body. Object properties are sorted recursively; query parameter keys
are sorted while duplicate values retain their order. Authorization, tracing,
and other headers are not fingerprinted. Reusing the key for a different
fingerprint returns HTTP 409.

## Request flow

```text
Client request
     |
     v
Validate Idempotency-Key -> fingerprint request -> resolve optional scope
                                                   |
                                                   v
                                  Redis SET key value NX PX lease
                                   /             |             \
                                new key       processing      completed
                                  |             -> 409          -> replay
                                  v
                           run route handler
                                  |
                          successful res.json()
                                  v
                    Lua checks owner and completes record
                                  |
                    replay stored JSON until TTL expires
```

Redis `SET NX` claims an absent key atomically. Concurrent requests using the
same scoped key cannot both proceed. A processing key expires after its lease,
allowing a later retry to claim it. Completion and release use atomic Lua
scripts that check the current status and ownership token before changing the
record. Redis TTL removes records automatically.

## Architecture

The implementation keeps each responsibility in a small class, all in the
`src/idempotency` directory:

```text
src/idempotency/
  idempotency-config.ts             IdempotencyConfig
  idempotency.middleware.ts         IdempotencyMiddleware
  idempotency.service.ts             IdempotencyService
  idempotency-store.ts               IdempotencyStore
  models.ts                          Redis record and response types
  redis-idempotency-store.ts         RedisIdempotencyStore
  request-fingerprint.ts             RequestFingerprintService
  response-replay.service.ts         ResponseReplayService
  validate-idempotency-key.middleware.ts
```

- `IdempotencyConfig` reads and validates the completed-record TTL and
  processing lease settings. It also holds an optional scope resolver.
- `IdempotencyMiddleware` validates the request body and key presence,
  fingerprints the request through `RequestFingerprintService`, and handles
  Express responses for conflicts, processing requests, and completed replays.
  It attaches the owner context to the request and captures successful
  `res.json()` calls through `ResponseReplayService`.
- `RequestFingerprintService` normalizes the method, URL, query parameters,
  and JSON body before hashing them. Its normalization rules are the same for
  every request.
- `ResponseReplayService` checks JSON compatibility, captures successful JSON
  responses and replayable headers, and sends stored responses.
- `IdempotencyService` coordinates atomic claims and fingerprint checks with
  the store, and verifies that the owner can complete or release a record.
- `RedisIdempotencyStore` owns Redis serialization, key expiration, atomic
  `SET NX PX` creation, and the ownership-checking Lua scripts.
- `IdempotencyStore` is the small storage contract used by the service; it
  enables unit tests to use an in-memory test double without extra layers.

Constructor injection wires these classes together without a container. A
request is validated, fingerprinted, and checked by `IdempotencyService`.
Only the request that atomically claims the key reaches the route. A different
fingerprint or an active matching request returns 409; a completed matching
request is replayed. When the route sends a successful JSON response, the
middleware asks the service to complete the record before sending that
response. Redis continues to enforce token ownership atomically during
completion and release.

## Install and run

Requirements: Node.js, npm, and Docker Compose.

```sh
npm install
docker compose up -d redis
REDIS_URL=redis://localhost:6379 npm run dev
```

The server listens on port `3000` by default; set `PORT` to change it.
Configure Redis with `REDIS_URL`. Completed-record retention defaults to 24
hours and the processing lease defaults to 2 minutes. Override them with
`IDEMPOTENCY_COMPLETED_TTL_MS` and `IDEMPOTENCY_PROCESSING_LEASE_MS`
respectively, in milliseconds. `.env.example` lists the local development
values; export variables in your shell because this project does not load
`.env` files.

## Use in an Express route

Register JSON parsing, then key validation, then idempotency middleware, then
the route handler:

```ts
import express from 'express';
import { IdempotencyConfig } from './idempotency/idempotency-config.js';
import { IdempotencyMiddleware } from './idempotency/idempotency.middleware.js';
import { IdempotencyService } from './idempotency/idempotency.service.js';
import { RedisIdempotencyStore } from './idempotency/redis-idempotency-store.js';
import { RequestFingerprintService } from './idempotency/request-fingerprint.js';
import { ResponseReplayService } from './idempotency/response-replay.service.js';
import { validateIdempotencyKey } from './idempotency/validate-idempotency-key.middleware.js';
import { redisClient } from './redis-client.js';

const app = express();
const config = new IdempotencyConfig();
const store = new RedisIdempotencyStore(redisClient);
const idempotencyService = new IdempotencyService(store, config);
const idempotencyMiddleware = new IdempotencyMiddleware(
  idempotencyService,
  new RequestFingerprintService(),
  new ResponseReplayService(),
  config,
);

app.use(express.json());
app.post(
  '/api/resources',
  validateIdempotencyKey,
  idempotencyMiddleware.handle,
  async (_request, response) => {
    const resource = await createResource();
    response.status(201).json(resource);
  },
);

await redisClient.connect();
app.listen(3000);
```

To isolate keys by user or tenant, pass `scopeResolver` using an identifier
provided by your own authentication middleware:

```ts
declare global {
  namespace Express {
    interface Request {
      authenticatedUser: { id: string };
    }
  }
}

const scopedConfig = new IdempotencyConfig({
  scopeResolver: (request) => request.authenticatedUser.id,
});
const scopedService = new IdempotencyService(store, scopedConfig);
const scopedMiddleware = new IdempotencyMiddleware(
  scopedService,
  new RequestFingerprintService(),
  new ResponseReplayService(),
  scopedConfig,
);
```

Without a resolver, all requests share the `default` scope. The middleware
does not implement authentication. If the application knows a failure
happened before any side effect, it can call
`idempotencyService.release(request.idempotencyContext.storageKey,
request.idempotencyContext.ownerToken)`. Errors are not released automatically
because an operation may already have changed external state.

The client should reuse one key for retries of its logical operation:

```ts
import { randomUUID } from 'node:crypto';

const key = randomUUID(); // Create once when beginning the operation.
const headers = { 'Idempotency-Key': key };
await fetch('/api/resources', { method: 'POST', headers, body });
// If retrying this operation, send the same key and body again.
```

## Tests

Start a real local Redis instance, then run all suites:

```sh
docker compose up -d redis
REDIS_URL=redis://localhost:6379 npm run test:unit
REDIS_URL=redis://localhost:6379 npm run test:redis
REDIS_URL=redis://localhost:6379 npm run test:http
REDIS_URL=redis://localhost:6379 npm test
npm run build
npm run lint
docker compose down
```

Unit tests do not require Redis. Both integration suites require the Redis
service. `npm test` runs unit and integration suites. Prettier can be checked
with `npx prettier --check README.md package.json src tests`.

## Limitations

- This is not exactly-once execution. If an operation runs longer than its
  lease, a retry can reclaim the key while the first operation still causes
  external side effects. Redis ownership protects the record, not another
  system; use application-specific transactions or fencing where needed.
- Only successful `res.json()` responses with JSON-compatible data are
  captured. Streaming and file responses are not supported.
- Only an allow-list of response headers is stored and replayed; cookies and
  hop-by-hop headers are excluded.
- If Redis is unavailable, the middleware passes the error to Express and
  does not run the route handler.
