// 翻譯引擎 B（Chrome／Edge 內建 Translator）的靜態檢查。
//
// 這幾條是「接線有沒有接上」的守門員，不是行為測試 —— 真正的行為（模型下載、
// user gesture、每句延遲）只能在真 Chrome 上驗，見 ARCHITECTURE.md 的同機對照表。
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const readSite = require('./test_src.js');

// 只比對程式本身：去掉整行註解、空白壓成一格，改排版或改註解不會讓測試誤報
const site = readSite().replace(/^\s*\/\/.*$/gm, '').replace(/\s+/g, ' ');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

// 1) 面板要有引擎選單，且兩個選項都在
assert.ok(/id="mtEngine"/.test(html), 'index.html 缺少 #mtEngine 選單');
for (const value of ['opus', 'chrome']) {
  assert.ok(new RegExp(`<option value="${value}"`).test(html), `#mtEngine 缺少選項 ${value}`);
}

// 2) 模型 id 那一列要能被停用（選內建引擎時毫無意義）
assert.ok(/id="mtModelRow"/.test(html), 'index.html 缺少 #mtModelRow');
assert.ok(/el\.mtModelRow\.hidden = mt\.engine === MT_ENGINE_CHROME/.test(site), 'syncMtEngineRows 沒有藏起模型列');

// 3) 兩顆引擎都要接進既有的翻譯流程
assert.ok(/MT_ENGINE_CHROME = 'chrome'/.test(site), '缺少 MT_ENGINE_CHROME 常數');
assert.ok(/mt\.engine === MT_ENGINE_CHROME\) \{ await ensureChromeMt\(\); return; \}/.test(site),
  'ensureMtLoaded 沒有分流到 ensureChromeMt');
assert.ok(/if \(engine === MT_ENGINE_CHROME\) \{ zh = String\(await chromeTranslate\(/.test(site),
  'processMtQueue 沒有內建引擎的分支');

// 4) 內建引擎只在 window 曝光：worker 路徑不可以呼叫 Translator
const worker = fs.readFileSync(path.join(__dirname, 'mt-worker.js'), 'utf8');
assert.ok(!/Translator/.test(worker), 'mt-worker.js 不該碰 Translator（DedicatedWorker 裡不存在）');
assert.ok(/typeof window\.Translator === 'function'/.test(site), '缺少 Translator 可用性判斷');

// 5) 手勢需求要有提示，不能讓人卡在 NotAllowedError
assert.ok(/mtChromeUnsupported/.test(site), '缺少「不支援」文案的引用');
assert.ok(/NotAllowedError[\s\S]{0,80}mtChromeNeedsGesture/.test(site), '沒有把 NotAllowedError 轉成手勢提示');

// 5b) 翻到一半換引擎／字形，結果要丟掉；建立中若已被停用或換引擎，不得再重建 Chrome Translator
assert.ok(/engine !== mt\.engine \|\| script !== mt\.script/.test(site), 'processMtQueue 沒有丟棄過期的譯文');
assert.ok(/if \(mt\.enabled && mt\.engine === MT_ENGINE_CHROME\) return ensureChromeMt\(\);/.test(site),
  'ensureChromeMt 在建立途中被換引擎或關閉時不該重試重建');

// 5c) 換引擎／字形時應清空舊佇列；譯文後到只原地更新 segmentNodes，不整份重建
assert.ok(/el\.mtScript\.onchange = \(\) => \{[\s\S]*?mt\.queue = \[\];/.test(site), 'mtScript.onchange 沒有清空 mt.queue');
assert.ok(/el\.mtEngine\.onchange = \(\) => \{[\s\S]*?mt\.queue = \[\];/.test(site), 'mtEngine.onchange 沒有清空 mt.queue');
assert.ok(/function applyTranslation\(segment, zh\) \{[\s\S]*?segmentNodes\.get\(segment\)/.test(site),
  'applyTranslation 沒有使用 segmentNodes 原地更新');
assert.ok(/state\.pipe\.dispose\?\.\(\)/.test(worker), 'mt-worker.js 切換模型前沒有釋放舊管線');

// 5d) Whisper turbo 與本機檔案轉寫、Chrome Translator 多來源語言
assert.ok(/id="optWhisperTurbo"/.test(html) && /id="whisperFile"/.test(html) && /id="whisperFileBtn"/.test(html),
  'index.html 缺少 Whisper turbo 或本機音訊檔轉寫 UI');
assert.ok(/turbo: 'onnx-community\/whisper-large-v3-turbo'/.test(site), 'WHISPER_MODELS 缺少 turbo');
assert.ok(/function chromeMtSource\(\)/.test(site) &&
  /Translator\.availability\(\{ sourceLanguage: source, targetLanguage: target \}\)/.test(site) &&
  /Translator\.create\(\{ sourceLanguage: source, targetLanguage: target \}\)/.test(site),
  'Chrome Translator 沒有接上 chromeMtSource()');
assert.ok(/function shouldTranslate\(text\) \{[\s\S]*?src === 'ja' \|\| src === 'ko'[\s\S]*?return isLatinDominated\(text\);/.test(site),
  'shouldTranslate 沒有正確處理日韓與拉丁語言');

// 6) 設定要能記住，而且舊值要驗證
assert.ok(/mtEngine: el\.mtEngine\.value/.test(site), 'save() 沒有存 mtEngine');
assert.ok(/p\.mtEngine === 'chrome' \|\| p\.mtEngine === 'opus'/.test(site), 'load() 沒有驗證 mtEngine');

// 7) i18n 兩邊都要有新鍵（少一個就會出現 undefined 文案）
import('./src/i18n.js').then(({ T }) => {
  const keys = ['mtEngineLabel', 'optMtOpus', 'optMtChrome', 'mtChromeLoading', 'mtChromeReady', 'mtChromeUnsupported', 'mtChromeNeedsGesture'];
  for (const locale of ['zh', 'en']) {
    for (const key of keys) {
      assert.ok(typeof T[locale][key] === 'string' && T[locale][key].length > 0,
        `${locale} 缺少 i18n 鍵 ${key}`);
    }
  }
  // 兩邊鍵數要一致：新增文案時漏掉 en 是這個 repo 最常見的錯
  assert.deepStrictEqual(Object.keys(T.zh).sort(), Object.keys(T.en).sort(), 'zh／en 的 i18n 鍵不一致');
  console.log('test_mt_engine: OK');
}).catch(error => {
  console.error(error);
  process.exit(1);
});
