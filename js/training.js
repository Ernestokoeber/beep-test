window.BT = window.BT || {};

BT.training = (function() {
  const { $, $$, renderTemplate, formatDate, todayISO, escapeHTML, downloadCSV, downloadJSON, downloadBlob } = BT.util;

  const STATUS_LABELS = {
    present: 'Anwesend',
    absent: 'Abwesend',
    excused: 'Entschuldigt',
    injured: 'Verletzt'
  };

  const STATUS_SYMBOL = {
    present: '✓',
    absent: '✗',
    excused: 'E',
    injured: 'V'
  };

  async function replanFridayTraining(button, friday, game, existing) {
    if (!game) throw new Error('Das zugehörige Wochenendspiel wurde nicht gefunden.');
    const previousLabel = button?.textContent || '';
    if (button) {
      button.disabled = true;
      button.textContent = 'KI plant …';
    }
    try {
      return await BT.seasonplanner.generateFridayTraining(friday, game, existing);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = previousLabel;
      }
    }
  }

  function renderList(target) {
    const root = renderTemplate('tpl-training-list');
    target.appendChild(root);

    root.addEventListener('click', async e => {
      const deleteButton = e.target.closest('[data-delete-training]');
      if (deleteButton) {
        e.preventDefault();
        e.stopPropagation();
        const training = BT.storage.getTraining(deleteButton.dataset.deleteTraining);
        if (!training) {
          BT.util.toast('Das Training wurde bereits gelöscht.');
          target.replaceChildren();
          renderList(target);
          return;
        }
        deleteTrainingWithUndo(training, {
          afterDelete() {
            target.replaceChildren();
            renderList(target);
          },
          afterRestore() {
            target.replaceChildren();
            renderList(target);
          }
        });
        return;
      }
      const stationButton = e.target.closest('[data-action="create-friday-stations"]');
      if (stationButton) {
        const friday = stationButton.dataset.friday;
        const game = BT.storage.getGame(stationButton.dataset.gameId);
        const existing = BT.storage.getTrainings().find(training => training.date === friday && !training.endedAt && training.status !== 'completed') || null;
        if (!game) { BT.util.toast('Das zugehörige Wochenendspiel wurde nicht gefunden.'); return; }
        if (existing && !existing.stationTraining && existing.plan?.drills?.length && !confirm('Den bestehenden Trainingsplan durch ein neues KI-Stationstraining mit 105 Minuten ersetzen?')) return;
        try {
          const training = await replanFridayTraining(stationButton, friday, game, existing);
          location.hash = '#/training/' + training.id;
        } catch (error) {
          console.error(error);
          BT.util.toast('KI-Freitagstraining konnte nicht erstellt werden: ' + error.message);
        }
        return;
      }
      if (e.target.closest('[data-action="new-training"]')) {
        const t = BT.storage.upsertTraining({
          date: todayISO(),
          startTime: BT.storage.getSetting('trainingStartTime', '20:15'),
          note: '',
          attendance: initialAttendance(),
          freethrows: [],
          shots: []
        });
        location.hash = '#/training/' + t.id;
      }
    });

    const upcomingList = $('[data-role="upcoming-list"]', root);
    const completedList = $('[data-role="completed-list"]', root);
    const upcomingEmpty = $('[data-role="upcoming-list-empty"]', root);
    const completedEmpty = $('[data-role="completed-list-empty"]', root);
    const empty = $('[data-role="empty"]', root);
    const trainings = BT.storage.getTrainings();
    renderFridayStationSuggestion(root, trainings);

    if (trainings.length === 0) {
      empty.classList.remove('hidden');
      return;
    }

    const isEnded = training => BT.stats && BT.stats.isEnded
      ? BT.stats.isEnded(training)
      : !!training.endedAt;
    const upcoming = trainings.filter(t => !isEnded(t))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const completed = trainings.filter(isEnded)
      .sort((a, b) => (b.endedAt || b.date || '').localeCompare(a.endedAt || a.date || ''));

    $('[data-role="upcoming-count"]', root).textContent = String(upcoming.length);
    $('[data-role="completed-count"]', root).textContent = String(completed.length);
    upcomingEmpty.classList.toggle('hidden', upcoming.length > 0);
    completedEmpty.classList.toggle('hidden', completed.length > 0);

    for (const t of upcoming) upcomingList.appendChild(buildTrainingItem(t, false));
    for (const t of completed) completedList.appendChild(buildTrainingItem(t, true));
  }

  function renderFridayStationSuggestion(root, trainings) {
    const host = $('[data-role="friday-station-suggestion"]', root);
    if (!host || !BT.stationTraining) return;
    const suggestion = BT.stationTraining.nextSuggestion(todayISO(), BT.storage.getGames(), trainings);
    if (!suggestion) { host.classList.add('hidden'); host.replaceChildren(); return; }
    const game = suggestion.game;
    const gameOpponent = /lindau/i.test(game.home || '') ? game.away : game.home;
    const ready = suggestion.existing?.planning?.source === 'ai-friday-stations';
    host.classList.remove('hidden');
    host.innerHTML = `<div><span class="section-kicker">Spielwochen-Freitag</span><h3>${escapeHTML(formatDate(suggestion.friday))} · 105 Minuten individuell</h3><p>Die KI erstellt vor dem Spiel gegen ${escapeHTML(gameOpponent || 'den nächsten Gegner')} ein neues Training mit fünf individuellen Stationen. Die Belastungsampel passt das Volumen pro Spieler an.</p></div>${ready
      ? `<a class="btn primary" href="#/training/${encodeURIComponent(suggestion.existing.id)}">Stationstraining öffnen</a>`
      : `<button class="btn primary" type="button" data-action="create-friday-stations" data-friday="${escapeHTML(suggestion.friday)}" data-game-id="${escapeHTML(game.id)}">${suggestion.existing ? 'Mit KI neu planen' : 'Mit KI planen'}</button>`}`;
  }

  function buildTrainingItem(t, isPast) {
    const summary = summarize(t);
    const li = document.createElement('li');
    li.className = 'training-list-item' + (isPast ? ' past' : '');
    const a = document.createElement('a');
    a.href = '#/training/' + t.id;
    const endedBadge = t.endedAt ? '<span class="att-chip ok">🏁 Beendet</span> ' : '';
    const badge = isPast && !t.endedAt ? '<span class="att-chip muted-chip">✓ Absolviert</span> ' : '';
    const trendBadge = isPast ? renderTrendBadge(t) : '';
    const stationBadge = t.stationTraining ? '<span class="att-chip">◇ Stationen &amp; Lastampel</span> ' : '';
    a.innerHTML = `
      <div class="info">
        <div class="name">${formatDate(t.date)}${t.startTime ? ' · ' + escapeHTML(t.startTime) : ''}${t.note ? ' – ' + escapeHTML(t.note) : ''}</div>
        <div class="meta">
          ${endedBadge}${badge}${stationBadge}
          ${summary.pending === summary.total && summary.total > 0
            ? '<span class="att-chip muted-chip">○ Anwesenheit offen</span>'
            : `<span class="att-chip ok">✓ ${summary.present}</span>
               <span class="att-chip bad">✗ ${summary.absent}</span>
               <span class="att-chip warn">E ${summary.excused}</span>
               <span class="att-chip warn">V ${summary.injured}</span>
               ${summary.late > 0 ? '<span class="att-chip">Spät: ' + summary.late + '</span>' : ''}
               ${summary.pending > 0 ? '<span class="att-chip muted-chip">○ Offen ' + summary.pending + '</span>' : ''}`}
          ${trendBadge}
        </div>
      </div>
    `;
    li.appendChild(a);
    const actions = document.createElement('div');
    actions.className = 'actions training-list-actions';
    actions.innerHTML = `<button type="button" class="btn small danger" data-delete-training="${escapeHTML(t.id)}" aria-label="Training vom ${escapeHTML(formatDate(t.date))} löschen">Löschen</button>`;
    li.appendChild(actions);
    return li;
  }

  function deleteTrainingWithUndo(training, callbacks) {
    if (!training || !training.id) return false;
    const config = callbacks || {};
    if (!confirm('Training vom ' + formatDate(training.date) + ' wirklich löschen?')) return false;
    const snapshot = training;
    BT.storage.deleteTraining(training.id);
    if (BT.storage.getTraining(training.id)) {
      alert('Das Training konnte nicht gelöscht werden. Bitte erneut versuchen.');
      return false;
    }
    if (typeof config.afterDelete === 'function') config.afterDelete();
    BT.util.toastUndo('Training vom ' + formatDate(snapshot.date) + ' gelöscht', () => {
      BT.storage.restoreTraining(snapshot);
      if (typeof config.afterRestore === 'function') config.afterRestore(snapshot);
    });
    return true;
  }

  function renderTrendBadge(training) {
    if (!BT.stats || !BT.stats.trainingDelta) return '';
    const d = BT.stats.trainingDelta(training.id);
    if (!d || !d.trend) return '';
    const parts = [];
    if (d.ftDelta !== null && d.ftDelta !== undefined) parts.push('FT ' + (d.ftDelta >= 0 ? '+' : '') + d.ftDelta + ' Prozentpunkte');
    if (d.fgDelta !== null && d.fgDelta !== undefined) parts.push('Wurf ' + (d.fgDelta >= 0 ? '+' : '') + d.fgDelta + ' Prozentpunkte');
    const tip = parts.length ? parts.join(' · ') + ' vs. letztes Training' : 'Trend vs. letztes Training';
    const icon = d.trend === 'up' ? '↑' : d.trend === 'down' ? '↓' : '→';
    const label = d.trend === 'up' ? 'besser' : d.trend === 'down' ? 'schlechter' : 'gleich';
    return `<span class="trend-badge trend-${d.trend}" title="${escapeHTML(tip)}" aria-label="${label} als letztes Training: ${escapeHTML(tip)}">${icon}</span>`;
  }

  function initialAttendance() {
    return BT.storage.attendanceForActivePlayers(todayISO());
  }

  function archivedPlayerIdSet() {
    return new Set(BT.storage.getPlayers().filter(p => p.archived).map(p => p.id));
  }

  function activeAttendance(training) {
    const archived = archivedPlayerIdSet();
    return (BT.staff?.playerAttendance(training) || training.attendance || []).filter(a => !archived.has(a.playerId));
  }

  function presentPlayerIds(training) {
    return activeAttendance(training)
      .filter(a => a.status === 'present')
      .map(a => a.playerId);
  }

  function pct(made, att) { return att ? Math.round((made / att) * 100) : 0; }

  function summarize(training) {
    const s = { present: 0, absent: 0, excused: 0, injured: 0, late: 0, pending: 0, total: 0 };
    for (const a of activeAttendance(training)) {
      s.total++;
      if (s[a.status] !== undefined) s[a.status]++;
      else s.pending++;
      if (a.late && a.status === 'present') s.late++;
    }
    return s;
  }

  let currentTraining = null;
  let detailRoot = null;
  let detailAbort = null;
  let currentShotCategory = null;
  let checkinSubmissions = [];
  let clockOwner = '';

  function renderDetail(target, id, pageMode = false) {
    const training = BT.storage.getTraining(id);
    if (!training) { location.hash = '#/training'; return; }
    const user = BT.sync?.getState?.().user;
    const nextClockOwner = JSON.stringify([user?.id || 'guest', user?.organization?.id || '', id]);
    if (clockOwner !== nextClockOwner) {
      stopTimer(); timerEndTs = 0; timerSelectedSec = 0; timerStatus = 'ready';
      sprintRunning = false; sprintElapsedSec = 0;
      if (sprintRaf) cancelAnimationFrame(sprintRaf);
      sprintRaf = 0;
      BT.wake.release('training-sprint');
      clockOwner = nextClockOwner;
    }
    currentTraining = training;
    currentTraining.freethrows = currentTraining.freethrows || [];
    currentTraining.shots = currentTraining.shots || [];
    BT.trainingShots?.sync(currentTraining);

    const cats = BT.storage.getShotCategories();
    currentShotCategory = cats[0] || null;

    if (detailAbort) detailAbort.abort();
    detailAbort = new AbortController();

    detailRoot = renderTemplate('tpl-training-detail');
    if (pageMode) detailRoot.dataset.pageMode = 'true';
    target.appendChild(detailRoot);

    syncAttendanceWithPlayers();
    const staffHost = $('[data-role="training-staff"]', detailRoot);
    if (staffHost && BT.staff) BT.staff.mountEditor(staffHost, {staff: training.staff || [], players: BT.storage.getPlayers(),
      readOnly: BT.sync?.getState?.().user?.role === 'viewer',
      onChange(staff) {
        currentTraining.staff = staff; save();
        renderAttendance(); renderSummary(); renderFreethrows(); renderShots(); renderFitness(); renderSprints();
        renderFitnessBilanz(); renderSprintBilanz(); renderPlayerNotes(); syncStationTrainingUI();
      }
    });

    $('[data-role="title"]', detailRoot).textContent = 'Training vom ' + formatDate(training.date);
    $('[data-role="date"]', detailRoot).value = training.date;
    $('[data-role="time"]', detailRoot).value = training.startTime || '20:15';
    $('[data-role="note"]', detailRoot).value = training.note || '';

    $('[data-role="date"]', detailRoot).addEventListener('change', e => {
      currentTraining.date = e.target.value;
      markPlanEdited();
      save();
      $('[data-role="title"]', detailRoot).textContent = 'Training vom ' + formatDate(currentTraining.date);
      syncStationTrainingUI();
    });
    $('[data-role="time"]', detailRoot).addEventListener('change', e => {
      currentTraining.startTime = e.target.value;
      BT.storage.setSetting('trainingStartTime', e.target.value);
      markPlanEdited();
      save();
    });
    $('[data-role="note"]', detailRoot).addEventListener('input', e => {
      currentTraining.note = e.target.value;
      markPlanEdited();
      save();
    });

    $('[data-action="share-summary"]', detailRoot).addEventListener('click', () => shareSummary(currentTraining));
    $('[data-action="training-live"]', detailRoot).addEventListener('click', () => pageMode ? location.hash = '#/training/' + encodeURIComponent(training.id) + '/live' : BT.trainingLive.open(training.id));
    BT.trainingLive.syncLauncher(currentTraining);
    $('[data-action="station-training"]', detailRoot).addEventListener('click', async e => {
      const game = BT.stationTraining.weekendGameForFriday(currentTraining.date);
      if (!game) { BT.util.toast('Für diesen Freitag wurde kein Spiel am folgenden Wochenende gefunden.'); return; }
      if (!currentTraining.stationTraining && currentTraining.plan?.drills?.length && !confirm('Den bestehenden Trainingsplan durch das 105-Minuten-Stationstraining ersetzen?')) return;
      try {
        currentTraining = await replanFridayTraining(e.currentTarget, currentTraining.date, game, currentTraining);
        renderPlanBox();
        syncStationTrainingUI();
        $('[data-pane="load"].subnav-btn', detailRoot)?.click();
        BT.util.toast('KI-Freitagstraining mit Spielerfokus ist bereit.');
      } catch (error) {
        console.error(error);
        BT.util.toast('KI-Freitagstraining konnte nicht aktualisiert werden: ' + error.message);
      }
    });
    $('[data-action="training-timer"]', detailRoot).addEventListener('click', () => pageMode ? location.hash = '#/training/' + encodeURIComponent(training.id) + '/clock' : BT.trainingTimer.open(training.id));
    $('[data-action="ai-summary"]', detailRoot).addEventListener('click', () => openAISummary(currentTraining));
    $('[data-action="end-training"]', detailRoot).addEventListener('click', () => endTraining(currentTraining));
    $('[data-action="export-csv"]', detailRoot).addEventListener('click', () => exportCSV(currentTraining));
    $('[data-action="export-json"]', detailRoot).addEventListener('click', () => exportJSON(currentTraining));
    $('[data-action="save-as-template"]', detailRoot).addEventListener('click', () => saveCurrentAsTemplate());
    $('[data-action="load-template"]', detailRoot).addEventListener('click', () => openTemplatePicker());
    $('[data-action="delete"]', detailRoot).addEventListener('click', () => {
      const snapshot = BT.storage.getTraining(currentTraining.id);
      if (!snapshot) { location.hash = '#/training'; return; }
      deleteTrainingWithUndo(snapshot, {
        afterDelete() { location.hash = '#/training'; },
        afterRestore(restored) { location.hash = '#/training/' + restored.id; }
      });
    });

    const headMenu = $('.head-menu', detailRoot);
    if (headMenu) {
      headMenu.querySelectorAll('.head-menu-panel .btn').forEach(b => {
        b.addEventListener('click', () => headMenu.removeAttribute('open'));
      });
      document.addEventListener('click', (e) => {
        if (headMenu.hasAttribute('open') && !headMenu.contains(e.target)) {
          headMenu.removeAttribute('open');
        }
      }, { signal: detailAbort.signal });
    }

    setupTimer();
    setupSprintStopwatch();
    renderPlanBox();
    setupSubnav();
    syncStationTrainingUI();
    setupShotMap();

    const resetBtn = $('[data-action="reset-attendance"]', detailRoot);
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        const backup = (BT.staff?.playerAttendance(currentTraining) || currentTraining.attendance || []).map(a => ({ status: a.status, late: a.late }));
        for (const a of (BT.staff?.playerAttendance(currentTraining) || currentTraining.attendance || [])) {
          a.status = null;
          a.late = false;
        }
        save();
        renderAttendance();
        renderSummary();
        renderFreethrows();
        renderShots();
        renderFitness();
        renderSprints();
        renderFitnessBilanz();
        renderSprintBilanz();
        BT.util.toast('Anwesenheit zurückgesetzt', {
          actionLabel: 'Rückgängig',
          action: () => {
            (BT.staff?.playerAttendance(currentTraining) || currentTraining.attendance || []).forEach((a, i) => {
              if (backup[i]) { a.status = backup[i].status; a.late = backup[i].late; }
            });
            save();
            renderAttendance();
            renderSummary();
            renderFreethrows();
            renderShots();
            renderFitness();
            renderSprints();
            renderFitnessBilanz();
            renderSprintBilanz();
          }
        });
      });
    }

    renderAttendance();
    setupCheckin();
    renderSummary();
    renderFreethrows();
    renderShotTabs();
    renderShots();
    renderFitness();
    renderSprints();
    renderTeamQuoteCard();
    renderFitnessBilanz();
    renderSprintBilanz();
    renderTrainingHeatmap();

    const gotoMapLink = $('[data-action="goto-map"]', detailRoot);
    if (gotoMapLink) {
      gotoMapLink.addEventListener('click', (e) => {
        e.preventDefault();
        const btn = $('.subnav-btn[data-pane="map"]', detailRoot);
        if (btn) btn.click();
      });
    }
  }

  function syncStationTrainingUI() {
    if (!detailRoot || !BT.stationTraining) return;
    const game = BT.stationTraining.weekendGameForFriday(currentTraining.date);
    const action = $('[data-action="station-training"]', detailRoot);
    action.hidden = !game;
    action.textContent = currentTraining.stationTraining ? '◇ Stationen aktualisieren' : '◇ Freitags-Stationen';
    const tab = $('.subnav-btn[data-pane="load"]', detailRoot);
    if (tab) tab.hidden = !currentTraining.stationTraining;
    const host = $('[data-role="station-training"]', detailRoot);
    if (currentTraining.stationTraining) BT.stationTraining.render(host, currentTraining, save);
    else host?.replaceChildren();
  }

  function syncAttendanceWithPlayers() {
    const active = BT.storage.getPlayers().filter(p => !p.archived && !BT.staff?.isCoachOnly(currentTraining, p.id));
    const existingIds = new Set((BT.staff?.playerAttendance(currentTraining) || currentTraining.attendance || []).map(a => a.playerId));
    for (const p of active) {
      if (!existingIds.has(p.id)) {
        const seeded = BT.storage.attendanceForActivePlayers(currentTraining.date).find(entry => entry.playerId === p.id);
        currentTraining.attendance.push(seeded || { playerId: p.id, status: null, late: false, note: '' });
      }
    }
    save();
  }

  function renderAttendance() {
    const list = $('[data-role="attendance"]', detailRoot);
    list.innerHTML = '';
    const allPlayers = BT.storage.getPlayers();

    const entries = activeAttendance(currentTraining).slice()
      .map(a => ({ att: a, player: allPlayers.find(p => p.id === a.playerId) }))
      .filter(e => e.player && !e.player.archived)
      .sort((a, b) => a.player.name.localeCompare(b.player.name, 'de'));

    for (const { att, player } of entries) {
      const card = document.createElement('li');
      card.className = 'att-card status-' + (att.status || 'pending');
      card.innerHTML = `
        <div class="att-head">
          <a class="name name-btn" href="#/player/${encodeURIComponent(player.id)}" title="Spielerprofil öffnen">${escapeHTML(player.name)}</a>
          <label class="late-box ${att.status !== 'present' ? 'disabled' : ''}">
            <input type="checkbox" data-role="late" ${att.late ? 'checked' : ''} ${att.status !== 'present' ? 'disabled' : ''}>
            Zu spät
          </label>
        </div>
        <div class="status-row" role="group">
          ${['present', 'absent', 'excused', 'injured'].map(s => `
            <button type="button" class="status-btn ${att.status === s ? 'active' : ''}" data-status="${s}">
              <span class="status-dot">${STATUS_SYMBOL[s]}</span> ${STATUS_LABELS[s]}
            </button>
          `).join('')}
        </div>
      `;

      $$('.status-btn', card).forEach(btn => {
        btn.addEventListener('click', () => {
          att.status = btn.dataset.status;
          if (att.status !== 'present') att.late = false;
          save();
          card.className = 'att-card status-' + (att.status || 'pending');
          $$('.status-btn', card).forEach(b => b.classList.toggle('active', b.dataset.status === att.status));
          const lateCb = $('[data-role="late"]', card);
          lateCb.checked = att.late;
          lateCb.disabled = att.status !== 'present';
          $('.late-box', card).classList.toggle('disabled', att.status !== 'present');
          renderSummary();
          renderFreethrows();
          renderShots();
          renderFitness();
          renderSprints();
          syncStationTrainingUI();
        });
      });

      $('[data-role="late"]', card).addEventListener('change', e => {
        att.late = e.target.checked;
        save();
        renderSummary();
      });


      list.appendChild(card);
    }
  }

  function setupCheckin() {
    const status = $('[data-role="checkin-status"]', detailRoot);
    const createBtn = $('[data-action="checkin-create"]', detailRoot);
    const refreshBtn = $('[data-action="checkin-refresh"]', detailRoot);
    const revokeBtn = $('[data-action="checkin-revoke"]', detailRoot);
    const shareBtn = $('[data-action="checkin-share"]', detailRoot);
    const applyBtn = $('[data-action="checkin-apply"]', detailRoot);
    if (!status || !createBtn) return;

    function checkinUrl() {
      const token = currentTraining.checkin && currentTraining.checkin.token;
      return token ? location.origin + location.pathname + '#/checkin/' + encodeURIComponent(token) : '';
    }

    function renderCheckin() {
      const checkin = currentTraining.checkin || {};
      const hasToken = !!checkin.token && (!checkin.expiresAt || Date.parse(checkin.expiresAt) > Date.now());
      const qr = $('[data-role="checkin-qr"]', detailRoot);
      const submissions = $('[data-role="checkin-submissions"]', detailRoot);
      qr.classList.toggle('hidden', !hasToken);
      revokeBtn.classList.toggle('hidden', !hasToken);
      createBtn.textContent = hasToken ? 'Neuen Code erstellen' : 'QR-Code erstellen';
      if (hasToken) {
        $('[data-role="checkin-qr-image"]', detailRoot).src = '/api/checkin/qr?token=' + encodeURIComponent(checkin.token);
        status.textContent = 'Aktiv bis ' + new Date(checkin.expiresAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr.';
      }

      submissions.classList.toggle('hidden', checkinSubmissions.length === 0);
      $('[data-role="checkin-count"]', detailRoot).textContent = checkinSubmissions.length + (checkinSubmissions.length === 1 ? ' Meldung' : ' Meldungen');
      $('[data-role="checkin-list"]', detailRoot).innerHTML = checkinSubmissions.map(item => {
        const player = BT.storage.getPlayer(item.playerId);
        return '<li><strong>' + escapeHTML(player ? player.name : item.playerName || 'Spieler') + '</strong><span>' + new Date(item.submittedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr</span></li>';
      }).join('');
    }

    async function loadSubmissions(silent) {
      if (!BT.api.getToken()) {
        status.textContent = 'Für QR-Check-in bitte unter „Konto & Sync“ anmelden.';
        return;
      }
      if (!silent) status.textContent = 'Meldungen werden geladen …';
      try {
        const result = await BT.api.getCheckin(currentTraining.id);
        checkinSubmissions = result.submissions || [];
        renderCheckin();
        if (!result.active && !currentTraining.checkin) status.textContent = 'Noch kein aktiver Check-in.';
      } catch (error) {
        status.textContent = error.message;
      }
    }

    createBtn.addEventListener('click', async () => {
      if (!BT.api.getToken()) { location.hash = '#/account'; return; }
      createBtn.disabled = true;
      status.textContent = 'Sicherer Code wird erstellt …';
      try {
        const result = await BT.api.createCheckin(currentTraining.id, 180);
        currentTraining.checkin = { token: result.token, expiresAt: result.expiresAt };
        checkinSubmissions = [];
        save(); renderCheckin();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        createBtn.disabled = false;
      }
    });

    refreshBtn.addEventListener('click', () => loadSubmissions(false));
    revokeBtn.addEventListener('click', async () => {
      try {
        await BT.api.revokeCheckin(currentTraining.id);
        delete currentTraining.checkin;
        checkinSubmissions = [];
        save(); renderCheckin(); status.textContent = 'Code wurde gesperrt.';
      } catch (error) { status.textContent = error.message; }
    });
    shareBtn.addEventListener('click', async () => {
      const url = checkinUrl();
      if (!url) return;
      const payload = { title: 'TSV Lindau Anwesenheit', text: 'Bitte für das Training einchecken:', url };
      if (navigator.share) {
        try { await navigator.share(payload); return; } catch (error) { if (error.name === 'AbortError') return; }
      }
      await navigator.clipboard.writeText(url);
      BT.util.toast('Check-in-Link kopiert.');
    });
    applyBtn.addEventListener('click', () => {
      let changed = 0;
      for (const item of checkinSubmissions) {
        const attendance = (BT.staff?.playerAttendance(currentTraining) || currentTraining.attendance || []).find(entry => entry.playerId === item.playerId);
        if (attendance && attendance.status !== 'present') { attendance.status = 'present'; attendance.late = false; changed++; }
      }
      save(); renderAttendance(); renderSummary(); renderFreethrows(); renderShots();
      BT.util.toast(changed + ' Meldungen als anwesend übernommen.');
    });

    renderCheckin();
    if (BT.api.getToken()) loadSubmissions(true);
  }

  function renderSummary() {
    BT.fridayTraining?.renderEntry?.(detailRoot, currentTraining);
    const s = summarize(currentTraining);
    const el = $('[data-role="summary"]', detailRoot);
    const ended = !!currentTraining.endedAt;
    const statusChip = ended
      ? '<span class="att-chip ok">🏁 Beendet</span>'
      : '<span class="att-chip muted-chip">⏺ Läuft / Offen</span>';
    el.innerHTML = `
      ${statusChip}
      <span class="att-chip ok">✓ Anwesend ${s.present}</span>
      <span class="att-chip bad">✗ Abwesend ${s.absent}</span>
      <span class="att-chip warn">E Entschuldigt ${s.excused}</span>
      <span class="att-chip warn">V Verletzt ${s.injured}</span>
      ${s.late > 0 ? '<span class="att-chip">Zu spät: ' + s.late + '</span>' : ''}
      ${s.pending > 0 ? '<span class="att-chip muted-chip">○ Offen ' + s.pending + '</span>' : ''}
      <span class="att-chip muted-chip">Gesamt ${s.total}</span>
      ${(currentTraining.staff || []).length ? `<span class="att-chip">Trainerteam: ${(currentTraining.staff || []).filter(member => member.status === 'present').length}/${currentTraining.staff.length} anwesend</span>` : ''}
      <button type="button" class="btn small" data-action="toggle-ended">${ended ? 'Wieder öffnen' : 'Als beendet markieren'}</button>
    `;
    if (!el._toggleEndedBound) {
      el.addEventListener('click', (e) => {
        if (!e.target.closest('[data-action="toggle-ended"]')) return;
        if (currentTraining.endedAt) {
          if (!confirm('Training wieder öffnen? Es fällt dann aus der Spielerstatistik heraus, bis es erneut beendet wird.')) return;
          delete currentTraining.endedAt;
          if (currentTraining.status === 'completed') delete currentTraining.status;
        } else {
          currentTraining.endedAt = new Date().toISOString();
          currentTraining.status = 'completed';
        }
        save();
        renderSummary();
      });
      el._toggleEndedBound = true;
    }
    updateTrainingEndControls();
  }

  function updateTrainingEndControls() {
    if (!detailRoot || !currentTraining) return;
    const btn = $('[data-action="end-training"]', detailRoot);
    if (!btn) return;
    const ended = !!currentTraining.endedAt || currentTraining.status === 'completed';
    btn.disabled = ended;
    btn.textContent = ended ? '✓ Training beendet' : '🏁 Training beenden';
  }

  function getOrCreateFT(playerId) {
    let e = currentTraining.freethrows.find(x => x.playerId === playerId);
    if (!e) {
      e = { playerId, made: 0, attempted: 0 };
      currentTraining.freethrows.push(e);
    }
    return e;
  }

  function renderFreethrows() {
    const list = $('[data-role="freethrows"]', detailRoot);
    const empty = $('[data-role="ft-empty"]', detailRoot);
    list.innerHTML = '';

    const allPlayers = BT.storage.getPlayers();
    const presentIds = presentPlayerIds(currentTraining);
    if (presentIds.length === 0) {
      empty.classList.remove('hidden');
      renderFreethrowSummary([]);
      return;
    }
    empty.classList.add('hidden');

    const presentPlayers = presentIds
      .map(id => allPlayers.find(p => p.id === id))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));

    for (const p of presentPlayers) {
      const e = getOrCreateFT(p.id);
      list.appendChild(buildShotCard(p, e, 'ft'));
    }
    save();
    renderFreethrowSummary(presentPlayers.map(p => getOrCreateFT(p.id)));
  }

  function renderFreethrowSummary(entries) {
    let made = 0, att = 0;
    for (const e of entries) { made += e.made || 0; att += e.attempted || 0; }
    const el = $('[data-role="ft-summary"]', detailRoot);
    if (el) {
      if (att === 0 && entries.length === 0) el.innerHTML = '';
      else el.innerHTML = `<span class="att-chip ok">Team ${made}/${att}</span><span class="att-chip">${pct(made, att)}%</span>`;
    }
    renderTeamQuoteCard();
  }

  function getOrCreateShotCategory(name) {
    let cat = currentTraining.shots.find(s => s.category === name);
    if (!cat) {
      cat = { category: name, entries: [] };
      currentTraining.shots.push(cat);
    }
    return cat;
  }

  function getOrCreateShotEntry(catName, playerId) {
    const cat = getOrCreateShotCategory(catName);
    let e = cat.entries.find(x => x.playerId === playerId);
    if (!e) {
      e = { playerId, made: 0, attempted: 0 };
      cat.entries.push(e);
    }
    return e;
  }

  function renderShotTabs() {
    const trainingCats = (currentTraining.shots || []).map(s => s.category);
    if (!currentShotCategory || !trainingCats.includes(currentShotCategory)) {
      currentShotCategory = trainingCats[0] || null;
    }
    const tabs = $('[data-role="shot-tabs"]', detailRoot);
    tabs.innerHTML = '';

    for (const cat of trainingCats) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'shot-tab' + (cat === currentShotCategory ? ' active' : '');
      tab.textContent = cat;
      tab.addEventListener('click', () => {
        currentShotCategory = cat;
        renderShotTabs();
        renderShots();
      });
      const del = document.createElement('span');
      del.className = 'shot-tab-del';
      del.textContent = '×';
      del.title = 'Aus diesem Training entfernen';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        removeCategoryFromTraining(cat);
      });
      tab.appendChild(del);
      tabs.appendChild(tab);
    }

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'shot-tab add';
    addBtn.textContent = '+ Kategorie';
    addBtn.addEventListener('click', toggleAddPanel);
    tabs.appendChild(addBtn);

    renderAddPanel();
  }

  function renderAddPanel() {
    let panel = detailRoot.querySelector('.shot-add-panel');
    const tabsContainer = $('[data-role="shot-tabs"]', detailRoot);
    if (!panel) {
      panel = document.createElement('div');
      panel.className = 'shot-add-panel hidden';
      tabsContainer.parentNode.insertBefore(panel, tabsContainer.nextSibling);
    }

    const trainingCatNames = new Set((currentTraining.shots || []).map(s => s.category));
    const globalCats = BT.storage.getShotCategories();
    const available = globalCats.filter(c => !trainingCatNames.has(c));

    let html = '';
    if (available.length > 0) {
      html += '<div class="shot-add-suggestions"><span class="muted-label">Schnellauswahl:</span>';
      for (const c of available) {
        html += `<button type="button" class="shot-suggestion" data-suggest="${escapeHTML(c)}">+ ${escapeHTML(c)}</button>`;
      }
      html += '</div>';
    }
    html += `
      <div class="shot-add-input">
        <input type="text" placeholder="Neue Kategorie eingeben …" data-role="shot-new-name" maxlength="40">
        <button type="button" class="btn small primary" data-action="add-new-cat">Hinzufügen</button>
        <button type="button" class="btn small" data-action="cancel-add">Abbrechen</button>
      </div>
    `;
    panel.innerHTML = html;

    $$('.shot-suggestion', panel).forEach(btn => {
      btn.addEventListener('click', () => {
        addCategoryToTraining(btn.dataset.suggest, false);
        panel.classList.add('hidden');
      });
    });

    $('[data-action="add-new-cat"]', panel).addEventListener('click', () => {
      const inp = $('[data-role="shot-new-name"]', panel);
      const name = (inp.value || '').trim();
      if (!name) return;
      addCategoryToTraining(name, true);
      panel.classList.add('hidden');
      inp.value = '';
    });

    $('[data-action="cancel-add"]', panel).addEventListener('click', () => {
      panel.classList.add('hidden');
    });

    const inp = $('[data-role="shot-new-name"]', panel);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('[data-action="add-new-cat"]', panel).click();
      }
    });
  }

  function toggleAddPanel() {
    const panel = detailRoot.querySelector('.shot-add-panel');
    if (!panel) return;
    panel.classList.toggle('hidden');
    if (!panel.classList.contains('hidden')) {
      const inp = $('[data-role="shot-new-name"]', panel);
      if (inp) setTimeout(() => inp.focus(), 50);
    }
  }

  function addCategoryToTraining(name, addToGlobal) {
    if (!currentTraining.shots) currentTraining.shots = [];
    if (currentTraining.shots.find(s => s.category === name)) return;
    currentTraining.shots.push({ category: name, entries: [] });
    if (addToGlobal) {
      const globals = BT.storage.getShotCategories();
      if (!globals.includes(name)) {
        globals.push(name);
        BT.storage.setShotCategories(globals);
      }
    }
    save();
    currentShotCategory = name;
    renderShotTabs();
    renderShots();
  }

  function removeCategoryFromTraining(name) {
    const cat = (currentTraining.shots || []).find(s => s.category === name);
    const hasData = cat && (cat.entries || []).some(en => (en.attempted || 0) > 0);
    const msg = hasData
      ? 'Kategorie „' + name + '" aus diesem Training entfernen? Die bereits erfassten Daten gehen verloren!'
      : 'Kategorie „' + name + '" aus diesem Training entfernen?';
    if (!confirm(msg)) return;
    currentTraining.shots = (currentTraining.shots || []).filter(s => s.category !== name);
    if (currentTraining.plan) {
      const matches = category => String(category || '').trim().toLocaleLowerCase('de-DE') === name.trim().toLocaleLowerCase('de-DE');
      currentTraining.plan.shots = (currentTraining.plan.shots || []).filter(target => !matches(target.category));
      for (const drill of currentTraining.plan.drills || []) {
        if (Array.isArray(drill.shotTargets)) drill.shotTargets = drill.shotTargets.filter(target => target.kind !== 'field' || !matches(target.category));
      }
    }
    save();
    if (currentShotCategory === name) {
      currentShotCategory = ((currentTraining.shots[0] || {}).category) || null;
    }
    renderShotTabs();
    renderShots();
  }

  function renderShots() {
    const list = $('[data-role="shots"]', detailRoot);
    const empty = $('[data-role="shot-empty"]', detailRoot);
    const sumEl = $('[data-role="shot-summary"]', detailRoot);
    list.innerHTML = '';
    sumEl.innerHTML = '';

    if (!currentShotCategory) {
      empty.classList.remove('hidden');
      empty.innerHTML = '<svg class="empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="m7 17 4-8 4 4 6-8"/></svg><p class="empty-body">Keine Wurf-Kategorie für dieses Training. Tippe oben auf „+ Kategorie", um eine hinzuzufügen.</p>';
      return;
    }

    const allPlayers = BT.storage.getPlayers();
    const presentIds = presentPlayerIds(currentTraining);
    if (presentIds.length === 0) {
      empty.classList.remove('hidden');
      empty.innerHTML = '<svg class="empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 0 0-16 0"/></svg><p class="empty-body">Keine anwesenden Spieler.</p>';
      return;
    }
    empty.classList.add('hidden');

    const presentPlayers = presentIds
      .map(id => allPlayers.find(p => p.id === id))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));

    let totalMade = 0, totalAtt = 0;
    for (const p of presentPlayers) {
      const e = getOrCreateShotEntry(currentShotCategory, p.id);
      list.appendChild(buildShotCard(p, e, 'shot'));
      totalMade += e.made || 0;
      totalAtt += e.attempted || 0;
    }
    save();

    sumEl.innerHTML = `<span class="att-chip ok">${escapeHTML(currentShotCategory)}: ${totalMade}/${totalAtt}</span><span class="att-chip">${pct(totalMade, totalAtt)}%</span>`;
    renderSpotBar();
    renderTeamQuoteCard();
  }

  function renderSpotBar() {
    const bar = $('[data-role="spot-bar"]', detailRoot);
    if (!bar) return;
    if (!currentShotCategory) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const status = $('[data-role="spot-status"]', detailRoot);
    const globalSpots = BT.storage.getSetting('shotSpots', {}) || {};
    const hasSpot = globalSpots[currentShotCategory] && typeof globalSpots[currentShotCategory].x === 'number';
    if (status) status.textContent = hasSpot
      ? `📍 Globaler Spot gesetzt (Streuung ${globalSpots[currentShotCategory].r || 22})`
      : 'Kein Spot gesetzt — wird aus Kategorie-Namen geraten';
  }

  function buildShotCard(player, entry, kind) {
    const card = document.createElement('li');
    const target = BT.trainingShots?.targetFor(currentTraining, kind, currentShotCategory) || 0;
    card.className = 'ft-card';
    card.innerHTML = `
      <div class="ft-head">
        <span class="name">${escapeHTML(player.name)}</span>
        <span class="ft-pct" data-role="pct">${pct(entry.made, entry.attempted)}% (${entry.made}/${entry.attempted})</span>
      </div>
      ${target > 0 ? `<p class="muted" data-role="shot-target">Trainingsziel: ${target} Versuche pro Spieler · erfasst: ${entry.attempted}</p>` : ''}
      <div class="ft-row">
        <span class="ft-label">Treffer</span>
        <button type="button" class="ft-btn" data-act="m-">−</button>
        <input type="number" class="ft-input" data-role="made" min="0" step="1" value="${entry.made}">
        <button type="button" class="ft-btn plus" data-act="m+">+</button>
      </div>
      <div class="ft-row">
        <span class="ft-label">Versuche</span>
        <button type="button" class="ft-btn" data-act="a-">−</button>
        <input type="number" class="ft-input" data-role="att" min="0" step="1" value="${entry.attempted}">
        <button type="button" class="ft-btn plus" data-act="a+">+</button>
      </div>
    `;

    const madeInput = $('[data-role="made"]', card);
    const attInput = $('[data-role="att"]', card);
    const pctLabel = $('[data-role="pct"]', card);

    function refreshSummary() {
      if (kind === 'ft') {
        const ids = presentPlayerIds(currentTraining);
        const entries = ids.map(id => getOrCreateFT(id));
        renderFreethrowSummary(entries);
      } else {
        const sumEl = $('[data-role="shot-summary"]', detailRoot);
        const cat = getOrCreateShotCategory(currentShotCategory);
        const ids = new Set(presentPlayerIds(currentTraining));
        let m = 0, a = 0;
        for (const e of cat.entries) {
          if (!ids.has(e.playerId)) continue;
          m += e.made || 0; a += e.attempted || 0;
        }
        sumEl.innerHTML = `<span class="att-chip ok">${escapeHTML(currentShotCategory)}: ${m}/${a}</span><span class="att-chip">${pct(m, a)}%</span>`;
      }
      renderTeamQuoteCard();
    }
    function refreshPct() {
      pctLabel.textContent = pct(entry.made, entry.attempted) + '% (' + entry.made + '/' + entry.attempted + ')';
      const targetLabel = card.querySelector('[data-role="shot-target"]');
      if (targetLabel) targetLabel.textContent = `Trainingsziel: ${target} Versuche pro Spieler · erfasst: ${entry.attempted}`;
    }
    function commit() {
      entry.made = Math.max(0, Math.floor(entry.made || 0));
      entry.attempted = Math.max(0, Math.floor(entry.attempted || 0));
      if (entry.attempted === 0) {
        entry.made = 0;
      } else if (entry.made > entry.attempted) {
        entry.attempted = entry.made;
      }
      madeInput.value = entry.made;
      attInput.value = entry.attempted;
      refreshPct();
      recordScore();
      refreshSummary();
    }

    // Two scorers can independently enter the same number. Distinguish such
    // entries from a retry of the same offline upload, even for equal totals.
    let lastScore = [entry.made,entry.attempted].join('/');
    function recordScore() {
      const score = [entry.made,entry.attempted].join('/');
      if (score !== lastScore) entry.scoreRevision = BT.util.uuid('score_');
      lastScore = score;
      save();
    }

    madeInput.addEventListener('input', () => {
      entry.made = parseInt(madeInput.value, 10) || 0;
      refreshPct();
      recordScore();
      refreshSummary();
    });
    attInput.addEventListener('input', () => {
      entry.attempted = parseInt(attInput.value, 10) || 0;
      refreshPct();
      recordScore();
      refreshSummary();
    });
    madeInput.addEventListener('blur', commit);
    attInput.addEventListener('blur', commit);
    madeInput.addEventListener('focus', () => madeInput.select());
    attInput.addEventListener('focus', () => attInput.select());

    $$('[data-act]', card).forEach(btn => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'm+') { entry.made++; if (entry.made > entry.attempted) entry.attempted = entry.made; }
        else if (act === 'm-') { entry.made = Math.max(0, entry.made - 1); }
        else if (act === 'a+') { entry.attempted++; }
        else if (act === 'a-') { entry.attempted = Math.max(entry.made, entry.attempted - 1); }
        commit();
      });
    });

    return card;
  }

  function save() {
    if (['viewer','player'].includes(BT.sync?.getState?.().user?.role)) return;
    BT.storage.upsertTraining(currentTraining);
  }

  function markPlanEdited() {
    if (!currentTraining.planning || currentTraining.planning.source !== 'ai-season') return;
    currentTraining.planning.coachEdited = true;
    currentTraining.planning.status = 'coach-edited';
    currentTraining.planning.editedAt = new Date().toISOString();
  }

  const FITNESS_FIELDS = [
    { key: 'sprint', label: 'Sprint (s)', step: '0.01', mode: 'decimal' },
    { key: 'rimTouches', label: 'Rim Touches', step: '1', mode: 'numeric' },
    { key: 'laneAgility', label: 'Lane Agility (s)', step: '0.01', mode: 'decimal' },
    { key: 'pushUps', label: 'Liegestütze (60s)', step: '1', mode: 'numeric' }
  ];

  function getOrCreateFitness(playerId) {
    if (!currentTraining.fitness) currentTraining.fitness = [];
    let e = currentTraining.fitness.find(x => x.playerId === playerId);
    if (!e) {
      e = { playerId, sprint: null, rimTouches: null, laneAgility: null, pushUps: null };
      currentTraining.fitness.push(e);
    }
    return e;
  }

  function renderFitness() {
    const list = $('[data-role="fitness"]', detailRoot);
    const empty = $('[data-role="fitness-empty"]', detailRoot);
    if (!list) return;
    list.innerHTML = '';

    const allPlayers = BT.storage.getPlayers();
    const presentIds = presentPlayerIds(currentTraining);
    if (presentIds.length === 0) {
      if (empty) empty.classList.remove('hidden');
      return;
    }
    if (empty) empty.classList.add('hidden');

    const presentPlayers = presentIds
      .map(id => allPlayers.find(p => p.id === id))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));

    for (const p of presentPlayers) {
      const e = getOrCreateFitness(p.id);
      list.appendChild(buildFitnessCard(p, e));
    }
    save();
  }

  function buildFitnessCard(player, entry) {
    const card = document.createElement('li');
    card.className = 'ft-card';
    const fieldsHtml = FITNESS_FIELDS.map(f => {
      const val = entry[f.key];
      const v = (val === null || val === undefined) ? '' : val;
      return `<label>${f.label}<input type="number" step="${f.step}" min="0" inputmode="${f.mode}" data-field="${f.key}" value="${v}"></label>`;
    }).join('');
    card.innerHTML = `
      <div class="ft-head"><span class="name">${escapeHTML(player.name)}</span></div>
      <div class="fit-grid">${fieldsHtml}</div>
    `;
    $$('[data-field]', card).forEach(input => {
      input.addEventListener('input', () => {
        const field = input.dataset.field;
        const raw = input.value.trim();
        if (raw === '') entry[field] = null;
        else {
          const num = parseFloat(raw);
          entry[field] = isNaN(num) ? null : num;
        }
        save();
      });
      input.addEventListener('focus', () => input.select());
    });
    return card;
  }

  let sprintRunning = false;
  let sprintStartTs = 0;
  let sprintRaf = 0;
  let sprintElapsedSec = 0;

  function getOrCreateSprint(playerId) {
    if (!currentTraining.sprints) currentTraining.sprints = [];
    let e = currentTraining.sprints.find(x => x.playerId === playerId);
    if (!e) {
      e = { playerId, times: [] };
      currentTraining.sprints.push(e);
    }
    return e;
  }

  function formatSprintDisplay(sec) {
    const total = Math.max(0, sec);
    const m = Math.floor(total / 60);
    const rest = total - m * 60;
    return String(m).padStart(2, '0') + ':' + rest.toFixed(2).padStart(5, '0');
  }

  function setSprintState(state) {
    const el = $('[data-role="sprint-state"]', detailRoot);
    if (!el) return;
    el.className = 'timer-state';
    if (state === 'running') { el.textContent = 'Läuft'; el.classList.add('running'); }
    else if (state === 'stopped') { el.textContent = 'Gestoppt'; el.classList.add('finished'); }
    else { el.textContent = 'Bereit'; }
  }

  function setupSprintStopwatch() {
    const display = $('[data-role="sprint-display"]', detailRoot);
    if (!display) return;
    const startBtn = $('[data-sprint-action="start"]', detailRoot);
    const stopBtn = $('[data-sprint-action="stop"]', detailRoot);
    const resetBtn = $('[data-sprint-action="reset"]', detailRoot);

    if (sprintRaf) { cancelAnimationFrame(sprintRaf); sprintRaf = 0; }
    display.textContent = formatSprintDisplay(sprintElapsedSec);
    setSprintState(sprintRunning ? 'running' : sprintElapsedSec ? 'stopped' : 'ready');

    function tick() {
      if (!sprintRunning) return;
      if (!document.body.contains(display)) return;
      const sec = (performance.now() - sprintStartTs) / 1000;
      display.textContent = formatSprintDisplay(sec);
      sprintRaf = requestAnimationFrame(tick);
    }

    startBtn.addEventListener('click', () => {
      if (sprintRunning) return;
      BT.audio.ensureContext();
      BT.audio.startBeep();
      BT.wake.acquire('training-sprint');
      sprintStartTs = performance.now();
      sprintElapsedSec = 0;
      sprintRunning = true;
      setSprintState('running');
      const list = $('[data-role="sprints"]', detailRoot);
      if (list) list.classList.add('capturing');
      tick();
    });

    stopBtn.addEventListener('click', () => {
      if (!sprintRunning) return;
      sprintElapsedSec = (performance.now() - sprintStartTs) / 1000;
      sprintRunning = false;
      BT.wake.release('training-sprint');
      if (sprintRaf) { cancelAnimationFrame(sprintRaf); sprintRaf = 0; }
      setSprintState('stopped');
      const list = $('[data-role="sprints"]', detailRoot);
      if (list) list.classList.remove('capturing');
    });

    resetBtn.addEventListener('click', () => {
      sprintRunning = false;
      sprintElapsedSec = 0;
      BT.wake.release('training-sprint');
      if (sprintRaf) { cancelAnimationFrame(sprintRaf); sprintRaf = 0; }
      display.textContent = '00:00.00';
      setSprintState('ready');
      const list = $('[data-role="sprints"]', detailRoot);
      if (list) list.classList.remove('capturing');
    });
    if (sprintRunning) tick();
  }

  function renderSprints() {
    const list = $('[data-role="sprints"]', detailRoot);
    const empty = $('[data-role="sprints-empty"]', detailRoot);
    if (!list) return;
    list.innerHTML = '';
    if (sprintRunning) list.classList.add('capturing');
    else list.classList.remove('capturing');

    const allPlayers = BT.storage.getPlayers();
    const presentIds = presentPlayerIds(currentTraining);
    if (presentIds.length === 0) {
      if (empty) empty.classList.remove('hidden');
      return;
    }
    if (empty) empty.classList.add('hidden');

    const presentPlayers = presentIds
      .map(id => allPlayers.find(p => p.id === id))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));

    for (const p of presentPlayers) {
      const e = getOrCreateSprint(p.id);
      list.appendChild(buildSprintCard(p, e));
    }
    save();
  }

  function buildSprintCard(player, entry) {
    const card = document.createElement('li');
    card.className = 'ft-card sprint-card';
    const times = Array.isArray(entry.times) ? entry.times : (entry.times = []);
    const best = times.length ? Math.min.apply(null, times) : null;
    const avg = times.length ? (times.reduce((a, b) => a + b, 0) / times.length) : null;

    const statsHtml = times.length
      ? '<span class="sprint-best">Best ' + best.toFixed(2) + ' s</span> <span class="sprint-avg muted">∅ ' + avg.toFixed(2) + ' s</span>'
      : '<span class="muted">Noch keine Zeit</span>';

    const chipsHtml = times.map((t, i) =>
      '<span class="sprint-time">' + t.toFixed(2) +
      '<button type="button" class="sprint-time-del" data-del="' + i + '" aria-label="Zeit löschen">✕</button></span>'
    ).join('');

    card.innerHTML = `
      <div class="ft-head sprint-head">
        <span class="name">${escapeHTML(player.name)}</span>
        <span class="sprint-stats">${statsHtml}</span>
      </div>
      <div class="sprint-times" data-role="times">${chipsHtml || '<span class="muted">Tippe die Karte bei Zieleinlauf</span>'}</div>
    `;

    card.addEventListener('click', (ev) => {
      if (ev.target.closest('.sprint-time-del')) return;
      if (!sprintRunning) return;
      const sec = (performance.now() - sprintStartTs) / 1000;
      const rounded = Math.round(sec * 100) / 100;
      if (!entry.timeIds || entry.timeIds.length!==entry.times.length) {
        entry.timeIds=entry.times.map((time,i)=>'legacy_'+i+'_'+time);
      }
      entry.timeIds.push(BT.util.uuid('sprint_'));
      entry.times.push(rounded);
      save();
      card.classList.add('flash');
      setTimeout(() => card.classList.remove('flash'), 600);
      renderSprints();
    });

    $$('[data-del]', card).forEach(btn => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const idx = parseInt(btn.dataset.del, 10);
        if (isNaN(idx)) return;
        entry.times.splice(idx, 1);
        entry.timeIds?.splice(idx,1);
        save();
        renderSprints();
      });
    });

    return card;
  }

  function setupSubnav() {
    const subnav = $('.subnav', detailRoot);
    const updateEdgeMask = () => {
      if (!subnav) return;
      const atEnd = subnav.scrollLeft + subnav.clientWidth >= subnav.scrollWidth - 2;
      subnav.setAttribute('data-scroll-end', atEnd ? 'true' : 'false');
    };
    if (subnav) {
      subnav.addEventListener('scroll', updateEdgeMask, { passive: true });
      requestAnimationFrame(updateEdgeMask);
    }
    $$('.subnav-btn', detailRoot).forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.pane;
        if (detailRoot.dataset.pageMode) { location.hash = '#/training/' + encodeURIComponent(currentTraining.id) + '/' + target; return; }
        BT.navigation?.setState({ trainingPane: target });
        $$('.subnav-btn', detailRoot).forEach(b => b.classList.toggle('active', b === btn));
        $$('.pane', detailRoot).forEach(p => p.classList.toggle('hidden', p.dataset.pane !== target));
        if (target === 'notes') renderPlayerNotes();
        if (target === 'map') renderShotMap();
        if (target === 'fitness') renderFitness();
        if (target === 'sprints') renderSprints();
        if (target === 'overview') renderPlanPreview();
        if (target === 'overview' || target === 'analysis') { renderFitnessBilanz(); renderSprintBilanz(); renderTeamQuoteCard(); }
        if (btn.scrollIntoView) btn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
        if (detailRoot && detailRoot.scrollIntoView) detailRoot.scrollIntoView({ block: 'start', behavior: 'instant' });
      });
    });
  }

  let mapMode = 'hit';

  function showPane(pane, category) {
    $$('.pane', detailRoot).forEach(p => p.classList.toggle('hidden', p.dataset.pane !== pane));
    if (pane === 'notes') renderPlayerNotes();
    if (pane === 'map') renderShotMap();
    if (pane === 'fitness') renderFitness();
    if (pane === 'sprints') renderSprints();
    if (category && pane === 'shots') {
      currentShotCategory = currentTraining.shots?.find(item =>
        item.category.trim().toLocaleLowerCase('de-DE') === category.trim().toLocaleLowerCase('de-DE'))?.category || category;
      renderShotTabs(); renderShots();
    }
  }

  function setupShotMap() {
    currentTraining.shotMap = currentTraining.shotMap || [];

    const playerSelect = $('[data-role="map-player"]', detailRoot);
    if (!playerSelect) return;

    $$('[data-map-mode]', detailRoot).forEach(btn => {
      btn.addEventListener('click', () => {
        mapMode = btn.dataset.mapMode;
        $$('[data-map-mode]', detailRoot).forEach(b => {
          b.classList.toggle('primary', b === btn);
          b.classList.toggle('danger', b !== btn && b.dataset.mapMode === 'miss');
        });
      });
    });

    const hit = $('[data-role="court-hit"]', detailRoot);
    hit.addEventListener('click', (e) => {
      const svg = $('[data-role="court-svg"]', detailRoot);
      const pt = svg.createSVGPoint();
      pt.x = e.clientX; pt.y = e.clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const local = pt.matrixTransform(ctm.inverse());
      const playerId = playerSelect.value;
      if (!playerId) { alert('Bitte zuerst einen Spieler wählen.'); return; }
      currentTraining.shotMap.push({
          observationId: BT.util.uuid('shot_'),
        playerId,
        x: Math.round(local.x * 10) / 10,
        y: Math.round(local.y * 10) / 10,
        made: mapMode === 'hit',
        ts: Date.now()
      });
      save();
      renderShotMap();
    });

    $('[data-action="map-undo"]', detailRoot).addEventListener('click', () => {
      const playerId = playerSelect.value;
      const filtered = currentTraining.shotMap.filter(s => s.playerId === playerId);
      if (filtered.length === 0) return;
      const last = filtered[filtered.length - 1];
      currentTraining.shotMap = currentTraining.shotMap.filter(s => s !== last);
      save();
      renderShotMap();
    });

    $('[data-action="map-clear"]', detailRoot).addEventListener('click', () => {
      const playerId = playerSelect.value;
      const playerName = (BT.storage.getPlayer(playerId) || {}).name || 'Spieler';
      const backup = currentTraining.shotMap.filter(s => s.playerId === playerId);
      if (backup.length === 0) return;
      currentTraining.shotMap = currentTraining.shotMap.filter(s => s.playerId !== playerId);
      save();
      renderShotMap();
      BT.util.toast('Würfe von ' + playerName + ' gelöscht', {
        actionLabel: 'Rückgängig',
        action: () => {
          currentTraining.shotMap = currentTraining.shotMap.concat(backup);
          save();
          renderShotMap();
        }
      });
    });

    const genBtn = $('[data-action="map-generate"]', detailRoot);
    if (genBtn) genBtn.addEventListener('click', generateShotMapFromCounts);

    playerSelect.addEventListener('change', renderShotMap);
  }

  function spotForCategory(name, cat) {
    const globalSpots = BT.storage.getSetting('shotSpots', {}) || {};
    if (globalSpots[name] && typeof globalSpots[name].x === 'number') {
      const g = globalSpots[name];
      return { x: g.x, y: g.y, r: g.r || 22 };
    }
    if (cat && typeof cat.spotX === 'number' && typeof cat.spotY === 'number') {
      return { x: cat.spotX, y: cat.spotY, r: cat.spotR || 22 };
    }
    const n = (name || '').toLowerCase();
    if (/(corner|ecke).*(l\b|links)|linke.*(corner|ecke)/.test(n)) return { x: 30, y: 75, r: 18 };
    if (/(corner|ecke).*(r\b|rechts)|rechte.*(corner|ecke)/.test(n)) return { x: 470, y: 75, r: 18 };
    if (/(wing|flügel|fluegel).*(l\b|links)|linke.*(wing|flügel|fluegel)/.test(n)) return { x: 100, y: 275, r: 22 };
    if (/(wing|flügel|fluegel).*(r\b|rechts)|rechte.*(wing|flügel|fluegel)/.test(n)) return { x: 400, y: 275, r: 22 };
    if (/top.*3|zentr.*3|3.*top|3.*zentr|head of key/.test(n)) return { x: 250, y: 355, r: 20 };
    if (/3er|3pt|dreier|3-punkt|3\s*pkt|three/.test(n)) return { x: 250, y: 355, r: 35 };
    if (/(elbow|ellenbogen).*(l\b|links)/.test(n)) return { x: 170, y: 175, r: 18 };
    if (/(elbow|ellenbogen).*(r\b|rechts)/.test(n)) return { x: 330, y: 175, r: 18 };
    if (/elbow|ellenbogen/.test(n)) return { x: 250, y: 175, r: 25 };
    if (/mitteldistanz|midrange|mid\b/.test(n)) return { x: 250, y: 230, r: 45 };
    if (/layup|korbleger/.test(n)) return { x: 250, y: 75, r: 18 };
    if (/post.*(l\b|links)/.test(n)) return { x: 195, y: 130, r: 16 };
    if (/post.*(r\b|rechts)/.test(n)) return { x: 305, y: 130, r: 16 };
    if (/post|block/.test(n)) return { x: 250, y: 130, r: 22 };
    if (/zone|paint|unterm.*korb|short/.test(n)) return { x: 250, y: 105, r: 30 };
    if (/frei|freethrow|ft\b/.test(n)) return { x: 250, y: 200, r: 14 };
    return { x: 250, y: 230, r: 40 };
  }

  function addSyntheticShots(playerId, cx, cy, attempted, made, radius, ts) {
    const att = Math.max(0, Math.floor(attempted || 0));
    const hits = Math.max(0, Math.min(Math.floor(made || 0), att));
    for (let i = 0; i < att; i++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = Math.sqrt(Math.random()) * radius;
      const x = Math.round((cx + Math.cos(angle) * dist) * 10) / 10;
      const y = Math.round((cy + Math.sin(angle) * dist) * 10) / 10;
      currentTraining.shotMap.push({
        observationId: BT.util.uuid('shot_'),
        playerId,
        x, y,
        made: i < hits,
        ts: ts + i,
        synthetic: true
      });
    }
  }

  function generateShotMapFromCounts() {
    const presentIds = presentPlayerIds(currentTraining);
    if (presentIds.length === 0) { BT.util.toast('Keine anwesenden Spieler.'); return; }
    const hasFT = (currentTraining.freethrows || []).some(e => presentIds.includes(e.playerId) && (e.attempted || 0) > 0);
    const hasShots = (currentTraining.shots || []).some(cat => (cat.entries || []).some(e => presentIds.includes(e.playerId) && (e.attempted || 0) > 0));
    if (!hasFT && !hasShots) { BT.util.toast('Keine Freiwurf- oder Wurfzahlen vorhanden.'); return; }
    if (!confirm('Karte für alle anwesenden Spieler aus Zahlen neu generieren? Bestehende Punkte dieser Spieler werden ersetzt.')) return;

    currentTraining.shotMap = (currentTraining.shotMap || []).filter(s => !presentIds.includes(s.playerId));
    const ts = Date.now();
    const ftSpot = spotForCategory('Freiwürfe');
    const categories = [];

    if (hasFT) categories.push('Freiwürfe');
    for (const e of (currentTraining.freethrows || [])) {
      if (!presentIds.includes(e.playerId)) continue;
      addSyntheticShots(e.playerId, ftSpot.x, ftSpot.y, e.attempted, e.made, ftSpot.r, ts);
    }
    for (const cat of (currentTraining.shots || [])) {
      const spot = spotForCategory(cat.category, cat);
      let catUsed = false;
      for (const e of (cat.entries || [])) {
        if (!presentIds.includes(e.playerId)) continue;
        if ((e.attempted || 0) > 0) catUsed = true;
        addSyntheticShots(e.playerId, spot.x, spot.y, e.attempted, e.made, spot.r, ts);
      }
      if (catUsed) categories.push(cat.category);
    }
    save();
    renderShotMap();
    const count = (currentTraining.shotMap || []).filter(s => presentIds.includes(s.playerId) && s.synthetic).length;
    BT.util.toast(count + ' Würfe aus ' + categories.join(', ') + ' eingezeichnet');
  }

  function renderShotMap() {
    const playerSelect = $('[data-role="map-player"]', detailRoot);
    if (!playerSelect) return;

    const presentIds = presentPlayerIds(currentTraining);
    const allPlayers = BT.storage.getPlayers();
    const presentPlayers = presentIds
      .map(id => allPlayers.find(p => p.id === id))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));

    const prev = playerSelect.value;
    playerSelect.innerHTML = presentPlayers.length === 0
      ? '<option value="">— Keine anwesenden Spieler —</option>'
      : presentPlayers.map(p => `<option value="${p.id}">${escapeHTML(p.name)}</option>`).join('');
    if (prev && presentPlayers.find(p => p.id === prev)) playerSelect.value = prev;

    const playerId = playerSelect.value;
    const shotsLayer = $('[data-role="court-shots"]', detailRoot);
    shotsLayer.innerHTML = '';

    const playerShots = (currentTraining.shotMap || []).filter(s => s.playerId === playerId);
    let hits = 0, misses = 0;
    for (const s of playerShots) {
      if (s.made) {
        shotsLayer.insertAdjacentHTML('beforeend', `<circle cx="${s.x}" cy="${s.y}" r="7" fill="rgba(0,128,0,0.7)" stroke="#004b2b" stroke-width="2"/>`);
        hits++;
      } else {
        const x = s.x, y = s.y, r = 6;
        shotsLayer.insertAdjacentHTML('beforeend',
          `<line x1="${x-r}" y1="${y-r}" x2="${x+r}" y2="${y+r}" stroke="#dc2626" stroke-width="3" stroke-linecap="round"/>` +
          `<line x1="${x-r}" y1="${y+r}" x2="${x+r}" y2="${y-r}" stroke="#dc2626" stroke-width="3" stroke-linecap="round"/>`
        );
        misses++;
      }
    }
    const total = hits + misses;
    const pctVal = total ? Math.round((hits / total) * 100) : 0;
    const stats = $('[data-role="map-stats"]', detailRoot);
    stats.innerHTML = total === 0
      ? '<span class="muted">Tippe auf die Karte, um einen Wurf zu setzen. Modus oben umschalten (Treffer/Fehlwurf).</span>'
      : `<span class="att-chip ok">✓ Treffer ${hits}</span><span class="att-chip bad">✗ Fehlwurf ${misses}</span><span class="att-chip">${pctVal}% (${hits}/${total})</span>`;
    renderTrainingHeatmap();
  }

  function renderTeamQuoteCard() {
    const wrap = $('[data-role="team-quote"]', detailRoot);
    if (!wrap || !BT.stats || !BT.stats.trainingTeamShotQuote) return;
    const q = BT.stats.trainingTeamShotQuote(currentTraining.id);

    if (q.total.attempted === 0 && q.freethrows.attempted === 0) {
      wrap.innerHTML = `
        <div class="team-quote-label">Team-Wurfquote</div>
        <p class="muted team-quote-empty">Noch keine Würfe in diesem Training erfasst.</p>
      `;
      return;
    }

    const fg = q.total;
    const ft = q.freethrows;

    function deltaBadge(pctDelta, prefix) {
      if (pctDelta === null || pctDelta === undefined) return '';
      const rounded = Math.round(pctDelta);
      if (rounded === 0) return `<span class="delta-badge delta-flat" title="${prefix} gleichauf mit Saison">→ 0 Prozentpunkte</span>`;
      const isUp = rounded > 0;
      const cls = isUp ? 'delta-up' : 'delta-down';
      const arrow = isUp ? '↑' : '↓';
      const sign = isUp ? '+' : '';
      return `<span class="delta-badge ${cls}" title="${prefix} ${sign}${rounded} Prozentpunkte im Vergleich zum bisherigen Saisonschnitt">${arrow} ${sign}${rounded} Prozentpunkte vs. Saison</span>`;
    }

    // Kategorie-Chips: Best/Worst farblich hervorheben (nur wenn mind. 2 Kategorien mit Daten)
    const catsWithData = q.byCategory.filter(c => c.attempted > 0);
    let bestPct = -Infinity, worstPct = Infinity;
    if (catsWithData.length >= 2) {
      for (const c of catsWithData) {
        if (c.pct > bestPct) bestPct = c.pct;
        if (c.pct < worstPct) worstPct = c.pct;
      }
    }
    const catChips = catsWithData.map(c => {
      let tone = '';
      if (catsWithData.length >= 2) {
        if (c.pct === bestPct) tone = ' quote-chip-best';
        else if (c.pct === worstPct) tone = ' quote-chip-worst';
      }
      return `<span class="quote-chip${tone}"><span class="quote-chip-name">${escapeHTML(c.category)}</span><span class="quote-chip-frac">${c.made}/${c.attempted}</span><span class="quote-chip-pct">${c.pct} %</span></span>`;
    }).join('');

    const fgBlock = fg.attempted > 0
      ? `
        <div class="team-quote-head">
          <div>
            <div class="team-quote-label">Team-Wurfquote (Feldwürfe)</div>
            <div class="team-quote-main">
              <span class="team-quote-big">${fg.made}/${fg.attempted}</span>
              <span class="team-quote-sub">· ${fg.pct} %</span>
              ${deltaBadge(q.deltaVsSeason.totalPct, 'Feldwürfe')}
            </div>
          </div>
        </div>
        ${catChips ? `<div class="quote-chips">${catChips}</div>` : ''}
      `
      : '';

    const ftBlock = ft.attempted > 0
      ? `
        <div class="team-quote-ft">
          <span class="team-quote-ft-label">Freiwürfe</span>
          <span class="team-quote-ft-frac">${ft.made}/${ft.attempted}</span>
          <span class="team-quote-ft-pct">${ft.pct} %</span>
          ${deltaBadge(q.deltaVsSeason.ftPct, 'Freiwürfe')}
        </div>
      `
      : '';

    wrap.innerHTML = fgBlock + ftBlock;
  }

  function fmtNum(v, digits) {
    if (v == null || isNaN(v)) return '–';
    return Number(v).toFixed(digits);
  }

  function fmtSprintSec(sec) {
    if (sec == null || isNaN(sec)) return '–';
    const m = Math.floor(sec / 60);
    const rest = sec - m * 60;
    return (m > 0 ? (m + ':' + rest.toFixed(2).padStart(5, '0')) : rest.toFixed(2)) + (m > 0 ? '' : ' s');
  }

  function renderFitnessBilanz() {
    const wrap = $('[data-role="fitness-bilanz"]', detailRoot);
    if (!wrap || !BT.stats || !BT.stats.trainingFitnessSummary) return;
    const s = BT.stats.trainingFitnessSummary(currentTraining.id);

    if (!s.hasAny) {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
      return;
    }

    const metricRows = s.metrics.filter(m => m.count > 0).map(m => {
      const bestVal = fmtNum(m.best.value, m.digits) + (m.unit ? ' ' + m.unit : '');
      const avgVal  = fmtNum(m.avg, m.digits) + (m.unit ? ' ' + m.unit : '');
      return `
        <li class="fitness-metric">
          <div class="fitness-metric-head">
            <span class="fitness-metric-label">${escapeHTML(m.label)}</span>
            <span class="fitness-metric-count">${m.count} Spieler</span>
          </div>
          <div class="fitness-metric-row">
            <span class="fitness-metric-best" title="Team-Bestwert"><span class="tag tag-best">Best</span> ${bestVal} · ${escapeHTML(m.best.playerName)}</span>
            <span class="fitness-metric-avg" title="Team-Durchschnitt">Ø ${avgVal}</span>
          </div>
        </li>
      `;
    }).join('');

    const trendRows = s.trends.map(t => {
      const chips = t.items.map(it => {
        const signed = (it.delta > 0 ? '+' : '') + fmtNum(it.delta, it.digits);
        const arrow = it.improved ? '↑' : '↓';
        const cls = it.improved ? 'delta-up' : 'delta-down';
        return `<span class="delta-chip ${cls}" title="${escapeHTML(it.metricLabel)}: ${fmtNum(it.prev, it.digits)}${it.unit ? ' ' + it.unit : ''} → ${fmtNum(it.current, it.digits)}${it.unit ? ' ' + it.unit : ''}">${arrow} ${escapeHTML(it.metricLabel)} ${signed}${it.unit ? ' ' + it.unit : ''}</span>`;
      }).join('');
      return `
        <li class="fitness-trend">
          <span class="fitness-trend-name">${escapeHTML(t.playerName)}</span>
          <span class="fitness-trend-chips">${chips}</span>
        </li>
      `;
    }).join('');

    const trendBlock = trendRows
      ? `<div class="fitness-trend-wrap"><div class="fitness-trend-head">Trend vs. letztem Fitnesstest</div><ul class="fitness-trend-list">${trendRows}</ul></div>`
      : '';

    wrap.classList.remove('hidden');
    wrap.innerHTML = `
      <div class="team-quote-label">🏃 Fitness-Bilanz</div>
      <ul class="fitness-metric-list">${metricRows}</ul>
      ${trendBlock}
    `;
  }

  function renderSprintBilanz() {
    const wrap = $('[data-role="sprint-bilanz"]', detailRoot);
    if (!wrap || !BT.stats || !BT.stats.trainingSprintSummary) return;
    const s = BT.stats.trainingSprintSummary(currentTraining.id);

    if (s.count === 0) {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
      return;
    }

    wrap.classList.remove('hidden');
    wrap.innerHTML = `
      <div class="team-quote-label">⏱ Sprint-Bilanz</div>
      <div class="sprint-bilanz-row">
        <span class="fitness-metric-best" title="Team-Bestzeit"><span class="tag tag-best">Best</span> ${fmtSprintSec(s.best.value)} · ${escapeHTML(s.best.playerName)}</span>
        <span class="fitness-metric-avg" title="Durchschnitt der Spieler-Bestzeiten">Ø ${fmtSprintSec(s.avg)}</span>
        <span class="fitness-metric-count">${s.count} Spieler · ${s.totalRuns} Läufe</span>
      </div>
    `;
  }

  function renderTrainingHeatmap() {
    const wrap = $('[data-role="training-heatmap-wrap"]', detailRoot);
    if (!wrap) return;
    const courtWrap = $('[data-role="training-heat-court-wrap"]', detailRoot);
    const empty = $('[data-role="training-heat-empty"]', detailRoot);
    const cells = $('[data-role="training-heat-cells"]', detailRoot);
    if (!cells) return;

    const shots = (currentTraining.shotMap || []).slice();
    cells.innerHTML = '';
    if (shots.length === 0) {
      if (empty) empty.classList.remove('hidden');
      if (courtWrap) courtWrap.style.display = 'none';
      return;
    }
    if (empty) empty.classList.add('hidden');
    if (courtWrap) courtWrap.style.display = '';
    BT.heatmap.renderZones(cells, shots);
  }

  function renderPlayerNotes() {
    const list = $('[data-role="player-notes"]', detailRoot);
    list.innerHTML = '';
    const allPlayers = BT.storage.getPlayers().filter(p => !p.archived && !BT.staff?.isCoachOnly(currentTraining, p.id));
    const sorted = allPlayers.slice().sort((a, b) => a.name.localeCompare(b.name, 'de'));

    for (const p of sorted) {
      let att = (BT.staff?.playerAttendance(currentTraining) || currentTraining.attendance || []).find(a => a.playerId === p.id);
      if (!att) {
        att = { playerId: p.id, status: null, late: false, note: '' };
        currentTraining.attendance.push(att);
      }
      const card = document.createElement('li');
      card.className = 'pn-card status-' + (att.status || 'pending');
      const statusLabel = att.status ? (STATUS_LABELS[att.status] || att.status) : 'Offen';
      const statusSym = att.status ? (STATUS_SYMBOL[att.status] || '') : '○';
      card.innerHTML = `
        <div class="pn-head">
          <span class="name">${escapeHTML(p.name)}</span>
          <span class="att-chip ${chipClassFor(att.status)}">${statusSym} ${statusLabel}${att.late ? ' · zu spät' : ''}</span>
        </div>
        <textarea class="pn-text" data-role="pn-note" rows="3" maxlength="500" placeholder="Notiz für dieses Training …">${escapeHTML(att.note || '')}</textarea>
      `;
      const ta = $('[data-role="pn-note"]', card);
      let saveTimer = null;
      ta.addEventListener('input', () => {
        att.note = ta.value;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 300);
      });
      list.appendChild(card);
    }
  }

  function chipClassFor(status) {
    if (status === 'present') return 'ok';
    if (status === 'absent') return 'bad';
    if (status === 'excused' || status === 'injured') return 'warn';
    return 'muted-chip';
  }

  function renderPlanPreview() {
    const preview = $('[data-role="training-plan-preview"]', detailRoot);
    if (!preview || !currentTraining) return;
    const plan = currentTraining.plan || {};
    const drills = plan.drills || [];
    preview.innerHTML = '<h3>Heute im Training</h3><p>' + escapeHTML(plan.summary || 'Schwerpunkt noch offen') + '</p>' +
      (drills.length ? '<ol class="training-preview-blocks">' + drills.map(drill => '<li><span>' + escapeHTML(drill.name || 'Trainingsblock') + '</span><strong>' + (Number(drill.minutes) || 0) + ' min</strong>' + (BT.trainingInstructions ? '<details class="training-guide"><summary>Aufbau &amp; Ablauf</summary>' + BT.trainingInstructions.markup(BT.trainingInstructions.descriptionFor(currentTraining, drill)) + '</details>' : '') + '</li>').join('') + '</ol>' : '<p class="muted">Noch kein Trainingsablauf hinterlegt.</p>') +
      '<button class="btn small" type="button" data-action="open-plan">Plan bearbeiten</button>';
    $('[data-action="open-plan"]', preview).addEventListener('click', () => $('.subnav-btn[data-pane="plan"]', detailRoot)?.click());
  }

  function renderPlanBox() {
    renderPlanPreview();
    const box = $('[data-role="plan-box"]', detailRoot);
    const plan = currentTraining.plan || (currentTraining.plan = { drills: [] });
    plan.drills = plan.drills || [];
    box.classList.remove('hidden');

    const sumEl = $('[data-role="plan-summary"]', detailRoot);
    const targets = [];
    if (plan.freethrows && plan.freethrows.attempted) targets.push('Freiwürfe ' + plan.freethrows.attempted);
    for (const s of (plan.shots || [])) targets.push(escapeHTML(s.category || '') + ' ' + (parseInt(s.attempted, 10) || 0));

    const plannedMinutes = plan.drills.reduce((sum, drill) => sum + (parseInt(drill.minutes, 10) || 0), 0);
    const durationMinutes = Math.max(15, parseInt(plan.durationMinutes, 10) || 105);
    const remaining = durationMinutes - plannedMinutes;
    const loadFactors = { low: 1, medium: 2, high: 3 };
    const loadPoints = plan.drills.reduce((sum, drill) => sum + (parseInt(drill.minutes, 10) || 0) * (loadFactors[drill.intensity || 'medium'] || 2), 0);
    const fillPct = Math.min(100, Math.round((plannedMinutes / durationMinutes) * 100));
    const presentCount = presentPlayerIds(currentTraining).length;
    const hasFridayVariants = plan.variants && (plan.variants.over8?.length || plan.variants.eightOrLess?.length);
    const evidence = plan.evidenceBasis;
    const opponentPlan = plan.opponentPlan;
    const defense = opponentPlan?.defenseRecommendation;
    const opponentMarkup = defense?.startLabel ? `
      <details class="plan-evidence opponent-plan-evidence">
        <summary>Gegnerplan gegen ${escapeHTML(opponentPlan.opponent || 'den nächsten Gegner')}</summary>
        <div><strong>Startverteidigung</strong><p>${escapeHTML(defense.startLabel)}</p></div>
        <div><strong>Alternative</strong><p>${escapeHTML(defense.alternativeLabel || '–')}</p></div>
        ${defense.reasons?.length ? `<div><strong>Datenbasierte Gründe</strong><ul>${defense.reasons.map(item => `<li>${escapeHTML(item)}</li>`).join('')}</ul></div>` : ''}
        ${defense.triggers?.length ? `<div><strong>Wechsel-Auslöser</strong><ul>${defense.triggers.map(item => `<li>${escapeHTML(item)}</li>`).join('')}</ul></div>` : ''}
        <p class="muted">Datenlage: ${escapeHTML(opponentPlan.dataQuality?.confidence === 'high' ? 'Grün' : opponentPlan.dataQuality?.confidence === 'medium' ? 'Gelb' : 'Rot')} · Fehlende Werte werden nicht geschätzt.</p>
      </details>` : '';
    const evidenceMarkup = evidence?.planningDecision ? `
      <details class="plan-evidence">
        <summary>Warum die Basketball-KI dieses Training plant</summary>
        ${evidence.observedTrends?.length ? `<div><strong>Erkannte Trends</strong><ul>${evidence.observedTrends.map(item => `<li>${escapeHTML(item)}</li>`).join('')}</ul></div>` : ''}
        ${evidence.loadConsiderations?.length ? `<div><strong>Belastung</strong><ul>${evidence.loadConsiderations.map(item => `<li>${escapeHTML(item)}</li>`).join('')}</ul></div>` : ''}
        <div><strong>Planungsentscheidung</strong><p>${escapeHTML(evidence.planningDecision)}</p></div>
      </details>` : '';
    const fridayVariantMarkup = hasFridayVariants ? `
      <div class="friday-variant-box">
        <div><span class="section-kicker">Freitagsregel</span><strong>${presentCount ? presentCount + ' Spieler aktuell anwesend' : 'Spielerzahl noch offen'}</strong></div>
        <p class="muted">Mehr als 8: Teamtaktik und 5-gegen-5 · 8 oder weniger: Skills und Small-Sided Games.</p>
        <div class="form-actions">
          <button type="button" class="btn small ${presentCount > 8 ? 'primary' : ''}" data-plan-variant="over8">Variante &gt; 8 übernehmen</button>
          <button type="button" class="btn small ${presentCount > 0 && presentCount <= 8 ? 'primary' : ''}" data-plan-variant="eightOrLess">Variante ≤ 8 übernehmen</button>
        </div>
      </div>` : '';

    sumEl.innerHTML = `
      <label class="plan-summary-field">
        <span class="muted">Beschreibung</span>
        <textarea data-role="plan-summary-input" rows="2" placeholder="z.B. Schwerpunkt Verteidigung & Korbleger">${escapeHTML(plan.summary || '')}</textarea>
      </label>
      <div class="plan-load-grid">
        <label class="plan-duration"><span>Trainingsdauer</span><span><input type="number" min="15" max="240" step="5" value="${durationMinutes}" data-role="plan-duration"> min</span></label>
        <div><span>Verplant</span><strong>${plannedMinutes} min</strong></div>
        <div><span>${remaining >= 0 ? 'Noch frei' : 'Überplant'}</span><strong class="${remaining < 0 ? 'plan-over' : ''}">${Math.abs(remaining)} min</strong></div>
        <div><span>Belastung</span><strong>${loadPoints} Punkte</strong></div>
      </div>
      <div class="plan-progress" aria-label="${fillPct} Prozent der Trainingszeit verplant"><span style="width:${fillPct}%"></span></div>
      ${targets.length ? '<p class="muted">Vorgaben pro Spieler: ' + targets.join(' · ') + '</p>' : ''}
      ${opponentMarkup}
      ${evidenceMarkup}
      ${fridayVariantMarkup}
    `;
    sumEl.querySelectorAll('[data-plan-variant]').forEach(button => {
      button.addEventListener('click', () => {
        const selected = plan.variants?.[button.dataset.planVariant] || [];
        if (!selected.length) { BT.util.toast('Für diese Spielerzahl wurde keine KI-Variante erzeugt.'); return; }
        plan.drills = selected.map(drill => Object.assign({}, drill));
        markPlanEdited();
        save();
        renderFreethrows();
        renderShotTabs();
        renderShots();
        renderPlanBox();
        BT.util.toast('Freitagsvariante wurde übernommen und bleibt manuell geschützt.');
      });
    });
    const summaryInput = $('[data-role="plan-summary-input"]', sumEl);
    if (summaryInput) {
      summaryInput.addEventListener('input', () => {
        plan.summary = summaryInput.value;
        markPlanEdited();
        save();
      });
    }
    const durationInput = $('[data-role="plan-duration"]', sumEl);
    durationInput.addEventListener('change', () => {
      plan.durationMinutes = Math.max(15, Math.min(240, parseInt(durationInput.value, 10) || 105));
      BT.storage.setSetting('trainingDurationMinutes', plan.durationMinutes);
      markPlanEdited();
      save(); renderPlanBox();
    });

    const drillsEl = $('[data-role="plan-drills"]', detailRoot);
    drillsEl.innerHTML = '';
    plan.drills.forEach((d, idx) => {
      const li = document.createElement('li');
      li.className = 'plan-drill';
      li.draggable = true;
      li.dataset.planIndex = String(idx);
      const minLabel = d.minutes ? ' (' + d.minutes + ' min)' : '';
      const isFirst = idx === 0;
      const isLast = idx === plan.drills.length - 1;

      li.innerHTML = `
        <div class="plan-drill-head">
          <span class="plan-drag" title="Ziehen zum Sortieren" aria-hidden="true">⋮⋮</span>
          <span class="drill-name">${escapeHTML(d.name || '')}${minLabel}</span>
          <span class="intensity-chip intensity-${escapeHTML(d.intensity || 'medium')}">${d.intensity === 'low' ? 'Locker' : d.intensity === 'high' ? 'Intensiv' : 'Mittel'}</span>
          <div class="plan-drill-actions">
            ${d.minutes ? '<button class="btn small primary" data-action="timer">▶ Timer</button>' : ''}
            <button class="btn small" data-action="up" aria-label="Nach oben" ${isFirst ? 'disabled' : ''}>↑</button>
            <button class="btn small" data-action="down" aria-label="Nach unten" ${isLast ? 'disabled' : ''}>↓</button>
            <button class="btn small" data-action="edit" aria-label="Bearbeiten">✎</button>
            <button class="btn small" data-action="swap" aria-label="Austauschen">↻</button>
            <button class="btn small" data-action="remove" aria-label="Entfernen">✕</button>
          </div>
        </div>
        ${BT.trainingInstructions ? '<details class="training-guide plan-drill-desc"><summary>Übungsanleitung</summary>' + BT.trainingInstructions.markup(BT.trainingInstructions.descriptionFor(currentTraining, d)) + '</details>' : d.description ? '<div class="muted plan-drill-desc">' + escapeHTML(d.description) + '</div>' : ''}
        <div class="plan-drill-edit hidden" data-role="edit-form">
          <label>Name<input type="text" data-field="name" value="${escapeHTML(d.name || '')}"></label>
          <label>Minuten<input type="number" min="0" step="1" data-field="minutes" value="${d.minutes || ''}"></label>
          <label>Intensität<select data-field="intensity"><option value="low" ${d.intensity === 'low' ? 'selected' : ''}>Locker</option><option value="medium" ${!d.intensity || d.intensity === 'medium' ? 'selected' : ''}>Mittel</option><option value="high" ${d.intensity === 'high' ? 'selected' : ''}>Intensiv</option></select></label>
          <label>Beschreibung<textarea data-field="description" rows="8" maxlength="6000" placeholder="Ziel:&#10;Aufbau:&#10;Ablauf: 1. … 2. …&#10;Umfang &amp; Pausen:&#10;Coaching:&#10;Anpassung:">${escapeHTML(d.description || '')}</textarea></label>
          <button type="button" class="btn small primary" data-action="edit-close">Fertig</button>
        </div>
      `;

      const byAction = (a) => li.querySelector('[data-action="' + a + '"]');
      const editForm = li.querySelector('[data-role="edit-form"]');

      const timerBtn = byAction('timer');
      if (timerBtn) {
        timerBtn.addEventListener('click', () => {
          startTimerWithSec((d.minutes || 0) * 60);
        });
      }

      const upBtn = byAction('up');
      if (upBtn && !isFirst) {
        upBtn.addEventListener('click', () => {
          const tmp = plan.drills[idx - 1];
          plan.drills[idx - 1] = plan.drills[idx];
          plan.drills[idx] = tmp;
          markPlanEdited();
          save();
          renderPlanBox();
        });
      }

      const downBtn = byAction('down');
      if (downBtn && !isLast) {
        downBtn.addEventListener('click', () => {
          const tmp = plan.drills[idx + 1];
          plan.drills[idx + 1] = plan.drills[idx];
          plan.drills[idx] = tmp;
          markPlanEdited();
          save();
          renderPlanBox();
        });
      }

      const sketchHost = document.createElement('div');
      editForm.before(sketchHost);
      const renderSketches = editing => {
        const editable = editing && !['viewer','player'].includes(BT.sync?.getState?.().user?.role);
        BT.drillSketches?.mount(sketchHost, d.sketchIds, editable ? ids => {
          d.sketchIds = ids;
          markPlanEdited(); save();
        } : null, busy => {
          byAction('edit-close').disabled = busy;
          byAction('edit').disabled = busy;
        });
      };
      renderSketches(false);
      const editBtn = byAction('edit');
      if (editBtn && editForm) {
        editBtn.addEventListener('click', () => {
          editForm.classList.toggle('hidden');
          renderSketches(!editForm.classList.contains('hidden'));
          editBtn.classList.toggle('active');
        });
      }

      li.querySelectorAll('[data-field]').forEach(inp => {
        inp.addEventListener('input', () => {
          const field = inp.dataset.field;
          if (field === 'minutes') d.minutes = parseInt(inp.value, 10) || 0;
          else d[field] = inp.value;
          markPlanEdited();
          save();
        });
      });

      li.addEventListener('dragstart', event => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(idx));
        li.classList.add('dragging');
      });
      li.addEventListener('dragend', () => li.classList.remove('dragging'));
      li.addEventListener('dragover', event => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      });
      li.addEventListener('drop', event => {
        event.preventDefault();
        const from = parseInt(event.dataTransfer.getData('text/plain'), 10);
        if (!Number.isInteger(from) || from === idx || !plan.drills[from]) return;
        const moved = plan.drills.splice(from, 1)[0];
        const destination = from < idx ? idx - 1 : idx;
        plan.drills.splice(destination, 0, moved);
        markPlanEdited();
        save(); renderPlanBox();
      });

      const editCloseBtn = byAction('edit-close');
      if (editCloseBtn) {
        editCloseBtn.addEventListener('click', () => {
          renderPlanBox();
        });
      }

      const swapBtn = byAction('swap');
      if (swapBtn) {
        swapBtn.addEventListener('click', () => {
          BT.drills.openPicker(picked => {
            plan.drills[idx] = { name: picked.name, minutes: picked.minutes || 0, description: picked.description || '', intensity: picked.intensity || 'medium' };
            markPlanEdited();
            save();
            renderPlanBox();
          });
        });
      }

      const removeBtn = byAction('remove');
      if (removeBtn) {
        removeBtn.addEventListener('click', () => {
          const removed = plan.drills.splice(idx, 1)[0];
          markPlanEdited();
          save();
          renderPlanBox();
          BT.util.toastUndo('Drill „' + (removed.name || '') + '" entfernt', () => {
            plan.drills.splice(idx, 0, removed);
            markPlanEdited();
            save();
            renderPlanBox();
          });
        });
      }

      drillsEl.appendChild(li);
    });

    const controls = document.createElement('li');
    controls.className = 'plan-drill-controls';
    controls.innerHTML = `
      <button type="button" class="btn small" data-action="add-drill-from-lib">+ Aus Bibliothek</button>
      <a class="btn small" href="#/drills">Bibliothek öffnen</a>
    `;
    controls.querySelector('[data-action="add-drill-from-lib"]').addEventListener('click', () => {
      BT.drills.openPicker(picked => {
        plan.drills.push({ name: picked.name, minutes: picked.minutes || 0, description: picked.description || '', intensity: picked.intensity || 'medium' });
        markPlanEdited();
        save();
        renderPlanBox();
      });
    });
    drillsEl.appendChild(controls);

    if (plan.drills.length === 0) {
      const hint = document.createElement('li');
      hint.className = 'plan-drill-hint muted';
      hint.textContent = 'Noch keine Drills im Plan. Füge welche aus der Bibliothek hinzu oder importiere einen Plan-PDF im „Plan"-Reiter.';
      drillsEl.insertBefore(hint, controls);
    }
  }

  let timerEndTs = 0, timerRaf = 0, timerSelectedSec = 0;
  let timerStatus = 'ready';

  function startTimerWithSec(sec) {
    timerSelectedSec = sec;
    BT.audio.ensureContext();
    BT.wake.acquire('training-timer');
    timerEndTs = performance.now() + sec * 1000;
    setTimerState('running');
    const display = $('[data-role="timer-display"]', detailRoot);
    if (display) display.textContent = formatTime(sec);
    tickTimer();
  }

  function setupTimer() {
    const display = $('[data-role="timer-display"]', detailRoot);
    const customInput = $('[data-role="timer-custom"]', detailRoot);
    setTimerState(timerStatus);
    if (timerStatus === 'running') tickTimer();
    else display.textContent = formatTime(timerStatus === 'finished' ? 0 : timerSelectedSec);

    $$('[data-timer]', detailRoot).forEach(btn => {
      btn.addEventListener('click', () => {
        timerSelectedSec = parseInt(btn.dataset.timer, 10) || 0;
        customInput.value = '';
        display.textContent = formatTime(timerSelectedSec);
      });
    });

    customInput.addEventListener('input', () => {
      const min = parseInt(customInput.value, 10) || 0;
      timerSelectedSec = Math.max(0, min) * 60;
      display.textContent = formatTime(timerSelectedSec);
    });

    $('[data-timer-action="start"]', detailRoot).addEventListener('click', () => {
      if (timerSelectedSec <= 0) return;
      BT.audio.ensureContext();
      BT.wake.acquire('training-timer');
      timerEndTs = performance.now() + timerSelectedSec * 1000;
      setTimerState('running');
      tickTimer();
    });
    $('[data-timer-action="stop"]', detailRoot).addEventListener('click', () => {
      stopTimer();
      setTimerState('ready');
    });
  }

  function setTimerState(state) {
    timerStatus = state;
    const el = $('[data-role="timer-state"]', detailRoot);
    if (!el) return;
    el.className = 'timer-state';
    if (state === 'running') { el.textContent = 'Läuft'; el.classList.add('running'); }
    else if (state === 'finished') { el.textContent = 'Beendet'; el.classList.add('finished'); }
    else { el.textContent = 'Bereit'; }
  }

  function tickTimer() {
    if (timerRaf) cancelAnimationFrame(timerRaf);
    timerRaf = 0;
    const display = $('[data-role="timer-display"]', detailRoot);
    if (!display) { stopTimer(); return; }
    const remainMs = timerEndTs - performance.now();
    if (remainMs <= 0) {
      display.textContent = '00:00';
      display.classList.add('done');
      BT.audio.startBeep();
      setTimeout(() => BT.audio.startBeep(), 250);
      setTimeout(() => BT.audio.startBeep(), 500);
      stopTimer();
      setTimerState('finished');
      setTimeout(() => display.classList.remove('done'), 2500);
      return;
    }
    display.textContent = formatTime(Math.ceil(remainMs / 1000));
    timerRaf = requestAnimationFrame(tickTimer);
  }

  function stopTimer() {
    if (timerRaf) cancelAnimationFrame(timerRaf);
    timerRaf = 0;
    BT.wake.release('training-timer');
  }

  function formatTime(totalSec) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function buildSummaryText(training) {
    const allPlayers = BT.storage.getPlayers();
    const nameOf = id => (allPlayers.find(p => p.id === id) || {}).name || '?';
    const att = activeAttendance(training);
    const present = att.filter(a => a.status === 'present');
    const absent = att.filter(a => a.status === 'absent');
    const excused = att.filter(a => a.status === 'excused');
    const injured = att.filter(a => a.status === 'injured');
    const late = att.filter(a => a.late && a.status === 'present');

    const lines = [];
    lines.push('🏀 Training ' + formatDate(training.date) + (training.startTime ? ' · ' + training.startTime : ''));
    lines.push('');
    lines.push('Anwesend: ' + present.length + '/' + att.length);
    if (excused.length) lines.push('Entschuldigt: ' + excused.map(a => nameOf(a.playerId)).join(', '));
    if (injured.length) lines.push('Verletzt: ' + injured.map(a => nameOf(a.playerId)).join(', '));
    if (absent.length) lines.push('Abwesend: ' + absent.map(a => nameOf(a.playerId)).join(', '));
    if (late.length) lines.push('Zu spät: ' + late.map(a => nameOf(a.playerId)).join(', '));

    const presentIds = new Set(present.map(a => a.playerId));

    // Drills aus dem Plan (nur wenn Plan-Drills mit Namen vorhanden)
    const planDrills = ((training.plan && training.plan.drills) || [])
      .filter(d => d && (d.name || '').trim());
    if (planDrills.length > 0) {
      lines.push('');
      lines.push('📋 Plan:');
      for (const d of planDrills) {
        lines.push('· ' + d.name + (d.minutes ? ' (' + d.minutes + ' min)' : ''));
      }
    }

    // Freiwürfe
    const fts = (training.freethrows || []).filter(e => presentIds.has(e.playerId) && (e.attempted || 0) > 0);
    if (fts.length > 0) {
      let m = 0, a = 0;
      for (const e of fts) { m += e.made; a += e.attempted; }
      lines.push('');
      lines.push('Freiwürfe: ' + m + '/' + a + ' (' + pct(m, a) + '%)');
      const top = fts.slice().sort((x, y) => pct(y.made, y.attempted) - pct(x.made, x.attempted)).slice(0, 3);
      const topStr = top.map(e => nameOf(e.playerId) + ' ' + e.made + '/' + e.attempted).join(', ');
      if (topStr) lines.push('Top: ' + topStr);
    }

    // Feldwürfe pro Kategorie + Team-Total + Saison-Delta
    const shotLines = [];
    let totalShotMade = 0, totalShotAtt = 0;
    for (const cat of (training.shots || [])) {
      const entries = (cat.entries || []).filter(e => presentIds.has(e.playerId) && (e.attempted || 0) > 0);
      if (entries.length === 0) continue;
      let m = 0, a = 0;
      for (const e of entries) { m += e.made; a += e.attempted; }
      shotLines.push('· ' + cat.category + ': ' + m + '/' + a + ' (' + pct(m, a) + '%)');
      totalShotMade += m;
      totalShotAtt += a;
    }
    if (shotLines.length > 0) {
      lines.push('');
      let header = 'Würfe: ' + totalShotMade + '/' + totalShotAtt + ' (' + pct(totalShotMade, totalShotAtt) + '%)';
      if (BT.stats && BT.stats.trainingTeamShotQuote) {
        const q = BT.stats.trainingTeamShotQuote(training.id);
        if (q && q.deltaVsSeason && q.deltaVsSeason.totalPct != null) {
          const d = Math.round(q.deltaVsSeason.totalPct);
          const arrow = d > 0 ? '↑' : d < 0 ? '↓' : '→';
          const sign = d > 0 ? '+' : '';
          header += ' ' + arrow + ' ' + sign + d + ' Prozentpunkte vs. Saison';
        }
      }
      lines.push(header);
      lines.push.apply(lines, shotLines);
    }

    // Fitness-Bilanz — nur wenn mindestens eine Metrik Werte hat
    if (BT.stats && BT.stats.trainingFitnessSummary) {
      const fs = BT.stats.trainingFitnessSummary(training.id);
      if (fs && fs.hasAny) {
        lines.push('');
        lines.push('🏃 Fitness:');
        for (const mm of fs.metrics) {
          if (mm.count === 0) continue;
          const unit = mm.unit ? ' ' + mm.unit : '';
          const bestVal = Number(mm.best.value).toFixed(mm.digits);
          const avgVal = Number(mm.avg).toFixed(mm.digits);
          lines.push('· ' + mm.label + ': Best ' + bestVal + unit + ' (' + mm.best.playerName + '), Ø ' + avgVal + unit);
        }
      }
    }

    // Sprint-Stoppuhr — nur wenn mindestens ein Spieler eine Zeit hat
    if (BT.stats && BT.stats.trainingSprintSummary) {
      const ss = BT.stats.trainingSprintSummary(training.id);
      if (ss && ss.count > 0 && ss.best) {
        lines.push('');
        lines.push('⏱ Sprint: Best ' + Number(ss.best.value).toFixed(2) + ' s (' + ss.best.playerName
          + '), Ø ' + Number(ss.avg).toFixed(2) + ' s · ' + ss.totalRuns + ' Läufe');
      }
    }

    // Trend vs. letztem Training — nur wenn Vortraining mit Daten existiert
    if (BT.stats && BT.stats.trainingDelta) {
      const td = BT.stats.trainingDelta(training.id);
      if (td && td.trend) {
        const arrow = td.trend === 'up' ? '↑' : td.trend === 'down' ? '↓' : '→';
        const parts = [];
        if (td.fgDelta != null) parts.push('Würfe ' + (td.fgDelta > 0 ? '+' : '') + Math.round(td.fgDelta) + ' Prozentpunkte');
        if (td.ftDelta != null) parts.push('FT ' + (td.ftDelta > 0 ? '+' : '') + Math.round(td.ftDelta) + ' Prozentpunkte');
        if (parts.length > 0) {
          lines.push('');
          lines.push(arrow + ' vs. letztem Training: ' + parts.join(', '));
        }
      }
    }

    if (training.note) {
      lines.push('');
      lines.push('📝 ' + training.note);
    }

    return lines.join('\n');
  }

  let jsPDFPromise = null;
  function loadJsPDF() {
    if (jsPDFPromise) return jsPDFPromise;
    jsPDFPromise = new Promise((resolve, reject) => {
      if (window.jspdf && window.jspdf.jsPDF) { resolve(window.jspdf.jsPDF); return; }
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js';
      s.onload = () => {
        if (window.jspdf && window.jspdf.jsPDF) resolve(window.jspdf.jsPDF);
        else { jsPDFPromise = null; reject(new Error('jsPDF konnte nicht initialisiert werden')); }
      };
      s.onerror = () => { jsPDFPromise = null; reject(new Error('PDF-Bibliothek konnte nicht geladen werden (Internet nötig)')); };
      document.head.appendChild(s);
    });
    return jsPDFPromise;
  }

  function drawCourt(doc, x, y, w) {
    const h = w * 470 / 500;
    const sx = v => x + v * w / 500;
    const sy = v => y + v * h / 470;
    const sL = v => v * w / 500;

    doc.setLineWidth(0.8);
    doc.setDrawColor(122, 74, 26);
    doc.setFillColor(245, 230, 200);
    doc.rect(sx(10), sy(10), sL(480), sL(450), 'FD');

    doc.setFillColor(250, 220, 180);
    doc.rect(sx(160), sy(10), sL(180), sL(190), 'FD');

    doc.setLineWidth(0.6);
    doc.circle(sx(250), sy(200), sL(60), 'S');
    doc.line(sx(160), sy(200), sx(340), sy(200));

    doc.setDrawColor(204, 51, 0);
    doc.setLineWidth(1);
    doc.circle(sx(250), sy(50), sL(8), 'S');
    doc.setLineWidth(1.5);
    doc.line(sx(220), sy(40), sx(280), sy(40));

    doc.setDrawColor(122, 74, 26);
    doc.setLineWidth(0.8);
    doc.line(sx(50), sy(10), sx(50), sy(135));
    doc.line(sx(450), sy(10), sx(450), sy(135));

    const cx = 250, cy = 135, r = 200;
    let prev = null;
    for (let i = 0; i <= 24; i++) {
      const theta = Math.PI - (Math.PI * i / 24);
      const ax = cx + r * Math.cos(theta);
      const ay = cy + r * Math.sin(theta);
      if (prev) doc.line(sx(prev.x), sy(prev.y), sx(ax), sy(ay));
      prev = { x: ax, y: ay };
    }
    return h;
  }

  function drawTable(doc, x, startY, widths, headers, rows, colors) {
    const margin = 40;
    const rowH = 18;
    const pageH = doc.internal.pageSize.getHeight();
    const totalW = widths.reduce((a, b) => a + b, 0);
    let y = startY;

    function drawHeader() {
      doc.setFillColor(colors.header[0], colors.header[1], colors.header[2]);
      doc.rect(x, y, totalW, rowH, 'F');
      doc.setTextColor(255);
      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      let cx = x;
      for (let i = 0; i < headers.length; i++) {
        doc.text(String(headers[i]), cx + 5, y + 12);
        cx += widths[i];
      }
      y += rowH;
      doc.setTextColor(20);
      doc.setFont('helvetica', 'normal');
    }

    drawHeader();
    for (let r = 0; r < rows.length; r++) {
      if (y + rowH > pageH - margin) {
        doc.addPage();
        y = margin;
        drawHeader();
      }
      if (r % 2 === 1) {
        doc.setFillColor(245, 240, 232);
        doc.rect(x, y, totalW, rowH, 'F');
      }
      let cx = x;
      for (let i = 0; i < rows[r].length; i++) {
        doc.text(String(rows[r][i]), cx + 5, y + 12);
        cx += widths[i];
      }
      y += rowH;
    }
    return y;
  }

  function buildTrainingPDF(doc, training) {
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 40;
    let y = margin;

    const allPlayers = BT.storage.getPlayers();
    const nameOf = id => (allPlayers.find(p => p.id === id) || {}).name || '?';
    const att = activeAttendance(training);
    const presentList = att.filter(a => a.status === 'present');
    const absentList = att.filter(a => a.status === 'absent');
    const excusedList = att.filter(a => a.status === 'excused');
    const injuredList = att.filter(a => a.status === 'injured');
    const lateList = att.filter(a => a.late && a.status === 'present');
    const presentIds = new Set(presentList.map(a => a.playerId));

    const orange = [232, 161, 77];
    const green = [0, 75, 43];

    doc.setFillColor(orange[0], orange[1], orange[2]);
    doc.rect(0, 0, pageW, 70, 'F');
    doc.setTextColor(255);
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.text('TSV Lindau Basketball', margin, 30);
    doc.setFontSize(13);
    doc.setFont('helvetica', 'normal');
    doc.text('Trainingsbericht', margin, 48);
    doc.setFontSize(11);
    let sub = formatDate(training.date);
    if (training.startTime) sub += ' · ' + training.startTime + ' Uhr';
    doc.text(sub, pageW - margin, 30, { align: 'right' });
    y = 90;
    doc.setTextColor(20);

    function ensureSpace(n) {
      if (y + n > pageH - margin) { doc.addPage(); y = margin; }
    }
    function heading(text) {
      ensureSpace(30);
      doc.setFillColor(green[0], green[1], green[2]);
      doc.rect(margin, y, pageW - 2 * margin, 20, 'F');
      doc.setTextColor(255);
      doc.setFontSize(12);
      doc.setFont('helvetica', 'bold');
      doc.text(text, margin + 8, y + 14);
      doc.setTextColor(20);
      doc.setFont('helvetica', 'normal');
      y += 28;
    }

    if (training.note) {
      doc.setFontSize(10);
      doc.setFont('helvetica', 'italic');
      const lines = doc.splitTextToSize(training.note, pageW - 2 * margin);
      ensureSpace(lines.length * 12 + 10);
      doc.text(lines, margin, y);
      y += lines.length * 12 + 10;
      doc.setFont('helvetica', 'normal');
    }

    heading('Team-Übersicht');
    doc.setFontSize(10);
    const overview = [
      ['Anwesend', presentList.length + ' / ' + att.length],
      ['Abwesend', String(absentList.length)],
      ['Entschuldigt', String(excusedList.length)],
      ['Verletzt', String(injuredList.length)],
      ['Zu spät', String(lateList.length)]
    ];
    const labelW = 110;
    for (const [k, v] of overview) {
      ensureSpace(14);
      doc.setFont('helvetica', 'bold');
      doc.text(k + ':', margin, y);
      doc.setFont('helvetica', 'normal');
      doc.text(v, margin + labelW, y);
      y += 14;
    }
    y += 10;

    heading('Team-Statistik');
    const teamRows = [];
    const fts = (training.freethrows || []).filter(e => presentIds.has(e.playerId) && (e.attempted || 0) > 0);
    if (fts.length > 0) {
      let m = 0, a = 0;
      for (const e of fts) { m += e.made; a += e.attempted; }
      teamRows.push(['Freiwürfe', m + ' von ' + a + '  (' + pct(m, a) + ' %)']);
    }
    const activeCats = [];
    for (const cat of (training.shots || [])) {
      const entries = (cat.entries || []).filter(e => presentIds.has(e.playerId) && (e.attempted || 0) > 0);
      if (entries.length === 0) continue;
      activeCats.push(cat);
      let m = 0, a = 0;
      for (const e of entries) { m += e.made; a += e.attempted; }
      teamRows.push([cat.category, m + ' von ' + a + '  (' + pct(m, a) + ' %)']);
    }
    if (teamRows.length === 0) {
      ensureSpace(14);
      doc.setFont('helvetica', 'italic');
      doc.text('Keine Wurf-Daten erfasst.', margin, y);
      doc.setFont('helvetica', 'normal');
      y += 14;
    } else {
      const teamLabelW = 140;
      doc.setFontSize(10);
      for (const row of teamRows) {
        ensureSpace(14);
        doc.setFont('helvetica', 'bold');
        doc.text(row[0] + ':', margin, y);
        doc.setFont('helvetica', 'normal');
        doc.text(row[1], margin + teamLabelW, y);
        y += 14;
      }
      y += 6;

      // Saison-Delta + Trend-Zeilen — Farbe statt Unicode-Pfeil (jsPDF-Helvetica kann die nicht)
      // direction: 1 = besser (gruen), -1 = schlechter (rot), 0 = gleich (grau)
      const infoLines = [];
      const colorUp = [0, 120, 70];
      const colorDown = [180, 35, 35];
      const colorFlat = [100, 100, 100];
      if (BT.stats && BT.stats.trainingTeamShotQuote) {
        const q = BT.stats.trainingTeamShotQuote(training.id);
        if (q && q.deltaVsSeason) {
          if (q.deltaVsSeason.totalPct != null) {
            const d = Math.round(q.deltaVsSeason.totalPct);
            const sign = d > 0 ? '+' : '';
            infoLines.push({ text: 'Feldwürfe ' + sign + d + ' Prozentpunkte vs. Saisonschnitt', dir: Math.sign(d) });
          }
          if (q.deltaVsSeason.ftPct != null) {
            const d = Math.round(q.deltaVsSeason.ftPct);
            const sign = d > 0 ? '+' : '';
            infoLines.push({ text: 'Freiwürfe ' + sign + d + ' Prozentpunkte vs. Saisonschnitt', dir: Math.sign(d) });
          }
        }
      }
      if (BT.stats && BT.stats.trainingDelta) {
        const td = BT.stats.trainingDelta(training.id);
        if (td && td.trend) {
          const parts = [];
          if (td.fgDelta != null) parts.push('Würfe ' + (td.fgDelta > 0 ? '+' : '') + Math.round(td.fgDelta) + ' Prozentpunkte');
          if (td.ftDelta != null) parts.push('FT ' + (td.ftDelta > 0 ? '+' : '') + Math.round(td.ftDelta) + ' Prozentpunkte');
          if (parts.length > 0) {
            const dir = td.trend === 'up' ? 1 : td.trend === 'down' ? -1 : 0;
            infoLines.push({ text: 'vs. letztem Training: ' + parts.join(', '), dir });
          }
        }
      }
      if (infoLines.length > 0) {
        ensureSpace(infoLines.length * 13 + 6);
        doc.setFontSize(10);
        doc.setFont('helvetica', 'normal');
        for (const line of infoLines) {
          const c = line.dir > 0 ? colorUp : line.dir < 0 ? colorDown : colorFlat;
          doc.setTextColor(c[0], c[1], c[2]);
          doc.text(line.text, margin, y);
          y += 13;
        }
        doc.setTextColor(20);
        y += 4;
      }
      y += 6;
    }

    // Sprint-Bilanz (kompakt, nur wenn Zeiten vorhanden)
    if (BT.stats && BT.stats.trainingSprintSummary) {
      const ss = BT.stats.trainingSprintSummary(training.id);
      if (ss && ss.count > 0 && ss.best) {
        heading('Sprint-Bilanz');
        doc.setFontSize(10);
        doc.setFont('helvetica', 'normal');
        const bestLine = 'Beste Zeit: ' + Number(ss.best.value).toFixed(2) + ' s  ·  ' + ss.best.playerName;
        const avgLine = 'Durchschnitt: ' + Number(ss.avg).toFixed(2) + ' s';
        const metaLine = ss.count + ' Spieler · ' + ss.totalRuns + ' Läufe';
        ensureSpace(44);
        doc.setFont('helvetica', 'bold');
        doc.text(bestLine, margin, y); y += 14;
        doc.setFont('helvetica', 'normal');
        doc.text(avgLine, margin, y); y += 14;
        doc.setTextColor(120);
        doc.setFontSize(9);
        doc.text(metaLine, margin, y); y += 12;
        doc.setTextColor(20);
        doc.setFontSize(10);
        y += 4;
      }
    }

    const allShots = (training.shotMap || []).filter(s => presentIds.has(s.playerId));
    if (allShots.length > 0) {
      heading('Team-Wurfkarte');
      const courtW = Math.min(360, pageW - 2 * margin);
      const courtH = courtW * 470 / 500;
      ensureSpace(courtH + 30);
      const courtX = margin + ((pageW - 2 * margin) - courtW) / 2;
      drawCourt(doc, courtX, y, courtW);
      for (const s of allShots) {
        const sx = courtX + (s.x / 500) * courtW;
        const sy = y + (s.y / 470) * courtH;
        if (s.made) {
          doc.setFillColor(0, 140, 60);
          doc.setDrawColor(0, 75, 43);
          doc.setLineWidth(0.5);
          doc.circle(sx, sy, 3, 'FD');
        } else {
          doc.setDrawColor(220, 38, 38);
          doc.setLineWidth(1);
          doc.line(sx - 2.5, sy - 2.5, sx + 2.5, sy + 2.5);
          doc.line(sx - 2.5, sy + 2.5, sx + 2.5, sy - 2.5);
        }
      }
      y += courtH + 8;
      const hits = allShots.filter(s => s.made).length;
      const misses = allShots.length - hits;
      doc.setFontSize(9);
      doc.setTextColor(20);
      doc.setFont('helvetica', 'normal');
      doc.setFillColor(0, 140, 60);
      doc.circle(courtX, y + 4, 3, 'F');
      doc.text('Treffer: ' + hits, courtX + 10, y + 7);
      const missLabelX = courtX + 80;
      doc.setDrawColor(220, 38, 38);
      doc.setLineWidth(1);
      doc.line(missLabelX - 2.5, y + 1.5, missLabelX + 2.5, y + 6.5);
      doc.line(missLabelX - 2.5, y + 6.5, missLabelX + 2.5, y + 1.5);
      doc.text('Fehlwurf: ' + misses, missLabelX + 10, y + 7);
      doc.text('Quote: ' + pct(hits, allShots.length) + '%', courtX + 180, y + 7);
      y += 20;
    }

    if (presentList.length > 0) {
      const hasFT = fts.length > 0;
      const cols = ['Spieler'];
      if (hasFT) cols.push('FT');
      for (const c of activeCats) cols.push(c.category);

      const nameW = 120;
      const statCount = cols.length - 1;
      const statW = statCount > 0 ? (pageW - 2 * margin - nameW) / statCount : 0;
      const widths = [nameW];
      for (let i = 0; i < statCount; i++) widths.push(statW);

      const sorted = presentList.slice()
        .map(a => ({ a, p: allPlayers.find(p => p.id === a.playerId) }))
        .filter(x => x.p)
        .sort((x, y) => x.p.name.localeCompare(y.p.name, 'de'));

      const rows = sorted.map(({ p }) => {
        const isLate = lateList.some(l => l.playerId === p.id);
        const row = [p.name + (isLate ? ' (spät)' : '')];
        if (hasFT) {
          const e = fts.find(f => f.playerId === p.id);
          row.push(e ? e.made + '/' + e.attempted + ' (' + pct(e.made, e.attempted) + '%)' : '–');
        }
        for (const cat of activeCats) {
          const e = (cat.entries || []).find(x => x.playerId === p.id && (x.attempted || 0) > 0);
          row.push(e ? e.made + '/' + e.attempted + ' (' + pct(e.made, e.attempted) + '%)' : '–');
        }
        return row;
      });

      // Tabelle soll nicht ueber Seitenumbruch zerrissen werden:
      // heading (28) + header-row (18) + data-rows (18*n) + trailing (8).
      // Wenn das auf die aktuelle Seite nicht passt, aber auf eine frische
      // volle Seite passen wuerde, jetzt schon eine neue Seite anfangen.
      const headingH = 28;
      const tableH = (rows.length + 1) * 18 + 8;
      const needed = headingH + tableH;
      const remaining = pageH - margin - y;
      const fullPage = pageH - 2 * margin;
      if (needed > remaining && needed <= fullPage) {
        doc.addPage();
        y = margin;
      }

      heading('Spieler-Statistik');
      ensureSpace(36);
      y = drawTable(doc, margin, y, widths, cols, rows, { header: green });
      y += 8;
    }

    const fitnessEntries = (training.fitness || []).filter(e =>
      presentIds.has(e.playerId) &&
      (e.sprint != null || e.rimTouches != null || e.laneAgility != null || e.pushUps != null)
    );
    if (fitnessEntries.length > 0) {
      heading('Fitness-Test');

      // Bilanz: Summary-Tabelle Metrik | Team-Best (Spieler) | Team-Durchschnitt
      if (BT.stats && BT.stats.trainingFitnessSummary) {
        const fs = BT.stats.trainingFitnessSummary(training.id);
        if (fs && fs.hasAny) {
          const summaryRows = [];
          for (const mm of fs.metrics) {
            if (mm.count === 0) continue;
            const u = mm.unit ? ' ' + mm.unit : '';
            summaryRows.push([
              mm.label,
              Number(mm.best.value).toFixed(mm.digits) + u + '  ·  ' + mm.best.playerName,
              Number(mm.avg).toFixed(mm.digits) + u
            ]);
          }
          if (summaryRows.length > 0) {
            const nameW3 = 130;
            const bestW3 = Math.round((pageW - 2 * margin - nameW3) * 0.62);
            const avgW3 = pageW - 2 * margin - nameW3 - bestW3;
            ensureSpace((summaryRows.length + 1) * 18 + 10);
            y = drawTable(doc, margin, y,
              [nameW3, bestW3, avgW3],
              ['Metrik', 'Team-Best (Spieler)', 'Team-Ø'],
              summaryRows, { header: green });
            y += 10;
          }
        }
      }

      const fmt = (v, digits) => (v == null || isNaN(v)) ? '–' : Number(v).toFixed(digits);
      const fitRows = fitnessEntries.slice()
        .map(e => ({ e, p: allPlayers.find(p => p.id === e.playerId) }))
        .filter(x => x.p)
        .sort((x, y) => x.p.name.localeCompare(y.p.name, 'de'))
        .map(({ e, p }) => [
          p.name,
          e.sprint != null ? fmt(e.sprint, 2) + ' s' : '–',
          e.rimTouches != null ? String(e.rimTouches) : '–',
          e.laneAgility != null ? fmt(e.laneAgility, 2) + ' s' : '–',
          e.pushUps != null ? String(e.pushUps) : '–'
        ]);

      const nameW2 = 140;
      const colW2 = (pageW - 2 * margin - nameW2) / 4;
      ensureSpace((fitRows.length + 1) * 18 + 8);
      y = drawTable(doc, margin, y,
        [nameW2, colW2, colW2, colW2, colW2],
        ['Spieler', 'Sprint', 'Rim Touches', 'Lane Agility', 'Liegestütze'],
        fitRows, { header: orange });
      y += 8;
    }

    const totalPages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text('TSV Lindau Basketball · Erstellt ' + formatDate(new Date().toISOString().slice(0, 10)),
        margin, pageH - 20);
      doc.text('Seite ' + i + ' / ' + totalPages, pageW - margin, pageH - 20, { align: 'right' });
    }
  }

  function endTraining(training) {
    if (training.endedAt || training.status === 'completed') {
      BT.util.toast('Das Training ist bereits beendet.');
      updateTrainingEndControls();
      return;
    }

    const pending = summarize(training).pending;
    const pendingNote = pending > 0
      ? '\n\nHinweis: Bei ' + pending + ' Spielern ist die Anwesenheit noch offen.'
      : '';
    if (!confirm('Training jetzt beenden?\n\nEs wird sofort als absolviert gespeichert und in die Auswertung übernommen.' + pendingNote)) return;

    training.endedAt = new Date().toISOString();
    training.status = 'completed';
    BT.storage.upsertTraining(training);

    const saved = BT.storage.getTraining(training.id);
    if (!saved || !saved.endedAt || saved.status !== 'completed') {
      delete training.endedAt;
      delete training.status;
      updateTrainingEndControls();
      alert('Das Training konnte nicht als beendet gespeichert werden. Bitte erneut versuchen.');
      return;
    }

    currentTraining = saved;
    renderSummary();
    BT.util.toast('Training beendet und unter „Absolviert“ gespeichert.');
    location.hash = '#/training';
  }

  function previousEndedTraining(training) {
    const all = BT.storage.getTrainings();
    const candidates = all
      .filter(t => t.id !== training.id)
      .filter(t => BT.stats.isEnded(t))
      .filter(t => (t.date || '') < (training.date || ''))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return candidates[0] || null;
  }

  async function openAISummary(training) {
    const hasAIAccount = !!BT.api.getToken();

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal" role="dialog" aria-label="KI-Zusammenfassung">
        <div class="modal-head">
          <h3>🤖 KI-Zusammenfassung</h3>
          <button type="button" class="btn small" data-action="close" aria-label="Schließen">✕</button>
        </div>
        <div class="modal-body">
          <p class="muted" data-role="status">⏳ Gemini arbeitet …</p>
          <div class="ai-summary-fallback hidden" data-role="fallback">
            <button type="button" class="btn" data-action="use-manual">📋 Manuelle Zusammenfassung benutzen</button>
          </div>
          <textarea class="ai-summary-text" data-role="out" rows="8" readonly placeholder="Text erscheint hier …"></textarea>
          <div class="form-actions">
            <button type="button" class="btn" data-action="copy" disabled>📋 Kopieren</button>
            <button type="button" class="btn primary" data-action="share" disabled>📤 Teilen</button>
            <button type="button" class="btn" data-action="regenerate" disabled>↻ Neu generieren</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    const statusEl = backdrop.querySelector('[data-role="status"]');
    const outEl = backdrop.querySelector('[data-role="out"]');
    const copyBtn = backdrop.querySelector('[data-action="copy"]');
    const shareBtn = backdrop.querySelector('[data-action="share"]');
    const regenBtn = backdrop.querySelector('[data-action="regenerate"]');
    const fallbackBox = backdrop.querySelector('[data-role="fallback"]');
    const manualBtn = backdrop.querySelector('[data-action="use-manual"]');

    function close() {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) close();
      if (e.target.closest('[data-action="close"]')) close();
    });

    function applyManualSummary(prefixNote) {
      const text = buildSummaryText(training);
      outEl.value = text;
      statusEl.textContent = (prefixNote ? prefixNote + ' · ' : '') + '✓ Manuelle Zusammenfassung';
      copyBtn.disabled = false;
      shareBtn.disabled = false;
      regenBtn.disabled = !hasAIAccount;
      fallbackBox.classList.add('hidden');
    }

    manualBtn.addEventListener('click', () => applyManualSummary());

    async function run() {
      if (!hasAIAccount) {
        regenBtn.disabled = true;
        applyManualSummary('Für KI bitte unter „Konto & Sync“ anmelden');
        return;
      }
      statusEl.textContent = '⏳ Gemini arbeitet …';
      outEl.value = '';
      copyBtn.disabled = true;
      shareBtn.disabled = true;
      regenBtn.disabled = true;
      fallbackBox.classList.add('hidden');
      BT.wake.acquire('training-ai-summary');
      try {
        const prev = previousEndedTraining(training);
        const t0 = Date.now();
        const ticker = setInterval(() => {
          const sec = Math.floor((Date.now() - t0) / 1000);
          statusEl.textContent = '⏳ Gemini arbeitet … ' + sec + 's';
        }, 500);
        let summaryResult;
        try {
          summaryResult = await BT.aiimport.summarizeTraining(training, prev, msg => {
            statusEl.textContent = '⏳ ' + msg;
          });
        } finally {
          clearInterval(ticker);
        }
        outEl.value = summaryResult.text;
        const sec = ((Date.now() - t0) / 1000).toFixed(1);
        statusEl.textContent = '✓ Fertig mit ' + (summaryResult.model || 'KI') + ' (' + sec + 's)' + (prev ? ' · Vergleich mit ' + formatDate(prev.date) : ' · ohne Vergleichstraining') + (summaryResult.requestId ? ' · Request-ID: ' + summaryResult.requestId : '');
        copyBtn.disabled = false;
        shareBtn.disabled = false;
        regenBtn.disabled = false;
      } catch (e) {
        console.error(e);
        statusEl.textContent = '✗ Fehler: ' + e.message + (e.requestId ? ' · Request-ID: ' + e.requestId : '');
        regenBtn.disabled = false;
        fallbackBox.classList.remove('hidden');
      } finally {
        BT.wake.release('training-ai-summary');
      }
    }

    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(outEl.value);
        copyBtn.textContent = '✓ Kopiert';
        setTimeout(() => { copyBtn.textContent = '📋 Kopieren'; }, 1800);
      } catch (e) {
        outEl.select();
        document.execCommand('copy');
      }
    });

    shareBtn.addEventListener('click', async () => {
      const text = outEl.value;
      if (navigator.share) {
        try { await navigator.share({ title: 'Training ' + formatDate(training.date), text }); return; }
        catch (e) { if (e && e.name === 'AbortError') return; }
      }
      try {
        await navigator.clipboard.writeText(text);
        BT.util.toast('In Zwischenablage kopiert');
      } catch (e) {}
    });

    regenBtn.addEventListener('click', run);
    run();
  }

  async function shareSummary(training) {
    const text = buildSummaryText(training);
    const title = 'Training ' + formatDate(training.date);

    if (navigator.share) {
      try {
        await navigator.share({ title, text });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        alert('In Zwischenablage kopiert — kannst du jetzt in WhatsApp einfügen.');
        return;
      } catch (e) {}
    }
    prompt('Kopiere den Text:', text);
  }

  function exportCSV(training) {
    const allPlayers = BT.storage.getPlayers();
    const presentIds = new Set(presentPlayerIds(training));
    const nameOf = id => (allPlayers.find(p => p.id === id) || {}).name || '?';
    const posOf = id => (allPlayers.find(p => p.id === id) || {}).position || '';

    const rows = [];
    if (training.staff?.length) { rows.push(['# Trainerteam']); rows.push(['Rolle', 'Name', 'Anwesenheit', 'Auch als Spieler']); for (const member of training.staff) rows.push([member.role === 'coach' ? 'Trainer' : 'Co-Trainer', member.name, member.status, member.alsoPlayer ? 'ja' : 'nein']); rows.push([]); }
    rows.push(['# Anwesenheit']);
    rows.push(['Datum', 'Startzeit', 'Spieler', 'Position', 'Status', 'Symbol', 'Zu spät', 'Notiz', 'Training-Notiz']);
    const attSorted = (BT.staff?.playerAttendance(training) || training.attendance || []).slice()
      .map(a => ({ a, p: allPlayers.find(p => p.id === a.playerId) }))
      .filter(x => x.p)
      .sort((x, y) => x.p.name.localeCompare(y.p.name, 'de'));
    for (const { a, p } of attSorted) {
      rows.push([
        training.date, training.startTime || '', p.name, p.position || '',
        STATUS_LABELS[a.status] || a.status, STATUS_SYMBOL[a.status] || '',
        a.late ? 'ja' : 'nein', a.note || '', training.note || ''
      ]);
    }

    const fts = (training.freethrows || []).filter(e => presentIds.has(e.playerId));
    if (fts.length > 0) {
      rows.push([]);
      rows.push(['# Freiwürfe']);
      rows.push(['Datum', 'Spieler', 'Position', 'Treffer', 'Versuche', 'Quote %']);
      const sorted = fts.slice().sort((a, b) => nameOf(a.playerId).localeCompare(nameOf(b.playerId), 'de'));
      let m = 0, a = 0;
      for (const e of sorted) {
        rows.push([training.date, nameOf(e.playerId), posOf(e.playerId), e.made, e.attempted, pct(e.made, e.attempted)]);
        m += e.made; a += e.attempted;
      }
      rows.push(['', 'TEAM', '', m, a, pct(m, a)]);
    }

    for (const cat of (training.shots || [])) {
      const entries = (cat.entries || []).filter(e => presentIds.has(e.playerId));
      if (entries.length === 0) continue;
      rows.push([]);
      rows.push(['# Würfe – ' + cat.category]);
      rows.push(['Datum', 'Kategorie', 'Spieler', 'Position', 'Treffer', 'Versuche', 'Quote %']);
      const sorted = entries.slice().sort((a, b) => nameOf(a.playerId).localeCompare(nameOf(b.playerId), 'de'));
      let m = 0, a = 0;
      for (const e of sorted) {
        rows.push([training.date, cat.category, nameOf(e.playerId), posOf(e.playerId), e.made, e.attempted, pct(e.made, e.attempted)]);
        m += e.made; a += e.attempted;
      }
      rows.push(['', cat.category, 'TEAM', '', m, a, pct(m, a)]);
    }

    downloadCSV('training_' + training.date + '.csv', rows);
  }

  function exportJSON(training) {
    const allPlayers = BT.storage.getPlayers();
    const presentIds = new Set(presentPlayerIds(training));
    const enrich = (e) => {
      const p = allPlayers.find(x => x.id === e.playerId);
      return {
        playerId: e.playerId,
        name: p ? p.name : null,
        position: p && p.position ? p.position : null,
        made: e.made, attempted: e.attempted,
        pct: pct(e.made, e.attempted)
      };
    };
    const payload = {
      type: 'training',
      date: training.date,
      startTime: training.startTime || null,
      note: training.note || null,
      staff: training.staff || [],
      attendance: (BT.staff?.playerAttendance(training) || training.attendance || []).map(a => {
        const p = allPlayers.find(x => x.id === a.playerId);
        return {
          playerId: a.playerId,
          name: p ? p.name : null,
          position: p && p.position ? p.position : null,
          status: a.status,
          statusLabel: STATUS_LABELS[a.status] || a.status,
          late: !!a.late,
          note: a.note || null
        };
      }),
      freethrows: (training.freethrows || []).filter(e => presentIds.has(e.playerId)).map(enrich),
      shots: (training.shots || []).map(cat => ({
        category: cat.category,
        entries: (cat.entries || []).filter(e => presentIds.has(e.playerId)).map(enrich)
      })).filter(c => c.entries.length > 0)
    };
    downloadJSON('training_' + training.date + '.json', payload);
  }

  // ====== Spieler-Detail-Modal + Einzel-Report ======

  function gatherPlayerStats(player, training) {
    const att = (BT.staff?.playerAttendance(training) || training.attendance || []).find(a => a.playerId === player.id) || null;
    const ftEntry = (training.freethrows || []).find(e => e.playerId === player.id) || null;
    const shotEntries = [];
    for (const cat of (training.shots || [])) {
      const e = (cat.entries || []).find(x => x.playerId === player.id);
      if (e && (e.attempted || 0) > 0) {
        shotEntries.push({ category: cat.category, made: e.made || 0, attempted: e.attempted || 0, pct: pct(e.made || 0, e.attempted || 0) });
      }
    }
    const fitEntry = (training.fitness || []).find(e => e.playerId === player.id) || null;

    // Saison-Werte (aus stats.js, ueber alle beendeten Trainings der Saison)
    const seasonFT = BT.stats ? BT.stats.playerFreethrows(player.id) : null;
    const seasonShots = BT.stats ? BT.stats.playerShotsByCategory(player.id) : [];

    // Vorherigen Fitness-Wert finden (letztes beendetes Training davor mit Wert pro Metrik)
    const priorTrainings = BT.storage.getTrainings()
      .filter(t => t.id !== training.id && (t.date || '') <= (training.date || '') && (t.endedAt || (t.date || '') < todayISO()))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const fitnessMetricsKeys = ['sprint', 'rimTouches', 'laneAgility', 'pushUps'];
    const prevFitness = {};
    for (const key of fitnessMetricsKeys) {
      if (fitEntry && fitEntry[key] != null) {
        for (const pt of priorTrainings) {
          const pe = (pt.fitness || []).find(x => x.playerId === player.id);
          if (pe && pe[key] != null && !isNaN(pe[key])) { prevFitness[key] = pe[key]; break; }
        }
      }
    }

    return { att, ftEntry, shotEntries, fitEntry, seasonFT, seasonShots, prevFitness };
  }

  const FITNESS_META = {
    sprint:      { label: 'Sprint',       unit: 's', digits: 2, lowerIsBetter: true },
    rimTouches:  { label: 'Rim Touches',  unit: '',  digits: 0, lowerIsBetter: false },
    laneAgility: { label: 'Lane Agility', unit: 's', digits: 2, lowerIsBetter: true },
    pushUps:     { label: 'Liegestütze',  unit: '',  digits: 0, lowerIsBetter: false }
  };

  function openPlayerStatsModal(player, training) {
    const backdrop = renderTemplate('tpl-player-stats-modal');
    document.body.appendChild(backdrop);
    const controller = new AbortController();
    const signal = controller.signal;
    function close() {
      if (!backdrop.parentNode) return;
      backdrop.remove();
      controller.abort();
    }
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); }, { signal });
    window.addEventListener('hashchange', close, { signal });
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) close();
      if (e.target.closest('[data-action="close"]')) close();
      if (e.target.closest('[data-action="share-report"]')) sharePlayerReport(player, training);
    }, { signal });

    $('[data-role="title"]', backdrop).textContent = player.name;
    const subParts = [];
    if (player.position) subParts.push(player.position);
    subParts.push('Training ' + formatDate(training.date));
    $('[data-role="subtitle"]', backdrop).textContent = subParts.join(' · ');

    const data = gatherPlayerStats(player, training);
    const content = $('[data-role="content"]', backdrop);
    const blocks = [];

    // Anwesenheit
    const attStatus = data.att ? (STATUS_LABELS[data.att.status] || '—') : '—';
    const attBits = [attStatus];
    if (data.att && data.att.late) attBits.push('zu spät');
    if (data.att && data.att.note) attBits.push(escapeHTML(data.att.note));
    blocks.push(`<div class="ps-block"><div class="ps-block-title">Anwesenheit</div><div>${attBits.join(' · ')}</div></div>`);

    // Freiwürfe
    if (data.ftEntry && data.ftEntry.attempted > 0) {
      const tPct = pct(data.ftEntry.made, data.ftEntry.attempted);
      const sPct = data.seasonFT && data.seasonFT.attempted > 0 ? data.seasonFT.pct : null;
      const delta = sPct != null ? tPct - sPct : null;
      const deltaTxt = delta != null ? deltaLabel(delta) : '';
      blocks.push(`
        <div class="ps-block">
          <div class="ps-block-title">Freiwürfe</div>
          <div><strong>${data.ftEntry.made} von ${data.ftEntry.attempted}</strong> (${tPct} %) ${deltaTxt}</div>
          ${sPct != null ? '<div class="muted ps-small">Saison: ' + data.seasonFT.made + ' von ' + data.seasonFT.attempted + ' (' + sPct + ' %)</div>' : ''}
        </div>
      `);
    }

    // Würfe pro Kategorie
    if (data.shotEntries.length > 0) {
      const rows = data.shotEntries.map(s => {
        const sn = data.seasonShots.find(x => x.category === s.category);
        const sPct = sn && sn.attempted > 0 ? sn.pct : null;
        const delta = sPct != null ? s.pct - sPct : null;
        const deltaTxt = delta != null ? deltaLabel(delta) : '';
        return `<div class="ps-row">
          <span class="ps-row-label">${escapeHTML(s.category)}</span>
          <span><strong>${s.made} von ${s.attempted}</strong> (${s.pct} %) ${deltaTxt}</span>
          ${sPct != null ? '<span class="muted ps-small">Saison ' + sPct + ' %</span>' : ''}
        </div>`;
      }).join('');
      blocks.push('<div class="ps-block"><div class="ps-block-title">Würfe</div>' + rows + '</div>');
    }

    // Fitness
    if (data.fitEntry) {
      const rows = [];
      for (const key of ['sprint', 'rimTouches', 'laneAgility', 'pushUps']) {
        const v = data.fitEntry[key];
        if (v == null || isNaN(v)) continue;
        const m = FITNESS_META[key];
        const prev = data.prevFitness[key];
        let trend = '';
        if (prev != null) {
          const delta = v - prev;
          const improved = m.lowerIsBetter ? delta < 0 : delta > 0;
          const cls = delta === 0 ? 'delta-flat' : improved ? 'delta-up' : 'delta-down';
          const signed = (delta > 0 ? '+' : '') + Number(delta).toFixed(m.digits);
          trend = ` <span class="delta-chip ${cls}">${signed}${m.unit ? ' ' + m.unit : ''} vs. letzter Test</span>`;
        }
        rows.push(`<div class="ps-row">
          <span class="ps-row-label">${m.label}</span>
          <span><strong>${Number(v).toFixed(m.digits)}${m.unit ? ' ' + m.unit : ''}</strong>${trend}</span>
        </div>`);
      }
      if (rows.length > 0) {
        blocks.push('<div class="ps-block"><div class="ps-block-title">Fitness</div>' + rows.join('') + '</div>');
      }
    }

    content.innerHTML = blocks.join('');
  }

  function deltaLabel(delta) {
    const r = Math.round(delta);
    if (r === 0) return '<span class="delta-chip delta-flat">±0 Prozentpunkte</span>';
    const cls = r > 0 ? 'delta-up' : 'delta-down';
    const sign = r > 0 ? '+' : '';
    return `<span class="delta-chip ${cls}">${sign}${r} Prozentpunkte vs. Saison</span>`;
  }

  async function sharePlayerReport(player, training) {
    try {
      const jsPDF = await loadJsPDF();
      const doc = new jsPDF({ unit: 'pt', format: 'a4' });
      buildPlayerReportPDF(doc, player, training);
      const blob = doc.output('blob');
      const filename = ('spieler_' + player.name + '_' + training.date + '.pdf').replace(/\s+/g, '_');
      const file = new File([blob], filename, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
        try {
          await navigator.share({ files: [file], title: 'Report ' + player.name });
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return;
        }
      }
      downloadBlob(filename, blob);
    } catch (e) {
      alert('Report konnte nicht erzeugt werden: ' + (e && e.message ? e.message : e));
    }
  }

  function buildPlayerReportPDF(doc, player, training) {
    const data = gatherPlayerStats(player, training);
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 40;
    let y = margin;
    const orange = [232, 161, 77];
    const green = [0, 75, 43];

    // Header
    doc.setFillColor(orange[0], orange[1], orange[2]);
    doc.rect(0, 0, pageW, 70, 'F');
    doc.setTextColor(255);
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.text('TSV Lindau Basketball', margin, 30);
    doc.setFontSize(13);
    doc.setFont('helvetica', 'normal');
    doc.text('Spieler-Report', margin, 48);
    doc.setFontSize(11);
    doc.text(formatDate(training.date), pageW - margin, 30, { align: 'right' });
    if (training.startTime) doc.text(training.startTime + ' Uhr', pageW - margin, 46, { align: 'right' });
    y = 90;
    doc.setTextColor(20);

    // Spielername
    doc.setFontSize(20);
    doc.setFont('helvetica', 'bold');
    doc.text(player.name, margin, y);
    y += 22;
    if (player.position) {
      doc.setFontSize(11);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100);
      doc.text(player.position, margin, y);
      doc.setTextColor(20);
      y += 14;
    }
    y += 10;

    function heading(text) {
      doc.setFillColor(green[0], green[1], green[2]);
      doc.rect(margin, y, pageW - 2 * margin, 20, 'F');
      doc.setTextColor(255);
      doc.setFontSize(12);
      doc.setFont('helvetica', 'bold');
      doc.text(text, margin + 8, y + 14);
      doc.setTextColor(20);
      doc.setFont('helvetica', 'normal');
      y += 28;
    }

    function kv(label, value) {
      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      doc.text(label + ':', margin, y);
      doc.setFont('helvetica', 'normal');
      doc.text(value, margin + 140, y);
      y += 14;
    }

    function deltaColor(delta) {
      if (delta == null || isNaN(delta) || Math.round(delta) === 0) return [100, 100, 100];
      return delta > 0 ? [0, 120, 70] : [180, 35, 35];
    }

    // Anwesenheit
    heading('Anwesenheit');
    const attStatus = data.att ? (STATUS_LABELS[data.att.status] || '—') : '—';
    kv('Status', attStatus + (data.att && data.att.late ? ' (zu spät)' : ''));
    if (data.att && data.att.note) kv('Notiz', data.att.note);
    y += 6;

    // Freiwürfe
    if (data.ftEntry && data.ftEntry.attempted > 0) {
      heading('Freiwürfe');
      const tPct = pct(data.ftEntry.made, data.ftEntry.attempted);
      kv('Dieses Training', data.ftEntry.made + ' von ' + data.ftEntry.attempted + '  (' + tPct + ' %)');
      if (data.seasonFT && data.seasonFT.attempted > 0) {
        kv('Saisonschnitt', data.seasonFT.made + ' von ' + data.seasonFT.attempted + '  (' + data.seasonFT.pct + ' %)');
        const delta = tPct - data.seasonFT.pct;
        const r = Math.round(delta);
        const sign = r > 0 ? '+' : '';
        const c = deltaColor(delta);
        doc.setTextColor(c[0], c[1], c[2]);
        doc.setFontSize(10);
        doc.text('Differenz: ' + sign + r + ' Prozentpunkte vs. Saisonschnitt', margin, y);
        doc.setTextColor(20);
        y += 14;
      }
      y += 6;
    }

    // Würfe
    if (data.shotEntries.length > 0) {
      heading('Würfe');
      for (const s of data.shotEntries) {
        const sn = data.seasonShots.find(x => x.category === s.category);
        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.text(s.category + ':', margin, y);
        doc.setFont('helvetica', 'normal');
        doc.text(s.made + ' von ' + s.attempted + '  (' + s.pct + ' %)', margin + 140, y);
        y += 14;
        if (sn && sn.attempted > 0) {
          const delta = s.pct - sn.pct;
          const r = Math.round(delta);
          const sign = r > 0 ? '+' : '';
          doc.setTextColor(100);
          doc.setFontSize(9);
          doc.text('Saisonschnitt: ' + sn.made + ' von ' + sn.attempted + ' (' + sn.pct + ' %)', margin + 20, y);
          y += 12;
          const c = deltaColor(delta);
          doc.setTextColor(c[0], c[1], c[2]);
          doc.text('Differenz: ' + sign + r + ' Prozentpunkte vs. Saisonschnitt', margin + 20, y);
          y += 14;
          doc.setTextColor(20);
          doc.setFontSize(10);
        }
      }
      y += 6;
    }

    // Fitness
    if (data.fitEntry) {
      const hasAny = ['sprint', 'rimTouches', 'laneAgility', 'pushUps'].some(k => data.fitEntry[k] != null && !isNaN(data.fitEntry[k]));
      if (hasAny) {
        heading('Fitness');
        for (const key of ['sprint', 'rimTouches', 'laneAgility', 'pushUps']) {
          const v = data.fitEntry[key];
          if (v == null || isNaN(v)) continue;
          const m = FITNESS_META[key];
          const u = m.unit ? ' ' + m.unit : '';
          doc.setFontSize(10);
          doc.setFont('helvetica', 'bold');
          doc.text(m.label + ':', margin, y);
          doc.setFont('helvetica', 'normal');
          doc.text(Number(v).toFixed(m.digits) + u, margin + 140, y);
          const prev = data.prevFitness[key];
          if (prev != null) {
            const delta = v - prev;
            const improved = m.lowerIsBetter ? delta < 0 : delta > 0;
            const r = Number(delta).toFixed(m.digits);
            const sign = delta > 0 ? '+' : '';
            const c = delta === 0 ? [100, 100, 100] : (improved ? [0, 120, 70] : [180, 35, 35]);
            doc.setTextColor(c[0], c[1], c[2]);
            doc.setFontSize(9);
            doc.text('vs. letzter Test: ' + sign + r + u + '  (vorher ' + Number(prev).toFixed(m.digits) + u + ')', margin + 140, y + 12);
            doc.setTextColor(20);
            doc.setFontSize(10);
            y += 12;
          }
          y += 14;
        }
        y += 6;
      }
    }

    // Footer
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text('TSV Lindau Basketball · Erstellt ' + formatDate(new Date().toISOString().slice(0, 10)),
      margin, pageH - 20);
  }

  // ====== Trainings-Templates ======

  function saveCurrentAsTemplate() {
    const defaultName = 'Training ' + BT.util.formatDate(currentTraining.date);
    const name = prompt('Name fuer das Template:', defaultName);
    if (name == null) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    const planDrills = ((currentTraining.plan && currentTraining.plan.drills) || [])
      .filter(d => d && (d.name || '').trim())
      .map(d => ({ name: d.name, minutes: d.minutes || 0, description: d.description || '', intensity: d.intensity || 'medium', ...(d.sketchIds ? {sketchIds:d.sketchIds} : {}) }));
    const ftAttempted = (currentTraining.freethrows || [])
      .reduce((max, e) => Math.max(max, e.attempted || 0), 0);
    const shotCategories = (currentTraining.shots || [])
      .map(c => c.category)
      .filter(Boolean);
    const tpl = {
      name: trimmed,
      plan: {
        drills: planDrills,
        durationMinutes: currentTraining.plan && currentTraining.plan.durationMinutes || 105,
        summary: currentTraining.plan && currentTraining.plan.summary || ''
      },
      freethrowsAttempted: ftAttempted,
      shotCategories
    };
    BT.storage.upsertTemplate(tpl);
    if (BT.util.toast) BT.util.toast('Template „' + trimmed + '" gespeichert');
  }

  function openTemplatePicker() {
    const templates = BT.storage.getTemplates();
    const backdrop = renderTemplate('tpl-template-picker');
    document.body.appendChild(backdrop);
    const list = $('[data-role="list"]', backdrop);
    const empty = $('[data-role="empty"]', backdrop);

    const controller = new AbortController();
    const signal = controller.signal;
    function close() {
      if (!backdrop.parentNode) return;
      backdrop.remove();
      controller.abort();
    }
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); }, { signal });
    window.addEventListener('hashchange', close, { signal });
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) close();
      if (e.target.closest('[data-action="close"]')) close();
      const applyBtn = e.target.closest('[data-action="apply-template"]');
      if (applyBtn) {
        const id = applyBtn.dataset.id;
        applyTemplateToCurrent(id);
        close();
      }
      const delBtn = e.target.closest('[data-action="delete-template"]');
      if (delBtn) {
        const id = delBtn.dataset.id;
        const tpl = BT.storage.getTemplate(id);
        if (tpl && confirm('Template „' + tpl.name + '" loeschen?')) {
          BT.storage.deleteTemplate(id);
          renderList();
        }
      }
    }, { signal });

    function renderList() {
      const cur = BT.storage.getTemplates();
      if (cur.length === 0) {
        list.innerHTML = '';
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');
      list.innerHTML = cur.map(t => {
        const drillCount = ((t.plan && t.plan.drills) || []).length;
        const bits = [];
        if (drillCount > 0) bits.push(drillCount + ' Drill' + (drillCount === 1 ? '' : 's'));
        if (t.freethrowsAttempted) bits.push('FT: ' + t.freethrowsAttempted);
        if (Array.isArray(t.shotCategories) && t.shotCategories.length > 0) bits.push('Wurf: ' + t.shotCategories.join(', '));
        return `<li class="template-item">
          <div class="info">
            <div class="name">${escapeHTML(t.name)}</div>
            <div class="meta">${bits.map(escapeHTML).join(' · ')}</div>
          </div>
          <button type="button" class="btn small primary" data-action="apply-template" data-id="${t.id}">Laden</button>
          <button type="button" class="btn small danger" data-action="delete-template" data-id="${t.id}" title="Template loeschen">✕</button>
        </li>`;
      }).join('');
    }
    renderList();
    if (templates.length === 0) empty.classList.remove('hidden');
  }

  function applyTemplateToCurrent(templateId) {
    const tpl = BT.storage.getTemplate(templateId);
    if (!tpl) return;

    // Plan-Drills uebernehmen
    currentTraining.plan = currentTraining.plan || {};
    currentTraining.plan.drills = ((tpl.plan && tpl.plan.drills) || [])
      .map(d => ({ ...d, name: d.name, minutes: d.minutes || 0, description: d.description || '', intensity: d.intensity || 'medium' }));
    currentTraining.plan.durationMinutes = tpl.plan && tpl.plan.durationMinutes || currentTraining.plan.durationMinutes || 105;
    if (tpl.plan && tpl.plan.summary) currentTraining.plan.summary = tpl.plan.summary;

    // Zielzahlen werden separat von tatsächlich erfassten Versuchen gespeichert.
    if (Array.isArray(tpl.plan?.shots)) currentTraining.plan.shots = tpl.plan.shots.map(target => ({ ...target }));
    if (tpl.plan && 'freethrows' in tpl.plan) currentTraining.plan.freethrows = tpl.plan.freethrows ? { ...tpl.plan.freethrows } : null;
    if (tpl.freethrowsAttempted) {
      currentTraining.plan.freethrows = currentTraining.plan.freethrows || {};
      currentTraining.plan.freethrows.attempted = tpl.freethrowsAttempted;
    }

    // Wurf-Kategorien anlegen (ohne bestehende zu ueberschreiben wenn schon Werte drin sind)
    currentTraining.shots = currentTraining.shots || [];
    const existing = new Set(currentTraining.shots.map(c => c.category));
    for (const cat of (tpl.shotCategories || [])) {
      if (!existing.has(cat)) currentTraining.shots.push({ category: cat, entries: [] });
    }

    markPlanEdited();
    save();

    // UI frisch rendern
    renderFreethrows();
    renderShots();
    if (typeof renderShotTabs === 'function') renderShotTabs();
    if (typeof renderPlanBox === 'function') renderPlanBox();

    if (BT.util.toast) BT.util.toast('Template „' + tpl.name + '" angewendet');
  }

  function cleanup() {
    if (BT.trainingLive && BT.trainingLive.close) BT.trainingLive.close();
    BT.trainingTimer?.close();
    if (detailAbort) detailAbort.abort();
    detailAbort = null;
    // Countdown keeps its deadline and alarm across profile pages; the next
    // training render binds it to the new DOM. Sprint timing uses its start timestamp.
    if (sprintRaf) cancelAnimationFrame(sprintRaf);
    sprintRaf = 0;
    if (timerStatus !== 'running') BT.wake.release('training-timer');
    if (!sprintRunning) BT.wake.release('training-sprint');
  }

  function openShotCapture(pane, category) {
    if (!currentTraining || !detailRoot) return;
    // Live mode saves its own copy. Read it before editing shot results.
    currentTraining = BT.storage.getTraining(currentTraining.id) || currentTraining;
    if (category) currentShotCategory = currentTraining.shots?.find(item =>
      item.category.trim().toLocaleLowerCase('de-DE') === category.trim().toLocaleLowerCase('de-DE'))?.category || category;
    renderFreethrows();
    renderShotTabs();
    renderShots();
    detailRoot.querySelector(`.subnav-btn[data-pane="${pane}"]`)?.click();
    detailRoot.querySelector(`.pane[data-pane="${pane}"]`)?.scrollIntoView({ block: 'start' });
  }

  return { renderList, renderDetail, showPane, renderFridayStationSuggestion, replanFridayTraining, openPlayerStatsModal, openShotCapture, cleanup };
})();

