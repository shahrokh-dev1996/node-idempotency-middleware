# node-idempotency-middleware

Redis-backed idempotency middleware for Node.js and TypeScript applications.

## Requirements

- Node.js
- npm

## Getting started

Install dependencies and start the development server:

```sh
npm install
npm run dev
```

The server listens on port `3000` by default. Set the `PORT` environment
variable to use a different port.

The health endpoint is available at `GET /health` and returns:

```json
{ "status": "ok" }
```

## Scripts

- `npm run dev` starts the server in watch mode.
- `npm run build` compiles the TypeScript source into `dist/`.
- `npm start` starts the compiled server.
- `npm run lint` checks the project with ESLint.
- `npm run format` formats source, tests, and root configuration/documentation
  files with Prettier.
- `npm test` runs Vitest and succeeds when no tests have been added yet.
