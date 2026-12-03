import app from './app.js';
import { redisClient } from './redis-client.js';

const port = Number(process.env.PORT ?? 3000);

if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  throw new Error('PORT must be an integer between 0 and 65535');
}

if (!process.env.REDIS_URL) {
  throw new Error('REDIS_URL must be set to connect to Redis');
}

await redisClient.connect();
app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});
