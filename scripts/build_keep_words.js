// 產生 dict/keep-words.txt：同音字修正的「保護詞」—— 出現在立法院公報（正確文字）裡、但修正器會誤改的字串。
//
// 為什麼：公報寫「郭委員昱晴」，名字「昱晴」單獨出現又不是字典詞，修正器就把它當錯字換成同音常用詞（籲請）；
// 臺美→太美、堰塞→顏色 也是同一回事。把這些字串標成「是詞」，修正器就不會動它們。
//
// 做法：用「不含保護詞」的字典＋替換清單跑和網站一樣的修正（精確替換 → 同音字），掃 eval/gazette/*.txt 每一行；
// 有字被改，就把含那個字、2–4 字、不是字典詞的視窗都記成保護詞。加進去後再掃一次，直到沒有任何一行被改。
//
// 跑法（字典或公報有變動時）：
//   node scripts/build_keep_words.js
//   python3 scripts/build_homophones.py data/mcbopomofo 83bef8397287639eb321f25fe420a95f42303c72
// CI 的 scripts/eval_dict.js --check 會擋「公報有行被改動」，所以忘了重跑會被抓到。
const fs = require('fs');
const path = require('path');
const { buildIndex, correctHomophones } = require('../src/homophone.js');
const { parseRules, applyRules } = require('../src/replace.js');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
// 不含舊保護詞（讀音欄空白的行）的字典，結果才可重現
const baseTsv = read('dict/homophones.tsv').split('\n').filter(l => !/^[^\t#]+\t\t/.test(l)).join('\n');
const rules = parseRules(read('dict/replacements.txt'));
// 公報之外，本機有 data/corpora/_text（scripts/corpora_text.py 從法規、預算書、選舉公報抽出的純文字）就一起掃：
// 選舉公報裡的里名（國盛里→過程裡）、法規用字（帳簿→帳部）也是正確文字。data/ 不進 repo，沒有這個資料夾時重跑會少掉這些保護詞
const dirs = ['eval/gazette', 'data/corpora/_text'].map(d => path.join(root, d)).filter(d => fs.existsSync(d));
const lines = dirs.flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.txt')).sort().map(f => path.join(d, f)))
  .flatMap(f => fs.readFileSync(f, 'utf8').split('\n'))
  .map(l => applyRules(rules, l))                 // 替換清單在前（check_rules 已保證它不改公報）
  .filter(l => /[一-鿿]/.test(l));

const keep = new Set();
for (let round = 1; round <= 8; round++) {
  const idx = buildIndex(baseTsv + '\n' + [...keep].map(w => `${w}\t\t0`).join('\n'));
  let changed = 0;
  const before = keep.size;
  for (const line of lines) {
    const out = correctHomophones(idx, line);
    if (out === line) continue;
    changed++;
    const a = [...line], b = [...out];            // 同音替換字數不變，可逐字比
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      for (let L = 2; L <= 4; L++) for (let st = Math.max(0, i - L + 1); st <= i && st + L <= a.length; st++) {
        const w = a.slice(st, st + L).join('');
        if (/^[一-鿿]+$/.test(w) && !idx.words.has(w)) keep.add(w);
      }
    }
  }
  console.log(`第 ${round} 輪：${changed} 行被改動，新增保護詞 ${keep.size - before}`);
  if (!changed) break;
}

fs.writeFileSync(path.join(root, 'dict/keep-words.txt'),
  '# 同音字修正的保護詞：出現在立法院公報（eval/gazette）與 data/corpora 正確文字裡、修正器會誤改的字串。由 scripts/build_keep_words.js 產生，請不要手改\n' +
  [...keep].sort().join('\n') + '\n');
console.log(`保護詞共 ${keep.size} 個 → dict/keep-words.txt`);
