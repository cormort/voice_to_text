// 同音字自動修正（src/homophone.js）＋真字典 dict/homophones.tsv
// 跑法：node test_homophone.js
const assert = require('assert');
const fs = require('fs');

const { buildIndex, correctHomophones } = require('./src/homophone.js');
const idx = buildIndex(fs.readFileSync('./dict/homophones.tsv', 'utf8'));

// Whisper base 在雜訊語音上真的寫出來的錯字（scratchpad 評估集）
const fixes = [
  ['多名立委執巡財政部長', '多名立委質詢財政部長'],
  ['中南部地區則是多雲到情', '中南部地區則是多雲到晴'],
  // 社福是 dict/extra-words.txt 補的（McBopomofo 只收「社會福利」）
  ['最後遊舍福丹尾提供', '最後遊社福單位提供'],
  ['最後由舍福單位提供', '最後由社福單位提供'],
  // 立委、首長、機關簡稱是 dict/extra-ly.txt 補的（scripts/build_ly_terms.py）
  ['委員王定與質詢', '委員王定宇質詢'],
  ['院長卓榮太今天', '院長卓榮泰今天'],
  ['金管匯主委', '金管會主委'],
  ['唱進臺北大具但', '唱進臺北大巨蛋'],
  // 主決議、減列是 dict/extra-words.txt 補的（McBopomofo 只收「決議」、沒有「減列」）
  ['預算剪裂一億', '預算減列一億'],
  ['這是主決意的部分', '這是主決議的部分'],
  ['主絕議', '主決議'],
];
for (const [wrong, right] of fixes) {
  assert.strictEqual(correctHomophones(idx, wrong), right);
  assert.strictEqual(correctHomophones(idx, right), right, `修正後不應再被改：${right}`);
}

// 正確句子不能被改壞：前幾條是 CHANGE 罰分調低時實際被誤改的（轉寫→撰寫、一鍵→一件…），
// 臺北是 McBopomofo 只收「台北」造成的誤改
const clean = [
  'MOSS 會議轉寫', '可一鍵匯出標準字幕', '逐段重試', '沒有建置步驟', '同一套 VAD 切段',
  '一名男子在臺北車站因為錢包遺失', '立法院今天召開財政委員會，針對明年度中央政府總預算案進行審查',
  '北部及東北部地區將有局部短暫陣雨', '車站表示，未來會研議更完善的旅客協助機制',
  '黃捷委員', '立足於天下', 'Hello world 123', '',
];
for (const s of clean) assert.strictEqual(correctHomophones(idx, s), s, `不該改：${s}`);

// 公報裡被誤改過的正確文字（保護詞 dict/keep-words.txt）：委員名字、政策用語
const gazette = ['郭委員昱晴：', '鄭委員正鈐', '陳委員亭妃', '徐委員欣瑩', '臺美關稅談判', '堰塞湖潰堤', '執刀的醫師', '非歸責於執行單位'];
for (const s of gazette) {
  assert.strictEqual(correctHomophones(idx, s), s, `不該改：${s}`);
}

// 保護詞的台／臺寫法：公報多寫「臺」、逐字稿與部分語料寫「台」，兩種都要保護。
// 「載台」是保護詞（公報寫「載臺」），沒對到就會在檢誤頁的「可能」層（change 4）被標成「在台」。
assert.strictEqual(correctHomophones(idx, '載台', 4), '載台');
assert.strictEqual(correctHomophones(idx, '彈藥為主，載台為輔', 4), '彈藥為主，載台為輔');
// 用最小字典確認機制：保護詞存成台寫法時，臺寫法也要認得
const tiny = buildIndex([
  '臺\tㄊㄞˊ\t100', '美\tㄇㄟˇ\t100', '太\tㄊㄞˋ\t100',
  '太美\tㄊㄞˋ ㄇㄟˇ\t100000', '台美\t\t0',
].join('\n'));
assert.strictEqual(correctHomophones(tiny, '臺美'), '臺美', '保護詞的臺／台寫法要互通');

// 沒載字典時原樣回傳
assert.strictEqual(correctHomophones(null, '多雲到情'), '多雲到情');

console.log(`homophone: ${fixes.length * 2 + clean.length + gazette.length + 4} checks passed`);
