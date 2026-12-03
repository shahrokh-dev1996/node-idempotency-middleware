export type IdempotencyContext = {
  storageKey: string;
  ownerToken: string;
};

declare module 'express-serve-static-core' {
  interface Request {
    idempotencyContext?: IdempotencyContext;
  }
}

export {};
