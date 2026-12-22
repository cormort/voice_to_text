'use strict';

// v77：替換清單收 改程次／種層序 等→程式，只收前一字能確定的組合（dict/replacements.txt）。
// v76：替換清單收 的程市／寫層市 等→程式，只收前一字能確定的組合（dict/replacements.txt）。
// v75：替換清單收回 城次→程式，並用「錯=錯」保護 城次要／城次長／城次數 等跨詞（dict/replacements.txt）。
// v74：檢誤頁的語意檢查新增 城市→程式（依上下文判斷），易混淆詞只比對指定正解（src/proofread.js）。
// v73：拿掉會誤改正常說法的替換規則（快遞師傅、超越協商、水平管費用…）；原本就說 許可權／丟擲 的不再被改成 權限／拋出（src/app.js）。
// v72：OpenCC cn→twp 不再把 對象→物件、支持→支援（轉換前保護、轉完還原；src/app.js）。
// v71：主計 AI 課程錄音實測補 24 條替換規則（dict/replacements.txt）；OpenCC cn→twp 的 許可權→權限、丟擲→拋出 轉完補回（src/app.js）。
// v70：第一次造訪的自動重整不再吃掉使用者剛按的按鈕（index.html）。
// v69：修掉 OpenCC（opencc-js）cn→twp 挑的罕見異體字：稽覈→稽核、社羣→社群（src/app.js）。
// v68：dict/extra-words.txt 補入萌典臺華口語／臺灣生活詞 19 詞與維基熱門臺灣專名 12 詞，重建 dict/homophones.tsv。
// v67：新增 BlackBear-Flash 引擎（~48 MB int8 ONNX，原生臺灣國語與臺語寫中文；src/blackbear-dsp.js、src/engines/blackbear.js、blackbear-flash-worker.js）。
// v66：TVBS 新聞直播與台灣新聞 RSS 實測補詞（24 個自訂詞＋11 條 3–5 字規則），重建 dict/homophones.tsv。
// v65：SenseVoice／Whistle／Vosk／sherpa 的 caches.open() 補上 1.5 秒逾時保底，避免 Cache Storage 卡死時永遠停在載入中。
// v64：bert-worker.js 加入序列長度排序分批與 4,096 筆 LRU 評分快取（重跑未改動段落 0 ms 命中）。
// v63：檢誤頁預設 fuzzyMinFreq=40（BERT 任務 -32%、誤標下降）；BERT worker 失敗可重試、模型下載峰值記憶體減半（src/proofread.js、bert-worker.js）。
// v62：dict/replacements.txt 新增主計實測 6 條規則；dict/extra-words.txt 補入 MTSS 主詞表缺漏 66 詞與主計常用 15 詞，重建 dict/homophones.tsv。
// v61：補齊蒸餾學生 IVOD 高頻缺詞／規則（校事會、揭弊、共擬會、高屏二快、學術加給等）與 BERT 合法詞混淆掃描（proofread.js）。
// v60：dict/extra-words.txt 新增 18 個台灣詞彙、dict/replacements.txt 新增 8 條長詞規則，重建 dict/homophones.tsv。
// v59：同音字修正掃描加速 1.75x；保護詞台／臺寫法互通（src/homophone.js）。
// v58：文字檢誤頁 proofread.html 加入可選台灣繁中 BERT 語意檢誤（bert-worker.js、src/bert-tokenizer.js）與台灣近音候選。
// v57：文字檢誤頁 proofread.html 可疑字詞改為底色高亮並兼顧淺／深色模式。
// v56：SenseVoice 可「匯入模型檔」（自訂模型只存在本機快取，不經網路）；index.html、app.js、i18n.js、engines/sensevoice.js 有變。
// v55：dict/extra-words.txt 擴充台灣詞彙、基金、法規、會計詞；dict/keep-words.txt 加入法規、預算書、選舉公報產生的保護詞（3,962 個），重建 dict/homophones.tsv。
// v54：dict/extra-words.txt 加「主決議」「減列」，重建 dict/homophones.tsv。
// v53：新增文字檢誤頁 proofread.html＋src/proofread.js（外殼要列入）；導覽改依路徑存快取，避免它蓋掉 ./index.html。
// v52：dict/replacements.txt 加入精簡模式（Zipformer）IVOD 6 場收集的 8 條規則（多條收窄觸發字）。
// v49：同音字修正加保護詞 dict/keep-words.txt（2,070 個），修公報實測 2.8% 誤改（委員名字、臺美→太美）。
// v48：dict/replacements.txt 加入 IVOD 外交國防＋教育文化 24 條規則（多條收窄成較長觸發字）。
// v47：dict/replacements.txt 合併 PR #9（社福＋財政委員會 IVOD，8 條規則，2 條收窄觸發字）。
// v46：dict/replacements.txt 加入 IVOD 試行的 15 條規則（對照公報產生、人工審過）。
// v45：新增精確替換清單 src/replace.js（外殼要列入）＋ dict/replacements.txt（跟字典一樣 cache-first，改了要升版）。
// v44：同音字字典重建（自訂詞加入「大巨蛋」）。
// v43：程式檔（JS／worker／CSS）改 network-first，修部署後第一次開啟「新 HTML 配舊 JS」。
// v42：新增 SenseVoice 引擎（src/engines/sensevoice.js、sensevoice-worker.js，外殼要列入；模型 240 MB 放 HF）。
// v41：同音字字典 dict/homophones.tsv 併入立委與機關名。字典第一次載入後會被存進這個外殼快取
//      （同源資源 cache-first），所以字典每次重建都要升版，否則已勾選的使用者永遠拿到舊字典。
// v40：新增同音字自動修正 src/homophone.js（外殼要列入；字典 dict/homophones.tsv 勾選時才下載）。
// v39：Whisper 即時段落改單次推論（chunk 拼接會切出半個中文字 → � 亂碼）。
// v38：新增「瀏覽器分頁」音訊來源（getDisplayMedia）。
// v37：UI 優化（專注模式、深淺色切換、回到底部浮動鈕、手機 Toast 避讓、Whisper 檔案拖放）。
// v36：Whisper 新增 large-v3-turbo 與本機轉寫音訊檔，Chrome 內建 Translator 支援多來源語言。
// v35：修正翻譯競態與佇列重置、逐字稿原地更新 TextNode、mt-worker 切換模型釋放舊管線，並預抓 ./index.html 供離線退路。
// v34：選內建翻譯引擎時整列藏起模型欄（src/app.js 變更）。
// v33：翻譯引擎可切換（本機 opus-mt ／ Chrome-Edge 內建 Translator）。src/app.js 行為變更，
//      外殼一定要重抓，否則既有使用者會一直用舊的翻譯流程。
// v15：新增 src/persist.js（逐字稿本機保存），外殼要列入。
// v16：下載樣板抽成 src/download.js（fetchRange／downloadInChunks／streamWhole／formatProgress）。
// v14：Underdog 的模型載入與 worker 膠水搬進 src/engines/underdog.js。
// v13：Whistle 的模型載入與 worker 膠水搬進 src/engines/whistle.js。
// v12：串流引擎也收斂（src/engines/live.js ＋ sherpa-decode.js），Vosk／sherpa 共用啟停。
// v11：引擎介面收斂（src/engines/batch.js），三個批次引擎共用一條 pipeline。
// v10：程式拆成 src/（app.js / i18n.js / util.js / vad.js），外殼要全部列入。
// v9：主程式從 index.html 搬到 src/app.js（單檔 HTML 結束），外殼必須包含它。
// v8：新增雙語字幕（mt-worker.js）與量測 HUD。
// v7：新增 Underdog Bark 3.0 引擎（underdog-worker.js / underdog/frontend.js / underdog/tdt.js）。
// v6：needle 引擎（needle.js + needle.wasm，實測傳輸 360 KB）不再預抓 —— 它只有選 Whistle
// 的人會用到，而同源資產本來就會在第一次用到時被下面的 fetch handler 寫進快取。
// v5：新增 Whistle 引擎（whistle-worker.js / whistle-engine.js / needle 引擎的 js 與 wasm）。
// v4：sherpa-worker.js 修好 getResult(stream)（先前每個音塊都丟 TypeError、字幕永遠空白）。
// **為什麼一定要升版**：worker 檔在 ASSETS 裡、由 fetch handler 以 cache-first 供應，
// 而瀏覽器只會比對 sw.js 本身的位元來決定要不要更新 SW —— 只改 worker 不改 sw.js 的話，
// install 不會重跑、cache.addAll 不會重抓，既有使用者會永遠拿到舊 worker。
// 升版名同時讓 activate 的清快取邏輯把舊 shell 砍掉。
const CACHE = 'stt-shell-v77';
// 只清「自己的」外殼快取版本。transformers-cache（Whisper 模型）與
// sherpa-onnx-model-v1（sherpa 的 .data）是模型快取，砍掉會讓使用者重新下載數百 MB，
// 所以用前綴比對而不是「除了 CACHE 以外全刪」。
const SHELL_PREFIX = 'stt-shell-';
// 上限 64 MB：單一回應超過就不放進外殼快取，避免一個大檔把配額吃光。
// 注意這裡「不是」為內建 Vosk ZIP 設的 —— 48e98e5 之後 ZIP 由 index.html 的
// fetchVoskPackage 以 Range 分段下載並存進 VOSK_CACHE，帶 Range 的請求本來就不會
// 進外殼快取（見下方 isCacheable）。sherpa 的 .data（199 MB）同理走 SHERPA_CACHE。
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const ASSETS = [
  './', './index.html', './manifest.webmanifest',
  './icon-192.png', './icon-512.png',
  './icon-maskable-192.png', './icon-maskable-512.png',
  './apple-touch-icon.png',
  './whisper-worker.js',
  './sherpa-worker.js',
  // Whistle 的 worker 與呼叫層（各約 4 KB）值得預抓；**needle 引擎不預抓**：
  // needle.js（63 KB 原始／18 KB gzip）＋ needle.wasm（923 KB 原始／342 KB gzip）
  // 只有選 Whistle 的人會用到，預抓等於讓所有訪客多付 360 KB。它們是同源資產，
  // fetch handler 會在第一次使用時寫進快取 —— 犧牲的只有「離線後第一次就選 Whistle」，
  // 而那個情境本來就不成立（首次使用一定要連網下載 16.9 MB 模型）。
  './whistle-worker.js',
  './whistle-engine.js',
  // Underdog Bark 3.0 的 worker 與前處理／解碼模組（各約 5 KB），同樣只有選它的人才會用到；
  // 這裡先預抓是因為它們是同源小檔，而 worker 一旦被 Service Worker 以舊版供應就會與
  // index.html 的訊息協定對不上（見上面的版本註記）。onnxruntime-web 由 jsdelivr 載入、
  // 權重（432 MB）走 UNDERDOG_CACHE，都不在外殼快取裡。
  './underdog-worker.js',
  './underdog/frontend.js',
  './underdog/tdt.js',
  // 主程式（2026-10 從 index.html 搬到 src/）：外殼一定要有，否則離線開啟會白畫面。
  // app.js 會 import src/i18n.js（文案）、src/util.js（純函式）、src/vad.js（分段），
  // 三者都列進來，離線時才不會缺模組。
  './src/app.js',
  './src/i18n.js',
  './src/util.js',
  './src/vad.js',
  './src/persist.js',
  './src/download.js',
  './src/opfs.js',
  './src/storage-debug.js',
  './src/engine-warnings.js',
  './src/homophone.js',
  './src/replace.js',
  './proofread.html',
  './src/proofread.js',
  './src/bert-tokenizer.js',
  './bert-worker.js',
  './src/engines/batch.js',
  './src/engines/live.js',
  './src/engines/sherpa-decode.js',
  './src/engines/whistle.js',
  './src/engines/sensevoice.js',
  './sensevoice-worker.js',
  './src/blackbear-dsp.js',
  './src/engines/blackbear.js',
  './blackbear-flash-worker.js',
  './src/engines/underdog.js',
  // 翻譯 worker（約 3 KB）：字幕條一開就會用到，體積可以忽略
  './mt-worker.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    // cache: 'reload' 繞過 HTTP 快取：GitHub Pages 給 max-age=600，不繞的話部署後 10 分鐘內
    // 升版的 SW 可能把「瀏覽器剛快取的舊 worker」裝進新版外殼快取，之後一直拿到舊檔
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(SHELL_PREFIX) && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// 206（部分內容）不能放進 Cache Storage：Cache.put() 對 206 會直接 reject。
// 帶 Range 的請求也不能用「整份回應」的快取回答，否則呼叫端會拿到 200 而不是 206
// （index.html 的 fetchRange 會因此判定失敗）。錯誤回應同樣不存，避免把一時的
// 404/500 永久留在快取裡。
function isCacheable(request, response) {
  if (!response || !response.ok) return false;
  if (response.status === 206 || request.headers.has('range')) return false;
  if (response.headers.get('Vary') === '*') return false;
  const length = Number(response.headers.get('Content-Length'));
  if (Number.isFinite(length) && length > MAX_CACHE_BYTES) return false;
  return true;
}

// 先走網路（並更新快取），失敗才用快取。cacheKey 讓頁面導覽統一存成 ./index.html。
// cache: 'no-cache' 讓瀏覽器的 HTTP 快取一定先跟伺服器確認（沒變就是 304，很便宜）：
// GitHub Pages 是 max-age=600，重新整理時瀏覽器只重驗頁面本身、子資源照用 HTTP 快取，
// 不加的話部署後 10 分鐘內仍會拿到「新 HTML ＋ 舊 JS」（本機模擬部署實測重現過）。
// 用 new Request(request, …) 而不是網址：保留導覽請求的 redirect 模式（Pages 的補斜線轉址）。
function networkFirst(event, request, cacheKey) {
  return fetch(new Request(request, { cache: 'no-cache' })).then((response) => {
    if (isCacheable(request, response)) event.waitUntil(putInCache(cacheKey, response));
    return withIsolation(response);
  }).catch(() => caches.match(cacheKey).then((hit) => hit ? withIsolation(hit) : Response.error()));
}

function putInCache(request, response) {
  const copy = response.clone();
  // 一定要把 promise 交回給 event.waitUntil 並自己吞掉失敗（配額不足等），
  // 否則 SW 可能在寫入完成前就被關掉，或留下未處理的 rejection
  return caches.open(CACHE)
    .then((cache) => cache.put(request, copy))
    .catch((error) => console.warn('SW cache put failed:', request, error));
}

// 跨來源隔離（crossOriginIsolated）：多執行緒 WASM 需要 SharedArrayBuffer，而它只在
// 頁面帶 COOP/COEP 標頭時才開放。GitHub Pages 不能設標頭，所以由這個 SW 在同源回應上補。
//   * COEP 用 credentialless 而不是 require-corp：HF／jsDelivr／GA 的資源沒有 CORP 標頭，
//     require-corp 會把它們全擋掉；credentialless 只是「跨來源 no-cors 請求不帶 cookie」。
//   * 要補在「所有」同源回應上，不只頁面：dedicated worker 的隔離狀態看它自己的腳本回應。
//   * Safari 不認得 credentialless，會當成沒有 COEP —— 頁面照常運作，只是維持單執行緒。
// Underdog 實測（同機、11 秒英文）：見 ARCHITECTURE「跨來源隔離」。
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

function withIsolation(response) {
  if (!response || response.type === 'opaque' || response.status === 0) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(ISOLATION_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // 外部 CDN（模型下載、transformers 等）不做快取，避免大檔把配額塞滿
  if (url.origin !== self.location.origin) return;

  // 帶 Range 的請求一律走網路。caches.match() 不看 headers，會拿「整份 200」來回答
  // 部分內容的請求，呼叫端（index.html 的 fetchRange）等的是 206，就會整個解析錯。
  // 寫入端的 isCacheable 已經擋掉 Range，讀取端也要擋，否則兩邊的假設對不起來。
  if (request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    // proofread.html 等其他頁面存在自己的路徑，其餘（./、index.html）統一存成 ./index.html
    const page = url.pathname.endsWith('.html') && !url.pathname.endsWith('/index.html') ? url.pathname : './index.html';
    event.respondWith(networkFirst(event, request, page));
    return;
  }

  // 程式檔（JS 模組、worker、CSS）也走 network-first：頁面是 network-first，程式檔若 cache-first，
  // 部署後第一次開啟會拿到「新 index.html ＋ 舊 app.js」（新 SW 還在背景 install，舊 SW 從舊外殼
  // 快取回舊程式）—— 實測 v42 上線時 SenseVoice 卡片出現了、但按載入沒反應，要再重新整理一次。
  // 線上時兩者都拿最新版，一定成對；離線才退回快取。模型、wasm、字典這類大檔仍是 cache-first。
  if (['script', 'worker', 'sharedworker', 'style'].includes(request.destination)) {
    event.respondWith(networkFirst(event, request, request));
    return;
  }

  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) return withIsolation(hit);
      return fetch(request).then((response) => {
        if (isCacheable(request, response)) event.waitUntil(putInCache(request, response));
        return withIsolation(response);
      });
    })
  );
});
