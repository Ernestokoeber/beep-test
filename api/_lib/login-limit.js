import { createHash } from 'node:crypto';

export async function consumeLoginAttempt(execute, email) {
  const subject = createHash('sha256').update(email).digest('hex');
  await execute("DELETE FROM auth_rate_limit WHERE window_start < clock_timestamp() - interval '1 day'");
  const { rows } = await execute(
    `INSERT INTO auth_rate_limit (subject_hash, window_start, count)
     VALUES ($1, clock_timestamp(), 1)
     ON CONFLICT (subject_hash) DO UPDATE SET
       count = CASE WHEN auth_rate_limit.window_start < clock_timestamp() - interval '15 minutes'
         THEN 1 ELSE LEAST(auth_rate_limit.count + 1, 11) END,
       window_start = CASE WHEN auth_rate_limit.window_start < clock_timestamp() - interval '15 minutes'
         THEN clock_timestamp() ELSE auth_rate_limit.window_start END
     RETURNING count`, [subject]
  );
  if (!rows[0]) throw new Error('Anmeldelimit konnte nicht geprüft werden.');
  return Number(rows[0].count) <= 10;
}
