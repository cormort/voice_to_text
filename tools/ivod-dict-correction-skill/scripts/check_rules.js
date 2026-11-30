// 收規則前的誤改檢查：把 dict/replacements.txt 套到正確文字 —— eval/clean-zh.txt、eval/gazette/（進 repo 的公報，
// CI 也跑）、本機收集的 data/ivod/*/gazette.txt 與 data/gazette-extra/ —— 列出會被改動的行。公報是正確文字，任何一行被改動都代表那條規則會誤觸。
//
// 用法：node check_rules.js [repo 路徑，預設 ~/Dev/Work/voice_to_text] [--corpus <目錄，.txt 都算正確文字>]
// 有誤改就以 1 結束。
const fs = require('fs');
const path = require('path');
const os = require('os');

const args = process.argv.slice(2);
const ci = args.indexOf('--corpus');
const extra = ci >= 0 ? args.splice(ci, 2)[1] : null;
const repo = path.resolve(args[0] || path.join(os.homedir(), 'Dev/Work/voice_to_text'));
const { parseRules, applyRules } = require(path.join(repo, 'src/replace.js'));
const rules = parseRules(fs.readFileSync(path.join(repo, 'dict/replacements.txt'), 'utf8'));

const files = [path.join(repo, 'eval/clean-zh.txt')];
const txtIn = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.txt')).map(f => path.join(dir, f)) : []);
files.push(...txtIn(path.join(repo, 'eval/gazette')));
const data = path.join(repo, 'data/ivod');
if (fs.existsSync(data)) for (const d of fs.readdirSync(data)) {
  const g = path.join(data, d, 'gazette.txt');
  if (fs.existsSync(g)) files.push(g);
}
// data/gazette-extra/：只拿來當正確文字的公報（沒有對應音訊也沒關係），收得越多檢查越嚴
files.push(...txtIn(path.join(repo, 'data/gazette-extra')));
if (extra) files.push(...txtIn(extra));

let lines = 0;
const hits = [];
for (const f of files) {
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!/[一-鿿]/.test(line)) continue;
    lines++;
    const out = applyRules(rules, line);
    if (out !== line) hits.push({ file: path.relative(repo, f), line: line.trim().slice(0, 80), out: out.trim().slice(0, 80) });
  }
}
console.log(`檢查 ${files.length} 個檔、${lines} 行正確文字：${hits.length} 行會被改動`);
for (const h of hits.slice(0, 30)) console.log(`  [${h.file}]\n    ${h.line}\n  → ${h.out}`);
process.exit(hits.length ? 1 : 0);
