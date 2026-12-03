import crypto from 'node:crypto';
import { AIError, buildAIRequest } from './ai-contracts.js';

export function limitForAction(action) {
  if(action==='researchOpponent')return 6;
  return action === 'planSeason' ? 60 : 30;
}

export async function consumeRateLimit(query, userId, action, limit) {
  const { rows } = await query(
    `INSERT INTO ai_rate_limit (user_id, action, window_start, count)
     VALUES ($1, $2, now(), 1)
     ON CONFLICT (user_id, action)
     DO UPDATE SET
       count = CASE
         WHEN ai_rate_limit.window_start < now() - interval '1 hour' THEN 1
         ELSE ai_rate_limit.count + 1
       END,
       window_start = CASE
         WHEN ai_rate_limit.window_start < now() - interval '1 hour' THEN now()
         ELSE ai_rate_limit.window_start
       END
     RETURNING count, $3::integer AS limit`,
    [userId, action, limit]
  );
  if (!rows?.[0]) throw new Error('KI-Limit konnte nicht geprüft werden.');
  return Number(rows[0].count);
}

function sendError(res, error, requestId) {
  const normalized = error instanceof AIError
    ? error
    : new AIError('AI_PROVIDER', 'KI-Anfrage fehlgeschlagen.', { status: 500, retryable: false });
  return res.status(normalized.status || 502).json({
    error: normalized.message,
    code: normalized.code || 'AI_PROVIDER',
    retryable: normalized.retryable === true,
    requestId,
    providerStatus: normalized.providerStatus || undefined
  });
}

function payloadSize(payload) {
  try { return Buffer.byteLength(JSON.stringify(payload)); }
  catch { return null; }
}

export function createAIHandler({ requireMembership, query, generate, getApiKey, logger = console }) {
  if (typeof requireMembership !== 'function' || typeof query !== 'function') throw new TypeError('KI-Handler benötigt Authentifizierung und Datenbankzugriff.');
  if (typeof generate !== 'function' || typeof getApiKey !== 'function') throw new TypeError('KI-Handler benötigt Gemini-Transport und Schlüsselzugriff.');

  return async function aiHandler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      res.status(405).json({ error: 'Methode nicht erlaubt.' });
      return;
    }

    const requestId = `ai_${crypto.randomUUID()}`;
    let action = '';
    try {
      const auth = await requireMembership(req, res);
      if (!auth) return;
      if (auth.role === 'player') throw new AIError('AI_FORBIDDEN', 'Die Mannschafts-KI ist für Spieler nicht freigegeben.', { status: 403 });
      if(req.body?.action==='researchOpponent'&&!['admin','coach','assistant'].includes(auth.role))throw new AIError('AI_FORBIDDEN','Nur das Trainerteam kann eine Webrecherche starten.',{status:403});

      const apiKey = String(getApiKey() || '');
      if (!apiKey) throw new AIError('AI_NOT_CONFIGURED', 'Serverseitige KI ist noch nicht konfiguriert.', { status: 503 });

      action = String(req.body?.action || '');
      if(action==='individualPlanRegeneration')throw new AIError('AI_FORBIDDEN','Bitte die geschützte Individualplanung verwenden.',{status:403});
      const payload = req.body?.payload || {};
      buildAIRequest(action, payload);

      const limit = limitForAction(action);
      const used = await consumeRateLimit(query, auth.sub, action, limit);
      if (used > limit) {
        throw new AIError('AI_RATE_LIMIT', 'KI-Limit erreicht ('+used+'/'+limit+' Aufrufe im aktuellen Stundenfenster). Bitte später erneut versuchen.', { status: 429, retryable: true });
      }

      const result = await generate({ action, payload, apiKey, requestId });
      if (action === 'summarizeTraining') {
        res.status(200).json({ text: result.value.text, model: result.model, requestId: result.requestId });
        return;
      }
      if (action === 'explainTactic') {
        res.status(200).json({
          text: result.value.explanation,
          coachingPoints: result.value.coachingPoints,
          model: result.model,
          requestId: result.requestId
        });
        return;
      }
      res.status(200).json({ data: result.value, model: result.model, requestId: result.requestId });
    } catch (error) {
      const normalized = error instanceof AIError ? error : null;
      logger.error('[gemini]', {
        action,
        requestId,
        code: normalized?.code || 'AI_PROVIDER',
        status: normalized?.status || 500,
        providerStatus: normalized?.providerStatus || null,
        retryable: normalized?.retryable === true,
        payloadBytes: payloadSize(req.body?.payload || {})
      });
      sendError(res, error, requestId);
    }
  };
}
