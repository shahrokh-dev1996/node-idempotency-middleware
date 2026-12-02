import type { RequestHandler } from 'express';

const getHealth: RequestHandler = (_request, response) => {
  response.json({ status: 'ok' });
};

export default getHealth;
