import { drillSketch } from './_lib/drill-sketches.js';
import { query } from './_lib/db.js';
import { canWrite, requireMembership } from './_lib/auth.js';
import { method, noStore, safeError } from './_lib/http.js';
import { filterWorkspaceForRole, hasValidDevelopmentShape, hasValidTacticsShape, serializeWorkspace } from './_lib/workspace-data.js';
import { protectWorkspace } from '../js/live-game/merge.mjs';

export default async function handler(req, res) {
  noStore(res);
  if (!method(req, res, ['GET', 'PUT'])) return;

  try {
    const auth = await requireMembership(req, res);
    if (!auth) return;
    if (auth.role === 'player') return res.status(403).json({ error: 'Spielerkonten haben keinen Zugriff auf den Team-Workspace.' });

    if (req.query?.sketch !== undefined) return await drillSketch(req, res, auth);

    if (req.method === 'GET') {
      const { knownVersion, knownRole } = req.query || {};
      if ((knownVersion !== undefined && (typeof knownVersion !== 'string' || !/^\d+$/.test(knownVersion) || !Number.isSafeInteger(Number(knownVersion)))) ||
          (knownRole !== undefined && !['admin', 'coach', 'assistant', 'viewer'].includes(knownRole))) {
        return res.status(400).json({ error: 'Ungültiger Versionsvergleich.' });
      }
      // Read only metadata from PostgreSQL on unchanged polls. Omitting data from
      // the HTTP response alone would still consume the database transfer quota.
      if (knownVersion !== undefined && knownRole === auth.role) {
        const { rows } = await query(
          'SELECT version, updated_at FROM workspaces WHERE organization_id = $1',
          [auth.organization_id]
        );
        const workspace = rows[0] || { version: 0, updated_at: null };
        if (Number(workspace.version) === Number(knownVersion)) return res.status(200).json({
          unchanged: true, version: Number(workspace.version), updatedAt: workspace.updated_at, role: auth.role
        });
      }
      const { rows } = await query(
        `SELECT data, version, updated_at
           FROM workspaces
          WHERE organization_id = $1`,
        [auth.organization_id]
      );
      const workspace = rows[0] || { data: {}, version: 0, updated_at: null };
      return res.status(200).json({
        data: filterWorkspaceForRole(workspace.data, auth.role),
        version: Number(workspace.version || 0),
        updatedAt: workspace.updated_at,
        role: auth.role
      });
    }

    if (!canWrite(auth.role)) return res.status(403).json({ error: 'Nur Trainer dürfen Teamdaten verändern.' });

    const { data, expectedVersion, confirmedGameDeletions = [] } = req.body || {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return res.status(400).json({ error: 'Ungültiger Workspace.' });
    }
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      return res.status(400).json({ error: 'Ungültige Workspace-Version.' });
    }
    if (!hasValidTacticsShape(data)) {
      return res.status(400).json({ error: 'Ungültige Taktikdaten.' });
    }
    if (!hasValidDevelopmentShape(data)) {
      return res.status(400).json({ error: 'Ungültige Entwicklungsdaten.' });
    }
    const latest = await query('SELECT data, version, updated_at FROM workspaces WHERE organization_id = $1', [auth.organization_id]);
    const current = latest.rows[0] || { data: {}, version: 0, updated_at: null };
    if (Number(current.version) !== expectedVersion) return res.status(409).json({
      error: 'Teamdaten wurden zwischenzeitlich verändert.',
      conflict: { data: current.data, version: Number(current.version), updatedAt: current.updated_at }
    });
    // Older builds can fetch a fresh version and then replace its trainings
    // with an older offline snapshot. Keep unrelated legacy writes working.
    if (req.body.trainingMergeVersion !== 1 && (current.data?.trainings?.length || current.data?.trainingReviews?.length)) {
      const previous = current.data;
      if (JSON.stringify(previous.trainings || []) !== JSON.stringify(data.trainings || []) ||
          JSON.stringify(previous.trainingReviews || []) !== JSON.stringify(data.trainingReviews || [])) {
        return res.status(409).json({error:'Bitte CourtHub aktualisieren. Die Trainingsdaten auf dem Server sind geschützt.'});
      }
    }
    delete data._trainingBase;
    let protectedData;
    try { protectedData = protectWorkspace(data, current.data, confirmedGameDeletions); }
    catch (error) { return res.status(['collision','sequence','deletion'].includes(error.code) ? 409 : 400).json({ error: error.message }); }
    let serialized;
    try { serialized = serializeWorkspace(protectedData); }
    catch (error) { if (error.publicStatus) return res.status(error.publicStatus).json({ error: error.message }); throw error; }

    const { rows } = await query(
      `UPDATE workspaces
          SET data = $1::jsonb,
              version = version + 1,
              updated_by = $2,
              updated_at = now()
        WHERE organization_id = $3
          AND version = $4
      RETURNING version, updated_at`,
      [serialized, auth.sub, auth.organization_id, expectedVersion]
    );

    if (rows.length === 0) {
      const current = await query(
        'SELECT data, version, updated_at FROM workspaces WHERE organization_id = $1',
        [auth.organization_id]
      );
      const conflict = current.rows[0] || { data: {}, version: 0, updated_at: null };
      return res.status(409).json({
        error: 'Teamdaten wurden zwischenzeitlich verändert.',
        conflict: {
          data: conflict.data || {},
          version: Number(conflict.version || 0),
          updatedAt: conflict.updated_at
        }
      });
    }

    return res.status(200).json({
      ok: true,
      data: protectedData,
      version: Number(rows[0].version),
      updatedAt: rows[0].updated_at
    });
  } catch (error) {
    return safeError('workspace', error, res, 'Synchronisierung fehlgeschlagen.');
  }
}
