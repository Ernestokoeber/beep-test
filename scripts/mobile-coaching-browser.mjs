import assert from 'node:assert/strict';

export async function verifyMobileCoaching(browser, contextOptions, name, baseUrl) {
  const context = await browser.newContext({...contextOptions, serviceWorkers: 'block'});
  // Exercise the existing full navigation, still available from the profile.
  await context.addInitScript(()=>localStorage.setItem('courthub_full_navigation','1'));
  const page = await context.newPage();
  await page.emulateMedia({reducedMotion: 'reduce'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const check = async label => {
    const sizes = await page.evaluate(() => ({width: document.documentElement.clientWidth,
      doc: document.documentElement.scrollWidth, body: document.body.scrollWidth}));
    assert(Math.max(sizes.doc, sizes.body) <= sizes.width + 1, `${name}: ${label} overflow ${JSON.stringify(sizes)}`);
    assert.equal(errors.length, 0, `${name}: ${label} browser errors ${errors.join(' | ')}`);
  };
  try {
    await page.goto(baseUrl + '/#/dashboard');
    await page.locator('.mobile-home').waitFor();
    const data = await page.evaluate(() => {
      const BT = window.BT;
      const regular = BT.storage.upsertPlayer({name: 'Regelmäßiger Spieler'});
      const newcomer = BT.storage.upsertPlayer({name: 'Erstes Training'});
      const today = BT.util.todayISO();
      const past = new Date(today + 'T12:00:00'); past.setDate(past.getDate() - 10);
      for (let i = 0; i < 8; i++) { past.setDate(past.getDate() + 1);
        BT.storage.upsertTraining({date: past.toISOString().slice(0, 10), endedAt: new Date().toISOString(),
          attendance: [{playerId: regular.id, status: i < 6 ? 'present' : 'absent'}, ...(i === 7 ? [{playerId: newcomer.id, status: 'present'}] : [])]});
      }
      const training = BT.storage.upsertTraining({date: today, startTime: '20:15', location: 'Trainingshalle',
        attendance: [{playerId: regular.id, status: 'present'}, {playerId: newcomer.id, status: null}],
        plan: {summary: 'PnR und frühe Rückrotation', durationMinutes: 30, drills: [{name: 'Pick-and-Roll', minutes: 15, description: 'Screen eng nutzen; Roller lesen'}, {name: 'Umschalten', minutes: 15, description: 'Ball stoppen'}]}});
      const game = BT.storage.upsertGame({date: today, home: 'TSV Lindau', away: 'Illertal', source: 'manual', team: 'herren',
        coachSummary: 'GAMEPLAN – Historische Hinweise\n' + 'PnR Reads & Rückrotation. '.repeat(90)});
      BT.storage.setActiveSeason('all');
      return {training: training.id, regular: regular.id, game: game.id, gameplan: game.coachSummary};
    });
    await page.reload(); await page.locator('.mobile-home').waitFor();
    const header = await page.locator('.topbar').boundingBox();
    assert(header.y <= 1 && header.height < 100, `${name}: header must stay compact at the top ${JSON.stringify(header)}`);
    assert.equal(await page.locator('#app [data-role="top-att"], #app [data-role="team-heat-wrap"], #app [data-action="share-backup"]').count(), 0);
    await page.locator('[data-role="next-training-card"]').filter({hasText: 'Training öffnen'}).waitFor();
    assert.equal(await page.locator('.mobile-dock [data-team-nav]:visible').count(), 5);
    await check('Start');
    if (process.env.E2E_MOBILE_HOME_SCREENSHOT && name === '320 px') await page.screenshot({path: process.env.E2E_MOBILE_HOME_SCREENSHOT, fullPage: true});

    await page.locator('.manage-link').tap();
    await page.locator('.management-page a[href="#/statistics"]').tap();
    await page.locator('.insight-secondary a[href^="#/statistics/rankings?"]').tap();
    await page.locator('.statistics-view').waitFor();
    await page.locator('[data-role="top-att"]').filter({hasText: 'Regelmäßiger Spieler'}).waitFor();
    assert(!(await page.locator('[data-role="top-att"]').innerText()).includes('Erstes Training'));
    await page.locator('.provisional-attendance > summary').tap();
    await page.locator('[data-role="attendance-provisional"]').filter({hasText: 'Erstes Training'}).waitFor();
    assert.equal(await page.locator('[data-role="attendance-provisional"] .rank-pos').count(), 0);
    await check('Statistik');
    await page.reload(); await page.locator('.statistics-view').waitFor();
    await check('Statistik nach Reload');

    await page.locator('.manage-link').tap();
    await page.locator('.management-page a[href="#/briefing"]').tap();
    await page.locator('.briefing-view').waitFor();
    await page.locator('[data-role="briefing-blocks"] > summary').tap();
    await page.locator('.briefing-block').filter({hasText: 'Screen eng nutzen'}).waitFor();
    await check('Trainerbriefing');
    await page.locator('.briefing-section > summary').filter({hasText: 'Aktuelles Teamkonzept'}).tap();
    await page.locator('.briefing-section a[href="#/schedule/team-concept"]').tap();
    await page.locator('.season-ai-panel').waitFor();
    await check('Teamkonzept direkt aus dem Briefing');

    await page.locator('.manage-link').tap();
    await page.locator('.management-page a[href="#/data"]').tap();
    await page.locator('.data-view').waitFor();
    assert(await page.locator('[data-action="share-backup"]').isVisible());
    await check('Daten und Export');

    await page.goto(baseUrl + '/#/training/' + data.training);
    await page.locator('[data-training-page="overview"]').waitFor();
    assert(await page.locator('a[href$="/live"]').isVisible());
    assert.equal(await page.locator('.subnav-btn').count(),0);
    await check('Training');
    await page.locator('a[href$="/records"]').tap();
    await page.locator('a[href$="/ft"]').tap();
    await page.locator('.pane[data-pane="ft"]:not(.hidden)').waitFor();
    assert(!(await page.locator('[data-role="nav"]').isVisible()));
    await check('Wurferfassung auf eigener Seite');
    await page.locator('[data-page-back]').tap();
    await page.locator('[data-training-page="records"]').waitFor();
    await page.locator('[data-page-back]').tap();
    await page.locator('a[href^="#/training/"][href$="/plan"]').tap();
    await page.locator('[data-training-page="plan"]').waitFor();
    await check('Plan bearbeiten');
    await page.locator('[data-page-back]').tap();
    await page.locator('a[href$="/analysis"]').tap();
    await page.locator('.pane[data-pane="analysis"]:not(.hidden)').waitFor();
    await check('Trainingsauswertung auf eigener Seite');
    await page.locator('[data-role="hamburger"]').tap();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-role="hamburger"]').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#app').evaluate(node => node.inert), false);
    await page.goto(baseUrl + '/#/schedule');
    await page.locator('[data-calendar-page="agenda"]').waitFor();
    assert(!(await page.locator('.season-ai-panel').isVisible()));
    await page.locator('.calendar-tabs a[href="#/schedule/planning"]').tap();
    await page.locator('.calendar-tasks a[href="#/schedule/season"]').tap();
    await page.locator('.season-ai-panel').waitFor();
    await check('Saisonplanung im Menü');
    await page.goto(baseUrl + '/#/player/' + data.regular);
    await page.locator('[data-player-page="overview"]').waitFor();
    assert.equal(await page.locator('[data-role="player-stats"]').count(), 0);
    await page.locator('.profile-links a[href$="/history"]').tap();
    await page.locator('[data-role="player-stats"]').waitFor();
    await check('Spielerstatistik als eigene Seite');
    await page.goto(baseUrl + '/#/games');
    await page.locator('[data-role="game-list"] [data-game-id]').first().tap();
    await page.locator('[data-game-page="overview"]').waitFor();
    assert(!(await page.locator('.atlas-panel').isVisible()));
    await page.locator('a[href$="/analysis"]').tap();
    await page.locator('.atlas-panel').waitFor();
    await check('Videoanalyse auf eigener Seite');
    const openOpponentData=async()=>{await page.goto(baseUrl+'/#/opponents');await page.locator('[data-scouting-opponent]').filter({hasText:'Illertal'}).click();await page.locator('.scout-tasks a[href$="/data"]').click();};
    await openOpponentData();
    await page.locator('.opponent-game-note-text').waitFor();
    assert.equal(await page.locator('.opponent-game-note-text').textContent(), data.gameplan.trim());
    await check('Vollständiger verknüpfter Gameplan');
    await page.locator('.opponent-game-notes a').tap();
    await page.locator('[data-game-field="coachSummary"]').waitFor();
    assert.equal(await page.locator('[data-game-field="coachSummary"]').inputValue(), data.gameplan);
    assert.equal(await page.locator('.game-list-card.active').getAttribute('data-game-id'), data.game);
    await check('Gameplan öffnet richtiges Spiel');
    await page.locator('[data-game-field="coachSummary"]').fill('GAMEPLAN – Aktualisiert');
    await page.waitForTimeout(500); // The existing game editor saves after its 350 ms debounce.
    assert.equal(await page.evaluate(id => window.BT.storage.getGame(id)?.coachSummary, data.game), 'GAMEPLAN – Aktualisiert');
    await openOpponentData();
    assert.equal(await page.locator('.opponent-game-note-text').textContent(), 'GAMEPLAN – Aktualisiert');
    await page.reload();
    await page.locator('.opponent-game-note-text').waitFor();
    assert.equal(await page.locator('.opponent-game-note-text').textContent(), 'GAMEPLAN – Aktualisiert');
    console.log(`CourtHub: ${name} · mobile Startseite, Menüs, Statistik, Briefing, Trainingsdetails und Reload erfolgreich.`);
  } finally { await context.close(); }
}
