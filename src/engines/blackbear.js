// BlackBear-Flash-ASR（OpenFormosa，48 MB int8 ONNX，臺灣國語＋臺語寫中文）引擎。
// 支援從遠端目錄 URL 下載（預設 HF repo）或「匯入本機模型檔」（model_int8.onnx + prompts.json + vocab.json）。
import { createBatchPipeline } from './batch.js';

const CACHE_NAME = 'blackbear-flash-v1';
const LOCAL_BASE = 'https://local.invalid/blackbear-flash/';
const DEFAULT_BASE = 'https://huggingface.co/cormort/blackbear-flash-asr-onnx/resolve/main/';
const MODEL_FILE = 'model_int8.onnx';
const PROMPTS_FILE = 'prompts.json';
const VOCAB_FILE = 'vocab.json';
const SEGMENT_SECONDS = 15;
const MAX_QUEUED = 6;

export function createBlackBearEngine(ctx) {
  const { el, t, showToast, downloadInChunks, syncModelButtons } = ctx;
  const bb = { loaded: false, loadPromise: null, queue: [], busy: false, base: null, source: null };
  let worker = null;
  let seq = 0;
  const pending = new Map();

  async function openCacheSafe(name, ms = 1500) {
    if (typeof caches === 'undefined') return null;
    try {
      return await Promise.race([
        caches.open(name),
        new Promise(r => setTimeout(() => r(null), ms)),
      ]);
    } catch (error) {
      console.warn('Cache Storage unavailable:', error);
      return null;
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker('./blackbear-flash-worker.js', { type: 'module' });
    worker.onmessage = ({ data: msg }) => {
      const waiting = pending.get(msg.id);
      if (!waiting) return;
      pending.delete(msg.id);
      if (msg.type === 'error') waiting.reject(Object.assign(new Error(msg.message), { phase: msg.phase }));
      else waiting.resolve(msg);
    };
    worker.onerror = event => {
      console.warn('BlackBear-Flash worker crashed:', event.message || event);
      for (const [, p] of pending) p.reject(new Error(event.message || 'worker crash'));
      pending.clear();
      try { worker.terminate(); } catch {}
      worker = null;
      if (bb.loaded) {
        bb.loaded = false;
        el.blackBearStatus.textContent = t().loadFailed + (event.message || 'worker crash');
        el.blackBearStatus.className = 'model-status error';
        syncModelButtons();
      }
    };
    return worker;
  }

  function request(payload, transfer) {
    const w = ensureWorker();
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try { w.postMessage({ ...payload, id }, transfer || []); }
      catch (error) { pending.delete(id); reject(error); }
    });
  }

  function setProgress(loaded, total) {
    const mb = n => (n / 1048576).toFixed(1);
    if (!total) { el.blackBearStatus.textContent = `${t().whistleDownloading} ${mb(loaded)} MB`; return; }
    el.blackBearBar.classList.remove('indeterminate');
    el.blackBearBar.style.width = `${(loaded / total * 100).toFixed(1)}%`;
    el.blackBearStatus.textContent =
      `${t().whistleDownloading} ${mb(loaded)} / ${mb(total)} MB（${(loaded / total * 100).toFixed(1)}%）`;
  }

  function normalizeBase(raw) {
    const s = (raw || '').trim() || DEFAULT_BASE;
    return s.endsWith('/') ? s : `${s}/`;
  }

  async function fetchJson(cache, url) {
    const hit = cache && await cache.match(url);
    if (hit) return hit.json();
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`${url.split('/').pop()} HTTP ${resp.status}`);
    const text = await resp.text();
    if (cache) {
      try { await cache.put(url, new Response(text, { headers: { 'Content-Type': 'application/json' } })); }
      catch (error) { console.warn('Caching', url, 'failed:', error); }
    }
    return JSON.parse(text);
  }

  async function fetchModelBytes(cache, url) {
    const hit = cache && await cache.match(url);
    if (hit) {
      el.blackBearStatus.textContent = t().whistleFromCache;
      el.blackBearBar.classList.remove('indeterminate');
      el.blackBearBar.style.width = '100%';
      return { buffer: await hit.arrayBuffer(), fresh: false };
    }
    const bytes = await downloadInChunks(url, setProgress);
    if (cache) {
      try { await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } })); }
      catch (error) {
        console.warn('Caching BlackBear-Flash model failed:', error);
        showToast(t().whistleCacheFailed);
      }
    }
    return { buffer: bytes.buffer, fresh: true };
  }

  async function load({ modelBuf, promptsJson, vocabJson, source } = {}) {
    const base = normalizeBase(el.blackBearUrl?.value);
    if (!modelBuf && bb.loaded && bb.base === base) {
      el.blackBearStatus.textContent = t().loaded;
      el.blackBearStatus.className = 'model-status success';
      return;
    }
    if (bb.loadPromise) return bb.loadPromise;
    bb.loadPromise = (async () => {
      el.loadBlackBear.disabled = true;
      el.blackBearProgress.classList.add('visible');
      el.blackBearBar.classList.add('indeterminate');
      el.blackBearStatus.textContent = t().blackBearLoading;
      el.blackBearStatus.className = 'model-status';
      try {
        let buf = modelBuf;
        let prompts = promptsJson;
        let vocab = vocabJson;
        let fresh = false;
        let usedSource = source || 'remote';

        if (!buf) {
          const cache = await openCacheSafe(CACHE_NAME);
          // 優先檢查本機匯入的快取（只有在使用預設網址時）
          if (cache && base === DEFAULT_BASE) {
            const [mHit, pHit, vHit] = await Promise.all([
              cache.match(LOCAL_BASE + MODEL_FILE),
              cache.match(LOCAL_BASE + PROMPTS_FILE),
              cache.match(LOCAL_BASE + VOCAB_FILE),
            ]);
            if (mHit && pHit && vHit) {
              el.blackBearStatus.textContent = t().whistleFromCache;
              [buf, prompts, vocab] = await Promise.all([mHit.arrayBuffer(), pHit.json(), vHit.json()]);
              usedSource = 'local';
            }
          }
          if (!buf) {
            [prompts, vocab] = await Promise.all([
              fetchJson(cache, base + PROMPTS_FILE),
              fetchJson(cache, base + VOCAB_FILE),
            ]);
            const res = await fetchModelBytes(cache, base + MODEL_FILE);
            buf = res.buffer;
            fresh = res.fresh;
          }
        }

        el.blackBearStatus.textContent = t().blackBearLoading;
        const ready = await request({ type: 'load', modelBuf: buf, promptsJson: prompts, vocabJson: vocab }, [buf]);
        if (fresh) navigator.storage?.persist?.().catch(() => {});
        bb.loaded = true;
        bb.base = usedSource === 'local' ? DEFAULT_BASE : base;
        bb.source = usedSource;
        const tag = usedSource === 'local' ? t().blackBearLocalTag : 'WASM / CPU';
        el.blackBearStatus.textContent = `${t().loaded}（BlackBear-Flash，${tag}，${ready.threads || 1} 緒）`;
        el.blackBearStatus.className = 'model-status success';
      } catch (error) {
        console.error('BlackBear-Flash load failed:', error);
        bb.loaded = false;
        try { worker?.terminate(); } catch {}
        worker = null;
        pending.clear();
        el.blackBearStatus.textContent = t().loadFailed + (error.message || error);
        el.blackBearStatus.className = 'model-status error';
      } finally {
        el.blackBearBar.classList.remove('indeterminate');
        el.blackBearBar.style.width = bb.loaded ? '100%' : '0';
        el.loadBlackBear.disabled = false;
        syncModelButtons();
      }
    })();
    try { await bb.loadPromise; } finally { bb.loadPromise = null; }
  }

  async function importFiles(files) {
    const modelFile = files.find(f => f.name.endsWith('.onnx'));
    const promptsFile = files.find(f => f.name === PROMPTS_FILE || f.name.includes('prompts'));
    const vocabFile = files.find(f => f.name === VOCAB_FILE || f.name.includes('vocab'));
    if (!modelFile || !promptsFile || !vocabFile) {
      showToast(t().blackBearImportPick);
      return;
    }
    if (pipeline.isBusy()) { showToast(t().busyClear); return; }
    const [modelBuf, promptsText, vocabText] = await Promise.all([
      modelFile.arrayBuffer(),
      promptsFile.text(),
      vocabFile.text(),
    ]);
    const promptsJson = JSON.parse(promptsText);
    const vocabJson = JSON.parse(vocabText);
    const cache = await openCacheSafe(CACHE_NAME);
    if (cache) {
      try {
        await Promise.all([
          cache.put(LOCAL_BASE + MODEL_FILE, new Response(modelBuf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } })),
          cache.put(LOCAL_BASE + PROMPTS_FILE, new Response(promptsText, { headers: { 'Content-Type': 'application/json' } })),
          cache.put(LOCAL_BASE + VOCAB_FILE, new Response(vocabText, { headers: { 'Content-Type': 'application/json' } })),
        ]);
        navigator.storage?.persist?.().catch(() => {});
      } catch (error) {
        console.warn('Caching imported BlackBear-Flash model failed:', error);
      }
    }
    await load({ modelBuf, promptsJson, vocabJson, source: 'local' });
  }

  async function clearCache() {
    if (pipeline.isBusy()) { showToast(t().busyClear); return; }
    try {
      const deleted = await caches.delete(CACHE_NAME);
      el.blackBearStatus.textContent = deleted ? t().whistleCacheCleared : t().whistleCacheEmpty;
      el.blackBearStatus.className = 'model-status';
    } catch (error) {
      console.error('Clearing BlackBear-Flash cache failed:', error);
      showToast(t().whistleCacheFailed);
    }
  }

  const pipeline = createBatchPipeline(ctx, {
    id: 'blackbear',
    role: 'refine',
    runtime: bb,
    segmentSeconds: SEGMENT_SECONDS,
    maxQueued: MAX_QUEUED,
    queueFullMessage: () => t().whistleQueueFull,
    canStart: () => bb.loaded,
    transcribe: async job => {
      const copy = job.audio.slice();
      const language = el.blackBearLang?.value || 'zh';
      return (await request({ type: 'transcribe', audio: copy, sampleRate: 16000, language }, [copy.buffer])).text;
    },
    onInferenceError: error => showToast(t().blackBearFailed + (error.message || error)),
  });

  return {
    ...pipeline,
    load,
    clearCache,
    importFiles,
    isReady: () => bb.loaded,
    currentUrl: () => bb.base,
  };
}
