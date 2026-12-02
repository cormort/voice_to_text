// 同音字自動修正：辨識出來的中文，把「不是詞」的 2–4 字片段換成讀音相同的常用詞。
// 做法是對每一串中文字做 unigram Viterbi：每一段可以「保留原字」或「換成同音詞」，
// 分數是詞頻的對數，換字要付 CHANGE 罰分、只同音不同調再加 TONE 罰分。
//
// 參數是實測挑的（scratchpad 的評估：Whisper base 雜訊語音 ~500 字 + 本 repo 文件 1,496 句正確中文）：
//   CHANGE 4  → 修掉 11–12 個錯，但正確句子被改壞 48–67 句（轉寫→撰寫、一鍵→一件 這種）
//   CHANGE 7  → 修掉 6–7 個錯（質詢、多雲到晴、單位…），正確句子 0 句被改壞
//   CHANGE 10 → 幾乎不改
// 改壞正確文字比漏修更糟，所以取 7。字典沒收的新詞（轉寫、重試）是誤改的主因。
//
// 2026-12 用立法院公報（2.4 萬行正確文字）重新量：CHANGE 7 會改壞 2.8% 的行 —— 委員名字（郭委員「昱晴」→籲請、
// 「正鈐」→掙錢）、臺美→太美、堰塞→顏色。對策不是調高門檻（門檻 9／11 把真正的修正砍掉一半以上），
// 而是「保護詞」：dict/keep-words.txt 列出在公報裡出現、但修正器會誤改的字串（scripts/build_keep_words.js 產生），
// 合併進字典時讀音留空、詞頻 0 —— 只讓它們被認成「是詞、不要動」，不會變成被換進去的候選。
// 留出一半公報實測：誤改 318 → 107 行，IVOD 逐字稿的同音修正收穫 +90 → +97 字。
//
// 字典 dict/homophones.tsv 由 scripts/build_homophones.py 從 McBopomofo（MIT）產生。

const KEEP = 3;
const CHANGE = 7;
const TONE = 3;
const MAX_WORD = 4;
const MAX_COMBOS = 32;
const TONES = /[ˊˇˋ˙]/g;
const CJK = /[一-鿿]+/g;

const toneless = syl => syl.map(s => s.replace(TONES, '')).join(' ');

// tsv：字或詞<TAB>讀音（音節空白分、多讀音 ; 分）<TAB>次數
function buildIndex(tsv) {
  const chars = new Map();   // 字 → [讀音]
  const looseChars = new Map();   // 字 → [去聲調讀音]（與 chars 同序；掃描時不必重複去聲調）
  const words = new Set();
  const exact = new Map();   // 讀音 → [詞]
  const loose = new Map();   // 去聲調讀音 → [詞]
  const freq = new Map();
  let total = 0;
  const add = (map, key, w) => { const list = map.get(key); if (list) list.push(w); else map.set(key, [w]); };

  for (const line of tsv.split('\n')) {
    if (!line || line[0] === '#') continue;
    const [w, rs, n] = line.split('\t');
    const count = +n || 0;
    total += count;
    // 保護詞（讀音留空）：只認成詞、不當替換候選。台／臺兩種寫法都認，避免逐字稿或公報寫法不同就失去保護
    if (!rs) {
      for (const v of new Set([w, w.replaceAll('台', '臺'), w.replaceAll('臺', '台')])) words.add(v);
      continue;
    }
    if (w.length === 1) {
      const rsArr = rs.split(';');
      chars.set(w, rsArr);
      looseChars.set(w, rsArr.map(r => r.replace(TONES, '')));
      freq.set(w, count);
      continue;
    }
    // McBopomofo 多收「台」；逐字稿經 OpenCC 臺灣化後是「臺」，兩種都要認得，否則臺北會被改成台北
    for (const v of new Set([w, w.replaceAll('台', '臺')])) {
      words.add(v);
      freq.set(v, Math.max(freq.get(v) || 0, count));
      for (const r of rs.split(';')) {
        const syl = r.split(' ');
        add(exact, syl.join(' '), v);
        add(loose, toneless(syl), v);
      }
    }
  }
  return { chars, looseChars, words, exact, loose, freq, total };
}

function logp(idx, w) {
  return Math.log(((idx.freq.get(w) || 0) + 0.5) / idx.total);
}

// 一段字的所有讀音組合（多音字展開，最多 MAX_COMBOS 種）。給近音候選（fuzzyCandidates）用；
// 自動修正的熱路徑改成逐字接組合，不會走這裡。
function readingsOf(idx, s) {
  let combos = [[]];
  for (const c of s) {
    const rs = idx.chars.get(c);
    if (!rs) return [];
    const next = [];
    for (const prefix of combos) for (const r of rs) {
      if (next.length >= MAX_COMBOS) break;
      next.push([...prefix, r]);
    }
    combos = next;
  }
  return combos;
}

// 一個起點 i 往右掃到 i+MAX_WORD：讀音組合逐字接上去（最多 MAX_COMBOS 種），不必為每個長度
// 重算整個片段。分數、候選順序（先 exact 後 loose）、同分時誰先寫入都跟原本一樣。
function correctRun(idx, t, change) {
  const n = t.length;
  const best = new Float64Array(n + 1).fill(-Infinity);
  const from = new Int32Array(n + 1);
  const chosen = new Array(n + 1);
  const cands = new Map();   // 同一段內重用，省下每個片段一個 Map
  best[0] = 0;

  for (let i = 0; i < n; i++) {
    const base = best[i];
    if (base === -Infinity) continue;
    // 單字：只能保留原字（同音單字替換太容易誤改）
    {
      const s = t[i];
      const v = base + logp(idx, s);
      if (v > best[i + 1]) { best[i + 1] = v; from[i + 1] = i; chosen[i + 1] = s; }
    }
    // i..j-1 的讀音組合；遇到字典沒收的字就整段不再產生替換候選
    let keys = null;
    let looseKeys = null;
    const first = idx.chars.get(t[i]);
    if (first) { keys = first; looseKeys = idx.looseChars.get(t[i]); }
    for (let j = i + 2, end = Math.min(n, i + MAX_WORD); j <= end; j++) {
      const s = t.slice(i, j);
      if (keys) {
        const rs = idx.chars.get(t[j - 1]);
        if (rs) {
          const ls = idx.looseChars.get(t[j - 1]);
          const next = [];
          const nextLoose = [];
          outer: for (let q = 0; q < keys.length; q++) {
            for (let r = 0; r < rs.length; r++) {
              if (next.length >= MAX_COMBOS) break outer;
              next.push(`${keys[q]} ${rs[r]}`);
              nextLoose.push(`${looseKeys[q]} ${ls[r]}`);
            }
          }
          keys = next;
          looseKeys = nextLoose;
        } else {
          keys = looseKeys = null;
        }
      }
      // 字典詞（含保護詞）整段保留；是詞的片段不產生替換候選
      if (idx.words.has(s)) {
        const v = base + logp(idx, s) + KEEP;
        if (v > best[j]) { best[j] = v; from[j] = i; chosen[j] = s; }
        continue;
      }
      if (!keys) continue;
      cands.clear();
      for (let q = 0; q < keys.length; q++) {
        const exact = idx.exact.get(keys[q]);
        if (exact) for (const w of exact) cands.set(w, 0);
        const loose = idx.loose.get(looseKeys[q]);
        if (loose) for (const w of loose) if (!cands.has(w)) cands.set(w, -TONE);
      }
      for (const [w, penalty] of cands) {
        const v = base + logp(idx, w) + penalty - change;
        if (v > best[j]) { best[j] = v; from[j] = i; chosen[j] = w; }
      }
    }
  }

  const out = [];
  for (let j = n; j > 0; j = from[j]) out.push(chosen[j]);
  return out.reverse().join('');
}

// change：換字罰分。App 自動修正用預設 CHANGE；文字檢誤頁（人工逐條決定）另用較低的值多找一些「可能」的錯
function correctHomophones(idx, text, change = CHANGE) {
  if (!idx || !text) return text;
  return text.replace(CJK, run => correctRun(idx, run, change));
}

// 台灣常見近音歸併（僅供語意模型 BERT 搭配使用，避免純字典誤改）：
// 捲舌/平舌（ㄓㄔㄕ→ㄗㄘㄙ）、前後鼻音（ㄥ→ㄣ）、ㄋ/ㄌ、ㄈ/ㄏ，並去聲調。
const FUZZY_MAP = { ㄓ: 'ㄗ', ㄔ: 'ㄘ', ㄕ: 'ㄙ', ㄥ: 'ㄣ', ㄌ: 'ㄋ', ㄈ: 'ㄏ' };
const FUZZY_RE = /[ㄓㄔㄕㄥㄌㄈ]/g;
const fuzzyKey = syl => syl.map(s => s.replace(TONES, '').replace(FUZZY_RE, ch => FUZZY_MAP[ch])).join(' ');

function ensureFuzzy(idx) {
  if (idx.fuzzy) return idx.fuzzy;
  const fuzzy = new Map();
  const add = (key, w) => { const list = fuzzy.get(key); if (list) list.push(w); else fuzzy.set(key, [w]); };
  for (const [k, ws] of idx.loose) {
    const fk = k.replace(FUZZY_RE, ch => FUZZY_MAP[ch]);
    for (const w of ws) add(fk, w);
  }
  idx.fuzzy = fuzzy;
  return fuzzy;
}

// 找出與 s 近音的字典詞（長度相同、詞頻 > 0），依詞頻排序，最多 limit 個。
function fuzzyCandidates(idx, s, limit = 8) {
  const fuzzy = ensureFuzzy(idx);
  const seen = new Set([s]);
  const out = [];
  for (const syl of readingsOf(idx, s)) {
    for (const w of fuzzy.get(fuzzyKey(syl)) || []) {
      if (w.length !== s.length || seen.has(w) || !(idx.freq.get(w) > 0)) continue;
      seen.add(w);
      out.push(w);
    }
  }
  return out.sort((a, b) => (idx.freq.get(b) || 0) - (idx.freq.get(a) || 0)).slice(0, limit);
}

export { buildIndex, correctHomophones, readingsOf, fuzzyKey, fuzzyCandidates };
