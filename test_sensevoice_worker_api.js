// sensevoice-worker 的訊息協定測試（不需要 240 MB 模型）。
//
// 為什麼要這支：
//   1. .wasm 改由主執行緒從快取取得、用 transferable 交進來（Module.wasmBinary）。漏接的話
//      emscripten 會默默改回去 HF 抓 —— 功能照常、只是每次多下載 12 MB、離線失效，UI 看不出來。
//   2. 同一支 worker 要載兩種模型（SenseVoice／精簡 Zipformer），設定物件對錯也只在真的辨識時才會壞。
// 做法：用假膠水層在 Node 的 vm 裡跑真正的 sensevoice-worker.js。
//
// 跑法：node test_sensevoice_worker_api.js   （離開碼 1 表示失敗）

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, 'sensevoice-worker.js'), 'utf8');

let failed = 0;
const check = (name, pass, detail = '') => {
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
};

async function run(loadMsg) {
  const posted = [];
  const seen = { config: null, wasmBinary: undefined, fetchedWasm: false };
  const self = { postMessage: (m) => posted.push(m) };
  const ctx = { self, console, setTimeout, Promise, String, Array };
  ctx.importScripts = (url) => {
    if (url === 'asr.js') {
      // 假 sherpa-onnx-asr.js：記下 recognizer 設定，getResult 要帶 stream（與真的一樣）
      ctx.OfflineRecognizer = class {
        constructor(config) { seen.config = config; }
        createStream() { return { handle: 1, acceptWaveform() {}, free() {} }; }
        decode() {}
        getResult(stream) { if (!stream || !stream.handle) throw new TypeError('no stream'); return { text: ' 你好 ' }; }
      };
    } else if (url === 'main.js') {
      // 假 emscripten 主模組：有 wasmBinary 就用，沒有才會走 locateFile 去抓
      const M = self.Module;
      seen.wasmBinary = M.wasmBinary;
      if (!M.wasmBinary) { M.locateFile('sherpa-onnx-wasm-main-vad-asr.wasm'); seen.fetchedWasm = true; }
      if (M.getPreloadedPackage() !== loadMsg.package) throw new Error('package mismatch');
      setTimeout(() => M.onRuntimeInitialized(), 0);
    } else throw new Error('unexpected importScripts ' + url);
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const send = async (data) => { await self.onmessage({ data }); await new Promise(r => setTimeout(r, 5)); };
  await send(loadMsg);
  await send({ type: 'transcribe', id: 7, audio: new Float32Array(160) });
  return { posted, seen };
}

(async () => {
  const wasm = new ArrayBuffer(8);
  const base = { type: 'load', dir: 'https://hf/', glueUrls: ['asr.js', 'main.js'], package: new ArrayBuffer(4) };

  let r = await run({ ...base, wasm, model: 'sensevoice' });
  check('帶 wasm 時用 Module.wasmBinary，不再去 HF 抓 .wasm', r.seen.wasmBinary === wasm && !r.seen.fetchedWasm);
  check('SenseVoice 設定（./sense-voice.onnx、ITN 開）', r.seen.config?.modelConfig?.senseVoice?.model === './sense-voice.onnx' &&
    r.seen.config.modelConfig.senseVoice.useInverseTextNormalization === 1 && !r.seen.config.modelConfig.zipformerCtc);
  check('載入完回 ready、辨識回傳去頭尾空白的文字', r.posted[0]?.type === 'ready' &&
    r.posted[1]?.type === 'result' && r.posted[1].id === 7 && r.posted[1].text === '你好', JSON.stringify(r.posted));

  r = await run({ ...base, wasm: new ArrayBuffer(8), model: 'zipformer' });
  check('精簡模式用 zipformerCtc（./zipformer-ctc.onnx），不帶 senseVoice', r.seen.config?.modelConfig?.zipformerCtc?.model === './zipformer-ctc.onnx' &&
    !r.seen.config.modelConfig.senseVoice && r.seen.config.modelConfig.tokens === './tokens.txt');

  r = await run({ ...base, model: 'sensevoice' });
  check('沒帶 wasm（舊頁面）仍可退回 locateFile 從 HF 抓', r.seen.fetchedWasm && r.posted[0]?.type === 'ready');

  process.exit(failed ? 1 : 0);
})();
