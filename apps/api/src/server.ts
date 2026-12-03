import { buildApp } from './app.js';
import https from 'node:https';
import { config, runtime } from './config.js';
import { loadOrCreateCert } from './lib/tls.js';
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

// Second listener with HTTPS (self-signed): phones need a secure page to use their camera.
if (config.httpsPort) {
  try {
    const tls = await loadOrCreateCert(process.env.DATA_DIR ?? path.resolve('data'));
    const secure = https.createServer(tls, (req, res) => app.routing(req, res));
    secure.on('upgrade', (req, socket, head) => app.server.emit('upgrade', req, socket, head));
    await new Promise<void>((resolve, reject) => { secure.once('error', reject); secure.listen(config.httpsPort, config.host, () => resolve()); });
    runtime.httpsPort = config.httpsPort;
    app.log.info(`HTTPS (cámaras en el celular) en el puerto ${config.httpsPort}`);
  } catch (e) {
    app.log.warn({ err: e }, 'HTTPS no disponible: las cámaras de celular no funcionarán');
  }
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
