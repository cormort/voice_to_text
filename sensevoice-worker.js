// SenseVoice 推論 Worker —— sherpa-onnx WebAssembly（VAD + 離線 ASR 建置）跑 SenseVoiceSmall int8。
//
// 為什麼要這支：SenseVoice 一段 15 秒音訊在 WASM 單執行緒約 2.4 秒（實測），放主執行緒會凍結 UI。
// 跟 sherpa-worker.js 一樣：240 MB 的 .data 由主執行緒下載與快取（進度條、Cache Storage），
// 位元組用 transferable 交進來；兩支膠水層在 HF 上，跨網域 importScripts 會失敗，
// 所以由頁面抓成文字、建立 blob: URL 再交進來。
//
// 建置來自 k2-fsa 的 web-assembly-vad-asr Space，模型由 .data 裡的檔名決定：
// 有 /sense-voice.onnx 就是 SenseVoice（見 cormort/sherpa-sensevoice 的 README）。
//
// 訊息協定
//   main → worker
//     { type:'load', dir, glueUrls:[asr.js, main.js], package:ArrayBuffer, wasm:ArrayBuffer, model:'sensevoice'|'zipformer' }
//       （package、wasm 以 transferable 傳；model 決定 .data 裡是 /sense-voice.onnx 還是 /zipformer-ctc.onnx）
//     { type:'transcribe', id, audio:Float32Array }                         （audio 以 transferable 傳）
//   worker → main
//     { type:'ready' } | { type:'result', id, text } | { type:'error', id?, phase, message }

let recognizer = null;

const post = (msg, transfer) => self.postMessage(msg, transfer || []);
const reason = error => String((error && error.message) || error);

self.onmessage = async (event) => {
  const msg = event.data || {};

  if (msg.type === 'load') {
    try {
      importScripts(msg.glueUrls[0]);                       // 定義 OfflineRecognizer
      const packageData = msg.package;
      const ready = new Promise((resolve, reject) => {
        self.Module = {
          locateFile: path => msg.dir + path,               // 後備：沒帶 wasm 時才會從 HF 抓
          ...(msg.wasm ? { wasmBinary: msg.wasm } : {}),     // 主執行緒已從快取／網路取得的 .wasm
          getPreloadedPackage: () => packageData,
          onRuntimeInitialized: () => resolve(self.Module),
          onAbort: why => reject(new Error(String(why))),
        };
      });
      importScripts(msg.glueUrls[1]);                       // emscripten 主模組
      const module = await ready;
      // ponytail: 語言固定 auto（SenseVoice 自己判斷中英日韓粵）；指定語言要重建 recognizer、
      // 等於再吃一份 240 MB 記憶體，實測 auto 對中文的結果與指定 zh 相同
      // 精簡模式的 zipformer-ctc-small-zh：只有中文、沒有標點與數字轉換（ITN）
      const model = msg.model === 'zipformer'
        ? { zipformerCtc: { model: './zipformer-ctc.onnx' } }
        : { senseVoice: { model: './sense-voice.onnx', language: 'auto', useInverseTextNormalization: 1 } };
      recognizer = new OfflineRecognizer({
        modelConfig: { tokens: './tokens.txt', numThreads: 1, debug: 0, ...model },
      }, module);
      post({ type: 'ready' });
    } catch (error) {
      recognizer = null;
      post({ type: 'error', phase: 'load', message: reason(error) });
    }
    return;
  }

  if (msg.type === 'transcribe') {
    if (!recognizer) { post({ type: 'error', id: msg.id, phase: 'transcribe', message: 'model not loaded' }); return; }
    let stream = null;
    try {
      stream = recognizer.createStream();
      stream.acceptWaveform(16000, msg.audio);
      recognizer.decode(stream);
      post({ type: 'result', id: msg.id, text: String(recognizer.getResult(stream).text || '').trim() });
    } catch (error) {
      post({ type: 'error', id: msg.id, phase: 'transcribe', message: reason(error) });
    } finally {
      try { stream?.free(); } catch (error) { /* 已釋放 */ }
    }
  }
};
