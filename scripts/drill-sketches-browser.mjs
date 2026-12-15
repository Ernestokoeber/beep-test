import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { PGlite } from '@electric-sql/pglite';
import { drillSketch } from '../api/_lib/drill-sketches.js';

const db = new PGlite();
const org = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
await db.exec('CREATE TABLE organizations (id uuid PRIMARY KEY); CREATE TABLE schema_migrations(version TEXT PRIMARY KEY);');
await db.query('INSERT INTO organizations VALUES ($1), ($2)', [org,other]);
const migration = readFileSync('migrations/20261215_0001_drill_sketches.sql','utf8');
// Exercise first-use provisioning on a fresh database before applying the migration.
const api = async (method, sketch, body, role='coach', organization_id=org)=>{
  const res = {status(status){this.code=status;return this;},json(json){return {status:this.code,json};}};
  return drillSketch({method,query:{sketch},body},res,{role,organization_id},db);
};
assert.equal((await api('PUT','upload',{},'viewer')).status,403);
assert.equal((await api('PUT','upload',{image:'nonsense'})).status,400);
assert.equal((await api('GET','bad')).status,400);

const probe = createServer();
await new Promise(r=>probe.listen(0,'127.0.0.1',r));
const port = probe.address().port;
await new Promise(r=>probe.close(r));
const server = spawn(process.execPath,['scripts/static-server.mjs'],{env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
await new Promise((ok,fail)=>{server.stdout.once('data',ok);server.once('error',fail);});
const browser = await chromium.launch({headless:true});
try {
  const page = await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
  const errors = [];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('dialog',d=>d.accept());
  page.setDefaultTimeout(7500);
  await page.route('**/api/**', async route=>{
    const req = route.request();
    const id = new URL(req.url()).searchParams.get('sketch');
    if (!id) return route.fulfill({status:401,json:{}});
    const result = await api(req.method(),id,req.postDataJSON());
    return route.fulfill(result);
  });
  const base='http://127.0.0.1:'+port;
  await page.goto(base+'/#/training');
  await page.locator('[data-training-page="list"]').waitFor();
  const id = await page.evaluate(async()=>{
    const p=BT.storage.upsertPlayer({name:'Test'});
    const t=BT.storage.upsertTraining({date:'2027-01-03',attendance:[{playerId:p.id,status:'present'}],
      plan:{drills:[{id:'one',name:'Test 1',minutes:10},{id:'two',name:'Test 2',minutes:20}]}});
    await BT.storage.flush();return t.id;
  });
  await page.goto(base+'/#/training/'+id+'/plan');
  const links=page.locator('.tp-drill-link'), save=page.locator('.tp-form [type=submit]');
  const file=page.locator('.ds-panel input[type=file]');
  const pictures=page.locator('.ds-preview img');
  await links.first().click();
  await file.setInputFiles({name:'bad.png',mimeType:'image/png',buffer:Buffer.from('bad')});
  await page.getByText(/Upload gestoppt/).waitFor();
  const files=process.env.SKETCH_TEST_DIR
    ? ['06_A.png','06_B.png'].map(f=>join(process.env.SKETCH_TEST_DIR,f))
    : await Promise.all(['green','orange'].map(async color=>({
      name:color+'.png',mimeType:'image/png',buffer:Buffer.from(await page.evaluate(c=>{
        const el=document.createElement('canvas'),ctx=el.getContext('2d');
        ctx.fillStyle=c;ctx.fillRect(0,0,180,120);return el.toDataURL().split(',')[1];
      },color),'base64')
    })));
  await file.setInputFiles([...files,files[0]]);
  await pictures.nth(1).waitFor();
  assert.equal(await pictures.count(),2);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await page.screenshot({path:join(tmpdir(),'sketch-edit.png'),fullPage:true});
  await pictures.first().click();
  await page.locator('dialog.ds-dialog img').waitFor();
  await page.keyboard.press('Escape');
  await save.click();
  await links.first().waitFor();
  await page.reload();
  await links.first().waitFor();
  assert.match(await links.first().innerText(),/2 Skizzen/);
  assert.doesNotMatch(await links.nth(1).innerText(),/Skizze/);
  await page.locator('a[href$="/live"]').click();
  await pictures.nth(1).waitFor();
  await page.screenshot({path:join(tmpdir(),'sketch-live.png'),fullPage:true});
  await page.goto(base+'/#/training/'+id+'/plan');
  await page.locator('[data-move=down]').first().click();
  await links.nth(1).filter({hasText:'2 Skizzen'}).click();
  await pictures.nth(1).waitFor();
  await page.locator('.ds-remove').first().click();
  await save.click();
  await links.nth(1).waitFor();
  assert.match(await links.nth(1).innerText(),/1 Skizze/);
  await db.exec(migration);
  await db.exec(migration);
  const {rows}=await db.query('SELECT id FROM drill_sketches');
  assert.equal(rows.length,2);
  assert.equal((await api('GET',rows[0].id,null,'viewer')).status,200);
  assert.equal((await api('GET',rows[0].id,null,'coach',other)).status,404);
  assert.equal((await api('GET',rows[0].id,null,'player')).status,403);
  assert.deepEqual(errors,[]);
  console.log('Drill sketches: upload, validation, duplicate, save, reload, live, reorder, unlink and team access OK');
} finally { await browser.close();server.kill();await db.close(); }
