/**
 * HTTPS for the local network. Phones only allow the camera on secure pages, so the server also listens
 * on an HTTPS port with a self-signed certificate created on first start (kept in the data folder).
 * The browser shows a one-time warning ("not private") that the user accepts; nothing leaves the LAN.
 */
import { promises as fs } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import selfsigned from 'selfsigned';

export async function loadOrCreateCert(dataDir: string): Promise<{ key: string; cert: string }> {
  const dir = path.join(dataDir, 'tls');
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  try {
    const [key, cert] = await Promise.all([fs.readFile(keyFile, 'utf8'), fs.readFile(certFile, 'utf8')]);
    const meta = JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8'));
    if (Date.parse(meta.expires) > Date.now() + 7 * 864e5) return { key, cert };
  } catch { /* create below */ }
  const ips = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4').map((a) => a!.address);
  const pems = selfsigned.generate([{ name: 'commonName', value: 'Borregos Performance (red local)' }], {
    days: 730, keySize: 2048, algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, ...ips.map((ip) => ({ type: 7, ip }))] },
    ],
  });
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(keyFile, pems.private, { mode: 0o600 });
  await fs.writeFile(certFile, pems.cert);
  await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ expires: new Date(Date.now() + 730 * 864e5).toISOString() }));
  return { key: pems.private, cert: pems.cert };
}
