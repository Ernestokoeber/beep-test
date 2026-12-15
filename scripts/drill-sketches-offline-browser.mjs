import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

const probe = createServer();
await new Promise(r=>probe.listen(0,'127.0.0.1',r));
const port = probe.address().port;
await new Promise(r=>probe.close(r));
const server = spawn(process.execPath,['scripts/static-server.mjs'],{env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
await new Promise((ok,fail)=>{server.stdout.once('data',ok);server.once('error',fail);});
const base='http://127.0.0.1:'+port;
const browser = await chromium.launch({headless:true});
try {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const coach={id:'coach',role:'coach',organization:{id:'team'}};
  const errors=[];
  context.on('page',p=>p.on('pageerror',err=>errors.push(err.message)));
  const page=await context.newPage();
  const fixtures=Array.from({length:20},(_,i)=>process.env.SKETCH_TEST_DIR ?
    readFileSync(join(process.env.SKETCH_TEST_DIR,String(1+(i>>1)).padStart(2,'0')+'_'+(i%2?'B':'A')+'.png')).toString('base64') : null);
  const images=await page.evaluate(async files=>{
    const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d'), data=[];
    for (const [i,file] of files.entries()) {
      if (file) {
        const img=new Image();
        img.src='data:image/png;base64,'+file;
        await img.decode();
        canvas.width=img.width;canvas.height=img.height;
        ctx.drawImage(img,0,0);
      } else {
        ctx.fillStyle='hsl('+(i*18)+' 70% 40%)';ctx.fillRect(0,0,300,150);
      }
      data.push(canvas.toDataURL('image/jpeg',.91).split(',')[1]);
    }
    return data;
  },fixtures);
  const ids=images.map(data=>createHash('sha256').update(data,'base64').digest('hex'));
  const drills=Array.from({length:9},(_,i)=>({id:'drill'+i,name:'Übung '+(i+1),minutes:10,
    sketchIds:ids.slice(i*2,i*2+2).concat([5,7].includes(i)?ids.slice(18):[])}));
  const training={id:'offline',date:'2027-01-03',attendance:[{playerId:'p',status:'present'}],plan:{drills}};
  const workspace={schemaVersion:1,players:[{id:'p',name:'Test'}],trainings:[training],games:[],meta:{updatedAt:new Date().toISOString()}};
  const requests=[];
  let online=true,missing=true;
  await context.route('**/api/**',async route=>{
    const url=new URL(route.request().url()),id=url.searchParams.get('sketch');
    if (!online) return route.abort('internetdisconnected');
    if (id) {
      requests.push(id);
      if (missing && id===ids[19]) return route.fulfill({status:503,json:{}});
      return route.fulfill({json:{image:images[ids.indexOf(id)]}});
    }
    if (url.pathname==='/api/auth/me') return route.fulfill({json:{user:coach}});
    return route.fulfill({json:{version:1,data:workspace}});
  });
  await page.goto(base+'/manifest.webmanifest');
  await page.evaluate(()=>localStorage.setItem('beeptest_auth_token','test-session'));
  const plan=base+'/#/training/offline/plan';
  await page.goto(plan);
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  const incomplete=page.locator('.ds-offline[data-state="incomplete"]');
  await incomplete.getByText(/19 von 20/).waitFor();
  assert.equal(new Set(requests).size,20);
  const before=requests.length;
  missing=false;
  await incomplete.getByRole('button').click();
  await page.locator('.ds-offline[data-state="ready"]').waitFor();
  assert.deepEqual(requests.slice(before),[ids[19]]);
  assert.equal(await page.evaluate(()=>!!BT.storage.getTraining('offline').liveSession),false);
  console.log('20 unique pictures, 22 assignments, partial download and selective retry OK');
  online=false;
  await context.setOffline(true);
  await page.close();
  const hall=await context.newPage();
  hall.setDefaultTimeout(12000);
  await hall.goto(plan);
  const ready=hall.locator('.ds-offline[data-state="ready"]');
  await ready.waitFor();
  assert.equal(await hall.evaluate(()=>BT.sync.getState().identitySource),'cache');
  await hall.locator('a[href$="/live"]').click();
  await ready.waitFor();
  const pictures=hall.locator('.ds-preview img');
  for (const [i,d] of drills.entries()) {
    if (i) await hall.locator('[data-live-action="next"]').click();
    await pictures.nth(d.sketchIds.length-1).waitFor();
    assert.deepEqual(await pictures.evaluateAll(els=>els.map(e=>e.src.split(',')[1])).then(data=>
      data.map(b=>createHash('sha256').update(b,'base64').digest('hex'))),d.sketchIds);
    await pictures.last().click();
    await hall.locator('dialog.ds-dialog img').waitFor();
    await hall.getByRole('button',{name:'Schließen',exact:true}).click();
  }
  await hall.reload();
  await ready.waitFor();
  await pictures.nth(1).waitFor();
  assert.equal(await hall.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  console.log('Offline cold start, all nine live drills, enlargement and reload OK');
  // Simulate fresh authentication in a second tab without first clearing
  // device storage. A different account must not see the previous JPEGs.
  const second=await context.newPage();
  await second.goto(base+'/manifest.webmanifest');
  await second.evaluate(()=>localStorage.setItem('beeptest_auth_token','different-session'));
  await hall.locator('.ds-panel').waitFor({state:'detached'});
  await second.goto(plan);
  await second.locator('.tp-drill-link').first().click();
  await second.locator('.ds-retry').first().waitFor();
  assert.equal(await second.locator('.ds-preview img,.ds-offline[data-state="ready"]').count(),0);
  await second.close();
  await hall.evaluate(()=>localStorage.setItem('beeptest_auth_token','test-session'));
  await hall.reload();
  await ready.waitFor();
  await pictures.first().click();
  await hall.evaluate(()=>BT.sync.logout());
  await hall.waitForFunction(async()=>!(await caches.has('bt-private-drill-images-v1')));
  assert.equal(await hall.locator('.ds-panel,dialog.ds-dialog,.ds-offline').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Offline logout clears previews, dialog and encrypted cache OK');
} finally { await browser.close();server.kill(); }
