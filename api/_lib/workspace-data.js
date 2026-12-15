export function filterWorkspaceForRole(data, role) {
  const copy = JSON.parse(JSON.stringify(data || {}));
  if (role === 'viewer') {
    delete copy.trainingReviews;
    copy.tactics = Array.isArray(copy.tactics) ? copy.tactics.filter(tactic => tactic?.published === true) : [];
    if (copy.settings && typeof copy.settings === 'object') delete copy.settings.tacticsBoardDraft;
    delete copy.developmentFindings;
    delete copy.developmentImportReceipts;
  }
  return copy;
}

export function hasValidTacticsShape(data) {
  return data?.tactics === undefined || Array.isArray(data.tactics);
}

export function hasValidDevelopmentShape(data) {
  return (data?.developmentFindings === undefined || Array.isArray(data.developmentFindings))
    && (data?.developmentImportReceipts === undefined || Array.isArray(data.developmentImportReceipts));
}
export const MAX_WORKSPACE_BYTES = 4 * 1024 * 1024;

export function serializeWorkspace(data) {
  const serialized = JSON.stringify(data);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_WORKSPACE_BYTES) {
    throw Object.assign(new Error('Der Teamdatenbestand ist zu groß für die Synchronisierung.'), { publicStatus: 413 });
  }
  return serialized;
}
