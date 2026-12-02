import express, { type ErrorRequestHandler } from 'express';
import healthRoutes from './routes/health.routes.js';

const app = express();

app.use(express.json());
app.use('/health', healthRoutes);

const errorHandler: ErrorRequestHandler = (
  error: unknown,
  _request,
  response,
  _next,
) => {
  console.error(error);
  response.status(500).json({ error: 'Internal server error' });
};

app.use(errorHandler);

export default app;
