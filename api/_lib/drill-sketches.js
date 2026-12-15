import { createHash } from 'node:crypto';
import { canWrite } from './auth.js';
import { query, transaction } from './db.js';

// Use the same additive initialization as personal training on a fresh installation.
export const SKETCH_SCHEMA = `CREATE TABLE IF NOT EXISTS drill_sketches (
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK (id ~ '^[0-9a-f]{64}$'),
  image BYTEA NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 786432),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id)
)`;
const MAX_IMAGE = 768 * 1024;
const MAX_TEAM = 128 * 1024 * 1024;

// Only accept bounded, single-frame JPEG output from the canvas encoder.
// Never serve user content as a document. The client sets the image MIME type.
function jpeg(encoded) {
  if (typeof encoded !== 'string' || encoded.length > MAX_IMAGE * 4 / 3) return null;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 20 || bytes.toString('base64') !== encoded ||
      bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
  let frame = false;
  for (let i = 2; i + 4 < bytes.length;) {
    if (bytes[i++] !== 0xff) return null;
    const code = bytes[i++];
    const len = bytes.readUInt16BE(i);
    if (len < 2 || i + len >= bytes.length) return null;
    if (code === 0xda) return frame && len >= 6 ? bytes : null;
    if (code === 0xc0 || code === 0xc2) {
      if (frame || len < 11) return null;
      const h = bytes.readUInt16BE(i + 3), w = bytes.readUInt16BE(i + 5);
      if (!w || !h || Math.max(h,w) > 1800) return null;
      frame = true;
    } else if (code !== 0xdb && code !== 0xc4 && code !== 0xdd && !(code >= 0xe0 && code <= 0xef)) return null;
    i += len;
  }
  return null;
}

export async function drillSketch(req, res, auth, db = { query, transaction }) {
  const org = auth.organization_id;
  const id = req.query.sketch;
  if (!org || !['admin','coach','assistant','viewer'].includes(auth.role))
    return res.status(403).json({error: 'Kein Zugriff auf die Skizzen.'});
  if (req.method === 'GET') {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
      return res.status(400).json({error: 'Ungültige Skizzen-ID.'});
    const { rows } = await db.query('SELECT image FROM drill_sketches WHERE organization_id = $1 AND id = $2', [org, id]);
    if (!rows.length) return res.status(404).json({error: 'Skizze nicht gefunden.'});
    return res.status(200).json({image: Buffer.from(rows[0].image).toString('base64')});
  }
  if (!canWrite(auth.role)) return res.status(403).json({error: 'Nur das Trainerteam darf Skizzen hochladen.'});
  const image = id === 'upload' && jpeg(req.body?.image);
  if (!image) return res.status(400).json({error: 'Ungültiges oder zu großes Bild.'});
  const key = createHash('sha256').update(image).digest('hex');
  const stored = await db.transaction(async client => {
    const exists = await client.query("SELECT to_regclass('drill_sketches') IS NOT NULL AS present");
    if (!exists.rows[0].present) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('courthub-schema-migrations'))");
      await client.query(SKETCH_SCHEMA);
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['sketch:' + org]);
    const { rows } = await client.query(
      'SELECT sum(octet_length(image)) AS used, bool_or(id = $2) AS present FROM drill_sketches WHERE organization_id = $1',
      [org, key]);
    if (rows[0].present) return true;
    if (Number(rows[0].used) + image.length > MAX_TEAM) return false;
    await client.query('INSERT INTO drill_sketches (organization_id, id, image) VALUES ($1, $2, $3)', [org,key,image]);
    return true;
  });
  if (!stored) return res.status(413).json({error: 'Der Skizzenspeicher des Teams ist voll.'});
  return res.status(200).json({id:key});
}
