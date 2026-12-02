// sw.js 的 fetch 策略：頁面與程式檔 network-first、其他同源資源 cache-first。
// 為什麼要這支：程式檔原本是 cache-first，部署後第一次開啟會拿到「新 index.html ＋ 舊 app.js」
// （v42 上線時 SenseVoice 卡片出現了、按載入卻沒反應）。這裡把 sw.js 放進 vm、模擬 caches／fetch，
// 直接檢查每種請求拿到的是網路版還是快取版。
// 跑法：node test_sw_fetch.js
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const ORIGIN = 'https://example.test';
const handlers = {};
let online = true;
const cache = new Map();   // key → body（字串）

class FakeResponse {
  constructor(body, init = {}) {
    this.body = body; this.status = init.status ?? 200; this.statusText = '';
    this.ok = this.status >= 200 && this.status < 300; this.type = 'basic';
    this.headers = new Map(Object.entries(init.headers || {}));
  }
  clone() { return new FakeResponse(this.body, { status: this.status }); }
  static error() { return new FakeResponse(null, { status: 0 }); }
}
FakeResponse.prototype.text = async function () { return this.body; };
class FakeHeaders extends Map { constructor(h) { super(h instanceof Map ? h : Object.entries(h || {})); } set(k, v) { return super.set(k, v); } }

const keyOf = r => (typeof r === 'string' ? new URL(r, ORIGIN + '/').href : r.url);
const fetchModes = [];
class FakeRequest { constructor(r, init = {}) { Object.assign(this, r, init); } }
const ctx = vm.createContext({
  self: { location: { origin: ORIGIN }, addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting() {}, clients: { claim() {} } },
  caches: {
    open: async () => ({ put: async (k, res) => { cache.set(keyOf(k), res.body); }, addAll: async () => {} }),
    match: async k => (cache.has(keyOf(k)) ? new FakeResponse(cache.get(keyOf(k))) : undefined),
    keys: async () => [], delete: async () => true,
  },
  fetch: async r => { fetchModes.push(r.cache || 'default'); if (!online) throw new TypeError('offline'); return new FakeResponse(`NEW ${keyOf(r)}`, { headers: { 'Content-Length': '10' } }); },
  Response: FakeResponse, Request: FakeRequest, Headers: FakeHeaders, URL, console,
});
vm.runInContext(fs.readFileSync('./sw.js', 'utf8'), ctx);

async function get(path, { destination = '', mode = 'cors' } = {}) {
  const request = { url: ORIGIN + path, method: 'GET', mode, destination, headers: { has: () => false } };
  let responded = null;
  const waits = [];
  handlers.fetch({ request, respondWith: p => { responded = p; }, waitUntil: p => waits.push(p) });
  if (!responded) return 'passthrough';
  const res = await responded;
  await Promise.all(waits);
  return res.body;
}

(async () => {
  // 舊版外殼快取裡已經有舊程式與舊字典
  cache.set(`${ORIGIN}/src/app.js`, 'OLD app');
  cache.set(`${ORIGIN}/sensevoice-worker.js`, 'OLD worker');
  cache.set(`${ORIGIN}/dict/homophones.tsv`, 'OLD dict');
  cache.set(`${ORIGIN}/index.html`, 'OLD page');

  // 線上：頁面與程式檔一定拿新版（成對），並順手更新快取
  assert.match(await get('/', { mode: 'navigate', destination: 'document' }), /^NEW /);
  assert.match(await get('/src/app.js', { destination: 'script' }), /^NEW /);
  assert.match(await get('/sensevoice-worker.js', { destination: 'worker' }), /^NEW /);
  assert.strictEqual(cache.get(`${ORIGIN}/src/app.js`), `NEW ${ORIGIN}/src/app.js`, '程式檔走網路後要更新快取');
  // 頁面與程式檔都要繞過瀏覽器 HTTP 快取的新鮮期（GitHub Pages max-age=600），否則仍會新 HTML 配舊 JS
  assert.deepStrictEqual(fetchModes, ['no-cache', 'no-cache', 'no-cache']);

  // 大檔（字典、模型）仍是 cache-first，不會每次重抓
  assert.strictEqual(await get('/dict/homophones.tsv', { destination: '' }), 'OLD dict');

  // 其他頁面（文字檢誤）存在自己的路徑，不能蓋掉 ./index.html
  await get('/proofread.html', { mode: 'navigate', destination: 'document' });

  // 離線：退回快取
  online = false;
  assert.strictEqual(await get('/src/app.js', { destination: 'script' }), `NEW ${ORIGIN}/src/app.js`);
  assert.strictEqual(await get('/', { mode: 'navigate', destination: 'document' }), `NEW ${ORIGIN}/`);
  assert.strictEqual(await get('/proofread.html', { mode: 'navigate', destination: 'document' }), `NEW ${ORIGIN}/proofread.html`);
  assert.strictEqual(await get('/missing.js', { destination: 'script' }), null, '離線又沒快取時回 Response.error()');

  console.log('sw fetch strategy: 9 checks passed');
})().catch(error => { console.error(error); process.exit(1); });
