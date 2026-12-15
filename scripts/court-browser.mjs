import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdirSync} from 'node:fs';

const probe = createServer();
await new Promise(r=>probe.listen(0,'127.0.0.1',r));
const port = probe.address().port;
await new Promise(r=>probe.close(r));
const host = 'http://127.0.0.1:'+port;
const server = spawn(process.execPath,['scripts/static-server.mjs'],{env:{...process.env,PORT:String(port)}});
await new Promise((resolve,reject)=>{server.stdout.once('data',resolve);server.once('error',reject);});
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  const dir = process.env.COURT_PROOFS;
  if (dir) mkdirSync(dir,{recursive:true});
  for (const width of [390,1440,320,768,1024]) {
    const mobile = width<=900;
    const context = await browser.newContext({viewport:{width,height:mobile ? 844 : 960},isMobile:mobile,
      hasTouch:mobile,locale:'de-DE',timezoneId:'Europe/Berlin',serviceWorkers:'block'});
    await context.route('**/api/**',r=>r.fulfill({status:401,contentType:'application/json',body:'{}'}));
    const page = await context.newPage();
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror',err=>errors.push(err.message));
    const tab = key=>page.locator('[data-court-tab="'+key+'"]:visible');
    const capture = async key=>{
      await page.evaluate(()=>document.fonts.ready);
      assert.deepEqual(errors,[]);
      if (dir) await page.screenshot({path:dir+'/'+key+width+'.png',fullPage:true});
      const overflow = await page.evaluate(()=>[...document.querySelectorAll('.ch-page *,.topbar-head,.mobile-dock')]
        .filter(el=>{const r=el.getBoundingClientRect();return r.width && (r.left < -1 || r.right>innerWidth+1);})
        .map(el=>el.className.toString()));
      assert.deepEqual(overflow,[],width+'px '+key+' overflow: '+overflow);
    };
    try {
      await page.clock.setFixedTime(new Date('2026-12-15T17:00:00+01:00'));
      await page.goto(host+'/#/dashboard');
      await page.locator('.ch-week').waitFor();
      const brand = page.locator('.topbar .brand');
      const logo = brand.getByRole('img',{name:'TSV Lindau Basketball',exact:true});
      await logo.waitFor();
      await logo.evaluate(img=>img.decode());
      assert.equal(await logo.getAttribute('src'),'assets/TSVLogotransparent.png');
      assert.equal(await brand.getAttribute('href'),'#/dashboard');
      assert.equal((await brand.innerText()).trim(),'');
      await capture('empty');
      assert.equal(await page.locator('[data-court-tab]:visible').count(),3);
      assert.equal(await page.locator('.ch-login:visible').getAttribute('href'),'#/account');
      await page.evaluate(async()=>{
        const s = BT.storage;
        const roster = Array.from({length:12},(_,i)=>'Testspieler '+String(i+1).padStart(2,'0'))
          .map((name,i)=>s.upsertPlayer({name,jerseyNumber:String(i+1),position:i?'':'Center',
            goals:i?[]:[{title:'Rebound-Timing',status:'active',feedback:[{text:'Früh ausboxen, am höchsten Punkt fangen.'}]}]}));
        const old = s.upsertPlayer({name:'Archivspieler'});
        s.setArchived(old.id,true);
        s.upsertGame({date:'2026-12-20',time:'16:00',home:'TSV Lindau',away:'BC Seestadt',team:'herren',
          matchday:{schemaVersion:1,revisions:[{id:'one',parents:[],value:{ownSide:'home',goals:'Freie Dreier verhindern',roster:roster.slice(0,10)}}]}});
        s.upsertGame({date:'2027-01-10',time:'15:00',home:'SV Nordtal',away:'TSV Lindau'});
        s.upsertGame({date:'2027-01-17',time:'16:00',home:'TSV Lindau',away:'TV Höhenried'});
        s.upsertGame({date:'2026-12-05',time:'13:00',home:'TSV Lindau',away:'Testgegner',score:'73:67'});
        s.upsertTraining({date:'2026-12-15',startTime:'20:15',note:'Freie Dreier verhindern',attendance:[],
          plan:{durationMinutes:105,drills:[{name:'3 gegen 3',minutes:15},{name:'Closeouts',minutes:25},{name:'5 gegen 5',minutes:65}]}});
        s.upsertTraining({date:'2026-12-18',startTime:'20:15',attendance:[{playerId:roster[0].id,status:'present'}]});
        s.upsertTraining({date:'2027-01-01',startTime:'18:00',note:'<img src=x onerror=alert(1)>'});
        await s.flush();
        const get=BT.sync.getState;
        BT.sync.getState=()=>({...get(),user:{id:'demo',role:'coach',displayName:'Demo Coach',organization:{id:'test',name:'TSV Lindau · Herren'}}});
        window.dispatchEvent(new Event('hashchange'));
      });
      await page.locator('[data-event-key]').first().waitFor();
      const before = await page.evaluate(()=>JSON.stringify(BT.storage.load()));
      await capture('week');
      assert.equal(await page.locator('.ch-drill').count(),3);
      assert.equal(await page.locator('.ch-login').count(),0);
      assert.match(await page.locator('.ch-action').getAttribute('href'),/^#\/training\/[^/]+\/plan$/);
      await page.locator('[data-shift="7"]').click();
      await page.locator('[data-shift="7"]').click();
      assert.equal(await page.locator('[data-day][aria-pressed=true]').getAttribute('data-day'),'2027-01-01');
      assert.equal(await page.locator('[data-event-key]').count(),1);
      assert.equal(await page.locator('.ch-page img').count(),0);
      await page.locator('[data-day="2026-12-30"]').click();
      assert.equal(await page.locator('.ch-action').getAttribute('href'),'#/training/new?date=2026-12-30');
      await page.locator('.ch-action').click();
      assert.equal(await page.locator('input[name=date]').inputValue(),'2026-12-30');
      await page.locator('[data-page-back]').click();
      await page.locator('[data-day="2026-12-30"][aria-pressed=true]').waitFor();
      await tab('squad').click();
      await page.locator('.ch-team').waitFor();
      await capture('team');
      assert.match(await page.locator('.ch-team').innerText(),/Rebound-Timing/);
      await page.locator('[data-expand]').click();
      assert.equal(await page.locator('[data-player]').count(),12);
      await page.locator('[data-search]').click();
      const query = page.locator('[data-query]');
      await query.pressSequentially('spieler 08');
      assert.equal(await query.evaluate(input=>document.activeElement===input),true);
      assert.equal(await page.locator('[data-player]').count(),1);
      assert.equal(await page.locator('[data-player] strong').innerText(),'Testspieler 08');
      await page.locator('.ch-action').click();
      await page.locator('[data-player-page=overview]').waitFor();
      await page.locator('[data-page-back]').click();
      assert.equal(await query.inputValue(),'spieler 08');
      await tab('fixtures').click();
      await page.locator('.ch-games').waitFor();
      await capture('games');
      assert.match(await page.locator('.ch-games').innerText(),/10 von 12/);
      assert.match(await page.locator('.ch-action').getAttribute('href'),/\/matchday$/);
      await page.locator('[data-fixture]').nth(1).click();
      assert.match(await page.locator('.ch-hero h2').innerText(),/SV Nordtal/);
      await page.locator('[data-results]').click();
      assert.match(await page.locator('.ch-games').innerText(),/73:67/);
      assert.equal(await page.locator('[href$="/matchday"]').count(),0);
      await tab('dashboard').click();
      await page.locator('[data-today]').click();
      await page.locator('.ch-session').waitFor();
      await capture('session');
      assert.equal(await page.locator('.ch-action').innerText(),'Anwesenheit erfassen');
      assert.equal(await page.evaluate(()=>JSON.stringify(BT.storage.load())),before);
      if (width===390 || width===1440) {
        const profile = page.locator('.topbar .manage-link');
        await profile.click();
        await page.locator('.ch-more > summary').waitFor();
        assert.equal(await page.locator('.ch-more a:visible').count(),0);
        await page.locator('.ch-toggle').click();
        const classic = page.locator(mobile ? '.mobile-dock [data-team-nav]:visible' : '.primary-navigation a:visible');
        await classic.first().waitFor();
        assert.equal(await classic.count(),5);
        assert.equal(await page.locator('[data-court-tab]:visible').count(),0);
        await page.reload();
        await classic.first().waitFor();
        await page.locator('.topbar a[href="#/management"]:visible').first().click();
        await page.locator('.ch-toggle').click();
        await page.locator('.ch-week').waitFor();
        assert.equal(await page.locator('[data-court-tab]:visible').count(),3);
        await page.evaluate(()=>{
          const get = BT.sync.getState;
          BT.sync.getState=()=>({...get(),user:{id:'viewer',role:'viewer'}});
          window.dispatchEvent(new Event('bt-sync-change'));
        });
        await page.locator('.ch-week .ch-tool').waitFor({state:'detached'});
        assert.equal(await page.locator('[href$="/plan"].ch-action').count(),0);
        await tab('squad').click();
        await page.locator('.ch-team').waitFor();
        assert.equal(await page.locator('[href="#/players/new"]').count(),0);
        assert.deepEqual(errors,[]);
      }
      console.log(width+' px: week, squad, fixtures and attendance verified');
    } finally {if (errors.length) console.log(errors);await context.close();}
  }
} finally {await browser?.close();server.kill();}
