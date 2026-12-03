import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import pg from 'pg';
import { databaseConfig } from '../api/_lib/database-config.js';

const directory = mkdtempSync(join(tmpdir(), 'courthub-tls-'));
function certificate(name, san) {
  const key = join(directory, name + '.key'), cert = join(directory, name + '.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=isolated-test', '-addext', 'subjectAltName=' + san, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}
async function connectTo(credentials, env) {
  const sockets = new Set();
  let startupReceived = false;
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    socket.once('data', data => {
      assert.equal(data.readInt32BE(4), 80877103, 'pg must negotiate TLS even if URL requests plaintext');
      socket.write('S');
      const secure = new tls.TLSSocket(socket, { isServer: true, secureContext: tls.createSecureContext(credentials) });
      secure.on('error', () => secure.destroy());
      secure.once('data', () => {
        startupReceived = true;
        const fields = Buffer.from('SERROR\0C28000\0MTLS identity verified by client\0\0');
        const header = Buffer.alloc(5); header[0] = 69; header.writeInt32BE(fields.length + 4, 1);
        secure.end(Buffer.concat([header, fields]));
      });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = databaseConfig({ ...env, DATABASE_URL: `postgres://test:test@127.0.0.1:${server.address().port}/test?sslmode=no-verify&ssl=0&uselibpqcompat=true` });
  const client = new pg.Client({ ...config, connectionTimeoutMillis: 3000 });
  let error;
  try { await client.connect(); } catch (caught) { error = caught; }
  finally { await client.end().catch(() => {}); for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); }
  return { error, startupReceived };
}
try {
  const valid = certificate('matching', 'IP:127.0.0.1');
  const wrong = certificate('wrong-host', 'DNS:wrong.invalid');
  const untrusted = await connectTo(valid, { NODE_ENV: 'production' });
  assert.equal(untrusted.error.code, 'DEPTH_ZERO_SELF_SIGNED_CERT'); assert(!untrusted.startupReceived);
  const mismatch = await connectTo(wrong, { NODE_ENV: 'production', DATABASE_CA_CERT: wrong.cert.toString() });
  assert.equal(mismatch.error.code, 'ERR_TLS_CERT_ALTNAME_INVALID'); assert(!mismatch.startupReceived);
  const trusted = await connectTo(valid, { NODE_ENV: 'production', DATABASE_CA_CERT: valid.cert.toString() });
  assert.equal(trusted.error.code, '28000'); assert(trusted.startupReceived);
  assert.equal(databaseConfig({ NODE_ENV: 'development', DATABASE_URL: 'postgres://localhost/test' }).ssl, false);
  assert.equal(databaseConfig({ NODE_ENV: 'development', DATABASE_URL: 'postgres://external.invalid/test?sslmode=disable' }).ssl.rejectUnauthorized, true);
  for (const file of ['api/_lib/db.js', 'scripts/migrate.mjs']) assert(readFileSync(file, 'utf8').includes('...databaseConfig()'));
  console.log('PASS real pg TLS negotiation: untrusted certificate and wrong hostname rejected, trusted matching server accepted, URL downgrade blocked');
} finally { rmSync(directory, { recursive: true, force: true }); }
