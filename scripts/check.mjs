import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scripts = [
  'js/friday-position-exercises.js', 'js/friday-individual.js', 'js/friday-personal-sets.js', 'js/friday-session-plan.js', 'js/friday-training.js',
  'js/training-proposals.js', 'js/individual-plan-browser.js', 'js/exercise-library-core.js',
  'api/_handlers/individual/plan-proposals.js', 'api/_lib/training-proposals.js', 'api/_lib/training-regeneration-contract.js',
  'js/individual-plan-editor.js', 'api/_lib/individual-plan-review.js',
  'scripts/export-pnr-blender.mjs', 'scripts/render-pnr-blender.mjs', 'scripts/pnr-athlete-asset.mjs',
  ...['bootstrap.js','core.mjs','clock.mjs','journal.mjs','merge.mjs','bridge.mjs','controller.mjs','view.mjs','report.mjs','export.mjs'].map(file=>'js/live-game/'+file),
  'js/coaching-staff.js', 'js/coaching-staff.mjs',
  'js/training-timer.js', 'js/navigation.js', 'js/court.js', 'js/players.js',
  'js/development-core.js',
  'js/development-import.js',
  'js/training-live.js',
  'js/training-pages.js', 'js/drill-sketches.js', 'api/_lib/drill-sketches.js',
  'js/coach-briefing.js',
  'js/insight-model.js', 'js/insights.js',
  'js/calendar.js',
  'js/scouting-model.js', 'js/scouting-pages.js', 'api/_lib/opponent-research.js', 'api/_lib/scouting-official.js',
  'js/library-pages.js', 'js/drills.js', 'js/notes.js', 'js/exercise-catalog-data.js', 'js/exercise-catalog.js',
  'js/training-shots.js',
  'js/station-training.js',
  'js/util.js', 'js/storage.js', 'js/api.js', 'js/individual-training.js', 'js/individual-live.js', 'js/individual-copy.js', 'js/individual-player-view.js', 'js/individual-invite.js', 'js/sync.js', 'js/ai-core.js', 'js/aiimport.js',
  'js/schedule.js', 'js/season-ai-draft.js', 'js/seasonplanner.js', 'js/training.js', 'js/tactics.js', 'js/screen-academy.js',
  'js/play-designer/main.js', 'js/play-designer/styles.js', 'js/play-designer/rendering.js',
  'js/play-designer/court-enhancements.js', 'js/play-designer/layout-fix.js',
  'js/play-designer/timing-core.js', 'js/play-designer/timing-fix.js',
  'js/play-designer/defensive-reactions.js',
  'js/play-designer/complete-delete.js',
  'js/play-designer/quick-core.js', 'js/play-designer/quick-styles.js',
  'js/play-designer/quick-pointer-fix.js', 'js/play-designer/quick-editor.js',
  'js/play-designer/editor-shell.js', 'js/play-designer/editor-toolbar.js',
  'js/play-designer/phase-rail.js', 'js/play-designer/court-stage.js',
  'js/play-designer/action-timeline.js', 'js/play-designer/phase-instructions.js',
  'js/play-designer/play-preview.js', 'js/play-designer/animation-player.js',
  'js/play-designer/court-view.js', 'js/play-designer/court-3d.js', 'js/play-designer/athlete-rig.js', 'js/play-designer/board-athlete-motion.js', 'js/play-designer/basketball-film.js', 'js/play-designer/basketball-choreography.js', 'js/play-designer/basketball-footwork.js',
  'js/play-designer/export-dialog.js', 'js/play-designer/play-library.js',
  'js/play-designer/ai-explanation.js',
  'js/play-designer/quick-workflow.js',
  'js/play-designer/quick-reorder.js', 'js/play-designer/tactic-trash.js',
  'js/play-designer/gif-encoder.js', 'js/play-designer/pdf-writer.js',
  'js/play-designer/history.js',
  'js/play-designer/viewer.js', 'js/play-designer/exports.js',
  'js/video-import/core.js', 'js/video-import/styles.js', 'js/video-import/alignment.js',
  'js/video-import/compatibility.js', 'js/video-import/tracker-v2.js',
  'js/video-import/tracker-install.js', 'js/video-import/screen-recognition.js',
  'js/video-import/main.js', 'js/tablecrew.js', 'js/jerseys.js', 'js/history.js', 'js/account.js', 'js/app.js',
  'js/personal-training.js', 'js/personal-core.mjs', 'js/personal-rehab.mjs', 'api/_handlers/individual/personal.js',
  'js/checkin.js', 'js/games.js', 'js/opponents.js',
  'api/_lib/db.js', 'api/_lib/http.js', 'api/_lib/auth.js', 'api/_lib/workspace-data.js',
  'api/_lib/individual-weekly-focus.js', 'api/_lib/individual-training.js', 'api/_lib/individual-access.js', 'api/_lib/individual-pilot.js',
  'api/_lib/ai-contracts.js', 'api/_lib/gemini-client.js', 'api/_lib/ai-handler.js',
  'api/auth/[route].js', 'api/_handlers/auth/register.js', 'api/_handlers/auth/login.js', 'api/_handlers/auth/me.js',
  'api/workspace.js', 'api/members.js', 'api/ai/gemini.js',
  'api/_lib/checkin.js', 'api/checkin/manage.js', 'api/checkin/public.js', 'api/checkin/qr.js',
  'api/games/sync.js', 'api/games/atlas.js', 'api/games/atlas-webhook.js',
  'api/individual/[route].js',
  'api/_handlers/individual/overview.js', 'api/_handlers/individual/manage.js', 'api/_handlers/individual/invite.js', 'api/_handlers/individual/sync.js',
  'api/_handlers/individual/ai-drafts.js', 'api/_handlers/individual/push.js', 'api/_handlers/individual/reminders.js'
];

scripts.push('scripts/migrate.mjs', 'api/_lib/database-config.js', 'api/_lib/login-limit.js', 'api/_lib/push-endpoint.js');

for (const file of scripts) execFileSync(process.execPath, ['--check', resolve(root, file)], { stdio: 'inherit' });
for (const file of ['package.json', 'manifest.webmanifest', 'vercel.json']) JSON.parse(readFileSync(resolve(root, file), 'utf8'));

const serviceWorker = readFileSync(resolve(root, 'sw.js'), 'utf8');
const assets = [...serviceWorker.matchAll(/'\.\/(.+?)'/g)].map((match) => match[1]);
for (const asset of assets) {
  const localAsset = asset.split('?')[0];
  if (!existsSync(resolve(root, localAsset))) throw new Error('Service-Worker-Asset fehlt: ' + asset);
}

const frontend = ['index.html', ...scripts.filter((file) => file.startsWith('js/'))]
  .map((file) => readFileSync(resolve(root, file), 'utf8'))
  .join('\n');
if (frontend.includes('generativelanguage.googleapis.com')) {
  throw new Error('Gemini darf nicht direkt aus dem Browser aufgerufen werden.');
}

const exportsSource = readFileSync(resolve(root, 'js/play-designer/exports.js'), 'utf8');
if (exportsSource.includes('gif.worker.js') || exportsSource.includes('gif.js@')) {
  throw new Error('GIF-Export darf keinen externen Worker mehr verwenden.');
}
if (exportsSource.includes('jspdf@') || exportsSource.includes('cdn.jsdelivr.net/npm/jspdf')) {
  throw new Error('Play-PDFs müssen vollständig lokal erzeugt werden.');
}

console.log('CourtHub: statische Prüfungen erfolgreich.');


