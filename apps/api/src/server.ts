import { buildApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pool = createPool(config.databaseUrl);
await migrate(pool);
const app = await buildApp({ db: pool, jwtSecret: config.jwtSecret, databaseUrl: config.databaseUrl,
  dataDir: process.env.DATA_DIR ?? path.resolve('data'),
  webDist: process.env.WEB_DIST ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist'),
  brandDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/public/brand'), secureCookies: config.secureCookies, logger: true });
await app.listen({ port: config.port, host: config.host });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
