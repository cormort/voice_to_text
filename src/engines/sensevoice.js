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
const SV_DATA = SV_DIR + 'sherpa-onnx-wasm-main-vad-asr.data';
const SV_GLUE = ['sherpa-onnx-asr.js', 'sherpa-onnx-wasm-main-vad-asr.js'];
const SV_CACHE = 'sensevoice-model-v1';
const SV_SEGMENT_SECONDS = 15;
const SV_MAX_QUEUED = 3;

/**
 * @param {object} ctx el / t / showToast / downloadInChunks / syncModelButtons
 *                     （再加 batch pipeline 需要的 el/state/commit/AudioCapture 等）
 */
export function createSenseVoiceEngine(ctx) {
  const { el, t, showToast, downloadInChunks, syncModelButtons } = ctx;
  const sv = { loaded: false, loadPromise: null };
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

  async function fetchPackage() {
    let cache = null;
    try { cache = await caches.open(SV_CACHE); } catch (error) { console.warn('Cache Storage unavailable:', error); }
    const hit = cache && await cache.match(SV_DATA);
    if (hit) {
      el.senseVoiceStatus.textContent = t().whistleFromCache;
      el.senseVoiceBar.classList.remove('indeterminate');
      el.senseVoiceBar.style.width = '100%';
      return hit.arrayBuffer();
    }
    const bytes = await downloadInChunks(SV_DATA, setProgress);
    if (cache) {
      try {
        await cache.put(SV_DATA, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch (error) {
        console.warn('Caching the SenseVoice model failed:', error);
        showToast(t().whistleCacheFailed);
      }
    }
    return bytes.buffer;
  }

  // ponytail: 只走 Worker、沒有主執行緒退路 —— 240 MB 模型在主執行緒解碼會整頁凍結，退路不如直接報錯
  async function load() {
    if (sv.loaded) {
      el.senseVoiceStatus.textContent = t().loaded;
      el.senseVoiceStatus.className = 'model-status success';
      return;
    }
    if (sv.loadPromise) return sv.loadPromise;
    sv.loadPromise = (async () => {
      el.loadSenseVoice.disabled = true;
      el.senseVoiceProgress.classList.add('visible');
      el.senseVoiceBar.classList.add('indeterminate');
      el.senseVoiceStatus.textContent = t().senseVoiceLoading;
      el.senseVoiceStatus.className = 'model-status';
      let glueUrls = [];
      try {
        const glue = await Promise.all(SV_GLUE.map(name => fetch(SV_DIR + name).then(r => {
          if (!r.ok) throw new Error(`${name} HTTP ${r.status}`);
          return r.text();
        })));
        glueUrls = glue.map(src => URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        const packageData = await fetchPackage();
        el.senseVoiceStatus.textContent = t().senseVoiceLoading;
        await request({ type: 'load', dir: SV_DIR, glueUrls, package: packageData }, [packageData]);
        sv.loaded = true;
        el.senseVoiceStatus.textContent = `${t().loaded}（WASM / CPU）`;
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
      const deleted = await caches.delete(SV_CACHE);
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
    canStart: () => sv.loaded,
    transcribe: async job => {
      const copy = job.audio.slice();
      return (await request({ type: 'transcribe', id: ++seq, audio: copy }, [copy.buffer])).text;
    },
    onInferenceError: error => showToast(t().senseVoiceFailed + (error.message || error)),
  });

  return { ...pipeline, load, clearCache, isReady: () => sv.loaded };
}
