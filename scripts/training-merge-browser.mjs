import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const probe = createServer();
await new Promise(r=>probe.listen(0,'127.0.0.1',r));
const port = probe.address().port;
await new Promise(r=>probe.close(r));
const server = spawn(process.execPath,['scripts/static-server.mjs'],{env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
await new Promise((ok,fail)=>{server.stdout.once('data',ok);server.once('error',fail);});
const base='http://127.0.0.1:'+port;
const browser = await chromium.launch({headless:true});
try {
  let version=8, conflicts=0;
  let workspace={schemaVersion:5,meta:{updatedAt:'2026-01-01T00:00:00Z'},players:[{id:'p',name:'Alex'},{id:'q',name:'Sam'}],games:[],
    trainings:[{id:'train',date:'2027-01-03',attendance:[{playerId:'p',status:'present'},{playerId:'q',status:'present'}],
      plan:{drills:[{id:'a',name:'Warmup',minutes:10},{id:'b',name:'Drill',minutes:5}]},freethrows:[],shots:[]}]};
  const errors=[];
  const url=base+'/#/training/train';
  async function device(id) {
    const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'allow'});
    const user={id,role:'coach',displayName:id,organization:{id:'club',name:'Club'}};
    const dev={online:true};
    await context.route('**/api/**',async route=>{
      const req=route.request(),u=new URL(req.url());
      if (!dev.online) return route.abort('internetdisconnected');
      if (u.pathname==='/api/auth/me') return route.fulfill({json:{user}});
      if (u.pathname!=='/api/workspace') return route.fulfill({json:{members:[]}});
      if (dev.failRead && req.method()==='GET') return route.fulfill({status:503,json:{error:'Abruf fehlgeschlagen'}});
      if (req.method()==='PUT') {
        if (dev.failUpload) return route.fulfill({status:503,json:{error:'Testausfall'}});
        const {data,expectedVersion,trainingMergeVersion}=req.postDataJSON();
        assert.equal(trainingMergeVersion,1);
        assert(!('_trainingBase' in data));
        if (expectedVersion!==version) {
          conflicts++;
          return route.fulfill({status:409,json:{error:'Version',conflict:{data:workspace,version}}});
        }
        workspace=data;
        version++;
      } else if (u.searchParams.get('knownVersion')===String(version)) {
        return route.fulfill({json:{unchanged:true,version,role:'coach'}});
      }
      return route.fulfill({json:{data:workspace,version,role:'coach'}});
    });
    const page=await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(base+'/manifest.webmanifest');
    await page.evaluate(id=>localStorage.setItem('beeptest_auth_token',id),id);
    await page.goto(url);
    await page.locator('[data-training-page="overview"]').waitFor();
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    dev.page=page;
    dev.setOnline=async active=>{dev.online=active;await context.setOffline(!active);};
    dev.sync=()=>page.evaluate(async()=>{await BT.sync.syncNow();return BT.sync.getState().status;});
    dev.read=()=>page.evaluate(()=>BT.storage.load());
    return dev;
  }
  const a=await device('one'),b=await device('two');
  await a.setOnline(false);
  await a.page.goto(url+'/ft');
  const hits=p=>p.locator('[data-role="freethrows"] [data-act="m+"]');
  await hits(a.page).first().click();
  await a.page.goto(url+'/live');
  const bar=a.page.locator('.tl-sync');
  const status=kind=>a.page.locator('.tl-sync[data-state="'+kind+'"]').waitFor();
  await status('offline');
  assert.match(await bar.innerText(),/lokal gespeichert/);
  await a.page.locator('[data-live="note"]').fill('Hilfe am Korb');
  await a.page.locator('[data-live-rating="worked"]').click();
  await a.page.reload();
  await a.page.locator('[data-live="note"]').waitFor();
  await status('offline');
  assert.equal(await a.page.locator('[data-live="note"]').inputValue(),'Hilfe am Korb');
  await b.page.goto(url+'/ft');
  await hits(b.page).first().click();
  await hits(b.page).nth(1).click();
  await b.page.goto(url+'/attendance');
  await b.page.locator('[data-role="late"]').last().check();
  await b.sync();
  console.log('Second device saved, reconnecting after offline reload');
  await a.setOnline(true);
  await a.page.waitForFunction(()=>BT.sync.getState().status==='synced',null,{timeout:45000});
  const t=()=>workspace.trainings[0];
  assert.equal(t().attendance[1].late,true);
  assert.equal(t().liveSession.blocks[0].note,'Hilfe am Korb');
  assert.equal(t().freethrows.find(x=>x.playerId==='q').made,1);
  assert.equal(t().freethrows.find(x=>x.playerId==='p').made,1);
  assert.equal(workspace.trainingReviews.length,1);
  await status('synced');
  assert.match(await bar.innerText(),/1 offener Konflikt/);
  await a.page.setViewportSize({width:320,height:740});
  await a.page.evaluate(()=>scrollTo(0,480));
  await a.page.waitForFunction(()=>{
    const strip=document.querySelector('.tl-sync');
    const rect=strip.getBoundingClientRect();
    return rect.top+1>=document.querySelector('.topbar').getBoundingClientRect().bottom &&
      strip.contains(document.elementFromPoint(rect.left+10,rect.top+10));
  });
  await a.page.screenshot({path:join(tmpdir(),'courthub-sync-320.png')});
  await bar.click();
  const detail=a.page.locator('.tl-sync-info[open]');
  await detail.waitFor();
  assert.match(await detail.innerText(),/Freiwürfe.*Alex/);
  assert.equal(await a.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await a.page.screenshot({path:join(tmpdir(),'courthub-sync-detail.png')});
  await a.page.keyboard.press('Escape');
  await detail.waitFor({state:'hidden'});
  await bar.click();
  console.log('Merged attendance, FT, live notes and equal independent counts OK');
  assert.equal(await detail.getByRole('link').count(),0);
  assert(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await detail.getByRole('button',{name:/Getrennte Serien addieren .*2 von 2/}).click();
  await detail.getByText('Keine offenen Konflikte in diesem Training.').waitFor();
  assert.equal(a.page.url(),url+'/live');
  await detail.getByRole('button',{name:'Schließen'}).click();
  await a.sync();
  assert.equal(t().freethrows.find(x=>x.playerId==='p').made,2);
  assert.equal(workspace.trainingReviews[0].resolved.action,'sum');
  await status('synced');
  assert.match(await bar.innerText(),/Keine offenen Konflikte/);
  await b.sync();
  assert.equal((await b.read()).trainingReviews.length,1);
  assert.equal((await b.read()).trainings[0].freethrows.find(x=>x.playerId==='p').made,2);
  console.log('Review choice, replay and second-device convergence OK');
  // Force a version change in between the last GET and the next PUT.
  await b.page.evaluate(()=>{
    const t=BT.storage.getTraining('train'); t.attendance[1].note='Bleibt länger'; BT.storage.upsertTraining(t);
  });
  const old=version;
  workspace.trainings[0].attendance[0].note='Passtechnik'; version++;
  workspace.players[0].name='Alex II';
  workspace.meta.updatedAt='2020-01-01T00:00:00Z';
  await b.page.waitForFunction(v=>BT.sync.getState().version>=v+2,old);
  assert(conflicts>0);
  assert.equal(workspace.players[0].name,'Alex II');
  assert.equal(t().attendance[0].note,'Passtechnik');
  assert.equal(t().attendance[1].note,'Bleibt länger');
  await a.sync();
  assert.equal((await a.read()).trainings[0].attendance[1].note,'Bleibt länger');
  await status('synced');
  a.failUpload=true;
  await a.page.locator('[data-live="note"]').fill('Neue Eingabe');
  await status('waiting');
  await status('error');
  await bar.click();
  assert.match(await detail.innerText(),/Testausfall/);
  a.failUpload=false;
  a.failRead=true;
  await detail.getByRole('button',{name:'Jetzt abgleichen'}).click();
  await detail.getByText('Abruf fehlgeschlagen').waitFor();
  a.failRead=false;
  await detail.getByRole('button',{name:'Jetzt abgleichen'}).click();
  await status('synced');
  assert.equal(t().liveSession.blocks[0].note,'Neue Eingabe');
  if (await detail.isVisible()) await detail.getByRole('button',{name:'Schließen'}).click();
  await a.setOnline(false);
  await status('offline');
  await a.page.locator('[data-live-action="toggle"]').click();
  const clock=await a.page.evaluate(async()=>{
    const data=BT.storage.load(),t=data.trainings[0],block=t.liveSession.blocks[0];
    const row={trainingId:t.id,date:t.date,path:['liveSession','blocks',{by:'id',key:block.id},'note'],
      current:block.note,alternate:'Andere Notiz'};
    data.trainingReviews.push({...row,id:'note'},{...row,id:'unrelated',trainingId:'another'},
      {...row,id:'rating',path:[...row.path.slice(0,-1),'rating'],current:block.rating,alternate:'problem'});
    await BT.storage.save(data,{trainingOnly:true});
    return block.runningSince;
  });
  assert(clock);
  await bar.click();
  assert.equal(await detail.locator('article').count(),2);
  await detail.locator('article').filter({hasText:'Andere Notiz'}).getByText('Andere Angabe übernehmen').click();
  await detail.getByText('1 offener Konflikt').waitFor();
  await detail.getByText('Stand beibehalten').click();
  await detail.getByText('Keine offenen Konflikte in diesem Training.').waitFor();
  await detail.getByRole('button',{name:'Schließen'}).click();
  assert.equal(a.page.url(),url+'/live');
  assert.equal(await a.page.locator('[data-live="note"]').inputValue(),'Andere Notiz');
  await a.page.locator('[data-live-rating="repeat"]').click();
  await status('offline');
  const saved=await a.read(),block=saved.trainings[0].liveSession.blocks[0];
  assert.equal(block.runningSince,clock);
  assert.equal(block.note,'Andere Notiz');
  assert.equal(block.rating,'repeat');
  assert.equal(saved.trainingReviews.find(r=>r.id==='rating').resolved.action,'keep');
  assert.equal(saved.trainingReviews.find(r=>r.id==='unrelated').resolved,undefined);
  // Only an explicit timeline switch can replace the running block.
  await a.page.evaluate(async()=>{
    const data=BT.storage.load(),t=data.trainings[0],alternate=structuredClone(t.liveSession);
    alternate.activeIndex=1;
    Object.assign(alternate.blocks[0],{status:'completed',runningSince:null,note:'Old'});
    alternate.blocks[1].status='active';
    data.trainingReviews.push({id:'timeline',trainingId:t.id,date:t.date,path:['liveSession'],current:t.liveSession,alternate});
    await BT.storage.save(data,{trainingOnly:true});
  });
  await bar.click();
  const switchClock=detail.getByText('Andere Angabe übernehmen');
  a.page.once('dialog',d=>d.dismiss());
  await switchClock.click();
  assert.equal((await a.read()).trainings[0].liveSession.blocks[0].runningSince,clock);
  a.page.once('dialog',d=>d.accept());
  await switchClock.click();
  await detail.getByText('Keine offenen Konflikte in diesem Training.').waitFor();
  await detail.getByRole('button',{name:'Schließen'}).click();
  assert.match(await a.page.locator('[data-live="position"]').innerText(),/2 von 2/i);
  assert.equal((await a.read()).trainings[0].liveSession.blocks[0].note,'Andere Notiz');
  await a.setOnline(true);
  await a.sync();
  await status('synced');
  assert.equal(t().liveSession.blocks[0].note,'Andere Notiz');
  assert.equal(workspace.trainingReviews.find(r=>r.id==='note').resolved.action,'other');
  console.log('Offline decisions survive edits and reconnect. Timer preserved until confirmed timeline switch.');
  a.page.once('dialog',d=>d.accept());
  await a.page.locator('[data-live-action="finish"]').click();
  await a.page.locator('[data-live="summary-view"]').waitFor();
  await status('synced');
  assert.equal(t().status,'completed');
  console.log('Live indicator: offline, conflict details, resolution, pending, error, retry and completion OK');
  assert.deepEqual(errors,[]);
  console.log('Racing PUT with clock skew, no duplicate counters and no browser errors OK');
} finally {await browser.close();server.kill();}
