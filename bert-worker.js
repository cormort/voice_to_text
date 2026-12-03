// 文字檢誤頁（proofread.html）的可選語意複核 worker。
//
// 以 onnxruntime-web（WASM）執行量化後的台灣繁中 Masked-LM（ckiplab/bert-base-chinese，int8 約 120 MB），
// 僅在同音／近音候選集內以 [MASK] 對數機率差（logP(cand) - logP(orig)）重新排序與過濾誤標，
// 不做全詞表自由替換。
//
// 模型來源支援三種方式（優先序）：
//   1. 本機匯入（存進 Cache Storage `https://local.invalid/bert-proofread/`，完全離線）
//   2. 指定 baseUrl（例如測試用 ?bertUrl=data/bert-base-chinese-onnx/）
//   3. 預設遠端 HF（https://huggingface.co/cormort/ckiplab-bert-base-chinese-onnx/resolve/main/）
'use strict';

import { buildVocab, encode, buildMaskInput } from './src/bert-tokenizer.js';

let ort = null;
async function ensureOrt() {
  if (ort) return ort;
  ort = await import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.wasm.min.mjs');
  ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/';
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  return ort;
}

const CACHE = 'bert-proofread-v1';
const LOCAL_BASE = 'https://local.invalid/bert-proofread/';
const DEFAULT_BASE = 'https://huggingface.co/cormort/ckiplab-bert-base-chinese-onnx/resolve/main/';
const MODEL_FILE = 'model_int8.onnx';
const VOCAB_FILE = 'vocab.txt';
const BATCH = 4;
const MAX_SCORE_CACHE = 4096;
const scoreCache = new Map();

function taskCacheKey(t) {
  return `${t.left}\0${t.from}\0${t.right}\0${(t.cands || []).join('\x01')}`;
}

function cacheGet(key) {
  const v = scoreCache.get(key);
  if (v === undefined) return undefined;
  scoreCache.delete(key);
  scoreCache.set(key, v);
  return v;
}

function cacheSet(key, val) {
  if (scoreCache.has(key)) scoreCache.delete(key);
  else if (scoreCache.size >= MAX_SCORE_CACHE) scoreCache.delete(scoreCache.keys().next().value);
  scoreCache.set(key, val);
}

const state = {
  session: null,
  vocab: null,
  source: null,
  threads: 1,
};

let chain = Promise.resolve();
let cancelledJob = 0;

function send(msg) {
  self.postMessage(msg);
}

function pickThreads() {
  if (!self.crossOriginIsolated) return 1;
  const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2;
  return Math.max(1, Math.min(4, hc));
}

async function openCache() {
  try {
    return await Promise.race([
      caches.open(CACHE),
      new Promise(r => setTimeout(() => r(null), 1500)),
    ]);
  } catch {
    return null;
  }
}

async function fetchWithProgress(url, cache, onProgress) {
  if (cache) {
    const hit = await cache.match(url);
    if (hit) {
      const buf = new Uint8Array(await hit.arrayBuffer());
      onProgress(buf.byteLength, buf.byteLength, true);
      return buf;
    }
  }
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`下載失敗（HTTP ${resp.status}）：${url}`);
  const total = Number(resp.headers.get('content-length')) || 0;
  const encoding = resp.headers.get('content-encoding');
  let bytes;
  if (resp.body && resp.body.getReader) {
    const reader = resp.body.getReader();
    // content-length 可信（沒有壓縮）時先配置剛好的緩衝區：120 MB 的模型不必同時留
    // chunks 陣列和組合後的副本，峰值記憶體少一半（手機比較不會 OOM）。
    if (total > 0 && (!encoding || encoding === 'identity')) {
      try { bytes = new Uint8Array(total); } catch { bytes = null; }
    }
    if (bytes) {
      let offset = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > bytes.length) {
          // content-length 不準（或伺服器多送）：長大緩衝區，不要截斷
          const grown = new Uint8Array(Math.max(bytes.length * 2, offset + value.byteLength));
          grown.set(bytes.subarray(0, offset));
          bytes = grown;
        }
        bytes.set(value, offset);
        offset += value.byteLength;
        onProgress(offset, total, false);
      }
      if (offset !== bytes.length) bytes = bytes.slice(0, offset);
    } else {
      const chunks = [];
      let loaded = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        onProgress(loaded, total, false);
      }
      bytes = new Uint8Array(loaded);
      let offset = 0;
      for (const c of chunks) { bytes.set(c, offset); offset += c.byteLength; }
    }
  } else {
    bytes = new Uint8Array(await resp.arrayBuffer());
    onProgress(bytes.byteLength, bytes.byteLength, false);
  }
  if (cache) {
    try {
      await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
    } catch { /* 快取配額滿不阻斷推論 */ }
  }
  return bytes;
}

async function initSession(modelBytes, vocabText, source) {
  send({ type: 'progress', phase: 'init', message: '載入 ONNX Runtime…' });
  const o = await ensureOrt();
  const threads = pickThreads();
  o.env.wasm.numThreads = threads;
  send({ type: 'progress', phase: 'init', message: `初始化語意模型（${threads} 執行緒）…` });
  if (state.session) {
    try { await state.session.release?.(); } catch {}
    state.session = null;
  }
  state.session = await o.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  state.vocab = buildVocab(vocabText);
  state.source = source;
  state.threads = threads;
  scoreCache.clear();
  send({ type: 'ready', source, threads });
}

async function load(baseUrl) {
  if (state.session && state.vocab && !baseUrl) {
    send({ type: 'ready', source: state.source, threads: state.threads });
    return;
  }
  const cache = await openCache();
  // 未指定自訂網址時，先檢查本機匯入的模型快取
  if (!baseUrl && cache) {
    const [mHit, vHit] = await Promise.all([
      cache.match(LOCAL_BASE + MODEL_FILE),
      cache.match(LOCAL_BASE + VOCAB_FILE),
    ]);
    if (mHit && vHit) {
      const [mBuf, vText] = await Promise.all([mHit.arrayBuffer(), vHit.text()]);
      await initSession(new Uint8Array(mBuf), vText, 'local');
      return;
    }
  }
  const base = (baseUrl || DEFAULT_BASE).replace(/\/?$/, '/');
  send({ type: 'progress', phase: 'download', file: VOCAB_FILE, loaded: 0, total: 0 });
  const vocabBytes = await fetchWithProgress(base + VOCAB_FILE, cache, () => {});
  const vocabText = new TextDecoder('utf-8').decode(vocabBytes);
  const modelBytes = await fetchWithProgress(base + MODEL_FILE, cache, (loaded, total, cached) => {
    send({ type: 'progress', phase: 'download', file: MODEL_FILE, loaded, total, cached });
  });
  await initSession(modelBytes, vocabText, baseUrl ? 'custom' : 'remote');
}

async function importLocal(modelBuf, vocabText) {
  const bytes = new Uint8Array(modelBuf);
  const cache = await openCache();
  if (cache) {
    try {
      await cache.put(LOCAL_BASE + MODEL_FILE, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
      await cache.put(LOCAL_BASE + VOCAB_FILE, new Response(vocabText, { headers: { 'Content-Type': 'text/plain;charset=utf-8' } }));
    } catch { /* 快取配額滿仍可在本次工作階段使用 */ }
  }
  await initSession(bytes, vocabText, 'local');
}

// logP(token) = logit(token) - logsumexp(row)。只回傳 logsumexp，候選字再各自減，
// 不必為每個遮罩位置配置一整個詞表大小的 Float32Array（21k × 位置數）。
function logSumAt(data, offset, size) {
  let max = -Infinity;
  for (let i = 0; i < size; i++) {
    const v = data[offset + i];
    if (v > max) max = v;
  }
  let sum = 0;
  for (let i = 0; i < size; i++) sum += Math.exp(data[offset + i] - max);
  return max + Math.log(sum);
}

async function scoreTasks(jobId, tasks) {
  if (!state.session || !state.vocab) throw new Error('語意模型尚未載入');
  const vocab = state.vocab;
  const results = [];
  const prepared = [];
  for (const t of tasks) {
    const cacheKey = taskCacheKey(t);
    const cached = cacheGet(cacheKey);
    if (cached) {
      results.push({ id: t.id, scores: cached });
      continue;
    }
    const ln = [...t.from].length;
    const { inputIds, maskPos } = buildMaskInput(vocab, t.left, ln, t.right, 64);
    const candToks = [];
    for (const c of t.cands) {
      const toks = encode(vocab, c);
      if (toks.length === ln) candToks.push([c, toks]);
    }
    if (candToks.length) prepared.push({ id: t.id, cacheKey, inputIds, maskPos, ln, candToks });
  }
  // 依序列長度排序再分批，減少同批 padding 浪費（回傳結果帶 id，不影響順序）
  prepared.sort((a, b) => a.inputIds.length - b.inputIds.length);

  const cachedCount = results.length;
  const total = prepared.length;
  const totalAll = cachedCount + total;
  if (cachedCount > 0 && total > 0) {
    send({ type: 'progress', phase: 'score', jobId, done: cachedCount, total: totalAll });
  }
  for (let b = 0; b < total; b += BATCH) {
    if (cancelledJob === jobId) {
      send({ type: 'cancelled', jobId });
      return;
    }
    const sub = prepared.slice(b, b + BATCH);
    const bSize = sub.length;
    let maxLen = 0;
    for (const s of sub) if (s.inputIds.length > maxLen) maxLen = s.inputIds.length;

    const idsArr = new BigInt64Array(bSize * maxLen);
    const maskArr = new BigInt64Array(bSize * maxLen);
    const ttiArr = new BigInt64Array(bSize * maxLen);
    const padId = BigInt(vocab.pad);
    for (let i = 0; i < bSize; i++) {
      const seq = sub[i].inputIds;
      const base = i * maxLen;
      for (let j = 0; j < maxLen; j++) {
        if (j < seq.length) {
          idsArr[base + j] = BigInt(seq[j]);
          maskArr[base + j] = 1n;
        } else {
          idsArr[base + j] = padId;
          maskArr[base + j] = 0n;
        }
      }
    }

    const feeds = {
      input_ids: new ort.Tensor('int64', idsArr, [bSize, maxLen]),
      attention_mask: new ort.Tensor('int64', maskArr, [bSize, maxLen]),
      token_type_ids: new ort.Tensor('int64', ttiArr, [bSize, maxLen]),
    };
    const out = await state.session.run(feeds);
    const logits = out.logits;
    const data = logits.data;
    const vocabSize = logits.dims[2];

    for (let i = 0; i < bSize; i++) {
      const item = sub[i];
      const rowBase = i * maxLen + item.maskPos;
      const logSums = new Float64Array(item.ln);
      for (let k = 0; k < item.ln; k++) logSums[k] = logSumAt(data, (rowBase + k) * vocabSize, vocabSize);
      const scores = {};
      for (const [c, toks] of item.candToks) {
        let sum = 0;
        for (let k = 0; k < item.ln; k++) sum += data[(rowBase + k) * vocabSize + toks[k]] - logSums[k];
        scores[c] = sum;
      }
      cacheSet(item.cacheKey, scores);
      results.push({ id: item.id, scores });
    }
    send({ type: 'progress', phase: 'score', jobId, done: cachedCount + Math.min(b + bSize, total), total: totalAll });
  }
  send({ type: 'result', jobId, scores: results });
}

self.onmessage = event => {
  const msg = event.data || {};
  if (msg.type === 'cancel') {
    cancelledJob = msg.jobId || 0;
    return;
  }
  if (msg.type === 'load') {
    chain = chain.then(() => load(msg.baseUrl)).catch(err => {
      send({ type: 'error', phase: 'load', message: String((err && err.message) || err) });
    });
    return;
  }
  if (msg.type === 'import') {
    chain = chain.then(() => importLocal(msg.modelBuf, msg.vocabText)).catch(err => {
      send({ type: 'error', phase: 'import', message: String((err && err.message) || err) });
    });
    return;
  }
  if (msg.type === 'score') {
    const jobId = msg.jobId;
    chain = chain.then(() => scoreTasks(jobId, msg.tasks || [])).catch(err => {
      send({ type: 'error', phase: 'score', jobId, message: String((err && err.message) || err) });
    });
  }
};
