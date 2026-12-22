// 文字檢誤（src/proofread.js）：標示建議而不自動換；全部接受要等於網站的自動修正
// 跑法：node test_proofread.js
const assert = require('assert');
const fs = require('fs');

const { findSuggestions, joinPieces, candidates, contextWord, mergePieces, fuzzyPieces, collectSemanticTasks, applySemanticScores } = require('./src/proofread.js');
const { parseRules, applyRules } = require('./src/replace.js');
const { buildIndex, correctHomophones, fuzzyCandidates } = require('./src/homophone.js');
const { buildVocab, encode, buildMaskInput } = require('./src/bert-tokenizer.js');
const rules = parseRules(fs.readFileSync('./dict/replacements.txt', 'utf8'));
const idx = buildIndex(fs.readFileSync('./dict/homophones.tsv', 'utf8'));

const sugg = ps => ps.filter(p => p.text == null).map(p => `${p.kind}:${p.from}→${p.to}`);
const acceptAll = ps => ps.map(p => p.text ?? p.to).join('');

const s = '張景生說，多名立委執巡財政部長。';
const ps = findSuggestions(s, rules, idx);
assert.deepStrictEqual(sugg(ps), ['replace:張景生→張景森', 'homophone:執巡→質詢']);
assert.strictEqual(joinPieces(ps), s, '全部略過＝原文');
assert.strictEqual(acceptAll(ps), correctHomophones(idx, applyRules(rules, s)), '全部接受＝網站自動修正');

// 「可能」層：網站不會改的（天器）另外標成 maybe；關掉時不標；正確句子不標
assert.deepStrictEqual(sugg(findSuggestions('今天的天器很好', rules, idx)), []);
assert.deepStrictEqual(sugg(findSuggestions('今天的天器很好', rules, idx, true)), ['maybe:器→氣']);
assert.deepStrictEqual(sugg(findSuggestions(s, rules, idx, true)).slice(0, 2), ['replace:張景生→張景森', 'homophone:執巡→質詢']);
assert.deepStrictEqual(sugg(findSuggestions('今天天氣很好，我們去公園散步。', rules, idx, true)), []);
// 檢列（同音同調）網站不自動改（篩檢列入會撞），檢誤頁標成「可能」
assert.deepStrictEqual(sugg(findSuggestions('預算檢列一億', rules, idx, true)), ['maybe:檢→減']);

// 英數規則保留原文大小寫當 from
assert.deepStrictEqual(sugg(findSuggestions('所謂的Black Will呢', rules, null)), ['replace:Black Will→Blackwell']);
// 正確文字不標
assert.deepStrictEqual(sugg(findSuggestions('今天天氣很好，我們去公園散步。', rules, idx)), []);
assert.deepStrictEqual(findSuggestions('', rules, idx), []);

// 候選字：修正器挑的排第一，其餘同音（不計聲調）依詞頻；不含原字
assert.deepStrictEqual(candidates(idx, '執巡', '質詢'), ['質詢', '職訓']);
const one = candidates(idx, '情', '晴');
assert.strictEqual(one[0], '晴');
assert.ok(one.includes('請') && !one.includes('情') && one.length <= 6);
// 任選字（沒有首選）：同聲調加權、罕用字（詞頻 0：拫、鞎）不列
assert.deepStrictEqual(candidates(idx, '很', null), ['狠', '恨', '痕']);
// 前後文：能組成詞的候選優先；原字已成詞時 contextWord 給出那個詞（介面提示「很好」已是詞）
assert.strictEqual(candidates(idx, '巡', null, 6, '立委質', '財政')[0], '詢');
assert.strictEqual(candidates(idx, '執', null, 6, '立委', '詢財')[0], '質');
assert.strictEqual(candidates(idx, '器', null, 6, '天', '很好')[0], '氣');
assert.strictEqual(contextWord(idx, '很', '天氣', '好，'), '很好');
assert.strictEqual(contextWord(idx, '狠', '天氣', '好，'), '');
assert.deepStrictEqual(candidates(idx, 'Ｘ', 'Y'), ['Y'], '沒讀音的字只給原建議');

// mergePieces：相鄰純文字合併、空字串略過，確保跨已修正詞反白選字正常
assert.deepStrictEqual(
  mergePieces([{ text: '今天' }, { text: '天氣' }, { text: '' }, { from: '真豪', to: '真好', kind: 'homophone' }, { text: '啊' }]),
  [{ text: '今天天氣' }, { from: '真豪', to: '真好', kind: 'homophone' }, { text: '啊' }]
);

// 台灣近音候選（供 BERT 語意模式搭配）
assert.ok(fuzzyCandidates(idx, '吃境').includes('吃緊'), 'ㄥ/ㄣ 近音應找出吃緊');
assert.ok(fuzzyCandidates(idx, '之歉').includes('資遣'), 'ㄓ/ㄗ 近音應找出資遣');
const fz = fuzzyPieces(idx, '週轉吃境，');
const eat = fz.find(p => p.from === '吃境');
assert.ok(eat && eat.fuzzyCands.includes('吃緊'), 'fuzzyPieces 要帶著近音候選，collectSemanticTasks 不必重算');

// collectSemanticTasks + applySemanticScores：高信心升 semantic、低信心濾成純文字、replace 保留不動
const semText = '張景生說他們週轉吃境，今天天氣很好。';
const { pieces: semCands, tasks } = collectSemanticTasks(semText, rules, idx);
const eatTask = tasks.find(t => t.from === '吃境');
assert.ok(eatTask && eatTask.cands.includes('吃緊'), '語意任務應收集近音非詞吃境→吃緊');
const scored = applySemanticScores(semCands, [
  { id: eatTask.id, scores: { 吃境: -14.0, 吃緊: -7.0, 吃驚: -12.0 } },
]);
assert.deepStrictEqual(sugg(scored), ['replace:張景生→張景森', 'semantic:吃境→吃緊']);
assert.deepStrictEqual(scored.find(p => p.from === '吃境').cands.slice(0, 2), ['吃緊', '吃驚']);
// 若 BERT 判定原詞較合理，應濾掉誤標回復純文字
const filtered = applySemanticScores(semCands, [
  { id: eatTask.id, scores: { 吃境: -6.0, 吃緊: -12.0 } },
]);
assert.deepStrictEqual(sugg(filtered), ['replace:張景生→張景森']);

// 語意易混淆詞（confusion）：「隻有」「博士」本身是合法詞，只有高信心才標 semantic，低信心回歸純文字
const conf = collectSemanticTasks('這隻有問題，但官方博士這是謠言。', rules, idx);
const zhiTask = conf.tasks.find(t => t.from === '隻有');
const boTask = conf.tasks.find(t => t.from === '博士');
assert.ok(zhiTask && boTask, '語意任務應涵蓋合法易混淆詞隻有與博士');
const confScored = applySemanticScores(conf.pieces, [
  { id: zhiTask.id, scores: { 隻有: -5.0, 只有: -8.0 } },
  { id: boTask.id, scores: { 博士: -22.0, 駁斥: -12.0 } },
]);
assert.deepStrictEqual(sugg(confScored), ['semantic:博士→駁斥']);
// 城市→程式：只比對指定的正解，不混入同音詞（成事 會搶走正解、也會誤標「寫城市的故事」）；分數不夠就不動
const city = collectSemanticTasks('不用再去動城市了，這個城市很漂亮', rules, idx);
const cityTasks = city.tasks.filter(t => t.from === '城市');
assert.deepStrictEqual(cityTasks.map(t => t.cands), [['城市', '程式'], ['城市', '程式']]);
const cityOut = applySemanticScores(city.pieces, [
  { id: cityTasks[0].id, scores: { 城市: -18.0, 程式: -6.5 } },
  { id: cityTasks[1].id, scores: { 城市: -3.0, 程式: -7.0 } },
]);
assert.strictEqual(cityOut.map(p => p.text ?? p.to).join(''), '不用再去動程式了，這個城市很漂亮');

// 真檔的「錯=錯」保護規則（城次要=城次要）不能變成建議，城次 本身要有
assert.deepStrictEqual(findSuggestions('首都城次要道路，簡單的城次', rules, null).filter(p => p.text == null),
  [{ from: '城次', to: '程式', kind: 'replace' }]);

// 沒有語意候選時不應留下未經 BERT 複核的 fuzzy／confusion 建議
const noTasks = collectSemanticTasks('今天天氣很好，我們去公園散步。', rules, idx);
assert.deepStrictEqual(noTasks.tasks, []);
assert.strictEqual(joinPieces(applySemanticScores(noTasks.pieces, [])), '今天天氣很好，我們去公園散步。');

// fuzzy 任務的實驗性篩選（預設 0＝全部保留）：詞頻門檻與同片段次數上限
const fuzzyFroms = r => r.tasks.filter(t => r.pieces[t.id].kind === 'fuzzy').map(t => t.from);
const fuzzyText = '立法院第11屆第4會期';
// 預設 fuzzyMinFreq=40：屆第 的近音候選詞頻都不到 40，預設不會送 BERT
assert.deepStrictEqual(fuzzyFroms(collectSemanticTasks(fuzzyText, rules, idx)), []);
assert.deepStrictEqual(fuzzyFroms(collectSemanticTasks(fuzzyText, rules, idx, { fuzzyMinFreq: 0 })), ['屆第']);
assert.deepStrictEqual(fuzzyFroms(collectSemanticTasks(fuzzyText, rules, idx, { fuzzyMinFreq: 1e9 })), []);
assert.deepStrictEqual(fuzzyFroms(collectSemanticTasks(fuzzyText, rules, idx, { fuzzyMinFreq: 1 })), ['屆第']);
const fuzzyTwice = '第1屆第2屆第3屆';
const twice = collectSemanticTasks(fuzzyTwice, rules, idx, { fuzzyMinFreq: 0 });
assert.strictEqual(fuzzyFroms(twice).length, 2);
assert.strictEqual(fuzzyFroms(collectSemanticTasks(fuzzyTwice, rules, idx, { fuzzyMinFreq: 0, fuzzyPerFrom: 1 })).length, 1);
assert.strictEqual(joinPieces(collectSemanticTasks(fuzzyText, rules, idx, { fuzzyMinFreq: 1e9 }).pieces), fuzzyText);

// BERT WordPiece tokenizer
const miniVocab = buildVocab(['[PAD]', '[UNK]', '[CLS]', '[SEP]', '[MASK]', '多', '名', '立', '委', '財', '政', 'tv', '##bs'].join('\n'));
assert.deepStrictEqual(encode(miniVocab, '多名TVBS'), [5, 6, 11, 12]);
const mi = buildMaskInput(miniVocab, '多名立委', 2, '財政', 64);
assert.deepStrictEqual(mi.inputIds, [2, 5, 6, 7, 8, 4, 4, 9, 10, 3]);
assert.strictEqual(mi.maskPos, 5);

console.log('test_proofread ok');
