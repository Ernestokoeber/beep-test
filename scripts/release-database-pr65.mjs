// Explicit release tooling. Never called by the application or its normal build.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { databaseConfig } from '../api/_lib/database-config.js';

const mode = process.argv[2] || 'inspect';
assert(['inspect', 'prepare', 'apply'].includes(mode), 'Unknown release mode');
if (mode !== 'inspect') assert.equal(process.env.COURTHUB_RELEASE_AUTHORIZE, 'pr65-20261203', 'Explicit release authorization missing');
const connection = new URL(process.env.DATABASE_URL);
assert.equal(connection.hostname, 'pooled.db.prisma.io', 'Unexpected runtime database host');
assert.equal(connection.pathname, '/postgres', 'Unexpected runtime database name');
// Prisma documents identical credentials for its pooled and direct endpoints.
connection.hostname = 'db.prisma.io';
connection.searchParams.delete('options');
const config = databaseConfig({ ...process.env, DATABASE_URL: connection.href });
const pool = new pg.Pool({ ...config, max: 1, connectionTimeoutMillis: 15000 });
const client = await pool.connect();
const backup = 'courthub_pr65_backup_20261203';
const verify = 'courthub_pr65_verify_20261203';
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const qualified = (schema, table) => quote(schema) + '.' + quote(table);
const migration = (await readFile(new URL('../migrations/20261203_0001_auth_rate_limit.sql', import.meta.url), 'utf8'))
  .replace(/^BEGIN;\s*/, '').replace(/COMMIT;\s*$/, '');
async function fingerprint(schema, table) {
  const { rows } = await client.query(`SELECT count(*)::text AS count,
    md5(coalesce(string_agg(md5(to_jsonb(t)::text), '' ORDER BY md5(to_jsonb(t)::text)), '')) AS digest
    FROM ${qualified(schema, table)} t`);
  return rows[0];
}
async function copyTable(from, to, table) {
  await client.query(`CREATE TABLE ${qualified(to, table)} (LIKE ${qualified(from, table)} INCLUDING ALL)`);
  const { rows } = await client.query(`SELECT a.attname FROM pg_attribute a
    WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated=''
    ORDER BY a.attnum`, [qualified(from, table)]);
  const columns = rows.map(row => quote(row.attname)).join(',');
  await client.query(`INSERT INTO ${qualified(to, table)} (${columns}) OVERRIDING SYSTEM VALUE
    SELECT ${columns} FROM ${qualified(from, table)}`);
}
try {
  assert(client.connection.stream.encrypted && client.connection.stream.authorized, 'Verified database TLS required');
  const identity = (await client.query(`SELECT current_database() AS database,current_schema() AS schema,
    (SELECT count(*)::int FROM public.users) AS users,
    (SELECT count(*)::int FROM public.organizations) AS organizations,
    (SELECT count(*)::int FROM public.workspaces) AS workspaces,
    to_regclass('public.auth_rate_limit')::text AS login_counter`)).rows[0];
  console.log('COURTHUB_RELEASE_IDENTITY', JSON.stringify(identity));
  assert.equal(identity.database, 'postgres');
  assert.equal(identity.schema, 'public');
  await client.query("SELECT pg_advisory_lock(hashtext('courthub-pr65-release'))");
  if (mode === 'prepare') {
    const existing = (await client.query('SELECT to_regclass($1)::text AS marker', [qualified(backup, '_release_snapshot')])).rows[0].marker;
    if (!existing) {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await client.query('CREATE SCHEMA ' + quote(backup));
      await client.query('CREATE SCHEMA ' + quote(verify));
      const { rows: tables } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
      assert(tables.some(row => row.tablename === 'workspaces') && tables.some(row => row.tablename === 'checkin_submissions'));
      const manifest = {};
      for (const { tablename } of tables) {
        manifest[tablename] = await fingerprint('public', tablename);
        await copyTable('public', backup, tablename);
        await copyTable(backup, verify, tablename);
        assert.deepEqual(await fingerprint(backup, tablename), manifest[tablename], 'Backup mismatch: ' + tablename);
        assert.deepEqual(await fingerprint(verify, tablename), manifest[tablename], 'Verification copy mismatch: ' + tablename);
      }
      await client.query(`CREATE TABLE ${qualified(backup, '_release_snapshot')} (
        id integer PRIMARY KEY CHECK(id=1), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        manifest jsonb NOT NULL, verified boolean NOT NULL DEFAULT false)`);
      await client.query(`INSERT INTO ${qualified(backup, '_release_snapshot')}(id,manifest) VALUES (1,$1)`, [JSON.stringify(manifest)]);
      await client.query('SET LOCAL search_path TO ' + quote(verify));
      await client.query(migration);
      assert.deepEqual(await fingerprint(verify, 'workspaces'), manifest.workspaces, 'Migration changed workspace data');
      await client.query('COMMIT');
      console.log('COURTHUB_RELEASE_BACKUP', JSON.stringify({ schema: backup, tables: tables.length, workspace: manifest.workspaces }));
    }
    const testUrl = new URL(connection.href);
    testUrl.searchParams.set('options', '-c search_path=' + verify);
    const testPool = new pg.Pool({ ...databaseConfig({ ...process.env, DATABASE_URL: testUrl.href }), max: 3, connectionTimeoutMillis: 15000 });
    try {
      globalThis.__beepTestPool = testPool;
      process.env.DATABASE_URL = testUrl.href;
      process.env.JWT_SECRET = randomBytes(48).toString('base64url');
      const { signToken } = await import('../api/_lib/auth.js');
      const { default: members } = await import('../api/members.js');
      const org = randomUUID(), users = [randomUUID(), randomUUID()];
      await testPool.query('INSERT INTO organizations(id,name,slug) VALUES ($1,$2,$3)', [org, 'Isolated release validation', 'release-' + org]);
      for (const id of users) {
        await testPool.query('INSERT INTO users(id,email,display_name,password_hash) VALUES ($1,$2,$3,$4)', [id, id + '@example.invalid', 'Release validation', 'disabled-test-account']);
        await testPool.query("INSERT INTO memberships(organization_id,user_id,role) VALUES ($1,$2,'admin')", [org, id]);
      }
      const responses = await Promise.all(users.map(async id => {
        const res = { statusCode: 200, setHeader() {}, status(code) { this.statusCode=code;return this; }, json(value) {this.body=value;return this;} };
        await members({method:'PATCH', headers:{authorization:'Bearer '+signToken({id,email:id+'@example.invalid'})}, body:{userId:id,role:'coach'}},res);
        return res.statusCode;
      }));
      assert.deepEqual(responses.sort(), [200,409], 'Concurrent administrator invariant failed');
      const admins = (await testPool.query("SELECT count(*)::int AS count FROM memberships WHERE organization_id=$1 AND role='admin'",[org])).rows[0].count;
      assert.equal(admins,1);
      await client.query(`UPDATE ${qualified(backup, '_release_snapshot')} SET verified=true WHERE id=1`);
      console.log('COURTHUB_RELEASE_VERIFIED', JSON.stringify({schema:verify,administratorStatuses:responses,remainingAdministrators:admins,tlsVerified:true}));
    } finally { await testPool.end(); }
  } else if (mode === 'apply') {
    const snapshot = (await client.query(`SELECT manifest,verified FROM ${qualified(backup, '_release_snapshot')} WHERE id=1`)).rows[0];
    assert(snapshot?.verified, 'Verified backup and migration rehearsal required');
    for (const [table, expected] of Object.entries(snapshot.manifest)) {
      assert.deepEqual(await fingerprint(backup, table), expected, 'Backup no longer matches: ' + table);
    }
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path TO public');
    await client.query('LOCK TABLE public.workspaces IN SHARE MODE');
    const before = await fingerprint('public','workspaces');
    await client.query(migration);
    assert.deepEqual(await fingerprint('public','workspaces'), before, 'Migration changed production workspace data');
    await client.query('COMMIT');
    console.log('COURTHUB_RELEASE_APPLIED',JSON.stringify({backup,workspace:before,tlsVerified:true}));
  }
} catch (error) {
  try { await client.query('ROLLBACK'); } catch {}
  console.error('COURTHUB_RELEASE_FAILED',error.code || error.message);
  process.exitCode=1;
} finally {
  try { await client.query("SELECT pg_advisory_unlock(hashtext('courthub-pr65-release'))"); } catch {}
  client.release();
  await pool.end();
}
