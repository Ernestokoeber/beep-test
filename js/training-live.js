window.BT = window.BT || {};

BT.trainingLive = (() => {
  const SCHEMA_VERSION = 1;
  const MAX_BACKGROUND_MS = 6 * 60 * 60 * 1000;
  let active = null;
  const identity = () => {const s=BT.sync?.getState?.();return JSON.stringify([s?.user?.id,s?.user?.organization?.id,s?.user?.role,s?.sessionEpoch]);};
  const writable = () => !['viewer','player'].includes(BT.sync?.getState?.().user?.role);
  const authorized = () => active && writable() && active.identity === identity();

  const now = () => Date.now();
  const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));
  const iso = value => new Date(value).toISOString();
  const copy = value => JSON.parse(JSON.stringify(value));
  const text = value => String(value == null ? '' : value);
  const clean = value => text(value).trim();
  const hasAttendance = training => (BT.staff?.playerAttendance(training) || training?.attendance || [])
    .some(item => item.status === 'present');

  function requireAttendance(training) {
    if (hasAttendance(training)) return true;
    BT.util?.toast?.('Bitte zuerst mindestens einen Spieler als anwesend eintragen.');
    location.hash = '#/training/' + encodeURIComponent(training.id) + '/attendance';
    return false;
  }
  const slug = value => clean(value).toLocaleLowerCase('de-DE')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  function durationSeconds(drill) {
    return clamp(Math.round(Number(drill?.minutes || 0) * 60), 30, 4 * 60 * 60);
  }

  function normalizeBlock(raw, index) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const plannedSeconds = clamp(Math.round(Number(source.plannedSeconds ?? source.durationSeconds ?? 600)), 30, 4 * 60 * 60);
    const elapsedMs = clamp(Number(source.elapsedMs || 0), 0, 24 * 60 * 60 * 1000);
    const runningSince = Number.isFinite(Number(source.runningSince)) && Number(source.runningSince) > 0
      ? Number(source.runningSince) : null;
    return {
      id: clean(source.id) || `live_block_${index + 1}`,
      sourceIndex: Number.isInteger(source.sourceIndex) ? source.sourceIndex : index,
      name: clean(source.name) || `Block ${index + 1}`,
      description: text(source.description).slice(0, 6000),
      shotTargets: (source.shotTargets || []).map(target => ({ ...target })),
      intensity: ['low', 'medium', 'high'].includes(source.intensity) ? source.intensity : 'medium',
      plannedSeconds,
      durationSeconds: clamp(Math.round(Number(source.durationSeconds || plannedSeconds)), 30, 4 * 60 * 60),
      elapsedMs,
      runningSince,
      status: ['pending', 'active', 'completed', 'skipped'].includes(source.status) ? source.status : 'pending',
      rating: ['worked', 'repeat', 'problem'].includes(source.rating) ? source.rating : null,
      note: text(source.note).slice(0, 1200),
      startedAt: source.startedAt || null,
      endedAt: source.endedAt || null,
      tacticId: clean(source.tacticId) || null
    };
  }

  function blocksFromPlan(training) {
    return ((training?.plan?.drills) || []).map((drill, index) => normalizeBlock({
      id: clean(drill.id) || `training_${training.id}_block_${index + 1}`,
      sourceIndex: index,
      name: drill.name,
      description: drill.description,
      shotTargets: drill.shotTargets,
      intensity: drill.intensity,
      plannedSeconds: durationSeconds(drill),
      durationSeconds: durationSeconds(drill),
      status: index === 0 ? 'active' : 'pending',
      tacticId: drill.tacticId
    }, index));
  }

  function createSession(training, timestamp = now()) {
    const blocks = blocksFromPlan(training);
    return {
      schemaVersion: SCHEMA_VERSION,
      status: 'active',
      startedAt: iso(timestamp),
      completedAt: null,
      activeIndex: 0,
      totalElapsedMs: 0,
      totalRunningSince: timestamp,
      presentCount: (BT.staff?.playerAttendance(training) || training.attendance || []).filter(item => item.status === 'present').length,
      plannedSeconds: blocks.reduce((sum, block) => sum + block.plannedSeconds, 0),
      blocks,
      events: [{ type: 'session-started', at: iso(timestamp) }],
      report: null,
      updatedAt: iso(timestamp)
    };
  }

  function normalizeSession(training, raw, timestamp = now()) {
    if (!raw || typeof raw !== 'object' || raw.schemaVersion !== SCHEMA_VERSION) return createSession(training, timestamp);
    const blocks = (Array.isArray(raw.blocks) ? raw.blocks : []).map(normalizeBlock);
    if (!blocks.length) return createSession(training, timestamp);
    const status = raw.status === 'completed' ? 'completed' : 'active';
    const activeIndex = clamp(Math.floor(Number(raw.activeIndex || 0)), 0, blocks.length - 1);
    blocks.forEach((block, index) => {
      if (status === 'completed') block.runningSince = null;
      if (index === activeIndex && status === 'active' && block.status === 'pending') block.status = 'active';
      if (index !== activeIndex && status === 'active' && block.status === 'active') block.status = 'pending';
    });
    return {
      schemaVersion: SCHEMA_VERSION,
      status,
      startedAt: raw.startedAt || iso(timestamp),
      completedAt: raw.completedAt || null,
      activeIndex,
      totalElapsedMs: clamp(Number(raw.totalElapsedMs || 0), 0, 7 * 24 * 60 * 60 * 1000),
      totalRunningSince: status === 'active' && Number.isFinite(Number(raw.totalRunningSince))
        ? Number(raw.totalRunningSince) : null,
      presentCount: clamp(Number(raw.presentCount || 0), 0, 100),
      plannedSeconds: clamp(Number(raw.plannedSeconds || blocks.reduce((sum, block) => sum + block.plannedSeconds, 0)), 0, 24 * 60 * 60),
      blocks,
      events: Array.isArray(raw.events) ? raw.events.slice(-300) : [],
      report: raw.report && typeof raw.report === 'object' ? raw.report : null,
      updatedAt: raw.updatedAt || iso(timestamp)
    };
  }

  function runningDelta(since, timestamp) {
    return since == null ? 0 : clamp(timestamp - since, 0, MAX_BACKGROUND_MS);
  }

  function blockElapsed(block, timestamp = now()) {
    return clamp(block.elapsedMs + runningDelta(block.runningSince, timestamp), 0, 24 * 60 * 60 * 1000);
  }

  function totalElapsed(session, timestamp = now()) {
    return clamp(session.totalElapsedMs + runningDelta(session.totalRunningSince, timestamp), 0, 7 * 24 * 60 * 60 * 1000);
  }

  function pauseBlock(block, timestamp = now()) {
    if (block.runningSince == null) return;
    block.elapsedMs = blockElapsed(block, timestamp);
    block.runningSince = null;
  }

  function activeBlock(session) {
    return session.blocks[session.activeIndex] || null;
  }

  function log(session, type, detail, timestamp = now()) {
    session.events.push({ type, at: iso(timestamp), ...(detail || {}) });
    session.events = session.events.slice(-300);
    session.updatedAt = iso(timestamp);
  }

  function toggle(session, timestamp = now()) {
    if (session.status !== 'active') return session;
    const block = activeBlock(session);
    if (!block) return session;
    if (block.runningSince == null) {
      block.runningSince = timestamp;
      block.startedAt ||= iso(timestamp);
      block.status = 'active';
      log(session, 'block-started', { blockId: block.id }, timestamp);
    } else {
      pauseBlock(block, timestamp);
      log(session, 'block-paused', { blockId: block.id, elapsedMs: block.elapsedMs }, timestamp);
    }
    return session;
  }

  function adjust(session, deltaSeconds, timestamp = now()) {
    const block = activeBlock(session);
    if (!block || session.status !== 'active') return session;
    const minimum = Math.max(30, Math.ceil(blockElapsed(block, timestamp) / 1000));
    block.durationSeconds = clamp(block.durationSeconds + deltaSeconds, minimum, 4 * 60 * 60);
    log(session, 'block-duration-adjusted', { blockId: block.id, deltaSeconds, durationSeconds: block.durationSeconds }, timestamp);
    return session;
  }

  function moveTo(session, targetIndex, options = {}, timestamp = now()) {
    if (session.status !== 'active' || !session.blocks.length) return session;
    const nextIndex = clamp(Math.floor(targetIndex), 0, session.blocks.length - 1);
    const current = activeBlock(session);
    pauseBlock(current, timestamp);
    if (options.finishCurrent && current) {
      current.status = options.skipCurrent ? 'skipped' : 'completed';
      current.endedAt = iso(timestamp);
      log(session, options.skipCurrent ? 'block-skipped' : 'block-completed', {
        blockId: current.id,
        elapsedMs: current.elapsedMs
      }, timestamp);
    } else if (current && current.status === 'active' && nextIndex !== session.activeIndex) {
      current.status = 'pending';
    }
    session.activeIndex = nextIndex;
    const target = activeBlock(session);
    if (target && target.status === 'pending') target.status = 'active';
    log(session, 'block-selected', { blockId: target?.id || null, index: nextIndex }, timestamp);
    return session;
  }

  function finishSession(session, timestamp = now()) {
    if (session.status === 'completed') return session;
    const block = activeBlock(session);
    if (block) {
      pauseBlock(block, timestamp);
      if (block.status === 'active') {
        block.status = 'completed';
        block.endedAt = iso(timestamp);
      }
    }
    session.blocks.forEach(item => {
      if (item.status === 'pending' || item.status === 'active') item.status = 'skipped';
      item.runningSince = null;
    });
    session.totalElapsedMs = totalElapsed(session, timestamp);
    session.totalRunningSince = null;
    session.status = 'completed';
    session.completedAt = iso(timestamp);
    session.report = buildReport(session, timestamp);
    log(session, 'session-completed', { actualMs: session.totalElapsedMs }, timestamp);
    return session;
  }

  function buildReport(session, timestamp = now()) {
    const actualMs = session.status === 'completed' ? session.totalElapsedMs : totalElapsed(session, timestamp);
    return {
      plannedSeconds: session.plannedSeconds,
      actualSeconds: Math.round(actualMs / 1000),
      completedBlocks: session.blocks.filter(block => block.status === 'completed').length,
      skippedBlocks: session.blocks.filter(block => block.status === 'skipped').length,
      worked: session.blocks.filter(block => block.rating === 'worked').length,
      repeat: session.blocks.filter(block => block.rating === 'repeat').length,
      problems: session.blocks.filter(block => block.rating === 'problem').length,
      blocks: session.blocks.map(block => ({
        id: block.id,
        name: block.name,
        status: block.status,
        plannedSeconds: block.plannedSeconds,
        scheduledSeconds: block.durationSeconds,
        actualSeconds: Math.round(blockElapsed(block, timestamp) / 1000),
        rating: block.rating,
        note: block.note
      }))
    };
  }

  function formatClock(ms, overtime = false) {
    const seconds = Math.max(0, Math.floor(Math.abs(ms) / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const rest = seconds % 60;
    const base = `${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
    return overtime ? `+${base}` : base;
  }

  function coachingPoints(block, training) {
    const full = BT.trainingInstructions?.descriptionFor(training, block) || clean(block?.description);
    const source = /(?:^|\n)Coaching:/.test(full) ? full.split(/(?:^|\n)Coaching:/)[1].split(/\nAnpassung:/)[0].trim() : full;
    const points = source
      ? source.split(/\n|[•;]+|\.(?:\s+|$)/).map(clean).filter(item => item.length > 2).slice(0, 6)
      : [];
    const context = slug(`${block?.name || ''} ${block?.description || ''} ${training?.plan?.summary || ''}`);
    const add = value => { if (!points.some(item => slug(item) === slug(value))) points.push(value); };
    if (/horns|5 out|five out|flex/.test(context)) {
      add('Spacing halten und Entscheidungen lesen');
      add('Nach dem Pass schneiden und frei weiterspielen');
    }
    if (/no middle|help|defen|verteid/.test(context)) {
      add('Mitte schließen, Baseline vorgeben');
      add('Helpside früh zeigen und laut kommunizieren');
    }
    if (/rebound|ausbox/.test(context)) add('Kontakt herstellen, ausboxen und Ball sichern');
    if (/transition|umschalt/.test(context)) add('Ball stoppen, Paint schützen und Match-up ansagen');
    return points.slice(0, 6).length ? points.slice(0, 6) : ['Ziel und Regeln vor dem Start kurz benennen', 'Kommunikation und spielnahe Entscheidungen einfordern'];
  }

  function tacticFor(block) {
    const source = slug(`${block?.name || ''} ${block?.description || ''}`);
    const stored = (BT.teamStrategy?.activeTactics?.() || []).filter(tactic => !tactic.archived);
    if (block?.tacticId) {
      const exact = stored.find(tactic => tactic.id === block.tacticId);
      if (exact) return exact;
    }
    const scored = stored.map(tactic => {
      const candidates = [tactic.title, tactic.category, ...(tactic.tags || [])].map(slug).filter(Boolean);
      const score = candidates.reduce((best, candidate) => {
        if (source.includes(candidate)) return Math.max(best, candidate.length + 20);
        const overlap = candidate.split(' ').filter(part => part.length > 2 && source.includes(part)).length;
        return Math.max(best, overlap * 5);
      }, 0);
      return { tactic, score };
    }).sort((a, b) => b.score - a.score)[0];
    if (scored?.score >= 5) return scored.tactic;

    const key = /pick and pop|pick pop|pnp/.test(source) ? 'pick-and-pop'
      : /reject|re screen|rescreen/.test(source) ? 'pick-and-roll-reject'
        : /pick and roll|pick roll|pnr/.test(source) ? 'pick-and-roll' : null;
    return key ? stored.find(tactic => tactic.id === key) || null : null;
  }

  function button(label, action, className = '') {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.dataset.liveAction = action;
    if (className) element.className = className;
    return element;
  }

  function createRoot() {
    const root = document.createElement('section');
    root.className = 'training-live';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'training-live-title');
    root.innerHTML = `
      <header class="training-live-header">
        <div><span class="training-live-kicker">CourtHub Coach-Modus</span><h1 id="training-live-title">Training Live</h1></div>
        <button type="button" class="training-live-close" data-live-action="close" aria-label="Training Live schließen">Schließen</button>
      </header>
      <div class="training-live-total">
        <span data-live="session-state">Training läuft</span>
        <strong data-live="total-time">00:00</strong>
        <span data-live="presence">0 Spieler</span>
      </div>
      <button type="button" class="tl-sync" data-live-action="sync-info" aria-haspopup="dialog">
        <span data-live="sync-state" aria-live="polite"></span>
        <span data-live="sync-conflicts" aria-live="polite"></span>
        <span aria-hidden="true">›</span>
      </button>
      <dialog class="tl-sync-info" aria-label="Abgleich dieses Trainings">
        <div class="tl-sync-head"><strong>Abgleich dieses Trainings</strong><button type="button" data-live-action="sync-close">Schließen</button></div>
        <p data-live="sync-detail"></p>
        <p data-live="sync-result" role="status"></p>
        <p data-live="sync-clear" hidden>Keine offenen Konflikte in diesem Training.</p>
        <div data-live="sync-list"></div>
        <button type="button" data-live-action="sync-retry" hidden>Jetzt abgleichen</button>
      </dialog>
      <div class="training-live-progress" data-live="progress" aria-label="Trainingsfortschritt"></div>
      <main class="training-live-main">
        <section class="training-live-current" data-live="current-view">
          <div class="training-live-position"><span data-live="position">Block 1 von 1</span><span data-live="intensity">Mittel</span></div>
          <h2 data-live="block-name">Drill</h2>
          <div class="training-live-clock" data-live="block-time" aria-live="off">00:00</div>
          <p class="training-live-clock-state" data-live="clock-state" role="status">Bereit</p>
          <div class="training-live-primary-controls">
            <button type="button" class="training-live-start" data-live-action="toggle">▶ Start</button>
            <button type="button" data-live-action="minus-one">−1 min</button>
            <button type="button" data-live-action="plus-one">+1 min</button>
            <button type="button" data-live-action="plus-five">+5 min</button>
          </div>
          <p class="training-live-skip-hint">Die Uhr ist nur eine Hilfe: Du kannst jederzeit zum nächsten Block wechseln.</p>
          <div class="training-live-columns">
            <section class="training-live-card">
              <div class="training-live-card-head"><h3>Coaching-Points</h3><button type="button" class="training-live-tactic" data-live-action="tactic" hidden>Taktik anzeigen</button></div>
              <ul data-live="coaching"></ul>
              <div data-live="sketches" hidden></div>
              <details class="training-guide" data-live="instructions-card"><summary>Vollständige Übungsanleitung</summary><div data-live="instructions"></div></details>
              <div data-live="station-instructions"></div>
              <p class="muted" data-live="shot-targets" hidden></p>
              <button type="button" data-live-action="shots" hidden>Würfe erfassen</button>
            </section>
            <section class="training-live-card">
              <h3>Schnellbewertung</h3>
              <div class="training-live-ratings" role="group" aria-label="Block bewerten">
                <button type="button" data-live-rating="worked">✓ Funktioniert</button>
                <button type="button" data-live-rating="repeat">↻ Wiederholen</button>
                <button type="button" data-live-rating="problem">⚠ Problem</button>
              </div>
              <label class="training-live-note">Kurze Trainernotiz<textarea rows="3" maxlength="1200" data-live="note" placeholder="Was ist aufgefallen?"></textarea></label>
            </section>
          </div>
          <section class="training-live-next" data-live="next-card"><span>Als Nächstes</span><strong data-live="next-name">—</strong><small data-live="next-meta"></small></section>
        </section>
        <section class="training-live-summary" data-live="summary-view" hidden>
          <span class="training-live-kicker">Einheit abgeschlossen</span>
          <h2>Trainingsauswertung</h2>
          <div class="training-live-summary-grid" data-live="summary-grid"></div>
          <ol class="training-live-report" data-live="report"></ol>
          <div class="training-live-summary-actions">
            <button type="button" data-live-action="reset">Neue Durchführung starten</button>
            <button type="button" data-live-action="load-management" hidden>Belastung &amp; RPE eintragen</button>
            <button type="button" class="primary" data-live-action="close">Zur Trainingsübersicht</button>
          </div>
        </section>
      </main>
      <footer class="training-live-footer">
        <nav class="training-live-nav" aria-label="Trainingsblöcke steuern">
          <button type="button" data-live-action="previous">← Vorheriger</button>
          <button type="button" data-live-action="skip">Überspringen</button>
          <button type="button" class="primary" data-live-action="next">Nächster Block →</button>
        </nav>
        <div class="training-live-footer-secondary"><button type="button" data-live-action="overview">Alle Blöcke</button><button type="button" class="finish" data-live-action="finish">Training beenden &amp; speichern</button></div>
      </footer>
      <aside class="training-live-sheet" data-live="sheet" hidden aria-label="Alle Trainingsblöcke">
        <div class="training-live-sheet-head"><h2>Trainingsablauf</h2><button type="button" data-live-action="overview-close">Schließen</button></div>
        <ol data-live="block-list"></ol>
      </aside>`;
    return root;
  }

  function syncLabel(state,confirmed,local) {
    if (local==='error') return ['error','Speichern fehlgeschlagen','Die letzte Eingabe ist nicht sicher gespeichert. Bitte diese Ansicht offen lassen und erneut speichern.'];
    if (local==='writing') return ['writing','Speichere …','Die Eingabe wird auf diesem Gerät gespeichert.'];
    if (!state.user) return ['guest','Nur auf diesem Gerät','Im Gastmodus findet kein Abgleich mit dem Team statt.'];
    if (navigator.onLine===false || state.status==='offline' || state.identitySource==='cache') {
      return ['offline',confirmed?'Offline · abgeglichen':'Offline · lokal gespeichert',
        confirmed?'Das Training entspricht dem letzten bestätigten Stand. Andere Geräte können inzwischen Änderungen vorgenommen haben.':
          'Der Abgleich steht noch aus. Sobald die Verbindung zurück ist, CourtHub geöffnet lassen oder erneut öffnen.'];
    }
    if (state.status==='error') return ['error','Abgleich gestört',state.lastError || 'Bitte die Verbindung prüfen und den Abgleich wiederholen.'];
    if (state.status==='syncing') return ['sending','Abgleich läuft …','CourtHub prüft den Teamstand und überträgt ausstehende Änderungen.'];
    if (!confirmed) return ['waiting','Abgleich ausstehend','Auf diesem Gerät gespeichert. Die Bestätigung vom Server steht noch aus.'];
    return ['synced','Synchronisiert','Der Server hat den aktuellen Stand dieser Einheit bestätigt.'];
  }

  function refreshSync() {
    if (!active) return;
    const {root,training}=active;
    const dialog=root.querySelector('.tl-sync-info');
    const bar=root.querySelector('.tl-sync');
    const text=(key,value)=>{
      const el=root.querySelector('[data-live="'+key+'"]');
      if (el.textContent!==value) el.textContent=value;
    };
    if (!authorized()) {
      if (dialog.open) dialog.close();
      root.querySelector('[data-live="sync-list"]').replaceChildren();
      bar.disabled=true;
      bar.dataset.state='error';
      text('sync-state','Anmeldung prüfen');
      text('sync-conflicts','');
      return;
    }
    let info;
    try { info=BT.sync?.trainingStatus?.(training.id); }
    catch { info={state:{},open:[],unavailable:true}; }
    const {state,confirmed,open,data,unavailable}=info || {state:{},open:[]};
    const [kind,label,detail]=unavailable ? ['error','Status unbekannt','Der lokale Datenstand konnte nicht gelesen werden.'] :
      syncLabel(state,confirmed,active.saveTimer?'writing':active.localWrite);
    bar.dataset.state=kind;
    bar.dataset.conflict=String(open.length>0);
    text('sync-state',label);
    text('sync-conflicts',open.length===1?'1 offener Konflikt':open.length?open.length+' offene Konflikte':
      unavailable || !state.user?'':kind==='offline'?'Keine bekannten Konflikte':'Keine offenen Konflikte');
    if (!dialog.open) return;
    text('sync-detail',detail);
    const list=root.querySelector('[data-live="sync-list"]');
    const view=active;
    const closeButton=dialog.querySelector('[data-live-action="sync-close"]');
    root.querySelector('[data-live="sync-clear"]').hidden=!!open.length || !data || !!view.resolving;
    BT.trainingReview?.render(list,{
      trainingId:training.id,data,recent:view.recentDecision,
      valid:()=>active===view && authorized() && dialog.open,
      ready:()=>!view.saveTimer && view.localWrite!=='error' && view.localWrite!=='writing',
      message:value=>text('sync-result',value),
      busy:pending=>{
        view.resolving=pending;
        closeButton.disabled=pending;
        if (pending) text('sync-result','Entscheidung wird gespeichert …');
        else if (active===view && dialog.open) {
          refreshSync();
          dialog.scrollTop=0;
          closeButton.focus({preventScroll:true});
        }
      },
      saved:(changedClock,record)=>{
        // Start the next live edit from the committed snapshot, including its
        // storage merge baseline. Never restart a running timer on review.
        const latest=BT.storage.getTraining(training.id);
        if (latest?.liveSession?.blocks?.length) {
          view.training=latest;
          view.session=copy(latest.liveSession);
          if (changedClock) view.signaled.clear();
          syncLauncher(latest);
          renderStatic();
        }
        view.recentDecision=record.resolved?{id:record.id,at:record.resolved.at}:null;
        list.querySelector('details')?.removeAttribute('open');
        text('sync-result',record.resolved?'Entscheidung auf diesem Gerät gespeichert.':'Entscheidung zurückgenommen. Du kannst neu wählen.');
      }
    });
    const retry=root.querySelector('[data-live-action="sync-retry"]');
    retry.textContent=active.localWrite==='error'?'Erneut speichern':'Jetzt abgleichen';
    retry.hidden=active.localWrite!=='error' && (!state.user || !navigator.onLine || kind==='synced' || kind==='writing');
    retry.disabled=kind==='sending' || !!active.retrying || !!view.resolving;
  }

  async function retrySync() {
    const view=active;
    if (!view || view.retrying || view.resolving || !authorized()) return;
    if (view.localWrite==='error') { save(); return; }
    view.retrying=true;
    refreshSync();
    try { await BT.sync.syncNow(); }
    catch { if (active===view) BT.util.toast('Abgleich fehlgeschlagen. Bitte Verbindung prüfen.'); }
    finally { view.retrying=false; if (active===view) refreshSync(); }
  }

  function save(timestamp = now()) {
    if (!authorized()) return;
    clearTimeout(active.saveTimer);
    active.saveTimer = 0;
    active.session.updatedAt = iso(timestamp);
    active.training.liveSession = copy(active.session);
    const view=active, write=++view.write;
    view.localWrite='writing';
    const finish=outcome=>{
      if (view===active && write===view.write) { view.localWrite=outcome; refreshSync(); }
    };
    try {
      BT.storage.upsertTraining(view.training);
      syncLauncher(view.training);
      refreshSync();
      Promise.resolve(BT.storage.flush?.()).then(()=>finish('saved'),()=>finish('error'));
    } catch (error) {
      finish('error');
      BT.util.toast('Speichern fehlgeschlagen. Bitte den Status unter der Uhr öffnen.');
    }
  }

  function scheduleSave() {
    if (!active) return;
    const first=!active.saveTimer;
    clearTimeout(active.saveTimer);
    active.saveTimer = setTimeout(() => save(), 300);
    if (first) refreshSync();
  }

  function syncLauncher(training) {
    const launcher = document.querySelector('[data-action="training-live"]');
    if (!launcher) return;
    const session = training?.liveSession;
    launcher.textContent = session?.status === 'active' ? '▶ Training fortsetzen'
      : session?.status === 'completed' ? '✓ Live-Auswertung' : '▶ Training durchführen';
  }

  function setRating(rating) {
    const block = activeBlock(active.session);
    if (!block) return;
    block.rating = block.rating === rating ? null : rating;
    log(active.session, 'block-rated', { blockId: block.id, rating: block.rating });
    save();
    renderStatic();
  }

  async function openTactic() {
    if (!active?.tactic) return;
    try {
      const [{ openPlayPreview }, { openAnimationPlayer }] = await Promise.all([
        import('./play-designer/play-preview.js'),
        import('./play-designer/animation-player.js')
      ]);
      const board = BT.tactics.normalizeBoard(active.tactic);
      openPlayPreview(board, {
        core: BT.tactics.__core,
        onPlay: () => openAnimationPlayer(board, { core: BT.tactics.__core })
      });
    } catch (error) {
      console.error('Training-Live-Taktik konnte nicht geöffnet werden', error);
      BT.util?.toast?.('Taktik konnte nicht geöffnet werden.');
    }
  }

  function selectBlock(index) {
    moveTo(active.session, index);
    save();
    renderStatic();
  }

  function handleAction(action) {
    if (!active) return;
    if (action==='sync-info') {
      if (active.saveTimer) save();
      const dialog=active.root.querySelector('.tl-sync-info');
      active.recentDecision=null;
      dialog.querySelector('details')?.removeAttribute('open');
      dialog.querySelector('[data-live="sync-result"]').textContent='';
      dialog.showModal();
      dialog.scrollTop=0;
      refreshSync();
      return;
    }
    if (action==='sync-close') { if (!active.resolving) active.root.querySelector('.tl-sync-info').close();return; }
    if (action==='sync-retry') { retrySync();return; }
    const session = active.session;
    const current = activeBlock(session);
    if (action === 'close') { if (active.onBack) active.onBack(); else close(); return; }
    if (action === 'shots') {
      const stationRound = active.training.stationTraining?.stations?.length === 5 && session.blocks.length === 8 && session.activeIndex >= 2 && session.activeIndex <= 6;
      const targets = stationRound ? active.training.stationTraining.stations.flatMap(station => station.shotTargets || []) : current?.shotTargets || [];
      const field = targets.find(target => target.kind === 'field');
      const pageTraining = active.pageMode ? active.training.id : null;
      close();
      if (pageTraining) { location.hash = '#/training/' + encodeURIComponent(pageTraining) + '/' + (field ? 'shots?category=' + encodeURIComponent(field.category || '') : 'ft'); return; }
      BT.training?.openShotCapture(field ? 'shots' : 'ft', field?.category);
      return;
    }
    if (action === 'toggle') {
      if (current?.runningSince == null && !requireAttendance(BT.storage.getTraining(active.training.id) || active.training)) return;
      toggle(session);
      save(); renderStatic(); return;
    }
    if (action === 'minus-one' || action === 'plus-one' || action === 'plus-five') {
      adjust(session, action === 'minus-one' ? -60 : action === 'plus-five' ? 300 : 60);
      save(); renderStatic(); return;
    }
    if (action === 'previous') {
      if (session.activeIndex > 0) selectBlock(session.activeIndex - 1);
      return;
    }
    if (action === 'next') {
      if (session.activeIndex < session.blocks.length - 1) {
        moveTo(session, session.activeIndex + 1, { finishCurrent: true });
        save(); renderStatic();
      } else {
        finish();
      }
      return;
    }
    if (action === 'skip') {
      if (session.activeIndex < session.blocks.length - 1) {
        moveTo(session, session.activeIndex + 1, { finishCurrent: true, skipCurrent: true });
        save(); renderStatic();
      } else {
        current.status = 'skipped';
        finish();
      }
      return;
    }
    if (action === 'overview') {
      renderBlockList();
      active.root.querySelector('[data-live="sheet"]').hidden = false;
      return;
    }
    if (action === 'overview-close') {
      active.root.querySelector('[data-live="sheet"]').hidden = true;
      return;
    }
    if (action === 'tactic') { openTactic(); return; }
    if (action === 'finish') { finish(); return; }
    if (action === 'load-management') {
      const pageTraining = active.pageMode ? active.training.id : null;
      close();
      if (pageTraining) { location.hash = '#/training/' + encodeURIComponent(pageTraining) + '/load'; return; }
      document.querySelector('.subnav-btn[data-pane="load"]')?.click();
      return;
    }
    if (action === 'reset') {
      if (!requireAttendance(BT.storage.getTraining(active.training.id) || active.training)) return;
      if (!window.confirm('Die gespeicherte Live-Durchführung zurücksetzen und neu beginnen?')) return;
      delete active.training.liveSession;
      delete active.training.endedAt;
      if (active.training.status === 'completed') delete active.training.status;
      active.session = createSession(active.training);
      save(); renderStatic();
    }
  }

  function finish() {
    if (!active || active.session.status === 'completed') return;
    const remaining = active.session.blocks.filter(block => block.status === 'pending').length;
    const pendingAttendance = (BT.staff?.playerAttendance(active.training) || active.training.attendance || []).filter(item => !item.status).length;
    const details = [remaining ? `${remaining} noch nicht gestartete Blöcke werden als übersprungen markiert.` : '', pendingAttendance ? `Bei ${pendingAttendance} Spielern ist die Anwesenheit noch offen.` : ''].filter(Boolean).join('\n\n');
    if (!window.confirm(`Training jetzt beenden und die Live-Auswertung speichern?${details ? `\n\n${details}` : ''}`)) return;
    finishSession(active.session);
    active.training.liveSession = copy(active.session);
    active.training.endedAt = active.session.completedAt;
    active.training.status = 'completed';
    save();
    BT.wake?.release?.('training-live');
    renderStatic();
  }

  function blockLabel(block, index) {
    const training = active.training, session = active.session;
    return training.stationTraining?.stations?.length === 5 && session.blocks.length === 8 && index >= 2 && index <= 6
      ? `Stationsrunde ${index - 1} von 5` : block.name;
  }

  function renderProgress() {
    const target = active.root.querySelector('[data-live="progress"]');
    target.replaceChildren();
    active.session.blocks.forEach((block, index) => {
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = `training-live-progress-step ${block.status}${index === active.session.activeIndex ? ' current' : ''}`;
      marker.title = blockLabel(block, index);
      marker.setAttribute('aria-label', `${index + 1}. ${blockLabel(block, index)}: ${block.status}`);
      marker.addEventListener('click', () => selectBlock(index));
      target.appendChild(marker);
    });
  }

  function renderBlockList() {
    const list = active.root.querySelector('[data-live="block-list"]');
    list.replaceChildren();
    active.session.blocks.forEach((block, index) => {
      const item = document.createElement('li');
      const choose = button('', 'choose-block');
      choose.removeAttribute('data-live-action');
      choose.dataset.liveBlock = String(index);
      const name = document.createElement('strong');
      name.textContent = blockLabel(block, index);
      const meta = document.createElement('span');
      const elapsed = Math.round(blockElapsed(block) / 1000);
      meta.textContent = `${formatClock(block.plannedSeconds * 1000)} geplant · ${formatClock(elapsed * 1000)} tatsächlich · ${block.status}`;
      choose.append(name, meta);
      item.appendChild(choose);
      list.appendChild(item);
    });
  }

  function renderSummary() {
    const report = active.session.report || buildReport(active.session);
    const grid = active.root.querySelector('[data-live="summary-grid"]');
    grid.replaceChildren();
    [
      ['Geplant', formatClock(report.plannedSeconds * 1000)],
      ['Tatsächlich', formatClock(report.actualSeconds * 1000)],
      ['Abgeschlossen', `${report.completedBlocks}/${active.session.blocks.length}`],
      ['Wiederholen', String(report.repeat + report.problems)]
    ].forEach(([label, value]) => {
      const card = document.createElement('div');
      const span = document.createElement('span'); span.textContent = label;
      const strong = document.createElement('strong'); strong.textContent = value;
      card.append(span, strong); grid.appendChild(card);
    });
    const list = active.root.querySelector('[data-live="report"]');
    list.replaceChildren();
    report.blocks.forEach((block, index) => {
      const item = document.createElement('li');
      item.className = `training-live-report-item ${block.status}`;
      const head = document.createElement('div');
      const name = document.createElement('strong'); name.textContent = blockLabel(block, index);
      const times = document.createElement('span'); times.textContent = `${formatClock(block.actualSeconds * 1000)} / ${formatClock(block.plannedSeconds * 1000)}`;
      head.append(name, times); item.appendChild(head);
      const labels = { worked: '✓ Funktioniert', repeat: '↻ Wiederholen', problem: '⚠ Problem' };
      if (block.rating || block.note) {
        const note = document.createElement('p');
        note.textContent = [labels[block.rating], block.note].filter(Boolean).join(' · ');
        item.appendChild(note);
      }
      list.appendChild(item);
    });
  }

  function renderStatic() {
    if (!active) return;
    const { root, session, training } = active;
    const completed = session.status === 'completed';
    root.querySelector('[data-live="current-view"]').hidden = completed;
    root.querySelector('[data-live="summary-view"]').hidden = !completed;
    root.querySelector('.training-live-footer').hidden = completed;
    root.querySelector('[data-live="session-state"]').textContent = completed ? 'Training abgeschlossen' : 'Training läuft';
    root.querySelector('[data-live="presence"]').textContent = `${session.presentCount} Spieler anwesend`;
    root.querySelector('[data-live-action="load-management"]').hidden = !completed || !training.stationTraining;
    renderProgress();
    if (completed) { renderSummary(); tick(); return; }

    const block = activeBlock(session);
    const next = session.blocks[session.activeIndex + 1] || null;
    root.querySelector('[data-live="position"]').textContent = `Block ${session.activeIndex + 1} von ${session.blocks.length}`;
    root.querySelector('[data-live="block-name"]').textContent = blockLabel(block, session.activeIndex);
    const intensity = root.querySelector('[data-live="intensity"]');
    intensity.textContent = block.intensity === 'high' ? 'Intensiv' : block.intensity === 'low' ? 'Locker' : 'Mittel';
    intensity.dataset.level = block.intensity;
    const coaching = root.querySelector('[data-live="coaching"]');
    coaching.replaceChildren();
    coachingPoints(block, training).forEach(point => {
      const item = document.createElement('li'); item.textContent = point; coaching.appendChild(item);
    });
    const guide = BT.trainingInstructions;
    const description = guide?.descriptionFor(training, block) || block.description;
    const planned = training.plan?.drills?.find(d => d.id === block.id);
    const source = training.plan?.drills?.[block.sourceIndex];
    const drill = planned || (!source?.id && source?.name === block.name ? source : null);
    BT.drillSketches?.mount(root.querySelector('[data-live="sketches"]'), drill?.sketchIds);
    const instructions = root.querySelector('[data-live="instructions"]');
    if (guide) instructions.innerHTML = guide.markup(description);
    else instructions.textContent = description || 'Noch keine Übungsbeschreibung hinterlegt.';
    const stationRound = training.stationTraining?.stations?.length === 5 && session.blocks.length === 8 && session.activeIndex >= 2 && session.activeIndex <= 6;
    root.querySelector('[data-live="station-instructions"]').innerHTML = stationRound && guide ? `<p>Stationsrunde ${session.activeIndex - 1}/5: Alle Gruppen arbeiten parallel und wechseln nach dem Signal zur nächsten Station.</p>${guide.stationMarkup(training)}` : '';
    root.querySelector('[data-live="instructions-card"]').hidden = stationRound;
    coaching.hidden = stationRound;
    const shotTargets = stationRound ? training.stationTraining.stations.flatMap(station => station.shotTargets || []) : block.shotTargets || [];
    const targetLabel = root.querySelector('[data-live="shot-targets"]');
    targetLabel.hidden = !shotTargets.length;
    targetLabel.textContent = stationRound ? 'Die Wurfvorgaben je Station stehen in den Anleitungen.' : shotTargets.map(target => `${target.category}: ${target.attempted} Versuche pro Spieler`).join(' · ');
    root.querySelector('[data-live-action="shots"]').hidden = !shotTargets.length;
    active.tactic = tacticFor(block);
    const tactic = root.querySelector('[data-live-action="tactic"]');
    tactic.hidden = !active.tactic;
    tactic.textContent = active.tactic ? `Taktik: ${active.tactic.title || 'anzeigen'}` : 'Taktik anzeigen';
    root.querySelectorAll('[data-live-rating]').forEach(button => {
      button.classList.toggle('active', button.dataset.liveRating === block.rating);
      button.setAttribute('aria-pressed', button.dataset.liveRating === block.rating ? 'true' : 'false');
    });
    const note = root.querySelector('[data-live="note"]');
    if (note !== document.activeElement) note.value = block.note;
    const nextCard = root.querySelector('[data-live="next-card"]');
    nextCard.hidden = !next;
    if (next) {
      root.querySelector('[data-live="next-name"]').textContent = blockLabel(next, session.activeIndex + 1);
      root.querySelector('[data-live="next-meta"]').textContent = `${formatClock(next.durationSeconds * 1000)} · ${next.intensity === 'high' ? 'intensiv' : next.intensity === 'low' ? 'locker' : 'mittel'}`;
    }
    root.querySelector('[data-live-action="previous"]').disabled = session.activeIndex === 0;
    root.querySelector('[data-live-action="next"]').textContent = next ? 'Nächster Block →' : 'Training abschließen →';
    tick();
  }

  function tick() {
    if (!active) return;
    if (!authorized()) {
      active.root.querySelectorAll('button:not([data-live-action="close"]),input,textarea,select').forEach(el=>el.disabled=true);
      BT.wake?.release?.('training-live');
      return;
    }
    const timestamp = now();
    const { root, session } = active;
    root.querySelector('[data-live="total-time"]').textContent = formatClock(totalElapsed(session, timestamp));
    if (session.status === 'completed') return;
    const block = activeBlock(session);
    const elapsed = blockElapsed(block, timestamp);
    const remaining = block.durationSeconds * 1000 - elapsed;
    root.querySelector('[data-live="block-time"]').textContent = formatClock(remaining, remaining < 0);
    root.querySelector('[data-live="block-time"]').classList.toggle('overtime', remaining < 0);
    root.querySelector('[data-live="clock-state"]').textContent = block.runningSince == null
      ? elapsed ? 'Pausiert' : 'Bereit'
      : remaining < 0 ? 'Blockzeit erreicht · Verlängern oder abschließen' : 'Läuft';
    root.querySelector('[data-live-action="toggle"]').textContent = block.runningSince == null ? (elapsed ? '▶ Fortsetzen' : '▶ Start') : 'Ⅱ Pause';
    if (block.runningSince != null) BT.wake?.acquire?.('training-live');
    else BT.wake?.release?.('training-live');
    if (remaining <= 0 && !active.signaled.has(block.id)) {
      active.signaled.add(block.id);
      try { BT.audio?.levelBeep?.(); } catch (_) { /* Visuelle Anzeige bleibt erhalten. */ }
    }
  }

  function bind() {
    const { root } = active;
    root.querySelector('.tl-sync-info').addEventListener('cancel',event=>{
      if (active?.resolving) event.preventDefault();
    });
    for (const type of ['click','input','change']) root.addEventListener(type,event=>{
      if (authorized() || event.target.closest('[data-live-action="close"]')) return;
      event.preventDefault(); event.stopImmediatePropagation();
    },true);
    root.addEventListener('click', event => {
      const rating = event.target.closest('[data-live-rating]')?.dataset.liveRating;
      if (rating) { setRating(rating); return; }
      const blockIndex = event.target.closest('[data-live-block]')?.dataset.liveBlock;
      if (blockIndex != null) {
        selectBlock(Number(blockIndex));
        root.querySelector('[data-live="sheet"]').hidden = true;
        return;
      }
      const action = event.target.closest('[data-live-action]')?.dataset.liveAction;
      if (action) handleAction(action);
    });
    root.querySelector('[data-live="note"]').addEventListener('input', event => {
      const block = activeBlock(active.session);
      if (!block) return;
      block.note = event.target.value.slice(0, 1200);
      scheduleSave();
    });
    root.addEventListener('keydown', event => {
      if (event.key==='Escape' && !root.querySelector('.tl-sync-info').open && root.querySelector('[data-live="sheet"]').hidden) handleAction('close');
    });
    active.updateSync=()=>refreshSync();
    for (const event of ['bt-sync-change','online','offline','storage']) window.addEventListener(event,active.updateSync);
    active.persistOnHide = () => {
      if (document.visibilityState === 'hidden' && active?.saveTimer) save();
    };
    active.persistOnPageHide = () => { if (active?.saveTimer) save(); };
    document.addEventListener('visibilitychange', active.persistOnHide);
    window.addEventListener('pagehide', active.persistOnPageHide);
  }

  function open(trainingId, options = {}) {
    close();
    if (!writable()) return false;
    const training = BT.storage.getTraining(trainingId);
    if (!training) { BT.util?.toast?.('Training wurde nicht gefunden.'); return false; }
    const existing = training.liveSession;
    const session = normalizeSession(training, existing);
    if (session.status !== 'completed' && !requireAttendance(training)) return false;
    if (!session.blocks.length) {
      BT.util?.toast?.('Füge zuerst mindestens einen Drill zum Trainingsplan hinzu.');
      return false;
    }
    const root = createRoot();
    if (options.target) {
      root.classList.add('training-live-page');
      root.setAttribute('role', 'region'); root.removeAttribute('aria-modal');
      const main = root.querySelector('.training-live-main');
      const content = document.createElement('div'); content.className = main.className;
      content.append(...main.childNodes); main.replaceWith(content);
      const secondary = root.querySelector('.training-live-footer-secondary');
      secondary.prepend(root.querySelector('[data-live-action="skip"]'));
      root.querySelector('[data-live="current-view"]').append(secondary);
      const previous = root.querySelector('[data-live-action="previous"]');
      previous.textContent = '←'; previous.setAttribute('aria-label', 'Vorherige Übung');
    }
    active = {
      identity: identity(),write:0,
      training, session, root, interval: 0, saveTimer: 0, signaled: new Set(), tactic: null,
      previousFocus: document.activeElement, persistOnHide: null, persistOnPageHide: null,
      pageMode: !!options.target, onBack: options.onBack
    };
    bind();
    (options.target || document.body).appendChild(root);
    const header=options.target && document.querySelector('.topbar');
    if (header) {
      const positionBar=()=>{
        const height=['sticky','fixed'].includes(getComputedStyle(header).position) ? header.offsetHeight : 0;
        root.style.setProperty('--tl-topbar',height+'px');
      };
      positionBar();
      if (window.ResizeObserver) {
        active.headerObserver=new ResizeObserver(positionBar);
        active.headerObserver.observe(header);
      }
    }
    if (!options.target) document.documentElement.classList.add('training-live-open');
    renderStatic();
    if (session.status !== 'completed') BT.drillSketches?.prepare?.(root.querySelector('[data-live="sketches"]'),training.plan?.drills);
    active.interval = window.setInterval(tick, 250);
    if (!existing) save();
    else refreshSync();
    if (!options.target) root.querySelector('[data-live-action="toggle"]')?.focus();
    return true;
  }

  function close() {
    if (!active) return;
    if (active.saveTimer) save();
    clearInterval(active.interval);
    const state = active;
    active = null;
    state.headerObserver?.disconnect();
    for (const event of ['bt-sync-change','online','offline','storage']) window.removeEventListener(event,state.updateSync);
    document.removeEventListener('visibilitychange', state.persistOnHide);
    window.removeEventListener('pagehide', state.persistOnPageHide);
    state.root.remove();
    document.documentElement.classList.remove('training-live-open');
    BT.wake?.release?.('training-live');
    state.previousFocus?.focus?.();
  }

  return {
    open,
    report:buildReport,
    hasAttendance,
    close,
    syncLauncher,
    __test: {
      createSession,
      normalizeSession,
      blockElapsed,
      totalElapsed,
      activeBlock,
      toggle,
      adjust,
      moveTo,
      finishSession,
      buildReport,
      coachingPoints,
      formatClock
    }
  };
})();


