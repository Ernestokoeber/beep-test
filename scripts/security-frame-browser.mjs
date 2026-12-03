import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

// Serve the exact global deployment headers to a real browser. The unprotected
// control proves that the embedding fixture itself works.
const headers = JSON.parse(readFileSync('vercel.json', 'utf8')).headers.find(rule => rule.source === '/(.*)').headers;
const server = createServer((req, res) => {
  if (req.url !== '/control') for (const { key, value } of headers) res.setHeader(key, value);
  res.setHeader('Content-Type', 'text/html');
  res.end(req.url === '/attacker'
    ? '<iframe name="blocked" src="/protected"></iframe><iframe name="control" src="/control"></iframe>'
    : '<button id="role-control">Rolle ändern</button>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : {}) });
  const page = await browser.newPage(), messages = [];
  page.on('console', message => messages.push(message.text()));
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.goto(origin + '/attacker');
  await page.frameLocator('iframe[name=control]').locator('#role-control').waitFor({ state: 'visible' });
  assert.equal(await page.frameLocator('iframe[name=blocked]').locator('#role-control').count(), 0);
  assert(messages.some(text => /frame-ancestors|refused to frame|refused to display/i.test(text)));
  await page.goto(origin + '/protected');
  await page.locator('#role-control').waitFor({ state: 'visible' });
  console.log('PASS Chromium blocks framed controls with deployment headers; unframed controls and unprotected fixture remain usable');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
