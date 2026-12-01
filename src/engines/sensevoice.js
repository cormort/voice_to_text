// SenseVoice（SenseVoiceSmall int8，經 sherpa-onnx WebAssembly）—— 模型下載、worker 膠水與推論。
//
// 為什麼加這個引擎：同一段 76 秒雜訊中文語音（scratchpad 評估），對照稿的編輯距離
//   Whisper base 185 → SenseVoice 64（約少 2/3 錯字），而且 SenseVoice 是非自迴歸模型，
//   不會出現 Whisper 的「不涉及,不涉及,…」重複迴圈。WASM 單執行緒一段 15 秒約 2.4 秒，跟得上即時。
//
// 資產放在 HF（cormort/sherpa-sensevoice），因為 .data 有 240 MB，GitHub Pages 單檔上限 100 MB。
// 授權：sherpa-onnx Apache-2.0；SenseVoiceSmall 為 FunASR Model License（需標示來源、保留模型名稱）。
// 排隊／啟停／量測沿用 src/engines/batch.js。

import { createBatchPipeline } from './batch.js';

const SV_DIR = 'https://huggingface.co/cormort/sherpa-sensevoice/resolve/main/';
// 精簡模式：同一份 WASM（.wasm 與 sherpa-onnx-asr.js 都從 SV_DIR 抓），只換 .data 與記錄檔案清單的膠水層。
// 模型是 k2-fsa 的 zipformer-ctc-small-zh int8（63 MB，Apache-2.0）。6 場 IVOD 實測 CER 29.8%，
// SenseVoice 29.1%，差距幾乎都在數字寫法；但只會中文、沒有標點、數字是中文寫法
// （docs/finetune-feasibility.md 第 7 節）。給手機或流量有限時用。
const VARIANTS = {
  standard: { dir: SV_DIR, cache: 'sensevoice-model-v1', model: 'sensevoice' },
  lite: { dir: 'https://huggingface.co/cormort/sherpa-zipformer-ctc-small-zh/resolve/main/', cache: 'zipformer-lite-model-v1', model: 'zipformer' },
};
const DATA_FILE = 'sherpa-onnx-wasm-main-vad-asr.data';
const WASM_URL = SV_DIR + 'sherpa-onnx-wasm-main-vad-asr.wasm';
const ASR_JS_URL = SV_DIR + 'sherpa-onnx-asr.js';
const GLUE_FILE = 'sherpa-onnx-wasm-main-vad-asr.js';
const SV_SEGMENT_SECONDS = 15;
const SV_MAX_QUEUED = 3;

/**
 * @param {object} ctx el / t / showToast / downloadInChunks / syncModelButtons
 *                     （再加 batch pipeline 需要的 el/state/commit/AudioCapture 等）
 */
export function createSenseVoiceEngine(ctx) {
  const { el, t, showToast, downloadInChunks, syncModelButtons } = ctx;
  const sv = { loaded: false, loadPromise: null, variant: null };
  const selected = () => VARIANTS[el.senseVoiceVariant.value] ? el.senseVoiceVariant.value : 'standard';
  let worker = null;
  let seq = 0;
  const pending = new Map();

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker('sensevoice-worker.js');            // classic worker：裡面用 importScripts
    worker.onmessage = (event) => {
      const msg = event.data || {};
      const key = msg.type === 'ready' || (msg.type === 'error' && msg.id == null) ? 'load' : msg.id;
      const waiting = pending.get(key);
      if (!waiting) return;
      pending.delete(key);
      if (msg.type === 'error') waiting.reject(Object.assign(new Error(msg.message), { phase: msg.phase }));
      else waiting.resolve(msg);
    };
    worker.onerror = (event) => {
      console.warn('SenseVoice worker crashed:', event.message || event);
      for (const [, p] of pending) p.reject(new Error(event.message || 'worker crash'));
      pending.clear();
      try { worker.terminate(); } catch (error) { /* 已經死了 */ }
      worker = null;
      // Worker 死了＝模型也沒了；不清 loaded 的話 UI 會一直寫「已就緒」
      if (sv.loaded) {
        sv.loaded = false;
        el.senseVoiceStatus.textContent = t().loadFailed + (event.message || 'worker crash');
        el.senseVoiceStatus.className = 'model-status error';
        syncModelButtons();
      }
    };
    return worker;
  }

  function request(payload, transfer) {
    const w = ensureWorker();
    const key = payload.id ?? 'load';
    return new Promise((resolve, reject) => {
      pending.set(key, { resolve, reject });
      try { w.postMessage(payload, transfer || []); } catch (error) { pending.delete(key); reject(error); }
    });
  }

  function setProgress(loaded, total) {
    const mb = n => (n / 1048576).toFixed(1);
    if (!total) { el.senseVoiceStatus.textContent = `${t().whistleDownloading} ${mb(loaded)} MB`; return; }
    el.senseVoiceBar.classList.remove('indeterminate');
    el.senseVoiceBar.style.width = `${(loaded / total * 100).toFixed(1)}%`;
    el.senseVoiceStatus.textContent =
      `${t().whistleDownloading} ${mb(loaded)} / ${mb(total)} MB（${(loaded / total * 100).toFixed(1)}%）`;
  }

  // .wasm（11.7 MB）與兩支膠水層也存進模型快取：HF 會轉址到每次換簽章、標 no-store 的 CDN 網址，
  // 瀏覽器 HTTP 快取接不住，SW 又不管跨網域 —— 不存的話每次載入都要再抓約 12 MB，也無法離線。
  // ponytail: 兩種模型各存一份（共用的 .wasm 會重複 12 MB），換來「清除已快取模型」一次清乾淨
  async function cachedBytes(cache, url) {
    const hit = cache && await cache.match(url);
    if (hit) return hit.arrayBuffer();
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url.split('/').pop()} HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    if (cache) {
      try { await cache.put(url, new Response(bytes.slice(0))); }        // 複本：原本的 bytes 要 transfer 給 worker
      catch (error) { console.warn('Caching', url, 'failed:', error); }
    }
    return bytes;
  }

  // 回傳 { buffer, fresh }：fresh＝這次真的從網路下載（才需要申請持久儲存）
  async function fetchPackage(v, cache) {
    const url = v.dir + DATA_FILE;
    const hit = cache && await cache.match(url);
    if (hit) {
      el.senseVoiceStatus.textContent = t().whistleFromCache;
      el.senseVoiceBar.classList.remove('indeterminate');
      el.senseVoiceBar.style.width = '100%';
      return { buffer: await hit.arrayBuffer(), fresh: false };
    }
    const bytes = await downloadInChunks(url, setProgress);
    if (cache) {
      try {
        await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch (error) {
        console.warn('Caching the SenseVoice model failed:', error);
        showToast(t().whistleCacheFailed);
      }
    }
    return { buffer: bytes.buffer, fresh: true };
  }

  // ponytail: 只走 Worker、沒有主執行緒退路 —— 240 MB 模型在主執行緒解碼會整頁凍結，退路不如直接報錯
  async function load() {
    const variant = selected();
    if (sv.loaded && sv.variant === variant) {
      el.senseVoiceStatus.textContent = t().loaded;
      el.senseVoiceStatus.className = 'model-status success';
      return;
    }
    if (sv.loadPromise) return sv.loadPromise;
    if (sv.loaded) {
      // 換模型：兩個模型不同時留在記憶體，舊 worker 直接收掉（batch pipeline 忙的時候按鈕本來就停用）
      try { worker?.terminate(); } catch (e) { /* 已經死了 */ }
      worker = null;
      pending.clear();
      sv.loaded = false;
    }
    const v = VARIANTS[variant];
    const loadingText = () => variant === 'lite' ? t().senseVoiceLoadingLite : t().senseVoiceLoading;
    sv.loadPromise = (async () => {
      el.loadSenseVoice.disabled = true;
      el.senseVoiceProgress.classList.add('visible');
      el.senseVoiceBar.classList.add('indeterminate');
      el.senseVoiceStatus.textContent = loadingText();
      el.senseVoiceStatus.className = 'model-status';
      let glueUrls = [];
      try {
        let cache = null;
        try { cache = await caches.open(v.cache); } catch (error) { console.warn('Cache Storage unavailable:', error); }
        const [asrJs, mainJs, wasm] = await Promise.all([ASR_JS_URL, v.dir + GLUE_FILE, WASM_URL].map(url => cachedBytes(cache, url)));
        glueUrls = [asrJs, mainJs].map(bytes => URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' })));
        const { buffer: packageData, fresh } = await fetchPackage(v, cache);
        el.senseVoiceStatus.textContent = loadingText();
        // wasm 直接交給 worker（Module.wasmBinary）；dir 只剩 locateFile 的後備用途
        await request({ type: 'load', dir: SV_DIR, glueUrls, package: packageData, wasm, model: v.model }, [packageData, wasm]);
        // 第一次下載完才申請持久儲存：降低瀏覽器在空間吃緊或久未使用時清掉模型的機會
        // （Chrome 依使用情況自動決定、Firefox 會跳一次詢問、Safari 加到主畫面才較可靠）
        if (fresh) navigator.storage?.persist?.().catch(() => {});
        sv.loaded = true;
        sv.variant = variant;
        el.senseVoiceStatus.textContent = `${t().loaded}（${variant === 'lite' ? t().senseVoiceLiteName : 'SenseVoice'}，WASM / CPU）`;
        el.senseVoiceStatus.className = 'model-status success';
      } catch (error) {
        console.error('SenseVoice load failed:', error);
        sv.loaded = false;
        try { worker?.terminate(); } catch (e) { /* 已經死了 */ }
        worker = null;
        pending.clear();
        el.senseVoiceStatus.textContent = t().loadFailed + (error.message || error);
        el.senseVoiceStatus.className = 'model-status error';
      } finally {
        // Worker 在 load 時已同步 importScripts 完兩支膠水層，可以撤銷
        for (const url of glueUrls) { try { URL.revokeObjectURL(url); } catch (e) { /* 已撤銷 */ } }
        el.senseVoiceBar.classList.remove('indeterminate');
        el.senseVoiceBar.style.width = sv.loaded ? '100%' : '0';
        el.loadSenseVoice.disabled = false;
        syncModelButtons();
      }
    })();
    try { await sv.loadPromise; } finally { sv.loadPromise = null; }
  }

  async function clearCache() {
    if (pipeline.isBusy()) { showToast(t().busyClear); return; }
    try {
      const deleted = await caches.delete(VARIANTS[selected()].cache);
      // 與 Whistle／sherpa 一致：只清快取，已載入記憶體的模型這次仍可用
      el.senseVoiceStatus.textContent = deleted ? t().whistleCacheCleared : t().whistleCacheEmpty;
      el.senseVoiceStatus.className = 'model-status';
    } catch (error) {
      console.error('Clearing the SenseVoice cache failed:', error);
      showToast(t().whistleCacheFailed);
    }
  }

  const pipeline = createBatchPipeline(ctx, {
    id: 'sensevoice',
    role: 'refine',
    runtime: sv,
    segmentSeconds: SV_SEGMENT_SECONDS,
    maxQueued: SV_MAX_QUEUED,
    queueFullMessage: () => t().whistleQueueFull,
    canStart: () => sv.loaded && sv.variant === selected(),
    transcribe: async job => {
      const copy = job.audio.slice();
      return (await request({ type: 'transcribe', id: ++seq, audio: copy }, [copy.buffer])).text;
    },
    onInferenceError: error => showToast(t().senseVoiceFailed + (error.message || error)),
  });

  return { ...pipeline, load, clearCache, isReady: () => sv.loaded && sv.variant === selected(), loadedVariant: () => sv.loaded && sv.variant };
}
