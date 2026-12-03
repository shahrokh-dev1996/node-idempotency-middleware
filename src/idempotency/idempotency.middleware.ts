import type { RequestHandler, Response } from 'express';
import type { IdempotencyConfig } from './idempotency-config.js';
import type { IdempotencyService } from './idempotency.service.js';
import type { IdempotencyCheckResult } from './idempotency.service.js';
import type { IdempotencyContext } from './idempotency-context.js';
import {
  RequestFingerprintService,
  type JsonValue,
} from './request-fingerprint.js';
import { ResponseReplayService } from './response-replay.service.js';
import type { StoredResponse } from './models.js';
import { isValidIdempotencyKey } from './validate-idempotency-key.middleware.js';

export const DEFAULT_IDEMPOTENCY_SCOPE = 'default';

interface CheckIdempotencyInput {
  idempotencyKey: string;
  requestFingerprint: string;
  scope: string;
}

function getStorageKey(scope: string, idempotencyKey: string): string {
  return JSON.stringify([scope, idempotencyKey]);
}

export class IdempotencyMiddleware {
  readonly handle: RequestHandler = async (request, response, next) => {
    const idempotencyKey = this.validateIdempotencyKey(
      request.get('Idempotency-Key'),
      response,
    );
    if (!idempotencyKey) {
      return;
    }

    const requestBody = this.validateRequestBody(
      request.body ?? null,
      response,
    );
    if (requestBody === undefined) {
      return;
    }

    let result: IdempotencyCheckResult;

    try {
      const method = request.method;
      const originalUrl = request.originalUrl;
      const scope =
        this.config.scopeResolver?.(request) ?? DEFAULT_IDEMPOTENCY_SCOPE;
      this.validateScope(scope);

      const requestFingerprint = this.fingerprintService.generate(
        method,
        originalUrl,
        requestBody,
      );
      result = await this.checkRequest({
        idempotencyKey,
        requestFingerprint,
        scope,
      });
    } catch (error) {
      next(error);
      return;
    }

    if (this.respondToExistingRequest(result, response)) {
      return;
    }
    if (result.type !== 'proceed') {
      return;
    }

    const context: IdempotencyContext = {
      storageKey: result.record.idempotencyKey,
      ownerToken: result.record.ownerToken,
    };
    request.idempotencyContext = context;
    this.captureSuccessfulJsonResponse(response, context, next);
    next();
  };

  constructor(
    private readonly idempotencyService: IdempotencyService,
    private readonly fingerprintService: RequestFingerprintService,
    private readonly responseReplayService: ResponseReplayService,
    private readonly config: IdempotencyConfig,
  ) {}

  private validateIdempotencyKey(
    key: string | undefined,
    response: Response,
  ): string | null {
    if (isValidIdempotencyKey(key)) {
      return key;
    }

    response.status(400).json({
      error: {
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'A valid Idempotency-Key header is required',
      },
    });
    return null;
  }

  private validateRequestBody(
    body: unknown,
    response: Response,
  ): JsonValue | undefined {
    if (this.responseReplayService.isJsonValue(body)) {
      return body;
    }

    response.status(400).json({
      error: {
        code: 'INVALID_JSON_BODY',
        message: 'The request body must be valid JSON',
      },
    });
    return undefined;
  }

  private validateScope(scope: string): void {
    if (scope.length === 0) {
      throw new Error('Idempotency scope must not be empty');
    }
  }

  private checkRequest(
    input: CheckIdempotencyInput,
  ): Promise<IdempotencyCheckResult> {
    const storageKey = getStorageKey(input.scope, input.idempotencyKey);
    return this.idempotencyService.check(storageKey, input.requestFingerprint);
  }

  private respondToExistingRequest(
    result: IdempotencyCheckResult,
    response: Response,
  ): boolean {
    if (result.type === 'conflict') {
      response.status(409).json({
        error: {
          code: 'IDEMPOTENCY_KEY_REUSED',
          message:
            'This Idempotency-Key was already used for a different request',
        },
      });
      return true;
    }

    if (result.type === 'processing') {
      response.status(409).json({
        error: {
          code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
          message: 'A request using this Idempotency-Key is already processing',
        },
      });
      return true;
    }

    if (result.type === 'completed') {
      this.responseReplayService.replay(response, result.storedResponse);
      return true;
    }

    return false;
  }

  private captureSuccessfulJsonResponse(
    response: Response,
    context: IdempotencyContext,
    next: Parameters<RequestHandler>[2],
  ): void {
    const originalJson = response.json.bind(response);
    let capturePending = true;

    response.json = ((body: unknown) => {
      const storedResponse = capturePending
        ? this.responseReplayService.capture(response, body)
        : null;
      capturePending = false;

      if (!storedResponse) {
        return originalJson(body);
      }

      void this.completeResponse(
        context.storageKey,
        context.ownerToken,
        storedResponse,
        body,
        originalJson,
        next,
      );
      return response;
    }) as typeof response.json;
  }

  private async completeResponse(
    storageKey: string,
    ownerToken: string,
    storedResponse: StoredResponse,
    body: unknown,
    sendJson: Response['json'],
    next: Parameters<RequestHandler>[2],
  ): Promise<void> {
    try {
      await this.idempotencyService.complete(
        storageKey,
        ownerToken,
        storedResponse,
      );
      sendJson(body);
    } catch (error) {
      next(error);
    }
  }
}
