// 字典評估：同音字字典＋精確替換清單「修掉多少錯、改壞多少正確文字」。
//
// 用法：
//   node scripts/eval_dict.js           印出各引擎修正前後的編輯距離與誤改清單
//   node scripts/eval_dict.js --check   有任何誤改、或任一引擎修正後反而變差就以非 0 結束（CI 用）
//
// 資料：
//   eval/asr-noisy.json  對照稿＋各引擎實際輸出（見檔內 _note）
//   eval/clean-zh.txt    正確中文子句快照：一句都不能被改動
// 套用順序與 App 相同：精確替換（dict/replacements.txt）→ 同音字修正（dict/homophones.tsv）。
const fs = require('fs');
const path = require('path');
const { buildIndex, correctHomophones } = require('../src/homophone.js');
const { parseRules, applyRules } = require('../src/replace.js');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const idx = buildIndex(read('dict/homophones.tsv'));
const rules = parseRules(read('dict/replacements.txt'));
const fix = s => correctHomophones(idx, applyRules(rules, s));

// 只比中文字與數字；台／臺、10／十 視為相同（字形與數字寫法不算辨識錯）
const norm = s => s.replace(/[^一-鿿0-9]/g, '').replaceAll('台', '臺').replace(/10/g, '十');
function edits(a, b) {
  a = [...a]; b = [...b];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1])));
    prev = cur;
  }
  return prev[b.length];
}

const ev = JSON.parse(read('eval/asr-noisy.json'));
const ref = norm(ev.reference);
let worse = 0;
console.log('引擎'.padEnd(22), '修正前', '修正後', '差');
for (const [name, hyps] of Object.entries(ev.hyps)) {
  const before = edits(norm(hyps.join('')), ref);
  const after = edits(norm(hyps.map(fix).join('')), ref);
  if (after > before) worse++;
  console.log(name.padEnd(24), String(before).padStart(5), String(after).padStart(6), String(after - before).padStart(4));
}

const clean = read('eval/clean-zh.txt').split('\n').slice(1).filter(Boolean);   // 第一行是說明；子句本身可能以 # 開頭（Markdown 標題）
const refClauses = ev.reference.split(/[，。]/).filter(Boolean);
const broken = [...clean, ...refClauses].filter(s => fix(s) !== s);
console.log(`\n正確文字誤改：${broken.length} / ${clean.length + refClauses.length} 句`);
for (const s of broken.slice(0, 20)) console.log(`  ${s}\n→ ${fix(s)}`);

if (process.argv.includes('--check') && (broken.length || worse)) {
  console.error(`\n未通過：誤改 ${broken.length} 句、變差的引擎 ${worse} 個`);
  process.exit(1);
}
