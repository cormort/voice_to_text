#!/usr/bin/env node
// BERT 語意檢誤 A/B：0（全部 fuzzy 任務）vs 40（只留有常用近音候選的 fuzzy 任務）。
//
// 用法：
//   node scripts/eval_semantic_tasks.mjs                     # 公報抽 500 行＋clean 500 句＋ASR
//   node scripts/eval_semantic_tasks.mjs --full-gazette      # 全量公報（24k 行，BERT 約 10 分鐘）
//   node scripts/eval_semantic_tasks.mjs --text /path/to/proofread.txt
//   node scripts/eval_semantic_tasks.mjs --policies 0,40,100
//
// 需要本機的 BERT 環境（預設 data/bbvenv/bin/python，否則 python3）與 transformers/torch。
// IVOD 段：優先用 data/finetune/sv_all/test.jsonl（6 場各抽 50 句），
// 沒有就跑 data/ivod/*/pairs.json 的 400 對；兩者都沒有就自動略過。
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { buildIndex } from '../src/homophone.js';
import { parseRules } from '../src/replace.js';
import { collectSemanticTasks, filterSemanticTasks, applySemanticScores, findSuggestions } from '../src/proofread.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = name => args.includes('--' + name);
const textArgs = [];
for (let i = 0; i < args.length; i++) if (args[i] === '--text') textArgs.push(args[++i]);

const outDir = opt('out', path.join(os.tmpdir(), 'eval_semantic_tasks'));
const policies = (opt('policies', '0,40')).split(',').map(Number).filter(n => Number.isFinite(n));
const sampleLines = Number(opt('gazette-lines', 500));
const cleanLines = Number(opt('clean-lines', 500));

const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const evenly = (list, count) => {
  if (list.length <= count) return list;
  const step = list.length / count;
  return Array.from({ length: count }, (_, i) => list[Math.floor(i * step)]);
};

fs.mkdirSync(outDir, { recursive: true });
const idx = buildIndex(read('dict/homophones.tsv'));
const rules = parseRules(read('dict/replacements.txt'));

// ---- 收集文字 ----
const texts = {};
const gazetteLines = fs.readdirSync(path.join(ROOT, 'eval/gazette'))
  .filter(file => file.endsWith('.txt'))
  .flatMap(file => read('eval/gazette/' + file).split('\n'))
  .filter(line => /[一-鿿]/.test(line));
if (flag('full-gazette')) {
  const chunk = 4000;
  for (let i = 0; i < gazetteLines.length; i += chunk) {
    texts[`gazette:${i / chunk}`] = { kind: 'gazette', text: gazetteLines.slice(i, i + chunk).join('\n') };
  }
} else {
  texts.gazette = { kind: 'gazette', text: evenly(gazetteLines, sampleLines).join('\n') };
}

const cleanLinesAll = read('eval/clean-zh.txt').split('\n').slice(1).filter(Boolean);
texts.clean = { kind: 'clean', text: evenly(cleanLinesAll, cleanLines).join('\n') };

const asr = JSON.parse(read('eval/asr-noisy.json'));
for (const [name, hyps] of Object.entries(asr.hyps)) {
  texts['asr:' + name] = { kind: 'asr', text: hyps.join('\n'), reference: asr.reference };
}

// IVOD：優先用 6 場 × 50 句的 300 句集；沒有才退回 pairs.json 的錯誤對
const ivod300 = path.join(ROOT, 'data/finetune/sv_all/test.jsonl');
const pairsDir = path.join(ROOT, 'data/ivod');
let ivodCount = 0;
if (fs.existsSync(ivod300)) {
  const rows = fs.readFileSync(ivod300, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const byMeeting = new Map();
  for (const row of rows) {
    const meeting = row.key.split('_')[0];
    if (!byMeeting.has(meeting)) byMeeting.set(meeting, []);
    byMeeting.get(meeting).push(row);
  }
  for (const group of byMeeting.values()) {
    for (const row of evenly(group, 50)) {
      texts[`ivod:${ivodCount++}`] = { kind: 'ivod', text: row.asr, reference: row.target };
    }
  }
} else if (fs.existsSync(pairsDir)) {
  const pairs = [];
  for (const dir of fs.readdirSync(pairsDir)) {
    const file = path.join(pairsDir, dir, 'pairs.json');
    if (!fs.existsSync(file)) continue;
    for (const pair of JSON.parse(fs.readFileSync(file, 'utf8')).pairs || []) {
      if (!pair.wrong || !pair.right || pair.wrong === pair.right) continue;
      if ([...pair.wrong + pair.right].some(c => !/[一-鿿]/.test(c))) continue;
      if ([...pair.wrong].length > 2 || [...pair.right].length > 2) continue;
      pairs.push(pair);
    }
  }
  for (const pair of evenly(pairs, 400)) {
    const left = (pair.hyp_left || '').slice(-24);
    const right = (pair.hyp_right || '').slice(0, 24);
    texts[`ivod:${ivodCount++}`] = {
      kind: 'ivod',
      text: left + pair.wrong + right,
      reference: left + pair.right + right,
    };
  }
}
if (!ivodCount) console.log('略過 IVOD：找不到 data/finetune/sv_all/test.jsonl 或 data/ivod/*/pairs.json');

for (const file of textArgs) {
  if (!fs.existsSync(file)) {
    console.error(`找不到 --text 檔案：${file}`);
    process.exit(1);
  }
  texts['text:' + path.basename(file)] = { kind: 'text', text: fs.readFileSync(file, 'utf8') };
}

// ---- 收集候選任務（先取全部，之後依 policy 篩選）----
console.log(`收集候選：${Object.keys(texts).length} 段文字…`);
for (const [key, entry] of Object.entries(texts)) {
  const { pieces, tasks } = collectSemanticTasks(entry.text, rules, idx, { fuzzyMinFreq: 0 });
  entry.pieces = pieces;
  entry.tasks = tasks;
  entry.chars = entry.text.length;
}
const tasksPath = path.join(outDir, 'tasks.json');
fs.writeFileSync(tasksPath, JSON.stringify({ texts }));
const totalTasks = Object.values(texts).reduce((n, entry) => n + entry.tasks.length, 0);
console.log(`候選任務 ${totalTasks} 個 → ${tasksPath}`);

// ---- BERT 評分 ----
const python = opt('python', fs.existsSync(path.join(ROOT, 'data/bbvenv/bin/python'))
  ? path.join(ROOT, 'data/bbvenv/bin/python')
  : 'python3');
const scoresPath = path.join(outDir, 'scores.json');
console.log(`BERT 評分（${python}）…`);
const scored = spawnSync(python, [
  path.join(ROOT, 'scripts/eval_semantic_tasks.py'),
  '--tasks', tasksPath,
  '--out', scoresPath,
  '--model', opt('model', 'ckiplab/bert-base-chinese'),
  '--batch', opt('batch', '16'),
], { stdio: 'inherit' });
if (scored.status !== 0) process.exit(scored.status || 1);
const scores = JSON.parse(fs.readFileSync(scoresPath, 'utf8'));

// ---- 套用分數、算指標 ----
const norm = value => value.replace(/[^一-鿿0-9]/g, '').replaceAll('台', '臺').replace(/10/g, '十');
function edits(a, b) {
  a = [...a];
  b = [...b];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1])));
    }
    prev = cur;
  }
  return prev[b.length];
}
const accepted = pieces => pieces.map(p => (p.kind === 'maybe' ? p.from : (p.text ?? p.to))).join('');
const marks = pieces => {
  const count = { semantic: 0, maybe: 0, homophone: 0 };
  for (const p of pieces) if (p.text == null && count[p.kind] != null) count[p.kind]++;
  return count;
};
const scoreList = (key, tasks) => tasks
  .map(task => ({ id: task.id, scores: scores[key] && scores[key][task.id] }))
  .filter(item => item.scores);

const report = { policies: {}, tasks: {} };
const byKind = { gazette: [], clean: [], asr: [], ivod: [], text: [] };
for (const [key, entry] of Object.entries(texts)) byKind[entry.kind].push([key, entry]);

for (const policy of policies) {
  const stats = { gazette: { chars: 0, tasks: 0, semantic: 0, maybe: 0, homophone: 0 },
    clean: { chars: 0, tasks: 0, semantic: 0, maybe: 0, homophone: 0 },
    asr: {}, ivod: { sentences: 0, edits: 0 }, text: {} };
  for (const [key, entry] of byKind.gazette.concat(byKind.clean)) {
    const tasks = filterSemanticTasks(entry.pieces, entry.tasks, idx, { fuzzyMinFreq: policy });
    const out = applySemanticScores(entry.pieces, scoreList(key, tasks));
    const m = marks(out);
    const bucket = stats[entry.kind];
    bucket.chars += entry.chars;
    bucket.tasks += tasks.length;
    bucket.semantic += m.semantic;
    bucket.maybe += m.maybe;
    bucket.homophone += m.homophone;
  }
  for (const [key, entry] of byKind.asr) {
    const tasks = filterSemanticTasks(entry.pieces, entry.tasks, idx, { fuzzyMinFreq: policy });
    const out = applySemanticScores(entry.pieces, scoreList(key, tasks));
    stats.asr[key] = { tasks: tasks.length, edits: edits(norm(accepted(out)), norm(entry.reference)) };
  }
  for (const [key, entry] of byKind.ivod) {
    const tasks = filterSemanticTasks(entry.pieces, entry.tasks, idx, { fuzzyMinFreq: policy });
    const out = applySemanticScores(entry.pieces, scoreList(key, tasks));
    stats.ivod.sentences++;
    stats.ivod.edits += edits(norm(accepted(out)), norm(entry.reference));
  }
  for (const [key, entry] of byKind.text) {
    const tasks = filterSemanticTasks(entry.pieces, entry.tasks, idx, { fuzzyMinFreq: policy });
    const out = applySemanticScores(entry.pieces, scoreList(key, tasks));
    stats.text[key] = {
      tasks: tasks.length,
      suggestions: out.filter(p => p.text == null).map(p => `${p.kind}:${p.from}→${p.to}`),
    };
  }
  report.policies[policy] = stats;
}

// ---- 印出 ----
console.log('\n== 正確文字誤標（處／千字） ==');
for (const [kind, bucket] of [['gazette', report.policies[policies[0]].gazette], ['clean', report.policies[policies[0]].clean]]) {
  console.log(`\n${kind}（${bucket.chars} 字）`);
  for (const policy of policies) {
    const s = report.policies[policy][kind];
    const total = s.semantic + s.maybe + s.homophone;
    console.log(`  fuzzyMinFreq=${String(policy).padEnd(4)} tasks=${String(s.tasks).padStart(5)} semantic=${String(s.semantic).padStart(3)} maybe=${String(s.maybe).padStart(3)} homophone=${s.homophone} total/1k=${(total * 1000 / s.chars).toFixed(2)}`);
  }
}
if (report.policies[policies[0]].ivod.sentences) {
  console.log(`\n== IVOD ${report.policies[policies[0]].ivod.sentences} 句：編輯距離 ==`);
  for (const policy of policies) {
    const s = report.policies[policy].ivod;
    console.log(`  fuzzyMinFreq=${String(policy).padEnd(4)} edits=${s.edits}`);
  }
  const dictEdits = byKind.ivod.reduce((sum, [, entry]) => {
    const dict = findSuggestions(entry.text, rules, idx, false)
      .map(piece => (piece.kind === 'maybe' ? piece.from : (piece.text ?? piece.to))).join('');
    return sum + edits(norm(dict), norm(entry.reference));
  }, 0);
  console.log(`  字典基準（無 BERT）edits=${dictEdits}`);
}
console.log('\n== ASR：編輯距離 ==');
for (const [key, entry] of byKind.asr) {
  const line = policies.map(policy => `${policy}=${report.policies[policy].asr[key].edits}`).join(' ');
  const dict = findSuggestions(entry.text, rules, idx, false)
    .map(piece => (piece.kind === 'maybe' ? piece.from : (piece.text ?? piece.to))).join('');
  console.log(`  ${key.padEnd(26)} dict=${edits(norm(dict), norm(entry.reference))} ${line}`);
}
for (const [key, entry] of byKind.text) {
  console.log(`\n== 文字：${key} ==`);
  for (const policy of policies) {
    const s = report.policies[policy].text[key];
    console.log(`  fuzzyMinFreq=${policy} tasks=${s.tasks} suggestions=${s.suggestions.length}`);
  }
  const first = report.policies[policies[0]].text[key].suggestions;
  const last = report.policies[policies[policies.length - 1]].text[key].suggestions;
  const dropped = first.filter(item => !last.includes(item));
  if (dropped.length) console.log('  只在第一組出現的建議：' + dropped.slice(0, 10).join('、'));
}

const reportPath = path.join(outDir, 'report.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 1));
console.log(`\n報告：${reportPath}`);
