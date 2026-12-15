window.BT = window.BT || {};

BT.account = (function() {
  let renderAbort = null;
  const ROLE_LABELS = {
    admin: 'Administrator',
    coach: 'Trainer',
    assistant: 'Assistenztrainer',
    viewer: 'Lesender Zugriff',
    player: 'Spieler'
  };

  function initials(name) {
    return String(name || 'TS').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('');
  }

  function formatSync(value) {
    if (!value) return 'Noch nicht geprüft';
    return new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
  }

  function statusCopy(state) {
    const labels = {
      guest: 'Gastmodus · nur dieses Gerät',
      syncing: 'Synchronisierung läuft …',
      pending: 'Änderungen werden übertragen …',
      synced: 'Datenstand geprüft',
      offline: 'Offline · Synchronisierung wartet',
      error: state.lastError || 'Synchronisierung gestört'
    };
    return labels[state.status] || state.status;
  }

  function update(root) {
    const state = BT.sync.getState();
    const guest = root.querySelector('[data-role="account-guest"]');
    BT.trainingReview?.render(root.querySelector('[data-training-review]'));
    const session = root.querySelector('[data-role="account-session"]');
    const indicator = root.querySelector('[data-role="sync-indicator"]');
    root.querySelector('[data-role="sync-label"]').textContent = statusCopy(state);
    indicator.dataset.status = state.status;

    guest.classList.toggle('hidden', !!state.user);
    session.classList.toggle('hidden', !state.user);
    root.querySelector('[data-role="cached-session-note"]').hidden = state.identitySource !== 'cache';
    const intro = !state.user
      ? ['Dein Zugang zu CourtHub','Anmelden und deine Trainingsdaten abrufen.','Verwende dein Trainer- oder Spielerkonto. Für ein neues Spielerkonto brauchst du den persönlichen Einladungslink deines Trainers.']
      : state.user.role === 'player'
        ? ['Dein Spielerkonto','Dein Individualtraining auf deinen Geräten.','Deine Zu- und Absagen, Tagesform und Rückmeldungen werden an deinen Trainer übertragen, sobald du online bist. Du hast ausschließlich Zugriff auf deinen persönlichen Trainingsbereich.']
        : ['Dein Trainerkonto','Deine Trainingsdaten auf deinen Geräten.','Nach der Anmeldung werden deine freigegebenen Trainingsdaten zwischen deinen Geräten abgeglichen. Ohne Internet nutzt du den zuletzt gespeicherten Stand.'];
    for (const [index,selector] of ['.account-hero .coach-eyebrow','.account-hero h3','.account-hero p'].entries()) {
      const field=root.querySelector(selector);if(field)field.textContent=intro[index];
    }
    if (!state.user) return;

    root.querySelector('[data-role="account-avatar"]').textContent = initials(state.user.displayName);
    root.querySelector('[data-role="account-role"]').textContent = ROLE_LABELS[state.user.role] || state.user.role;
    root.querySelector('[data-role="account-name"]').textContent = state.user.displayName;
    root.querySelector('[data-role="account-email"]').textContent = state.user.email;
    root.querySelector('[data-role="account-team"]').textContent = state.user.organization?.name || 'TSV Lindau Basketball';
    root.querySelector('[data-role="last-sync"]').textContent = formatSync(state.lastCheckedAt);
    root.querySelector('[data-role="workspace-version"]').textContent = String(state.version);
    const members = root.querySelector('.team-members-card');
    if (members) members.hidden = state.user.role === 'player';
  }

  async function loadMembers(root) {
    const state = BT.sync.getState();
    if (!state.user || state.user.role === 'player') return;
    const list = root.querySelector('[data-role="team-members"]');
    const status = root.querySelector('[data-role="members-status"]');
    if (state.identitySource === 'cache') { status.textContent = 'Das Trainerteam kann erst nach erfolgreicher Serverprüfung geladen werden.'; return; }
    status.textContent = 'Trainerteam wird geladen …';
    try {
      const result = await BT.api.getMembers();
      list.innerHTML = '';
      result.members.forEach((member) => {
        const row = document.createElement('div');
        row.className = 'team-member-row';
        const identity = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = member.displayName;
        const email = document.createElement('span');
        email.textContent = member.email;
        identity.append(name, email);
        row.appendChild(identity);

        if (state.user.role === 'admin') {
          const select = document.createElement('select');
          select.setAttribute('aria-label', 'Rolle für ' + member.displayName);
          Object.entries(ROLE_LABELS).forEach(([value, label]) => {
            if (value === 'player') return;
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            option.selected = value === member.role;
            select.appendChild(option);
          });
          select.addEventListener('change', async () => {
            select.disabled = true;
            try {
              await BT.api.updateMemberRole(member.id, select.value);
              status.textContent = 'Rolle gespeichert.';
              await loadMembers(root);
            } catch (error) {
              select.value = member.role;
              status.textContent = 'Fehler: ' + error.message;
            } finally {
              select.disabled = false;
            }
          });
          row.appendChild(select);
        } else {
          const badge = document.createElement('span');
          badge.className = 'member-role-badge';
          badge.textContent = ROLE_LABELS[member.role] || member.role;
          row.appendChild(badge);
        }
        list.appendChild(row);
      });
      status.textContent = '';
    } catch (error) {
      status.textContent = 'Fehler: ' + error.message;
    }
  }

  function render(target) {
    cleanup();
    renderAbort = new AbortController();
    const signal = renderAbort.signal;
    const root = BT.util.renderTemplate('tpl-account');
    target.appendChild(root);
    const authStatus = root.querySelector('[data-role="auth-status"]');
    const registerStatus = root.querySelector('[data-role="register-status"]');
    const sessionStatus = root.querySelector('[data-role="session-status"]');

    const drawThemeChoice = () => {
      const preference = BT.app && BT.app.getThemePreference ? BT.app.getThemePreference() : (localStorage.getItem('beeptest_theme') || 'system');
      root.querySelectorAll('[data-theme-choice]').forEach((button) => {
        const active = button.dataset.themeChoice === preference;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    };
    root.querySelectorAll('[data-theme-choice]').forEach((button) => button.addEventListener('click', () => {
      if (BT.app && BT.app.setThemePreference) BT.app.setThemePreference(button.dataset.themeChoice);
      drawThemeChoice();
      BT.util.toast('Darstellung geändert.');
    }));
    window.addEventListener('bt-theme-change', drawThemeChoice, { signal });
    drawThemeChoice();

    root.querySelector('[data-role="login-form"]').addEventListener('submit', async (event) => {
      event.preventDefault();
      const loginForm = event.currentTarget, button = loginForm.querySelector('button[type="submit"]');
      if (button.disabled) return;
      button.disabled = true; loginForm.setAttribute('aria-busy','true');
      const form = new FormData(event.currentTarget);
      authStatus.textContent = 'Anmeldung läuft …';
      try {
        const loggedIn = await BT.sync.login(form.get('email'), form.get('password'));
        authStatus.textContent = '';
        BT.util.toast(BT.sync.getState().status === 'synced' ? 'Anmeldung erfolgreich. Datenstand geprüft.' : 'Angemeldet. Der Datenabgleich ist noch nicht möglich.');
        let checkinReturn;
        try { checkinReturn = sessionStorage.getItem('courthub_checkin_return'); sessionStorage.removeItem('courthub_checkin_return'); } catch {}
        location.hash = loggedIn.role === 'player' && /^#\/checkin\/[A-Za-z0-9_-]{32,96}$/.test(checkinReturn || '')
          ? checkinReturn : loggedIn.role === 'player' ? '#/individual' : '#/dashboard';
      } catch (error) {
        authStatus.textContent = 'Fehler: ' + error.message;
        authStatus.focus();
      } finally {
        button.disabled = false; loginForm.removeAttribute('aria-busy');
      }
    });
    root.querySelector('[data-role="login-form"]').addEventListener('invalid', () => {
      authStatus.textContent = 'Bitte E-Mail-Adresse und Passwort vollständig eingeben.';
    }, true);

    root.querySelector('[data-role="register-form"]').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      registerStatus.textContent = 'Konto wird erstellt …';
      try {
        const individualInviteToken = new URLSearchParams(location.search).get('individualInvite');
        const registered = await BT.sync.register(form.get('displayName'), form.get('email'), form.get('password'), form.get('inviteCode'), individualInviteToken);
        registerStatus.textContent = '';
        BT.util.toast(individualInviteToken ? 'Spielerkonto erstellt.' : 'Trainerkonto erstellt. Lokale Daten wurden übernommen.');
        location.hash = registered.role === 'player' ? '#/individual' : '#/dashboard';
      } catch (error) {
        registerStatus.textContent = 'Fehler: ' + error.message;
        registerStatus.focus();
      }
    });

    root.querySelector('[data-action="sync-now"]').addEventListener('click', async () => {
      sessionStatus.textContent = 'Datenstand wird abgeglichen …';
      try {
        await BT.sync.syncNow();
        const state = BT.sync.getState();
        sessionStatus.textContent = state.status === 'synced' ? 'Datenstand wurde geprüft.' : (state.lastError || 'Der Datenabgleich ist noch nicht möglich.');
        update(root);
      } catch (error) {
        sessionStatus.textContent = 'Fehler: ' + error.message;
      }
    });

    root.querySelector('[data-action="logout"]').addEventListener('click', () => {
      BT.sync.logout();
      sessionStatus.textContent = '';
      update(root);
    });

    let previousIdentity = BT.sync.getState().identitySource;
    const onChange = () => {
      if (!root.isConnected) {
        window.removeEventListener('bt-sync-change', onChange);
        window.removeEventListener('bt-theme-change', drawThemeChoice);
        return;
      }
      update(root);
      const nextIdentity = BT.sync.getState().identitySource;
      if (previousIdentity !== 'server' && nextIdentity === 'server') loadMembers(root);
      previousIdentity = nextIdentity;
    };
    window.addEventListener('bt-sync-change', onChange, { signal });
    update(root);
    if (BT.sync.getState().user) loadMembers(root);
  }

  function cleanup() {
    if (renderAbort) renderAbort.abort();
    renderAbort = null;
  }

  return { render, cleanup };
})();
