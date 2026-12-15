window.BT = window.BT || {};

// Coach overview only. Existing editors, permissions and live controllers own all writes.
BT.court = (() => {
  const {escapeHTML: esc, todayISO} = BT.util;
  const layoutKey = 'courthub_full_navigation';
  const mobile = () => matchMedia('(max-width:900px)').matches;
  const user = () => BT.sync?.getState?.().user;
  const writable = () => !['viewer', 'player'].includes(user()?.role);
  const state = () => BT.navigation.getState();
  const remember = patch => BT.navigation.setState(patch);
  const number = n => String(n).padStart(2, '0');
  const short = s => String(s || '').trim().split('\n')[0];
  const localDay = iso => new Date(iso + 'T12:00:00');
  const fmt = (iso, options) => localDay(iso).toLocaleDateString('de-DE', options);
  const weekdays = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const dayName = iso => weekdays[localDay(iso).getDay()];
  function shift(iso, n) {
    const d = localDay(iso);
    d.setDate(d.getDate() + n);
    return [d.getFullYear(), number(d.getMonth() + 1), number(d.getDate())].join('-');
  }

  const paths = {
    ball: '<circle cx="12" cy="12" r="10"/><path d="M5 19 19 5M3 8c5 1 11 0 15-4M7 4c7 3 12 9 13 14M10 22c1-8 6-12 12-12"/>',
    week: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18"/>',
    team: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v2m0-18a4 4 0 0 1 0 8m2 3a5 5 0 0 1 4 5"/>',
    shirt: '<path d="M4 10Q7 8 6 3l3-1a3 3 0 0 0 6 0l3 1q-1 5 2 7v12H4Z"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6h5"/>',
    edit: '<path d="m3 17 13-13a3 3 0 0 1 4 4L7 21l-5 1Zm10-10 4 4"/>',
    plan: '<rect x="4" y="4" width="16" height="18" rx="2"/><rect x="9" y="2" width="6" height="4" rx="1"/><path d="M8 11h8m-8 5h5"/>',
    search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
    plus: '<path d="M12 3v18M3 12h18"/>',
    prev: '<path d="m15 5-7 7 7 7"/>',
    next: '<path d="m9 5 7 7-7 7"/>',
    arrow: '<path d="M3 12h18m-7-7 7 7-7 7"/>',
    play: '<path fill="currentColor" d="M6 3v18l14-9Z"/>'
  };
  const icon = key => `<svg class="ch-icon" aria-hidden="true" viewBox="0 0 24 24">${paths[key]}</svg>`;
  const action = (url, label, symbol = 'arrow') =>
    `<a class="ch-action" href="${esc(url)}">${icon(symbol)}${esc(label)}</a>`;
  const textLink = (url, label) => `<a class="ch-link" href="${esc(url)}">${esc(label)}${icon('next')}</a>`;
  const tool = (url, symbol, label) => `<a class="ch-tool" aria-label="${label}" title="${label}" href="${esc(url)}">${icon(symbol)}</a>`;
  const tabs = [['dashboard','week','Woche'],['squad','team','Team'],['fixtures','ball','Spiele']];
  const switcher = () => tabs.map(([route,symbol,label]) =>
    `<a data-court-tab="${route}" href="#/${route}">${icon(symbol)}<span>${label}</span></a>`).join('');

  let current = null;
  let timer;
  function classic() {
    try { return localStorage.getItem(layoutKey) === '1'; } catch { return false; }
  }
  function updateColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = document.documentElement.classList.contains('ch-mode') ? '#001d12'
      : document.documentElement.dataset.theme === 'dark' ? '#002f1b' : '#004b2b';
  }
  function chrome(hash) {
    const bar = document.querySelector('.topbar-head');
    if (!bar.querySelector('.ch-tabs')) {
      bar.querySelector('.brand').insertAdjacentHTML('beforeend', `<span class="ch-mark">${icon('ball')}CourtHub</span>`);
      bar.querySelector('.brand').insertAdjacentHTML('afterend',
        `<nav class="ch-tabs" aria-label="Hauptbereiche">${switcher()}</nav>`);
      bar.querySelector('.manage-link').insertAdjacentHTML('beforeend','<span class="ch-initials"></span>');
      bar.querySelector('.manage-link').insertAdjacentHTML('beforebegin','<span class="ch-club"></span>');
      document.querySelector('.mobile-dock').insertAdjacentHTML('afterbegin', switcher());
    }
    const name = user()?.displayName?.trim();
    const account = bar.querySelector('.topbar-actions');
    const login = account.querySelector('.ch-login');
    if (!user() && !login) account.insertAdjacentHTML('afterbegin','<a class="ch-login" href="#/account">Anmelden</a>');
    if (user()) login?.remove();
    bar.querySelector('.ch-initials').textContent = name ? name.split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase() : '';
    bar.querySelector('.ch-club').textContent = user()?.organization?.name || 'TSV Lindau';
    const active = /^#\/(squad|player|statistics|reports|history|test)/.test(hash) ? 'squad'
      : /^#\/(fixtures|games|jerseys|opponents|tablecrew)/.test(hash) ? 'fixtures'
      : /^#\/(management|settings|account|data)/.test(hash) ? null : 'dashboard';
    document.querySelectorAll('[data-court-tab]').forEach(a => {
      if (a.dataset.courtTab === active) a.setAttribute('aria-current','page');
      else a.removeAttribute('aria-current');
    });
  }

  function prepare(hash) {
    clearInterval(timer);
    current = null;
    const page = hash === '#/squad' ? 'team' : hash === '#/fixtures' ? 'games'
      : hash.startsWith('#/session/') ? 'session'
      : ['#/dashboard','#/'].includes(hash) && !classic() ? 'week' : '';
    const teamArea = !/^#\/(individual|personal|join|checkin|friday-individual)/.test(hash) && user()?.role !== 'player';
    const enabled = teamArea && (!classic() || !!page);
    document.documentElement.classList.toggle('ch-mode', enabled);
    document.documentElement.classList.toggle('ch-overview', enabled && !!page);
    if (enabled) chrome(hash);
    updateColor();
    return enabled && page;
  }

  function management(app) {
    const grid = app.querySelector('.management-grid');
    const full = classic();
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn primary ch-toggle';
    button.textContent = full ? 'Kompakte Navigation verwenden' : 'Alle Funktionen einblenden';
    button.addEventListener('click', () => {
      try {
        if (full) localStorage.removeItem(layoutKey);
        else localStorage.setItem(layoutKey, '1');
        location.hash = '#/dashboard';
      } catch { BT.util.toast('Die Ansicht konnte auf diesem Gerät nicht gespeichert werden.'); }
    });
    grid.before(button);
    if (full) return;
    const account = grid.firstElementChild;
    const extra = document.createElement('details');
    extra.className = 'ch-more';
    extra.innerHTML = '<summary>Weitere Bereiche öffnen</summary>';
    grid.before(account, extra);
    extra.append(grid);
    account.classList.add('ch-account');
    account.querySelector('a[href="#/dashboard"]')?.remove();
    const shortcuts = document.createElement('section');
    shortcuts.innerHTML = `<h3>Bereiche</h3><a href="#/team">Tagesübersicht</a><a href="#/training">Alle Trainings</a>
      <a href="#/tactics">Taktik</a><a href="#/friday-individual" data-workspace="friday-individual">Freitag individual</a>
      ${['admin','coach'].includes(user()?.role) ? '<a href="#/individual">Individualtraining</a>' : ''}
      <a href="#/personal">Personal</a>`;
    grid.append(shortcuts);
    account.insertAdjacentHTML('beforeend','<button class="btn hidden" data-role="pwa-install" type="button">App installieren</button>');
  }


  function hero(label, title, below, art) {
    return `<header class="ch-hero ch-${art}"><div class="ch-photo" aria-hidden="true"></div>
      <div class="ch-caption"><span class="ch-label">${esc(label)}</span><h2>${esc(title)}</h2>${below}</div></header>`;
  }
  const split = (left,right) => `<div class="ch-split"><section>${left}</section><section>${right}</section></div>`;
  const heading = (title,controls = '') => `<div class="ch-heading"><h3>${esc(title)}</h3>${controls}</div>`;
  const empty = (message, link = '') => `<div class="ch-empty">${esc(message)}${link}</div>`;
  const trainingUrl = t => '#/training/' + encodeURIComponent(t.id);
  const sessionUrl = t => '#/session/' + encodeURIComponent(t.id);
  const gameUrl = g => '#/games/' + encodeURIComponent(g.id);
  const players = () => BT.storage.getPlayers().filter(p => !p.archived);
  function trainingType(t) {
    if (t.type === 'individual' || (BT.fridayTraining.isFriday(t.date) &&
        BT.fridayTraining.assess(t, players()).mode === 'individual')) return 'Individualtraining';
    return t.stationTraining ? 'Stationstraining' : 'Teamtraining';
  }
  const focus = t => short(t.note || t.plan?.summary);
  const drills = t => Array.isArray(t.plan?.drills) ? t.plan.drills : [];
  const duration = drill => Math.max(0,Number(drill?.minutes) || 0);
  const planned = t => drills(t).reduce((sum,d) => sum + duration(d), 0);
  function clock(time, offset) {
    if (!/^\d\d:\d\d/.test(time || '')) return '';
    const minutes = Number(time.slice(0,2))*60 + Number(time.slice(3,5)) + Math.round(offset);
    return number(Math.floor(minutes / 60) % 24) + ':' + number(minutes % 60);
  }
  function timeline(t) {
    let elapsed = 0;
    const rows = drills(t).map(d => {
      const start = clock(t.startTime, elapsed) || '+' + elapsed + '′';
      elapsed += duration(d);
      const path = trainingUrl(t) + (d.id ? '/drill/' + encodeURIComponent(d.id) : '/plan');
      return `<a class="ch-drill" href="${esc(path)}"><time>${start}</time><strong>${esc(d.name || 'Übung')}</strong><span>${duration(d)} Min.</span></a>`;
    });
    return rows.join('') || empty('Noch keine Übungen eingeplant.');
  }
  function session(hash) {
    let id;
    try { id = decodeURIComponent(hash.slice('#/session/'.length)); } catch { id = ''; }
    const t = BT.storage.getTraining(id);
    if (!t || !BT.calendar.validDate(t.date)) return heading('Training nicht verfügbar') + textLink('#/dashboard','Zur Woche');
    const base = trainingUrl(t);
    const total = planned(t) || Number(t.plan?.durationMinutes) || 0;
    const end = total && clock(t.startTime,total);
    const time = t.startTime ? t.startTime + (end ? ' – ' + end : '') + ' Uhr' : 'Uhrzeit offen';
    const count = BT.staff.playerAttendance(t).filter(a => a.status === 'present').length;
    const active = players().filter(p=>!BT.staff.isCoachOnly(t,p.id)).length;
    const cancelled = t.cancelled || ['cancelled','abgesagt'].includes(t.status);
    const finished = BT.stats.isEnded(t) || t.liveSession?.status === 'completed';
    const individual = BT.fridayTraining.isFriday(t.date) && BT.fridayTraining.assess(t, players()).mode === 'individual';
    const main = !writable() || cancelled ? action(base,'Details öffnen')
      : finished ? action(base+'/analysis','Auswertung öffnen')
      : !BT.trainingLive.hasAttendance(t) ? action(base+'/attendance','Anwesenheit erfassen','team')
      : individual && !t.liveSession ? action(BT.fridayTraining.url(t.id),'Freitag individual öffnen')
      : !drills(t).length ? action(base+'/plan','Plan erstellen','edit')
      : action(base+'/live',t.liveSession ? 'Training fortsetzen' : 'Training starten','play');
    const date = fmt(t.date,{weekday:'long',day:'numeric',month:'long'});
    return hero(date,trainingType(t),`<div class="ch-meta">${icon('clock')}${esc(time)}</div>
      <p>${cancelled ? 'Abgesagt' : finished ? 'Abgeschlossen' : esc(focus(t))}</p>`,'ball') +
      split(heading('Ablauf',textLink(base+'/plan',writable() ? 'Plan bearbeiten' : 'Plan ansehen')) + timeline(t),
        heading('Anwesenheit') + `<a class="ch-presence" href="${esc(base)}/attendance">${icon('team')}
          <span><strong>${count}${active >= count && active ? ' von '+active : ''}</strong> anwesend</span>${icon('next')}</a>` +
        main + textLink(base,'Details und Verwaltung'));
  }

  function week() {
    const saved = state();
    const today = todayISO();
    const anchor = BT.calendar.validDate(saved.weekDay) ? saved.weekDay : today;
    const start = shift(anchor,-((localDay(anchor).getDay()+6)%7));
    const days = Array.from({length:7},(_,i)=>shift(start,i));
    const months = [...new Set(days.map(d=>d.slice(0,7)))];
    const events = months.flatMap(m => BT.calendar.build(m).events).filter(e=>days.includes(e.date));
    const key = e => e.kind+':'+e.id;
    const open = e => ['planned','active'].includes(e.status);
    const selected = events.find(e=>key(e)===saved.eventKey)
      || (saved.weekDay && !saved.weekAuto ? events.find(e=>e.date===anchor) : events.find(e=>e.status==='active') ||
        events.find(e=>open(e) && e.date>=today) || events.find(open) || events[0]);
    const day = selected?.date || anchor;
    const startDate = fmt(start,months.length>1 ? {day:'numeric',month:'short'} : {day:'numeric'}) + (months.length===1 ? '.' : '');
    const month = fmt(days[6],{month:'long',year:'numeric'});
    const range = startDate + ' – ' + fmt(days[6],{day:'numeric',month:'long'});
    const heroBlock = hero(month,'Wochenplanung',`<div class="ch-week-shift">
      <button data-shift="-7" aria-label="Vorige Woche">${icon('prev')}</button>
      <span>${range}</span><button data-shift="7" aria-label="Nächste Woche">${icon('next')}</button>
      <button data-today>Heute</button></div>`,'ball');
    const calendar = days.map(d => `<button data-day="${d}" aria-label="${fmt(d,{dateStyle:'full'})}"
      aria-pressed="${d===day}" ${d===today?'aria-current="date"':''} class="${events.some(e=>e.date===d)?'ch-dot':''}">
      <span>${dayName(d)}</span> ${localDay(d).getDate()}</button>`).join('');
    const create = '#/training/new?date='+day;
    const rows = events.map(e => {
      const t = e.kind==='training' && BT.storage.getTraining(e.id);
      const title = t ? trainingType(t) : e.title;
      const hint = !open(e) ? e.label : t ? focus(t) : e.place;
      const href = t ? sessionUrl(t) : e.href;
      return `<a href="${esc(href)}" data-date="${e.date}" data-event-key="${esc(key(e))}" class="ch-row ${e===selected?'is-picked':''}">
        <span><time>${dayName(e.date)} ${localDay(e.date).getDate()}. · ${esc(e.time || 'Uhrzeit offen')}</time>
        <strong>${esc(title)}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</span>${icon('next')}</a>`;
    });
    const list = heading('Termine', writable()?tool(create,'plus','Training planen'):'') +
      (rows.join('') || empty('Diese Woche ist noch kein Termin geplant.')) +
      `<div class="ch-links">${textLink('#/training','Alle Trainings')}${textLink('#/schedule','Kalender')}</div>`;
    let detail, quick;
    if (!selected) {
      detail = heading(fmt(day,{weekday:'long',day:'numeric',month:'long'})) + empty('Kein Termin an diesem Tag.');
      quick = writable() ? action(create,'Training planen','plus') : '';
    } else if (selected.kind==='game') {
      const g = BT.storage.getGame(selected.id);
      detail = heading('Spiel') + `<p>${esc(selected.title)}</p>` + gameTasks(g);
      quick = action(gameUrl(g),'Spiel öffnen');
    } else {
      const t = BT.storage.getTraining(selected.id);
      const total = planned(t) || Number(t.plan?.durationMinutes) || 0;
      detail = heading(trainingType(t),total ? `<span>${icon('clock')} ${total} Min.</span>` : '') +
        `<p class="ch-summary">${esc(!open(selected)?selected.label:focus(t) || 'Schwerpunkt noch offen')}</p>` +
        timeline(t) + textLink(sessionUrl(t),'Training und Anwesenheit');
      quick = !open(selected) || !writable() ? action(sessionUrl(t),'Training ansehen')
        : selected.status==='active' ? action(sessionUrl(t),'Zum laufenden Training','play')
        : action(trainingUrl(t)+'/plan',drills(t).length?'Plan bearbeiten':'Plan erstellen','edit');
    }
    return heroBlock + `<div class="ch-days">${calendar}</div>` +
      split(list, `<div class="ch-preview">${detail}</div>${quick}`);
  }


  function team() {
    const saved = state();
    const roster = players().sort((a,b)=>a.name.localeCompare(b.name,'de'));
    const query = saved.rosterQuery || '';
    const filtered = roster.filter(p=>[p.name,p.position,p.jerseyNumber].join(' ').toLocaleLowerCase('de')
      .includes(query.trim().toLocaleLowerCase('de')));
    const p = filtered.find(item=>item.id===saved.playerId) || filtered[0];
    const visible = saved.showAll || query || filtered.indexOf(p)>=5 ? filtered : filtered.slice(0,5);
    const season = BT.storage.getActiveSeason();
    const banner = hero(user()?.organization?.name || 'TSV Lindau','Mein Team',
      `<div class="ch-meta">${icon('team')}${roster.length} Spieler <span>${esc(BT.util.seasonLabel(season))}</span></div>`,'jersey');
    const tools = `<button type="button" class="ch-tool" data-search aria-expanded="${!!saved.searchOpen}"
      aria-label="Spieler suchen">${icon('search')}</button>` + (writable()?tool('#/players/new','plus','Spieler anlegen'):'');
    const search = saved.searchOpen ? `<input type="search" data-query aria-label="Kader durchsuchen"
      placeholder="Name, Nummer oder Position" value="${esc(query)}">` : '';
    const goal = p?.goals?.find(g=>g.status!=='done');
    const hint = goal?.feedback?.at(-1)?.text;
    const goalTitle = goal?.title || 'Noch kein Ziel festgelegt';
    const meta = p && [p.jerseyNumber != null && p.jerseyNumber !== '' ? '#'+p.jerseyNumber : '',
      p.position || ''].filter(Boolean).join(' · ');
    const rows = visible.map(item=>`<button type="button" class="ch-row" data-player="${esc(item.id)}" aria-pressed="${item===p}">
      ${icon('shirt')}<span><strong>${esc(item.name)}</strong>${item===p ? `<small>${esc(meta)}</small>
        <small class="ch-label">Trainingsziel</small><small>${esc(goalTitle)}</small>` : ''}</span>${icon('next')}</button>`);
    const more = filtered.length>visible.length ? `<button type="button" data-expand class="ch-link">Alle ${filtered.length} Spieler ${icon('next')}</button>`
      : textLink('#/players','Kader und Archiv');
    const left = heading('Kader',tools) + search + (rows.join('') ||
      empty(query?'Keine passenden Spieler.':'Noch keine aktiven Spieler.')) + more;
    if (!p) return banner + split(left, !query && writable() ? action('#/players/new','Spieler anlegen','plus') : '');
    const profile = '#/player/'+encodeURIComponent(p.id);
    const info = `<div class="ch-preview">
      <div class="ch-identity"><span>${icon('shirt')}<b>${esc(p.jerseyNumber)}</b></span>
      <div><h3>${esc(p.name)}</h3>${esc(meta)}</div></div>
      <span class="ch-label">Trainingsziel</span><h3>${esc(goalTitle)}</h3>
      ${hint?`<p class="ch-summary">${esc(hint)}</p>`:''}
      ${textLink(profile+'/development',writable()?(goal?'Trainerfeedback hinzufügen':'Trainingsziel festlegen'):'Entwicklung ansehen')}
      </div>`;
    return banner + split(left,info + action(profile,'Spielerprofil öffnen'));
  }

  function fixture(g) {
    const home = /lindau/i.test(g.home || '');
    const away = /lindau/i.test(g.away || '');
    const side = home===away ? '' : home?'Heim':'Auswärts';
    const title = [g.home || 'Heimteam',g.away || 'Gastteam'].join(' – ');
    const opponent = side && (home?g.away:g.home) || title;
    return {side, title, opponent, status: BT.games.statusFor(g)};
  }
  function gameTasks(g, preview) {
    const base = gameUrl(g);
    const {side,status} = fixture(g);
    const row = (symbol,title,href,info='') => `<a class="ch-task" href="${esc(href)}">
      ${icon(symbol)}<span><strong>${title}</strong>${info?`<small>${esc(info)}</small>`:''}</span>${icon('next')}</a>`;
    if (status.cancelled) return empty('Dieses Spiel wurde abgesagt.');
    if (status.closed) return row('plan','Spielauswertung',base+'/report',status.hasScore?g.score:'') +
      row('team','Spielerwerte',base+'/boxscore') + row('edit','Notizen und Fazit',base+'/notes');
    preview ||= BT.coachBriefing.gamePreview(g);
    if (preview.conflict) return empty('Bitte zuerst die passende Spielversion auswählen.');
    const kit = ({home:'Heim',away:'Auswärts'})[preview.side] || side;
    const total = players().length;
    const count = preview.count && total >= preview.count ? preview.count+' von '+total : preview.count+' Spieler';
    return row('team','Spieltagskader',base+'/prepare/roster',count) +
      row('plan','Matchplan',base+'/prepare/gameplan',short(preview.goals)) +
      row('shirt','Trikots','#/jerseys',kit);
  }
  function games() {
    const saved = state();
    const all = BT.storage.getGames().filter(g=>BT.calendar.validDate(g.date));
    const fixtures = all.map(g=>({g,...fixture(g)}));
    const results = fixtures.filter(f=>f.status.closed);
    const next = fixtures.filter(f=>!f.status.closed).sort((a,b)=>
      (a.g.date+(a.g.time || '99:99')).localeCompare(b.g.date+(b.g.time || '99:99')));
    const history = saved.results ?? (!next.length && !!results.length);
    const options = history ? results : next;
    const selected = options.find(f=>f.g.id===saved.gameId) || options.find(f=>f.status.status==='live') || options[0];
    const g = selected?.g;
    const date = g ? fmt(g.date,{weekday:'short',day:'numeric',month:'long'}) + (g.time?' · '+g.time+' Uhr':'') : '';
    const kind = selected?.side ? selected.side+'spiel' : 'Spiel';
    const title = g ? history || selected.status.status==='live' ? selected.status.label :
      next[0]===selected ? 'Nächstes '+kind : kind : 'TSV Lindau';
    const banner = hero(title,selected?.title || (history?'Ergebnisse':'Spiele'),
      g ? `<div class="ch-meta">${icon('week')}${esc(date)}</div>` : '', 'hoop');
    const rows = options.slice(0,saved.moreGames ? options.length : 4).map(f=>
      `<button type="button" class="ch-row" data-fixture="${esc(f.g.id)}" aria-pressed="${f===selected}">
        <span><time>${dayName(f.g.date)}, ${fmt(f.g.date,{day:'2-digit',month:'2-digit'})}${f.g.time?' · '+esc(f.g.time):''}</time>
        <strong>${esc(f.opponent)}</strong></span><em>${esc(history ? f.status.hasScore && !f.status.cancelled ? f.g.score : f.status.label : f.side)}</em>${icon('next')}</button>`);
    const switchList = `<button class="ch-link" data-results="${!history}">${history?'Spielplan':'Ergebnisse'}${icon('next')}</button>`;
    const list = heading(history?'Ergebnisse':'Spielplan',switchList) +
      (rows.join('') || empty(history?'Noch keine Ergebnisse.':'Noch keine Spiele geplant.')) +
      `<div class="ch-links">${options.length>rows.length?'<button class="ch-link" data-more>Mehr anzeigen</button>':''}
        ${textLink('#/games','Alle Spiele')}${writable()?tool('#/games/new','plus','Spiel anlegen'):''}</div>`;
    const preview = g && !history && BT.coachBriefing.gamePreview(g);
    const details = g ? heading(history?'Spielrückblick':'Spielvorbereitung') + gameTasks(g, preview) +
      action(gameUrl(g)+(history || preview.conflict ? '' : '/matchday'),history || preview.conflict?'Spiel ansehen':'Spieltag öffnen') +
      (history || preview.conflict ? '' : textLink(gameUrl(g),'Spieldetails')) : !history && writable()?action('#/games/new','Spiel anlegen','plus'):'';
    return banner + split(list,details);
  }

  function draw() {
    if (!current) return;
    const {root, hash, page} = current;
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    const key = active?.getAttribute('href');

    const renderers = {week,session,team,games};
    const markup = BT.storage.withReadCache(()=>renderers[page](hash));
    if (markup === current.markup) return;
    current.markup = markup;
    // Keep the search field mounted while typing, including iOS text composition.
    if (active?.matches('[data-query]') && state().searchOpen) {
      const updated = document.createElement('template');
      updated.innerHTML = markup;
      const field = updated.content.querySelector('[data-query]');
      const left = active.parentElement;
      while (active.nextSibling) active.nextSibling.remove();
      while (field.nextSibling) left.append(field.nextSibling);
      left.nextElementSibling.replaceWith(field.parentElement.nextElementSibling);
      root.querySelector('.ch-hero').replaceWith(updated.content.querySelector('.ch-hero'));
      return;
    }
    root.innerHTML = markup;
    if (!active) return;
    const next = [...root.querySelectorAll('button,a,input')].find(el=>
      key ? el.getAttribute('href')===key : Object.keys(active.dataset).some(k=>el.dataset[k]===active.dataset[k]));
    (next || root.querySelector('h2'))?.focus({preventScroll:true});
  }

  function handle(event) {
    const button = event.target.closest('button,[data-event-key]');
    if (!button || !current) return;
    const d = button.dataset;
    const saved = state();
    if (d.eventKey) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || button.classList.contains('is-picked')) return;
      remember({eventKey:d.eventKey,weekDay:d.date,weekAuto:false});
      if (mobile()) return;
      event.preventDefault();
    } else if (d.shift) {
      const base = current.root.querySelector('[data-day]').dataset.day;
      const start = shift(base,Number(d.shift));
      remember({weekDay:start,eventKey:null,weekAuto:true});
    } else if (d.day) remember({weekDay:d.day,eventKey:null,weekAuto:false});
    else if ('today' in d) {
      const events = BT.dashboard.getAgenda().today;
      const today = events.find(e=>e.status==='active') || events.find(e=>e.status==='planned');
      if (today) {
        location.hash = today.kind==='training' ? sessionUrl(today) : today.href;
        return;
      }
      remember({weekDay:todayISO(),eventKey:null,weekAuto:false});
    } else if ('search' in d) remember({searchOpen:!saved.searchOpen,rosterQuery:''});
    else if ('expand' in d) remember({showAll:true});
    else if (d.player) remember({playerId:d.player});
    else if (d.fixture) remember({gameId:d.fixture});
    else if ('more' in d) remember({moreGames:true});
    else if ('results' in d) remember({results:d.results==='true',gameId:null,moreGames:false});
    else return;
    draw();
    if (mobile() && (d.fixture || 'results' in d)) window.scrollTo(0,0);
    if ('search' in d) current.root.querySelector('[data-query]')?.focus();
  }

  function identity() { return JSON.stringify([user()?.id,user()?.role,user()?.organization?.id || user()?.organizationId || user()?.teamId]); }
  function refresh(hash) {
    if (!current || !current.root.isConnected || current.hash!==hash || current.scope!==identity()) return false;
    chrome(hash);
    draw();
    return true;
  }
  function render(target,page,hash) {
    const root = document.createElement('section');
    root.className = 'ch-page ch-'+page;
    current = {root,page,hash,scope:identity()};
    root.addEventListener('click',handle);
    root.addEventListener('input',event=>{
      if (!event.target.matches('[data-query]')) return;
      remember({rosterQuery:event.target.value});
      draw();
    });
    draw();
    target.replaceChildren(root);
    timer = setInterval(()=>{if (!document.hidden) refresh(hash);},60000);
  }
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden) refresh(location.hash || '#/dashboard');
  });
  return {prepare,render,management,refresh,updateColor};
})();
