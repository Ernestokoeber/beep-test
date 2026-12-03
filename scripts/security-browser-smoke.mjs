import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
const source = file => readFileSync(file, 'utf8');
const dom = new JSDOM(source('index.html'), { url: 'https://court.test/#/checkin/' + 'a'.repeat(43), runScripts: 'outside-only' });
const w = dom.window, requests = [];
w.fetch = async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({}) }; };
w.eval(source('js/api.js'));
w.BT.api.setToken('current-player-token');
await w.BT.api.getPublicCheckin('checkin-token');
await w.BT.api.submitPublicCheckin('checkin-token', 'own-player');
assert(requests.every(r => r.options.headers.Authorization === 'Bearer current-player-token'));
await w.BT.api.removeIndividualPush('https://fcm.googleapis.com/fcm/send/old', 'old-player-token');
assert.equal(requests.at(-1).options.headers.Authorization, 'Bearer old-player-token');

w.BT.util = {
  $: (selector, root) => root.querySelector(selector),
  renderTemplate: id => w.document.getElementById(id).content.firstElementChild.cloneNode(true),
  escapeHTML: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
  formatDate: value => value, toast() {}
};
w.BT.api.getPublicCheckin = async () => ({ training: { title: 'Training', date: '2026-12-03' }, players: [{ id: 'own-player', name: 'Spieler' }] });
let submitted;
w.BT.api.submitPublicCheckin = async (...args) => { submitted = args; return { playerName: 'Spieler' }; };
w.eval(source('js/checkin.js'));
const host = w.document.createElement('main'); w.document.body.append(host);
await w.BT.checkin.render(host, 'a'.repeat(43));
const select = host.querySelector('[data-role="checkin-player"]');
assert.equal(select.value, 'own-player'); assert(select.disabled);
host.querySelector('form').dispatchEvent(new w.Event('submit', { cancelable: true }));
await new Promise(r => setTimeout(r, 0));
assert.deepEqual(submitted, ['a'.repeat(43), 'own-player']);
host.replaceChildren();
w.BT.api.getPublicCheckin = async () => { throw Object.assign(new Error('Bitte anmelden.'), { status: 401 }); };
await w.BT.checkin.render(host, 'a'.repeat(43));
host.querySelector('a').dispatchEvent(new w.MouseEvent('click', { cancelable: true }));
assert.equal(w.sessionStorage.getItem('courthub_checkin_return'), '#/checkin/' + 'a'.repeat(43));

let activeToken = 'old-player-token', revoked, unsubscribed = 0, closed = 0;
Object.defineProperty(w.navigator, 'serviceWorker', { value: {
  getRegistration: async () => ({
    pushManager: { getSubscription: async () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/old', unsubscribe: async () => { unsubscribed++; } }) },
    getNotifications: async () => [{ close() { closed++; } }]
  })
} });
w.BT.api.getToken = () => activeToken;
w.BT.api.setToken = value => { activeToken = value; };
w.BT.api.removeIndividualPush = async (endpoint, token) => { revoked = { endpoint, token }; throw new Error('offline'); };
w.BT.storage = { load: () => ({}), save: async () => {} };
w.eval(source('js/sync.js'));
w.BT.sync.logout();
assert.equal(activeToken, null, 'Logout clears credentials immediately');
await new Promise(r => setTimeout(r, 10));
assert.equal(unsubscribed, 1); assert.equal(closed, 1); assert.equal(revoked.token, 'old-player-token');

const handlers = {}, notifications = [];
vm.runInNewContext(source('sw.js'), { self: {
  addEventListener: (type, fn) => { handlers[type] = fn; },
  registration: { showNotification: async (...args) => notifications.push(args) }
} });
let pending;
handlers.push({ data: { json: () => ({ title: 'PRIVATE COACH', body: 'PRIVATE CUE', url: '/private', tag: 'player-id' }) }, waitUntil: p => { pending = p; } });
await pending;
assert(!JSON.stringify(notifications).includes('PRIVATE'));
assert.equal(notifications[0][1].data.url, '/#/individual');
const config = JSON.parse(source('vercel.json'));
const globalHeaders = config.headers.find(rule => rule.source === '/(.*)').headers;
assert(globalHeaders.some(h => h.key === 'Content-Security-Policy' && h.value === "frame-ancestors 'none'"));
assert(globalHeaders.some(h => h.key === 'X-Frame-Options' && h.value === 'DENY'));
dom.window.close();
console.log('PASS authenticated QR UI, login return, logout cleanup with captured credentials, stale push privacy and response-header configuration');
