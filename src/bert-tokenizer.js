// 輕量 BERT WordPiece tokenizer（對應 ckiplab/bert-base-chinese 的 vocab.txt，do_lower_case=True）。
// 不依賴 @huggingface/transformers，純 JS ~60 行，供 bert-worker.js 與 Node 測試共用。

const CJK_OR_PUNCT = /([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]|[^\s\w\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/g;

function buildVocab(vocabText) {
  const map = new Map();
  const lines = vocabText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== '') map.set(lines[i], i);
  }
  return {
    map,
    pad: map.get('[PAD]') ?? 0,
    unk: map.get('[UNK]') ?? 100,
    cls: map.get('[CLS]') ?? 101,
    sep: map.get('[SEP]') ?? 102,
    mask: map.get('[MASK]') ?? 103,
  };
}

function tokenizeWord(vocab, word) {
  if (vocab.map.has(word)) return [vocab.map.get(word)];
  if (word.length > 100) return [vocab.unk];
  const ids = [];
  let start = 0;
  while (start < word.length) {
    let end = word.length;
    let found = -1;
    while (start < end) {
      const sub = (start > 0 ? '##' : '') + word.slice(start, end);
      const id = vocab.map.get(sub);
      if (id !== undefined) { found = id; break; }
      end--;
    }
    if (found === -1) return [vocab.unk];
    ids.push(found);
    start = end;
  }
  return ids;
}

function encode(vocab, text) {
  if (!text) return [];
  const cleaned = text.toLowerCase().replace(CJK_OR_PUNCT, ' $1 ');
  const out = [];
  for (const tok of cleaned.split(/\s+/)) {
    if (!tok) continue;
    for (const id of tokenizeWord(vocab, tok)) out.push(id);
  }
  return out;
}

// 建出 [CLS] + left + [MASK]*maskLen + right + [SEP]；左右各截最多 halfCtx 個 token。
function buildMaskInput(vocab, leftText, maskLen, rightText, halfCtx = 64) {
  let l = encode(vocab, leftText);
  let r = encode(vocab, rightText);
  if (l.length > halfCtx) l = l.slice(l.length - halfCtx);
  if (r.length > halfCtx) r = r.slice(0, halfCtx);
  const inputIds = [vocab.cls, ...l, ...new Array(maskLen).fill(vocab.mask), ...r, vocab.sep];
  const maskPos = 1 + l.length;
  return { inputIds, maskPos };
}

export { buildVocab, encode, buildMaskInput };
