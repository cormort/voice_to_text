// 文字檢誤（proofread.html）：跟網站同一套修正（src/replace.js 精確替換 → src/homophone.js 同音字），
// 差別是不自動換，而是把文字切成 [{text}] 與 [{from,to,kind}] 片段，讓人逐條接受／略過。
import { buildIndex, correctHomophones } from './homophone.js';
import { parseRules } from './replace.js';

const CJK = /[一-鿿]+/g;

// 同音字：逐段中文跑修正器，跟原文逐字比，連續不同的字併成一條建議。
// ponytail: 同音詞跟原段一樣長才逐字比；長度不同（極少）就整段當一條建議
function homophonePieces(idx, text, kind = 'homophone', change = undefined) {
  const out = [];
  let last = 0;
  const plain = s => { if (s) out.push({ text: s }); };
  for (const m of text.matchAll(CJK)) {
    const run = m[0];
    const fixed = correctHomophones(idx, run, change);
    if (fixed === run) continue;
    plain(text.slice(last, m.index));
    if (fixed.length !== run.length) out.push({ from: run, to: fixed, kind });
    else {
      let i = 0;
      while (i < run.length) {
        let j = i;
        while (j < run.length && run[j] !== fixed[j]) j++;
        if (j > i) { out.push({ from: run.slice(i, j), to: fixed.slice(i, j), kind }); i = j; continue; }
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
// maybe：另用較低的換字罰分再掃一次剩下的文字，多找到的標成「可能」（kind 'maybe'，不算進全部接受）。
// 公報 5,000 行實測（正確文字）：罰分 4 每千字誤標 3.4 處、才抓得到「天器→天氣」；5 是 1.5 處但抓不到。
const MAYBE_CHANGE = 4;
function findSuggestions(text, rules, idx, maybe = false) {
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
  if (!maybe || !idx) return out;
  return out.flatMap(p => (p.text != null ? homophonePieces(idx, p.text, 'maybe', MAYBE_CHANGE) : [p]));
}

const joinPieces = pieces => pieces.map(p => p.text ?? p.from).join('');

// 候選字：跟 s 讀音相同（不計聲調）的字或詞（McBopomofo 輸入法字典），像輸入法選字：
// 修正器挑的 first 排第一，其餘依詞頻（同聲調 ×20、能跟前後文組成詞 ×1000）；詞頻 0 的罕用字不列。
// ponytail: 單字要掃整張字表（約 1.5 萬字），只在點開建議時算一次，不必另建索引
const TONES = /[ˊˇˋ˙]/g;

// w 加上前後文能組成的最長字典詞（2–4 字、詞頻 > 0，保護詞不算），組不成回 ''
function contextWord(idx, w, before = '', after = '') {
  let best = '';
  for (let b = 0; b <= Math.min(3, before.length); b++) {
    for (let a = 0; a <= Math.min(3, after.length); a++) {
      const str = before.slice(before.length - b) + w + after.slice(0, a);
      if (str.length >= 2 && str.length <= 4 && str.length > best.length && idx.freq.get(str) > 0 && idx.words.has(str)) best = str;
    }
  }
  return best;
}

function candidates(idx, s, first, limit = 6, before = '', after = '') {
  const chars = [...s];
  let keys = [''];
  for (const c of chars) {
    const rs = idx.chars.get(c);
    if (!rs) return first ? [first] : [];
    keys = keys.flatMap(k => rs.map(r => (k ? `${k} ` : '') + r)).slice(0, 32);
  }
  const loose = keys.map(k => k.replace(TONES, ''));
  const found = new Map();   // 候選 → 是否同聲調
  if (chars.length === 1) {
    const looseSet = new Set(loose);
    const keySet = new Set(keys);
    for (const [c, rs] of idx.chars) for (const r of rs) {
      if (looseSet.has(r.replace(TONES, ''))) found.set(c, found.get(c) || keySet.has(r));
    }
  } else {
    for (const k of loose) for (const w of idx.loose.get(k) || []) found.set(w, false);
    for (const k of keys) for (const w of idx.exact.get(k) || []) found.set(w, true);
  }
  found.delete(s);
  found.delete(first);
  // 同聲調加權但不壓過常用很多的字；跟前後文成詞的優先（執→質，後面是詢）
  const rest = [...found.keys()]
    .filter(w => idx.freq.get(w) > 0)
    .map(w => [w, (idx.freq.get(w) || 0) * (found.get(w) ? 20 : 1) * (contextWord(idx, w, before, after).length > w.length ? 1000 : 1)])
    .sort((a, b) => b[1] - a[1])
    .map(([w]) => w);
  return (first ? [first, ...rest] : rest).slice(0, limit);
}

function mergePieces(ps) {
  const out = [];
  for (const p of ps) {
    if (p.text != null && out.length && out[out.length - 1].text != null) {
      out[out.length - 1] = { text: out[out.length - 1].text + p.text };
    } else if (p.text !== '') {
      out.push(p);
    }
  }
  return out;
}

export { findSuggestions, joinPieces, candidates, contextWord, mergePieces };

if (typeof document !== 'undefined') {
  const $ = id => document.getElementById(id);
  const input = $('input'), view = $('view'), status = $('status'), pop = $('pop');
  let pieces = [];
  let dict = null;
  const textIndex = new Map();   // 畫面上的純文字節點 → pieces 索引（選字用）

  const text = url => fetch(url).then(r => { if (!r.ok) throw new Error(`${url} HTTP ${r.status}`); return r.text(); });
  const ready = Promise.all([text('dict/homophones.tsv'), text('dict/replacements.txt')])
    .then(([tsv, rules]) => ({ idx: buildIndex(tsv), rules: parseRules(rules) }));
  status.textContent = '載入字典中…';
  // 從主畫面「送去檢誤」帶來的逐字稿（src/app.js 寫入）：讀一次就刪，字典好了自動檢查
  let handed = null;
  try {
    handed = localStorage.getItem('proofread-input');
    if (handed != null) localStorage.removeItem('proofread-input');
  } catch {}
  if (handed != null) input.value = handed;
  ready.then(d => { dict = d; status.textContent = '字典已載入'; $('check').disabled = false; if (handed) $('check').click(); },
    e => { status.textContent = `字典載入失敗：${e.message}`; });

  function render() {
    pop.hidden = true;
    textIndex.clear();
    view.replaceChildren(...pieces.map((p, i) => {
      if (p.text != null) { const t = document.createTextNode(p.text); textIndex.set(t, i); return t; }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `err ${p.kind}`;
      b.textContent = p.from;
      b.title = `建議：${p.to}`;
      b.setAttribute('aria-label', `${p.from}，建議改為 ${p.to}`);
      b.onclick = () => openPop(b.getBoundingClientRect(), { replace: '字典規則', homophone: '同音字', maybe: '可能是同音字' }[p.kind],
        p.kind !== 'replace' ? candidates(dict.idx, p.from, p.to, 6, neighbor(i - 1), neighbor(i + 1)) : [p.to], w => resolve(i, w), () => resolve(i, p.from));
      return b;
    }));
    const left = pieces.filter(p => p.text == null).length;
    status.textContent = `${left ? `${left} 個可能的錯字（點標色字詞查看建議）` : '沒有待處理的建議'}；選取任何 1–4 個中文字可看同音候選字`;
    $('acceptAll').disabled = !pieces.some(p => p.kind === 'replace' || p.kind === 'homophone');
  }

  let onIgnore = null;
  const neighbor = i => (pieces[i] ? pieces[i].text ?? pieces[i].from : '');
  function openPop(r, label, opts, pick, ignore) {
    $('popKind').textContent = opts.length ? label : `${label}：沒有同音候選`;
    onIgnore = ignore;
    $('popCands').replaceChildren(...opts.map((w, k) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = w;
      if (!k) b.className = 'best';
      b.onclick = () => pick(w);
      return b;
    }));
    pop.hidden = false;
    const h = pop.offsetHeight;
    const top = (r.bottom + h + 8 > innerHeight && r.top - h - 4 >= 0) ? r.top - h - 4 : r.bottom + 4;
    pop.style.top = `${top + scrollY}px`;
    pop.style.left = `${Math.max(4, Math.min(r.left, innerWidth - pop.offsetWidth - 4)) + scrollX}px`;
    ($('popCands').firstChild || $('popIgnore')).focus();
  }

  function resolve(i, value, focusNext = true) {
    const errBefore = pieces.slice(0, i).filter(p => p.text == null).length;
    pieces[i] = { text: value };
    pieces = mergePieces(pieces);
    render();
    if (!focusNext) return;
    const errs = view.querySelectorAll('.err');
    (errs[errBefore] || errs[errBefore - 1])?.focus();
  }

  $('check').onclick = async () => {
    const { idx, rules } = await ready;
    pieces = findSuggestions(input.value, rules, idx, $('maybe').checked);
    input.hidden = true; view.hidden = false; $('edit').hidden = false; $('check').hidden = true;
    render();
  };
  $('edit').onclick = () => {
    input.value = joinPieces(pieces);
    input.hidden = false; view.hidden = true; $('edit').hidden = true; $('check').hidden = false; pop.hidden = true;
    status.textContent = '';
  };
  $('popIgnore').onclick = () => onIgnore();

  // 任選一段字（同一段純文字內、1–4 個中文字）→ 列出同音候選字，選了就換掉那段
  function onSelect() {
    const sel = getSelection();
    if (sel.isCollapsed || sel.anchorNode !== sel.focusNode || !textIndex.has(sel.anchorNode)) return;
    const s = sel.toString();
    if (!/^[一-鿿]{1,4}$/.test(s)) return;
    const i = textIndex.get(sel.anchorNode);
    const start = Math.min(sel.anchorOffset, sel.focusOffset);
    const t = pieces[i].text;
    const before = neighbor(i - 1) + t.slice(0, start), after = t.slice(start + s.length) + neighbor(i + 1);
    const ok = contextWord(dict.idx, s, before, after);
    openPop(sel.getRangeAt(0).getBoundingClientRect(), ok ? `同音字（「${ok}」已是詞）` : '同音字',
      candidates(dict.idx, s, null, 6, before, after),
      w => resolve(i, t.slice(0, start) + w + t.slice(start + s.length), false), () => { pop.hidden = true; });
  }
  view.addEventListener('pointerup', () => setTimeout(onSelect));
  view.addEventListener('keyup', e => { if (e.shiftKey) onSelect(); });
  // 檢查結果畫面切換「多找可能的錯字」：用目前的文字（已接受的保留）重新檢查
  $('maybe').onchange = async () => {
    if (view.hidden) return;
    const { idx, rules } = await ready;
    pieces = findSuggestions(joinPieces(pieces), rules, idx, $('maybe').checked);
    render();
  };
  // 「可能」的不一起接受，留給人逐條看
  $('acceptAll').onclick = () => { pieces = mergePieces(pieces.map(p => (p.kind === 'maybe' ? p : { text: p.text ?? p.to }))); render(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') pop.hidden = true; });
  document.addEventListener('click', e => { if (!pop.contains(e.target) && !e.target.closest('.err') && getSelection().isCollapsed) pop.hidden = true; });

  const result = () => (view.hidden ? input.value : joinPieces(pieces));
  $('copy').onclick = () => navigator.clipboard.writeText(result()).then(
    () => { status.textContent = '已複製'; },
    () => { status.textContent = '複製失敗，請手動選取複製'; }
  );
  $('download').onclick = () => {
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([result()], { type: 'text/plain;charset=utf-8' }));
    a.href = url;
    a.download = 'proofread.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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
