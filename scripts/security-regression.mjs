import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { validPushEndpoint } from '../api/_lib/push-endpoint.js';

// Disposable PostgreSQL engine: real SQL, handlers, hashing and JWTs. The local
// transport serializes connections; production row locking also needs deployment
// verification on PostgreSQL with independent connections.
const db = new PGlite();
const sql = file => readFileSync(file, 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
await db.exec(sql('schema.sql'));
for (const file of readdirSync('migrations').filter(f => /\d\.sql$|[a-z]\.sql$/.test(f) && !f.endsWith('.down.sql')).sort()) await db.exec(sql('migrations/' + file));
// Migration must be additive and repeatable on an existing schema.
await db.exec(sql('migrations/20261203_0001_auth_rate_limit.sql'));
let tail = Promise.resolve();
const seen = [];
async function acquire() { const previous = tail; let release; tail = new Promise(r => { release = r; }); await previous; return release; }
async function execute(text, params) {
  seen.push(text);
  const result = await db.query(text, params);
  return { ...result, rowCount: result.affectedRows ?? result.rows.length };
}
globalThis.__beepTestPool = {
  query: async (...args) => { const release = await acquire(); try { return await execute(...args); } finally { release(); } },
  connect: async () => { const release = await acquire(); return { query: execute, release }; }
};
process.env.DATABASE_URL = 'postgres://isolated.invalid/security-tests';
process.env.JWT_SECRET = randomBytes(48).toString('base64url');
process.env.BOOTSTRAP_ADMIN_EMAIL = 'admin@security.invalid';
process.env.BOOTSTRAP_ADMIN_SECRET = randomBytes(48).toString('base64url');
process.env.REGISTRATION_INVITE_CODE = randomBytes(32).toString('base64url');
process.env.ATLAS_WEBHOOK_SECRET = randomBytes(48).toString('base64url');
const { default: register } = await import('../api/_handlers/auth/register.js');
const { default: login } = await import('../api/_handlers/auth/login.js');
const { default: members } = await import('../api/members.js');
const { default: checkin } = await import('../api/checkin/public.js');
const { default: manageCheckin } = await import('../api/checkin/manage.js');
const { default: atlas } = await import('../api/games/atlas-webhook.js');
const { createIndividualPushHandler } = await import('../api/_handlers/individual/push.js');
const { createIndividualReminderHandler } = await import('../api/_handlers/individual/reminders.js');
const { createIndividualAIDraftHandler } = await import('../api/_handlers/individual/ai-drafts.js');
const response = () => ({ statusCode: 200, headers: {}, setHeader(k,v) { this.headers[k] = v; }, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } });
async function call(handler, { method = 'POST', token, body, query = {}, headers = {} } = {}) {
  const res = response();
  await handler({ method, body, query, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers } }, res);
  return res;
}
const account = (email, inviteCode) => ({ email, password: 'Isolated-test-password-123', displayName: 'Testperson', inviteCode });
const adminEmail = process.env.BOOTSTRAP_ADMIN_EMAIL;
for (const body of [account(adminEmail), account(adminEmail, process.env.REGISTRATION_INVITE_CODE), account('other@security.invalid', process.env.BOOTSTRAP_ADMIN_SECRET)]) {
  assert.equal((await call(register, { body })).statusCode, 403);
}
assert.equal((await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 0);
const first = await call(register, { body: account(adminEmail, process.env.BOOTSTRAP_ADMIN_SECRET) });
assert.equal(first.statusCode, 201, JSON.stringify(first.body));
assert.equal(first.body.user.role, 'admin');
const admin = first.body, org = admin.user.organization.id;
const duplicateSecret = seen.length;
const known = await call(register, { body: account(adminEmail, 'invalid') });
const unknown = await call(register, { body: account('unknown@security.invalid', 'invalid') });
assert.equal(known.statusCode, 403); assert.deepEqual(known.body, unknown.body);
assert(!seen.slice(duplicateSecret).some(s => s.includes('SELECT 1 FROM users WHERE email')));
const second = await call(register, { body: account('coach@security.invalid', process.env.REGISTRATION_INVITE_CODE) });
assert.equal(second.statusCode, 201); assert.equal(second.body.user.role, 'coach');
for (let i = 0; i < 10; i++) assert.equal((await call(login, { body: { email: adminEmail.toUpperCase(), password: 'incorrect' } })).statusCode, 401);
const limited = await call(login, { body: account(adminEmail) });
assert.equal(limited.statusCode, 429); assert.equal(limited.headers['Retry-After'], '900'); assert(!limited.body.token);
await db.query("UPDATE auth_rate_limit SET window_start = clock_timestamp() - interval '16 minutes'");
assert.equal((await call(login, { body: account(adminEmail) })).statusCode, 200);
const fake = 'nobody@security.invalid';
await Promise.all(Array.from({ length: 14 }, () => call(login, { body: { email: fake, password: 'wrong' } })));
assert.equal((await db.query('SELECT count FROM auth_rate_limit WHERE subject_hash=$1', [createHash('sha256').update(fake).digest('hex')])).rows[0].count, 11);
assert.equal((await call(login, { body: { email: fake, password: 'wrong' } })).statusCode, 429);
console.log('PASS bootstrap secret, authorized registration, email privacy, atomic login quota and recovery');

assert.equal((await call(members, { method: 'PATCH', token: admin.token, body: { userId: admin.user.id, role: 'coach' } })).statusCode, 409);
assert.equal((await call(members, { method: 'PATCH', token: admin.token, body: { userId: second.body.user.id, role: 'admin' } })).statusCode, 200);
const concurrent = await Promise.all([
  call(members, { method: 'PATCH', token: admin.token, body: { userId: admin.user.id, role: 'coach' } }),
  call(members, { method: 'PATCH', token: second.body.token, body: { userId: second.body.user.id, role: 'coach' } })
]);
assert.deepEqual(concurrent.map(r => r.statusCode).sort(), [200, 409]);
assert.equal((await db.query("SELECT count(*)::int AS n FROM memberships WHERE organization_id=$1 AND role='admin'", [org])).rows[0].n, 1);
assert(seen.some(s => s.includes('SELECT id FROM organizations') && s.includes('FOR UPDATE')));
console.log('PASS last-administrator invariant and transaction lock placement (serialized PostgreSQL engine)');

// Player authority comes from a one-time profile invitation, never a roster ID.
const profile = (await db.query('INSERT INTO individual_profiles(organization_id,player_profile_id,coach_user_id) VALUES ($1,$2,$3) RETURNING *', [org, 'player-one', admin.user.id])).rows[0];
const inviteToken = randomBytes(32).toString('base64url');
await db.query("INSERT INTO individual_invites(organization_id,individual_profile_id,token_hash,created_by,expires_at) VALUES ($1,$2,$3,$4,clock_timestamp()+interval '1 hour')", [org, profile.id, createHash('sha256').update(inviteToken).digest('hex'), admin.user.id]);
const registeredPlayer = await call(register, { body: { ...account('player@security.invalid'), individualInviteToken: inviteToken } });
assert.equal(registeredPlayer.statusCode, 201, JSON.stringify(registeredPlayer.body));
const player = registeredPlayer.body;
const trainingId = 'tr_security';
const workspace = { players: [{ id: 'player-one', name: 'Spieler Eins', position: 'Point Guard' }, { id: 'player-two', name: 'Andere Person' }], trainings: [{ id: trainingId, date: '2026-12-03' }], games: [] };
await db.query('UPDATE workspaces SET data=$1 WHERE organization_id=$2', [JSON.stringify(workspace), org]);
const linkToken = randomBytes(32).toString('base64url');
const link = (await db.query("INSERT INTO checkin_links(organization_id,training_id,token_hash,expires_at) VALUES ($1,$2,$3,clock_timestamp()+interval '1 hour') RETURNING id", [org, trainingId, createHash('sha256').update(linkToken).digest('hex')])).rows[0].id;
assert.equal((await call(checkin, { method: 'GET', query: { token: linkToken } })).statusCode, 401);
const roster = await call(checkin, { method: 'GET', token: player.token, query: { token: linkToken } });
assert.equal(roster.statusCode, 200); assert.deepEqual(roster.body.players.map(p => p.id), ['player-one']);
assert.equal((await call(checkin, { token: player.token, body: { token: linkToken, playerId: 'player-two' } })).statusCode, 403);
assert.equal((await call(checkin, { token: player.token, body: { token: linkToken, playerId: 'player-one' } })).statusCode, 200);
await db.query('INSERT INTO checkin_submissions(link_id,player_id,player_name) VALUES ($1,$2,$3)', [link, 'player-two', 'Unverified legacy claim']);
const trainer = second.body;
const submissions = await call(manageCheckin, { method: 'GET', token: trainer.token, query: { trainingId } });
assert.equal(submissions.statusCode, 200); assert.deepEqual(submissions.body.submissions.map(s => s.playerId), ['player-one']);
const otherOrg = (await db.query("INSERT INTO organizations(name,slug) VALUES ('Other','security-other') RETURNING id")).rows[0].id;
await db.query('UPDATE checkin_links SET organization_id=$1 WHERE id=$2', [otherOrg, link]);
assert.equal((await call(checkin, { token: player.token, body: { token: linkToken, playerId: 'player-one' } })).statusCode, 403);
await db.query('UPDATE checkin_links SET organization_id=$1,revoked_at=clock_timestamp() WHERE id=$2', [org, link]);
assert.equal((await call(checkin, { token: player.token, body: { token: linkToken, playerId: 'player-one' } })).statusCode, 410);
console.log('PASS QR identity binding, private roster, cross-team denial, revocation and legacy exclusion');

const endpoint = 'https://fcm.googleapis.com/fcm/send/test-subscription';
for (const value of ['https://127.0.0.1/x', 'https://[::1]/x', 'https://169.254.169.254/latest', 'https://fcm.googleapis.com.attacker.invalid/x', 'https://fcm.googleapis.com@attacker.invalid/x', 'https://attacker.invalid@fcm.googleapis.com/x', 'https://fcm.googleapis.com:444/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com/x#fragment', 'https://fcm.googleapis.com\\@attacker.invalid/x']) assert(!validPushEndpoint(value), value);
for (const value of [endpoint, 'https://updates.push.services.mozilla.com/wpush/v2/example', 'https://web.push.apple.com/example', 'https://wns2.notify.windows.com/example']) assert(validPushEndpoint(value), value);
const push = createIndividualPushHandler();
assert.equal((await call(push, { token: player.token, body: { endpoint: 'https://attacker.invalid/x', keys: { p256dh: 'unused', auth: 'unused' } } })).statusCode, 400);
assert.equal((await call(push, { token: player.token, body: { endpoint, keys: { p256dh: 'test-key', auth: 'test-auth' } } })).statusCode, 200);
// Previously stored malicious subscriptions must also be stopped at send time.
await db.query('INSERT INTO individual_push_subscriptions(individual_profile_id,endpoint_hash,endpoint,p256dh,auth_secret) VALUES ($1,$2,$3,$4,$5)', [profile.id, 'legacy-bad', 'https://127.0.0.1/internal', 'test-key', 'test-auth']);
await db.query("INSERT INTO individual_notifications(individual_profile_id,notification_key,kind,due_at,payload) VALUES ($1,'security-focus','focus',clock_timestamp()-interval '1 second',$2)", [profile.id, JSON.stringify({ title: 'PRIVATE COACHING', cueOne: 'PRIVATE CUE' })]);
process.env.CRON_SECRET = 'isolated-cron'; process.env.VAPID_PUBLIC_KEY = 'test'; process.env.VAPID_PRIVATE_KEY = 'test'; process.env.VAPID_SUBJECT = 'mailto:test@example.invalid';
const sent = [];
const reminder = createIndividualReminderHandler({ webpush: { setVapidDetails() {}, async sendNotification(subscription, payload) { sent.push({ subscription, payload }); } }, processQueuedDrafts: async () => 0 });
assert.equal((await call(reminder, { method: 'GET', headers: { authorization: 'Bearer isolated-cron' } })).statusCode, 200);
assert.equal(sent.length, 1); assert.equal(sent[0].subscription.endpoint, endpoint); assert(!sent[0].payload.includes('PRIVATE'));
assert.equal((await db.query("SELECT active FROM individual_push_subscriptions WHERE endpoint_hash='legacy-bad'")).rows[0].active, false);
assert.equal((await call(push, { method: 'DELETE', token: player.token, body: { endpoint } })).statusCode, 200);
assert.equal((await db.query('SELECT active FROM individual_push_subscriptions WHERE endpoint=$1', [endpoint])).rows[0].active, false);
console.log('PASS push SSRF rejection at registration and delivery, vendor controls, revocation and payload privacy');

const hook = pkg => call(atlas, { body: { gameId: pkg.game_id, package: pkg }, headers: { 'x-atlas-webhook-secret': process.env.ATLAS_WEBHOOK_SECRET } });
const packageFor = (id, checksum, size) => ({ schema_version: 'game-analysis-overview.v1', game_id: id, checksum, data: 'ü'.repeat(size), game: { home: 'Test', away: id, date: '2026-12-03' } });
const firstPackage = packageFor('security-game-1', 'security-checksum-one', 100);
assert.equal((await hook(firstPackage)).statusCode, 201);
assert.equal((await hook(firstPackage)).statusCode, 200);
let quotaHit = false;
for (let i = 0; i < 5; i++) {
  const before = (await db.query('SELECT data,version FROM workspaces WHERE organization_id=$1', [org])).rows[0];
  const result = await hook(packageFor('security-quota-' + i, 'security-checksum-quota-' + i, 600_000));
  if (result.statusCode === 413) {
    quotaHit = true;
    const after = (await db.query('SELECT data,version FROM workspaces WHERE organization_id=$1', [org])).rows[0];
    assert.deepEqual(after, before);
    assert.equal((await db.query('SELECT 1 FROM atlas_import_receipts WHERE checksum=$1', ['security-checksum-quota-' + i])).rows.length, 0);
    break;
  }
  assert.equal(result.statusCode, 201, JSON.stringify(result.body));
}
assert(quotaHit);
assert.equal((await db.query('SELECT data FROM workspaces WHERE organization_id=$1', [org])).rows[0].data.players.length, 2);
console.log('PASS cumulative UTF-8 workspace quota, Atlas replay and atomic no-data-loss rejection');

// The actual draft handler is exercised for both actions using valid persisted
// session data. No provider request is made after quota exhaustion.
const session = (await db.query("INSERT INTO individual_sessions(organization_id,coach_user_id,scheduled_for,status) VALUES ($1,$2,clock_timestamp(),'completed') RETURNING id", [org, admin.user.id])).rows[0];
await db.query('INSERT INTO individual_session_participants(session_id,individual_profile_id) VALUES ($1,$2)', [session.id, profile.id]);
await db.query("INSERT INTO ai_rate_limit(user_id,action,count) VALUES ($1,'individualTrainingDraft',30)", [admin.user.id]);
let providerCalls = 0;
const drafts = createIndividualAIDraftHandler({ requireMembership: async () => ({ sub: admin.user.id, organization_id: org, role: 'admin' }), generate: async () => { providerCalls++; throw new Error('must not call provider'); } });
for (const action of ['generate', 'regenerate']) assert.equal((await call(drafts, { body: { action, profileId: profile.id, sessionId: session.id } })).statusCode, 429);
assert.equal(providerCalls, 0);
assert.equal((await db.query('SELECT 1 FROM individual_ai_drafts')).rows.length, 0);
console.log('PASS draft generation and regeneration quota enforced before state writes and Gemini');
await db.close();
