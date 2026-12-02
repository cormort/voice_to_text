// 文字檢誤（src/proofread.js）：標示建議而不自動換；全部接受要等於網站的自動修正
// 跑法：node test_proofread.js
const assert = require('assert');
const fs = require('fs');

const { findSuggestions, joinPieces } = require('./src/proofread.js');
const { parseRules, applyRules } = require('./src/replace.js');
const { buildIndex, correctHomophones } = require('./src/homophone.js');
const rules = parseRules(fs.readFileSync('./dict/replacements.txt', 'utf8'));
const idx = buildIndex(fs.readFileSync('./dict/homophones.tsv', 'utf8'));

const sugg = ps => ps.filter(p => p.text == null).map(p => `${p.kind}:${p.from}→${p.to}`);
const acceptAll = ps => ps.map(p => p.text ?? p.to).join('');

const s = '張景生說，多名立委執巡財政部長。';
const ps = findSuggestions(s, rules, idx);
assert.deepStrictEqual(sugg(ps), ['replace:張景生→張景森', 'homophone:執巡→質詢']);
assert.strictEqual(joinPieces(ps), s, '全部略過＝原文');
assert.strictEqual(acceptAll(ps), correctHomophones(idx, applyRules(rules, s)), '全部接受＝網站自動修正');

// 英數規則保留原文大小寫當 from
assert.deepStrictEqual(sugg(findSuggestions('所謂的Black Will呢', rules, null)), ['replace:Black Will→Blackwell']);
// 正確文字不標
assert.deepStrictEqual(sugg(findSuggestions('今天天氣很好，我們去公園散步。', rules, idx)), []);
assert.deepStrictEqual(findSuggestions('', rules, idx), []);

console.log('test_proofread ok');
