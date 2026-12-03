// BlackBear-Flash-ASR（OpenFormosa，47.6M 參數，Apache-2.0）瀏覽器推論 Worker。
// 使用 onnxruntime-web（WASM）執行 QUInt8 量化後的 ONNX 模型（~48 MB），
// 前端特徵提取與 CTC BPE 解碼由 src/blackbear-dsp.js 完成。
'use strict';

import {
  N_MELS,
  computeFeatures,
  buildVocabTable,
  parsePrompts,
  decodeCtcTokens,
} from './src/blackbear-dsp.js';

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

function pickThreads() {
  if (!self.crossOriginIsolated) return 1;
  const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2;
  return Math.max(1, Math.min(4, hc));
}

const state = {
  session: null,
  prompts: null,
  vocab: null,
  threads: 1,
};

let chain = Promise.resolve();

async function handleLoad(msg) {
  const o = await ensureOrt();
  const threads = pickThreads();
  o.env.wasm.numThreads = threads;
  if (state.session) {
    try { await state.session.release?.(); } catch {}
    state.session = null;
  }
  const bytes = new Uint8Array(msg.modelBuf);
  state.session = await o.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  state.prompts = parsePrompts(msg.promptsJson);
  state.vocab = buildVocabTable(msg.vocabJson);
  state.threads = threads;
  self.postMessage({ type: 'ready', id: msg.id, threads });
}

async function handleTranscribe(msg) {
  if (!state.session || !state.prompts || !state.vocab) {
    throw new Error('BlackBear-Flash 模型尚未載入');
  }
  const audio = msg.audio instanceof Float32Array ? msg.audio : new Float32Array(msg.audio);
  const feat = computeFeatures(audio, msg.sampleRate || 16000);
  if (feat.frames === 0 || feat.steps === 0) {
    self.postMessage({ type: 'result', id: msg.id, text: '' });
    return;
  }
  const lang = state.prompts[msg.language] ? msg.language : 'zh';
  const prompt = state.prompts[lang];
  const feeds = {
    mel: new ort.Tensor('float32', feat.mel, [1, feat.frames, N_MELS]),
    ins: new ort.Tensor('float32', prompt.data, [1, prompt.shape[0], prompt.shape[1]]),
    allowed: new ort.Tensor('bool', feat.allowed, [1, 1, feat.steps, feat.steps]),
    delta: new ort.Tensor('float32', feat.delta, [1, 1, feat.steps, feat.steps]),
  };
  const out = await state.session.run(feeds);
  const tokenIds = out.token_ids.data;
  const text = decodeCtcTokens(tokenIds, state.vocab);
  self.postMessage({ type: 'result', id: msg.id, text });
}

self.onmessage = event => {
  const msg = event.data || {};
  if (msg.type === 'load') {
    chain = chain.then(() => handleLoad(msg)).catch(err => {
      self.postMessage({ type: 'error', id: msg.id, phase: 'load', message: String((err && err.message) || err) });
    });
    return;
  }
  if (msg.type === 'transcribe') {
    chain = chain.then(() => handleTranscribe(msg)).catch(err => {
      self.postMessage({ type: 'error', id: msg.id, phase: 'transcribe', message: String((err && err.message) || err) });
    });
  }
};
