import type { RequestHandler } from 'express';

const UUID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

export function isValidIdempotencyKey(
  value: string | undefined,
): value is string {
  return value !== undefined && UUID_PATTERN.test(value);
}

export const validateIdempotencyKey: RequestHandler = (
  request,
  response,
  next,
) => {
  const idempotencyKey = request.get('Idempotency-Key');

  if (!isValidIdempotencyKey(idempotencyKey)) {
    response.status(400).json({
      error: 'A valid UUID Idempotency-Key header is required',
    });
    return;
  }

  next();
};
