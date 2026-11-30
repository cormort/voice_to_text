// scripts/ivod_candidates.js 的擴詞邏輯：單字差異要擴成「兩邊前後文一致、正確那邊是字典詞」的最短視窗
// 跑法：node test_ivod_candidates.js
const assert = require('assert');
const { widen } = require('./scripts/ivod_candidates.js');

const words = new Set(['觀光署', '宜蘭', '張景森', '動支']);
const isWord = w => words.has(w);
const p = (hyp_left, wrong, hyp_right, ref_left, right, ref_right) => ({ hyp_left, wrong, hyp_right, ref_left, right, ref_right });

// 向左擴兩字：光【鼠】→ 觀光【署】
assert.deepStrictEqual(widen(p('說到觀光', '鼠', '而言', '說到觀光', '署', '而言'), isWord), { wrong: '觀光鼠', right: '觀光署' });
// 向左擴一字就夠，取最短
assert.deepStrictEqual(widen(p('需要做宜', '朗', '的高鐵', '需要做宜', '蘭', '的高鐵'), isWord), { wrong: '宜朗', right: '宜蘭' });
// 前後文兩邊不一致就不能擴（公報那邊多了字）
assert.strictEqual(widen(p('只能動', '知', '到一', '依法動', '支', '到一'), w => w === '法動支'), null);
// 錯的那串本身就是詞 → 不收（不是辨識錯，或會誤觸）
assert.strictEqual(widen(p('景', '生', '說', '景', '森', '說'), w => w === '景森' || w === '景生'), null);
// 擴不成字典詞
assert.strictEqual(widen(p('xx', '甲', 'yy', 'xx', '乙', 'yy'), isWord), null);

console.log('ivod candidates widen: 5 checks passed');
