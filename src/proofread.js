// 文字檢誤（proofread.html）：跟網站同一套修正（src/replace.js 精確替換 → src/homophone.js 同音字），
// 差別是不自動換，而是把文字切成 [{text}] 與 [{from,to,kind}] 片段，讓人逐條接受／略過。
import { buildIndex, correctHomophones, fuzzyCandidates } from './homophone.js';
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

// 台灣近音非詞掃描（僅供語意模型複核使用）：
// 跳過已是字典詞（2–4 字）覆蓋的位置，對剩下的連續 2 字非詞找出近音候選（吃境→吃緊、之歉→資遣、廣山→廣三）。
function fuzzyPieces(idx, text) {
  const out = [];
  let last = 0;
  const plain = s => { if (s) out.push({ text: s }); };
  for (const m of text.matchAll(CJK)) {
    const run = m[0];
    const n = run.length;   // CJK regex 只含 BMP，字串索引與字數一致
    if (n < 2) continue;
    const covered = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      for (let len = Math.min(4, n - i); len >= 2; len--) {
        if (idx.words.has(run.slice(i, i + len))) {
          for (let k = i; k < i + len; k++) covered[k] = 1;
          break;
        }
      }
    }
    let pos = 0;
    let runOut = null;
    for (let i = 0; i + 1 < n; i++) {
      if (covered[i] || covered[i + 1]) continue;
      const w = run.slice(i, i + 2);
      const fc = fuzzyCandidates(idx, w, 6);
      if (!fc.length) continue;
      if (!runOut) { runOut = []; plain(text.slice(last, m.index)); }
      if (i > pos) runOut.push({ text: run.slice(pos, i) });
      // 把整份近音候選帶著走，collectSemanticTasks 就不必再算一次
      runOut.push({ from: w, to: fc[0], kind: 'fuzzy', fuzzyCands: fc });
      i++;
      pos = i + 1;
    }
    if (runOut) {
      if (pos < n) runOut.push({ text: run.slice(pos) });
      out.push(...runOut);
      last = m.index + run.length;
    }
  }
  plain(text.slice(last));
  return out;
}

// 語意易混淆詞表（僅供 BERT 語意模式使用）：
// 這些詞本身是合法詞或會跨詞誤觸，純字典不敢改（多數來自 eval/rejected-pairs.txt 與直播／IVOD 實測），
// 交由 BERT 依前後 64 字上下文判斷，既不拖慢推論又能抓出「博士→駁斥」「富人→婦人」「隻有→只有」等錯字。
const CONFUSION_MAP = new Map([
  ['隻有', ['只有']],
  ['隻要', ['只要']],
  ['隻是', ['只是']],
  ['博士', ['駁斥']],
  ['富人', ['婦人']],
  ['集合', ['稽核']],
  ['城市', ['程式']],
  ['屋裡', ['無理']],
  ['動圖', ['動土']],
  ['報道', ['報導']],
  ['官光', ['觀光']],
  ['書長', ['署長']],
  ['秘醫', ['密醫']],
  ['樁機', ['裝機']],
  ['核時', ['覈實']],
  ['公時', ['工時']],
  ['患人', ['換人']],
  ['控於', ['困於']],
  ['自安', ['資安']],
  ['用塞', ['壅塞']],
  ['增執', ['增資']],
  ['討漏', ['逃漏']],
  ['輸失', ['疏失']],
  ['調文', ['條文']],
  ['任列', ['認列']],
  ['照冊', ['造冊']],
  ['形事', ['刑事']],
  ['針痛', ['陣痛']],
  ['延但', ['延宕']],
  ['基欠', ['積欠']],
  ['接露', ['揭露']],
  ['知持', ['支持']],
  ['曠只', ['曠職']],
  ['喊庭', ['喊停']],
  ['和藥', ['火藥']],
  ['戰立', ['戰力']],
  ['次探', ['刺探']],
  ['德標', ['得標']],
  ['但然', ['當然']],
  ['爭候', ['徵候']],
  ['該念', ['概念']],
  ['時層', ['時程']],
  ['刪檢', ['刪減']],
  ['廉假', ['連假']],
  ['標彰', ['標章']],
  ['聯金', ['年金']],
  ['示辦', ['試辦']],
]);
const CONFUSION_RE = new RegExp([...CONFUSION_MAP.keys()].join('|'), 'g');

function confusionPieces(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(CONFUSION_RE)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    const cands = CONFUSION_MAP.get(m[0]);
    out.push({ from: m[0], to: cands[0], kind: 'confusion', cands });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

// 收集要送進 BERT 語意複核的候選片段：
// 1) 保留字典規則（replace）不動；
// 2) 以較寬鬆的 CHANGE=2 掃同音字（對應 docs/csc-wasm-eval.md 實測最佳折衷點）＋台灣近音非詞＋語意易混淆詞；
// 3) 每個候選片段附帶前後各 64 字語境與完整同音／近音候選清單。
const SEMANTIC_CHANGE = 2;
// fuzzy 任務的篩選（預設 fuzzyMinFreq=40；fuzzyPerFrom=0＝不限次數）：
//   fuzzyMinFreq：至少一個近音候選詞頻 ≥ N 才送 BERT；fuzzyPerFrom：同一個 2 字片段最多送 N 次。
// 2026-12 全量公報＋300 句 IVOD：40 少送約 30% 任務、已知修正不變；
// 100 少送約 40%、誤標更低，但會少 1 個已知修正。
const DEFAULT_FUZZY_MIN_FREQ = 40;
function filterSemanticTasks(pieces, tasks, idx, { fuzzyMinFreq = 0, fuzzyPerFrom = 0 } = {}) {
  if (!fuzzyMinFreq && !fuzzyPerFrom) return tasks;
  const fuzzySeen = new Map();
  return tasks.filter(task => {
    const p = pieces[task.id];
    if (p.kind !== 'fuzzy') return true;
    if (fuzzyMinFreq > 0) {
      const best = Math.max(0, ...(p.fuzzyCands || []).map(w => idx.freq.get(w) || 0));
      if (best < fuzzyMinFreq) return false;
    }
    if (fuzzyPerFrom > 0) {
      const n = fuzzySeen.get(p.from) || 0;
      if (n >= fuzzyPerFrom) return false;
      fuzzySeen.set(p.from, n + 1);
    }
    return true;
  });
}

function collectSemanticTasks(text, rules, idx, { fuzzyMinFreq = DEFAULT_FUZZY_MIN_FREQ, fuzzyPerFrom = 0 } = {}) {
  const base = findSuggestions(text, rules, idx, false);
  const wide = base.flatMap(p => (p.text != null ? homophonePieces(idx, p.text, 'maybe', SEMANTIC_CHANGE) : [p]));
  const fuzzy = wide.flatMap(p => (p.text != null ? fuzzyPieces(idx, p.text) : [p]));
  const candPieces = fuzzy.flatMap(p => (p.text != null ? confusionPieces(p.text) : [p]));

  const texts = candPieces.map(p => p.text ?? p.from);
  const tasks = [];
  for (let i = 0; i < candPieces.length; i++) {
    const p = candPieces[i];
    if (p.text != null || p.kind === 'replace') continue;
    let left = '';
    for (let j = i - 1; j >= 0 && left.length < 64; j--) left = texts[j] + left;
    if (left.length > 64) left = left.slice(left.length - 64);
    let right = '';
    for (let j = i + 1; j < texts.length && right.length < 64; j++) right += texts[j];
    if (right.length > 64) right = right.slice(0, 64);

    const ln = [...p.from].length;
    const seen = new Set([p.from]);
    const cands = [p.from];
    const addCand = w => {
      if (!w || seen.has(w) || [...w].length !== ln) return;
      seen.add(w);
      cands.push(w);
    };
    addCand(p.to);
    if (p.cands) for (const w of p.cands) addCand(w);
    // 易混淆詞只比對指定的正解：原詞是合法詞，再加同音候選只會多出誤標（寫城市→寫成事）
    if (p.kind !== 'confusion') {
      for (const w of candidates(idx, p.from, p.to, 8, left, right)) addCand(w);
      for (const w of p.fuzzyCands || fuzzyCandidates(idx, p.from, 6)) addCand(w);
    }
    if (cands.length > 1) tasks.push({ id: i, left, from: p.from, right, cands: cands.slice(0, 12) });
  }
  return { pieces: candPieces, tasks: filterSemanticTasks(candPieces, tasks, idx, { fuzzyMinFreq, fuzzyPerFrom }) };
}

// 依 BERT 對數機率差（logP(best) - logP(orig)）重排候選、升級高信心建議、濾掉誤標。
// 門檻依據 docs/csc-wasm-eval.md 全公報實測：semanticDiff=6（誤標 1.30 處/千字）、maybeDiff=2（2.58 處/千字）。
// confusion（原本就是合法詞）必須達 semanticDiff 才標出，避免在大量合法詞上產生誤標。
function applySemanticScores(candPieces, scoreList, { semanticDiff = 6, maybeDiff = 2 } = {}) {
  const scoreMap = new Map(scoreList.map(r => [r.id, r.scores]));
  const out = candPieces.map((p, i) => {
    if (p.text != null || p.kind === 'replace') return p;
    const sc = scoreMap.get(i);
    if (!sc || sc[p.from] == null) return (p.kind === 'fuzzy' || p.kind === 'confusion') ? { text: p.from } : p;
    const origSc = sc[p.from];
    const ranked = Object.keys(sc).filter(c => c !== p.from).sort((a, b) => sc[b] - sc[a]);
    if (!ranked.length) return { text: p.from };
    const best = ranked[0];
    const diff = sc[best] - origSc;
    if (diff >= semanticDiff) return { from: p.from, to: best, kind: 'semantic', cands: ranked.slice(0, 6) };
    if (p.kind === 'homophone' && diff >= 0) return { from: p.from, to: best, kind: 'homophone', cands: ranked.slice(0, 6) };
    if (p.kind !== 'confusion' && diff >= maybeDiff) return { from: p.from, to: best, kind: 'maybe', cands: ranked.slice(0, 6) };
    return { text: p.from };
  });
  return mergePieces(out);
}

export { findSuggestions, joinPieces, candidates, contextWord, mergePieces, fuzzyPieces, filterSemanticTasks, collectSemanticTasks, applySemanticScores };

if (typeof document !== 'undefined') {
  const $ = id => document.getElementById(id);
  const input = $('input'), view = $('view'), status = $('status'), pop = $('pop');
  let pieces = [];
  let viewEpoch = 0;   // 每次換掉 pieces 就 +1；BERT 載入／分析回來時若已換過就不覆蓋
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
  ready.then(d => {
    dict = d;
    status.textContent = '字典已載入';
    $('check').disabled = false;
    $('semantic').disabled = false;
    if (handed) $('check').click();
  }, e => { status.textContent = `字典載入失敗：${e.message}`; });

  function render() {
    pop.hidden = true;
    textIndex.clear();
    const kindLabels = { replace: '字典規則', homophone: '同音字', semantic: '語意建議（BERT）', maybe: '可能是錯字' };
    view.replaceChildren(...pieces.map((p, i) => {
      if (p.text != null) { const t = document.createTextNode(p.text); textIndex.set(t, i); return t; }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `err ${p.kind}`;
      b.textContent = p.from;
      b.title = `建議：${p.to}`;
      b.setAttribute('aria-label', `${p.from}，建議改為 ${p.to}`);
      b.onclick = () => {
        const opts = p.kind === 'replace' ? [p.to]
          : (p.cands?.length ? p.cands : candidates(dict.idx, p.from, p.to, 6, neighbor(i - 1), neighbor(i + 1)));
        openPop(b.getBoundingClientRect(), kindLabels[p.kind] || '建議', opts, w => resolve(i, w), () => resolve(i, p.from));
      };
      return b;
    }));
    const left = pieces.filter(p => p.text == null).length;
    status.textContent = `${left ? `${left} 個可能的錯字（點標色字詞查看建議）` : '沒有待處理的建議'}；選取任何 1–4 個中文字可看同音候選字`;
    $('acceptAll').disabled = !pieces.some(p => p.kind === 'replace' || p.kind === 'homophone' || p.kind === 'semantic');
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
    viewEpoch++;
    const errBefore = pieces.slice(0, i).filter(p => p.text == null).length;
    pieces[i] = { text: value };
    pieces = mergePieces(pieces);
    render();
    if (!focusNext) return;
    const errs = view.querySelectorAll('.err');
    (errs[errBefore] || errs[errBefore - 1])?.focus();
  }

  let bertWorker = null;
  let bertReady = false;
  let bertLoadPromise = null;
  let pendingLoad = null;   // 正在等 ready 的載入；worker 掛掉時要 reject，否則按鈕會永遠等下去
  let bertJobSeq = 0;
  let activeBertJob = 0;
  let pendingScore = null;

  function resolveBertUrl() {
    const raw = new URLSearchParams(location.search).get('bertUrl');
    if (!raw) return null;
    try {
      const u = new URL(raw, location.href);
      if (u.protocol === 'https:' || u.origin === location.origin) return u.href;
    } catch {}
    return null;
  }

  // 預設 fuzzyMinFreq=40、fuzzyPerFrom=0；可用 ?fuzzyMinFreq=0 關閉、?fuzzyPerFrom=N 限次數
  function semanticTaskOptions() {
    const q = new URLSearchParams(location.search);
    const num = (key, fallback) => {
      const raw = q.get(key);
      return raw == null || raw === '' ? fallback : Math.max(0, Math.floor(Number(raw) || 0));
    };
    return {
      fuzzyMinFreq: num('fuzzyMinFreq', DEFAULT_FUZZY_MIN_FREQ),
      fuzzyPerFrom: num('fuzzyPerFrom', 0),
    };
  }

  function ensureBertWorker() {
    if (bertWorker) return bertWorker;
    bertWorker = new Worker('bert-worker.js', { type: 'module' });
    bertWorker.onerror = e => {
      const msg = e.message || '語意模型 worker 載入失敗（請檢查網路或改用「匯入 BERT」）';
      status.textContent = msg;
      $('semantic').disabled = false;
      // worker 發生未捕捉錯誤（例如 CDN 的 module 載入失敗）就廢棄它：
      // 只 reject pendingScore 的話，loadBertModel() 還在等一個永遠不會來的 ready，按鈕會卡死。
      if (pendingScore) { const { reject } = pendingScore; pendingScore = null; activeBertJob = 0; reject(new Error(msg)); }
      if (pendingLoad) { const { reject } = pendingLoad; pendingLoad = null; reject(new Error(msg)); }
      bertReady = false;
      bertLoadPromise = null;
      try { bertWorker.terminate(); } catch {}
      bertWorker = null;
    };
    bertWorker.onmessage = e => {
      const msg = e.data || {};
      if (msg.type === 'progress') {
        if (msg.phase === 'download') {
          const mb = (msg.loaded / 1e6).toFixed(1);
          const pct = msg.total ? `（${Math.round((msg.loaded / msg.total) * 100)}%）` : '';
          status.textContent = msg.cached ? '從本機快取載入 BERT 模型…' : `下載 BERT 模型：${mb} MB${pct}`;
        } else if (msg.phase === 'init') {
          status.textContent = msg.message || '初始化語意模型…';
        } else if (msg.phase === 'score' && msg.jobId === activeBertJob) {
          status.textContent = `語意分析中 ${msg.done} / ${msg.total}…`;
        }
      } else if (msg.type === 'result' && pendingScore && msg.jobId === pendingScore.jobId) {
        const { resolve } = pendingScore;
        pendingScore = null;
        resolve(msg.scores);
      } else if (msg.type === 'cancelled' && pendingScore && msg.jobId === pendingScore.jobId) {
        const { resolve } = pendingScore;
        pendingScore = null;
        resolve(null);
      } else if (msg.type === 'error' && msg.phase === 'score' && pendingScore && msg.jobId === pendingScore.jobId) {
        const { reject } = pendingScore;
        pendingScore = null;
        reject(new Error(msg.message));
      }
    };
    return bertWorker;
  }

  function loadBertModel() {
    if (bertReady) return Promise.resolve();
    if (bertLoadPromise) return bertLoadPromise;
    const w = ensureBertWorker();
    bertLoadPromise = new Promise((res, rej) => {
      const entry = { reject: rej };
      pendingLoad = entry;
      const onMsg = e => {
        const msg = e.data || {};
        if (msg.type === 'ready') {
          w.removeEventListener('message', onMsg);
          if (pendingLoad === entry) pendingLoad = null;
          bertReady = true;
          res(msg);
        } else if (msg.type === 'error' && (msg.phase === 'load' || msg.phase === 'import')) {
          w.removeEventListener('message', onMsg);
          if (pendingLoad === entry) pendingLoad = null;
          bertLoadPromise = null;
          rej(new Error(msg.message));
        }
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ type: 'load', baseUrl: resolveBertUrl() });
    });
    return bertLoadPromise;
  }

  function cancelBertJob() {
    if (activeBertJob && bertWorker) {
      bertWorker.postMessage({ type: 'cancel', jobId: activeBertJob });
      activeBertJob = 0;
    }
  }

  $('semantic').onclick = async () => {
    const btn = $('semantic');
    btn.disabled = true;
    const epoch = ++viewEpoch;
    try {
      const { idx, rules } = await ready;
      let srcText = view.hidden ? input.value : joinPieces(pieces);
      if (!srcText.trim()) { status.textContent = '請先貼上要檢查的文字'; return; }
      await loadBertModel();
      // 下載模型期間使用者可能已按「檢查」／「回到編輯」；不要用舊文字覆蓋新畫面
      if (epoch !== viewEpoch) return;
      srcText = view.hidden ? input.value : joinPieces(pieces);
      if (!srcText.trim()) { status.textContent = '請先貼上要檢查的文字'; return; }
      // 先讓「分析候選片段…」畫出來，再做同步的候選收集（長逐字稿可能幾百毫秒）
      status.textContent = '分析候選片段…';
      await new Promise(r => setTimeout(r, 0));
      const { pieces: candPieces, tasks } = collectSemanticTasks(srcText, rules, idx, semanticTaskOptions());
      input.hidden = true; view.hidden = false; $('edit').hidden = false; $('check').hidden = true;
      if (!tasks.length) {
        pieces = applySemanticScores(candPieces, []);
        render();
        return;
      }
      cancelBertJob();
      const jobId = ++bertJobSeq;
      activeBertJob = jobId;
      status.textContent = `語意分析中 0 / ${tasks.length}…`;
      const scores = await new Promise((res, rej) => {
        pendingScore = { jobId, resolve: res, reject: rej };
        ensureBertWorker().postMessage({ type: 'score', jobId, tasks });
      });
      if (!scores || epoch !== viewEpoch || activeBertJob !== jobId) {
        if (activeBertJob === jobId) activeBertJob = 0;
        return;
      }
      activeBertJob = 0;
      pieces = applySemanticScores(candPieces, scores);
      render();
    } catch (err) {
      status.textContent = `語意檢誤失敗：${err.message}（可使用「匯入 BERT」載入本機 model_int8.onnx 與 vocab.txt）`;
    } finally {
      btn.disabled = false;
    }
  };

  $('bertFiles').onchange = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    const onnx = files.find(f => f.name.endsWith('.onnx'));
    const vocab = files.find(f => f.name.endsWith('.txt'));
    if (!onnx || !vocab) {
      status.textContent = '請同時選取 model_int8.onnx 與 vocab.txt 兩個檔案';
      return;
    }
    const btn = $('semantic');
    btn.disabled = true;
    status.textContent = '正在讀取並快取本機 BERT 模型…';
    try {
      const [modelBuf, vocabText] = await Promise.all([onnx.arrayBuffer(), vocab.text()]);
      const w = ensureBertWorker();
      bertReady = false;
      bertLoadPromise = new Promise((res, rej) => {
        const entry = { reject: rej };
        pendingLoad = entry;
        const onMsg = ev => {
          const msg = ev.data || {};
          if (msg.type === 'ready') {
            w.removeEventListener('message', onMsg);
            if (pendingLoad === entry) pendingLoad = null;
            bertReady = true;
            res(msg);
          } else if (msg.type === 'error' && msg.phase === 'import') {
            w.removeEventListener('message', onMsg);
            if (pendingLoad === entry) pendingLoad = null;
            bertLoadPromise = null;
            rej(new Error(msg.message));
          }
        };
        w.addEventListener('message', onMsg);
        w.postMessage({ type: 'import', modelBuf, vocabText }, [modelBuf]);
      });
      await bertLoadPromise;
      status.textContent = '已匯入並快取本機 BERT 模型，可點「語意檢誤（BERT）」開始分析';
    } catch (err) {
      status.textContent = `匯入 BERT 模型失敗：${err.message}`;
    } finally {
      btn.disabled = false;
    }
  };

  $('check').onclick = async () => {
    cancelBertJob();
    viewEpoch++;
    const { idx, rules } = await ready;
    pieces = findSuggestions(input.value, rules, idx, $('maybe').checked);
    input.hidden = true; view.hidden = false; $('edit').hidden = false; $('check').hidden = true;
    render();
  };
  $('edit').onclick = () => {
    cancelBertJob();
    viewEpoch++;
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
    cancelBertJob();
    viewEpoch++;
    const { idx, rules } = await ready;
    pieces = findSuggestions(joinPieces(pieces), rules, idx, $('maybe').checked);
    render();
  };
  // 「可能」的不一起接受，留給人逐條看
  $('acceptAll').onclick = () => {
    viewEpoch++;
    pieces = mergePieces(pieces.map(p => (p.kind === 'maybe' ? p : { text: p.text ?? p.to })));
    render();
  };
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
