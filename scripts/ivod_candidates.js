// 把 scripts/ivod_pairs.py 收集的同音差異彙整成「可以收進 dict/replacements.txt 的候選」審核表。
//
// 用法：node scripts/ivod_candidates.js [--data data/ivod] [--corpus <目錄，裡面的 .txt 都當正確文字>]
// 輸出：<data>/review.tsv（依狀態、次數排序），終端機印摘要
//
// 每組差異：
//   0. 審過不收的（eval/rejected-pairs.txt）標成 rejected，重跑時不會再冒出來
//   1. 擴成詞：在前後各取 0–3 個「兩邊都一樣」的字，找最短、正確那邊是字典詞（2–4 字）的視窗
//   2. 檢查（任何一項不過就不是 candidate）：
//      already-fixed   現有字典＋替換清單已經會改對
//      in-dict-word    錯的那串本身是某個字典詞的一部分（例：通情 → 通情達理）
//      corpus-hit      錯的那串出現在正確文字裡（eval/clean-zh.txt、各場公報、eval/gazette、data/gazette-extra、--corpus）
//      ortho/context   單字的用字或語境差異（他/它、的/得、佈/布…），規則改不了
//      no-word-window  擴不成字典詞（人名、多詞），要人工判斷
// candidate 也還要人看：2 字的觸發字可能跨詞誤觸（長官光臨 → 官光、景觀管理 → 觀管），工具抓不到。
const fs = require('fs');
const path = require('path');
const { buildIndex, correctHomophones } = require('../src/homophone.js');
const { parseRules, applyRules } = require('../src/replace.js');

const ORTHO = new Set(['他它', '佈布', '賬帳', '瞭了', '劃畫', '佔占', '蠻滿', '盡儘', '箇個', '姆母', '的得', '嘛嗎', '在再', '時是', '及即', '定訂', '汙污', '止只']);

// 找最短的詞級視窗；回傳 { wrong, right } 或 null
function widen(p, isWord) {
  for (let L = 0; L <= 3; L++) for (let R = 0; R <= 3 - L; R++) {
    if (L && p.hyp_left.slice(-L) !== p.ref_left.slice(-L)) continue;
    if (R && p.hyp_right.slice(0, R) !== p.ref_right.slice(0, R)) continue;
    const wrong = (L ? p.hyp_left.slice(-L) : '') + p.wrong + p.hyp_right.slice(0, R);
    const right = (L ? p.ref_left.slice(-L) : '') + p.right + p.ref_right.slice(0, R);
    if (right.length >= 2 && right.length <= 4 && isWord(right) && !isWord(wrong)) return { wrong, right };
  }
  return null;
}

function main() {
  const root = path.join(__dirname, '..');
  const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
  const data = path.resolve(root, arg('--data', 'data/ivod'));
  const read = f => fs.readFileSync(f, 'utf8');
  const idx = buildIndex(read(path.join(root, 'dict/homophones.tsv')));
  const rules = parseRules(read(path.join(root, 'dict/replacements.txt')));
  const rejected = parseRules(read(path.join(root, 'eval/rejected-pairs.txt')))?.map || new Map();
  const fix = s => correctHomophones(idx, applyRules(rules, s));
  const isWord = w => idx.words.has(w);

  const meetings = fs.readdirSync(data).filter(d => fs.existsSync(path.join(data, d, 'pairs.json')));
  const corpusFiles = [path.join(root, 'eval/clean-zh.txt'), ...meetings.map(m => path.join(data, m, 'gazette.txt'))];
  // eval/gazette/（進 repo）與 data/gazette-extra/（本機）：只拿來當正確文字的公報，收得越多檢查越嚴
  for (const dir of ['eval/gazette', 'data/gazette-extra'].map(d => path.join(root, d))) {
    if (fs.existsSync(dir)) corpusFiles.push(...fs.readdirSync(dir).filter(f => f.endsWith('.txt')).map(f => path.join(dir, f)));
  }
  const extra = arg('--corpus');
  if (extra) corpusFiles.push(...fs.readdirSync(extra).filter(f => f.endsWith('.txt')).map(f => path.join(extra, f)));
  const corpus = corpusFiles.map(read).join('\n');
  const dictWords = [...idx.words];

  const groups = new Map();
  for (const m of meetings) {
    for (const p of JSON.parse(read(path.join(data, m, 'pairs.json'))).pairs) {
      const w = widen(p, isWord);
      const single = p.wrong.length === 1 && ORTHO.has(p.wrong + p.right);
      const key = w ? `${w.wrong}\t${w.right}` : `${p.wrong}\t${p.right}`;
      const g = groups.get(key) || { wrong: w ? w.wrong : p.wrong, right: w ? w.right : p.right, word: !!w && !single, ortho: single, n: 0, meetings: new Set(), example: '' };
      g.n++; g.meetings.add(m);
      g.example ||= `${p.hyp_left}【${p.wrong}】${p.hyp_right} ／ 公報：${p.ref_left}【${p.right}】${p.ref_right}`;
      groups.set(key, g);
    }
  }

  const rows = [...groups.values()].map(g => {
    let status;
    if (rejected.get(g.wrong) === g.right) status = 'rejected';
    else if (g.ortho) status = 'ortho/context';
    else if (!g.word) status = 'no-word-window';
    else if (fix(g.wrong) === g.right) status = 'already-fixed';
    else if (dictWords.some(d => d !== g.wrong && d.includes(g.wrong))) status = 'in-dict-word';
    else if (corpus.includes(g.wrong)) status = 'corpus-hit';
    else status = 'candidate';
    return { ...g, status };
  });
  const order = ['candidate', 'already-fixed', 'rejected', 'in-dict-word', 'corpus-hit', 'no-word-window', 'ortho/context'];
  rows.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.n - a.n);

  const tsv = ['status\tcount\tmeetings\twrong\tright\texample',
    ...rows.map(r => [r.status, r.n, r.meetings.size, r.wrong, r.right, r.example].join('\t'))].join('\n');
  fs.writeFileSync(path.join(data, 'review.tsv'), tsv + '\n');

  const by = s => rows.filter(r => r.status === s).length;
  console.log(`${meetings.length} 場會議、${rows.length} 組差異：` + order.map(s => `${s} ${by(s)}`).join('、'));
  console.log(`審核表：${path.relative(root, path.join(data, 'review.tsv'))}（candidate 也要人看：2 字觸發字可能跨詞誤觸）\n`);
  for (const r of rows.filter(r => r.status === 'candidate')) console.log(`${String(r.n).padStart(3)}  ${r.wrong} → ${r.right}`);
}

if (require.main === module) main();
module.exports = { widen };
