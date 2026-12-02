// 文字檢誤（proofread.html）：跟網站同一套修正（src/replace.js 精確替換 → src/homophone.js 同音字），
// 差別是不自動換，而是把文字切成 [{text}] 與 [{from,to,kind}] 片段，讓人逐條接受／略過。
import { buildIndex, correctHomophones } from './homophone.js';
import { parseRules } from './replace.js';

const CJK = /[一-鿿]+/g;

// 同音字：逐段中文跑修正器，跟原文逐字比，連續不同的字併成一條建議。
// ponytail: 同音詞跟原段一樣長才逐字比；長度不同（極少）就整段當一條建議
function homophonePieces(idx, text) {
  const out = [];
  let last = 0;
  const plain = s => { if (s) out.push({ text: s }); };
  for (const m of text.matchAll(CJK)) {
    const run = m[0];
    const fixed = correctHomophones(idx, run);
    if (fixed === run) continue;
    plain(text.slice(last, m.index));
    if (fixed.length !== run.length) out.push({ from: run, to: fixed, kind: 'homophone' });
    else {
      let i = 0;
      while (i < run.length) {
        let j = i;
        while (j < run.length && run[j] !== fixed[j]) j++;
        if (j > i) { out.push({ from: run.slice(i, j), to: fixed.slice(i, j), kind: 'homophone' }); i = j; continue; }
        while (j < run.length && run[j] === fixed[j]) j++;
        plain(run.slice(i, j));
        i = j;
      }
    }
    last = m.index + run.length;
  }
  plain(text.slice(last));
  return out;
}

// 先精確替換、再同音字（跟 src/app.js 的 fixHomophones 同順序）；替換到的片段不再跑同音字。
function findSuggestions(text, rules, idx) {
  const out = [];
  const rest = s => out.push(...(idx ? homophonePieces(idx, s) : s ? [{ text: s }] : []));
  let last = 0;
  if (rules) for (const m of text.matchAll(rules.re)) {
    const to = rules.map.get(m[0]) ?? rules.map.get(m[0].toLowerCase());
    if (!to || to === m[0]) continue;
    rest(text.slice(last, m.index));
    out.push({ from: m[0], to, kind: 'replace' });
    last = m.index + m[0].length;
  }
  rest(text.slice(last));
  return out;
}

const joinPieces = pieces => pieces.map(p => p.text ?? p.from).join('');

// 候選字：跟 s 讀音相同（不計聲調）的字或詞，詞頻高的在前；修正器挑的 first 排第一。
// ponytail: 單字要掃整張字表（約 1.5 萬字），只在點開建議時算一次，不必另建索引
const TONES = /[ˊˇˋ˙]/g;
function candidates(idx, s, first, limit = 6) {
  const chars = [...s];
  let keys = [''];
  for (const c of chars) {
    const rs = idx.chars.get(c);
    if (!rs) return first ? [first] : [];
    keys = keys.flatMap(k => rs.map(r => (k ? `${k} ` : '') + r.replace(TONES, ''))).slice(0, 32);
  }
  const found = new Set();
  if (chars.length === 1) {
    for (const [c, rs] of idx.chars) if (rs.some(r => keys.includes(r.replace(TONES, '')))) found.add(c);
  } else for (const k of keys) for (const w of idx.loose.get(k) || []) found.add(w);
  found.delete(s);
  found.delete(first);
  const rest = [...found].sort((a, b) => (idx.freq.get(b) || 0) - (idx.freq.get(a) || 0));
  return (first ? [first, ...rest] : rest).slice(0, limit);
}

export { findSuggestions, joinPieces, candidates };

if (typeof document !== 'undefined') {
  const $ = id => document.getElementById(id);
  const input = $('input'), view = $('view'), status = $('status'), pop = $('pop');
  let pieces = [];
  let current = -1;
  let dict = null;

  const text = url => fetch(url).then(r => { if (!r.ok) throw new Error(`${url} HTTP ${r.status}`); return r.text(); });
  const ready = Promise.all([text('dict/homophones.tsv'), text('dict/replacements.txt')])
    .then(([tsv, rules]) => ({ idx: buildIndex(tsv), rules: parseRules(rules) }));
  status.textContent = '載入字典中…';
  ready.then(d => { dict = d; status.textContent = '字典已載入'; $('check').disabled = false; },
    e => { status.textContent = `字典載入失敗：${e.message}`; });

  function render() {
    pop.hidden = true;
    view.replaceChildren(...pieces.map((p, i) => {
      if (p.text != null) return document.createTextNode(p.text);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `err ${p.kind}`;
      b.textContent = p.from;
      b.title = `建議：${p.to}`;
      b.setAttribute('aria-label', `${p.from}，建議改為 ${p.to}`);
      b.onclick = () => openPop(i, b);
      return b;
    }));
    const left = pieces.filter(p => p.text == null).length;
    status.textContent = left ? `${left} 個可能的錯字（點底線的字查看建議）` : '沒有待處理的建議';
    $('acceptAll').disabled = !left;
  }

  function openPop(i, anchor) {
    current = i;
    const p = pieces[i];
    $('popKind').textContent = p.kind === 'replace' ? '字典規則' : '同音字';
    const opts = p.kind === 'homophone' ? candidates(dict.idx, p.from, p.to) : [p.to];
    $('popCands').replaceChildren(...opts.map((w, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = w;
      if (!k) b.className = 'best';
      b.onclick = () => resolve(i, w);
      return b;
    }));
    const r = anchor.getBoundingClientRect();
    pop.style.top = `${r.bottom + scrollY + 4}px`;
    pop.hidden = false;
    pop.style.left = `${Math.max(4, Math.min(r.left, innerWidth - pop.offsetWidth - 4)) + scrollX}px`;
    $('popCands').firstChild.focus();
  }

  function resolve(i, value) {
    pieces[i] = { text: value };
    render();
    view.querySelector('.err')?.focus();
  }

  $('check').onclick = async () => {
    const { idx, rules } = await ready;
    pieces = findSuggestions(input.value, rules, idx);
    input.hidden = true; view.hidden = false; $('edit').hidden = false; $('check').hidden = true;
    render();
  };
  $('edit').onclick = () => {
    input.value = joinPieces(pieces);
    input.hidden = false; view.hidden = true; $('edit').hidden = true; $('check').hidden = false; pop.hidden = true;
    status.textContent = '';
  };
  $('popIgnore').onclick = () => resolve(current, pieces[current].from);
  $('acceptAll').onclick = () => { pieces = pieces.map(p => ({ text: p.text ?? p.to })); render(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') pop.hidden = true; });
  document.addEventListener('click', e => { if (!pop.contains(e.target) && !e.target.closest('.err')) pop.hidden = true; });

  const result = () => (view.hidden ? input.value : joinPieces(pieces));
  $('copy').onclick = () => navigator.clipboard.writeText(result()).then(() => { status.textContent = '已複製'; });
  $('download').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([result()], { type: 'text/plain;charset=utf-8' }));
    a.download = 'proofread.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('file').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    if (input.hidden) $('edit').onclick();
    input.value = await f.text();
    e.target.value = '';
  };

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW registration failed:', err));
}
