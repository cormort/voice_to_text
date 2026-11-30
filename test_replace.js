// 精確替換清單（src/replace.js）＋真檔 dict/replacements.txt
// 跑法：node test_replace.js
const assert = require('assert');
const fs = require('fs');

const { parseRules, applyRules } = require('./src/replace.js');

// 解析：多個觸發字、全形逗號、註解、空行、沒有 = 的行
const r = parseRules('# 註解\n\nab,ＡＢ測=X\nfoo，bar=Y  # 尾註\n沒有等號\n=空觸發\n空目標=\n長觸發字=L\n長觸發=S');
assert.ok(r);
assert.strictEqual(applyRules(r, '長觸發字'), 'L', '長的觸發字先比對');
assert.strictEqual(applyRules(r, '長觸發'), 'S');
assert.strictEqual(applyRules(r, 'foo 和 bar'), 'Y 和 Y', '全形逗號分隔、尾註不算規則');
// 英數：不分大小寫、要整個字
assert.strictEqual(applyRules(r, 'AB 與 abc 與 xab'), 'X 與 abc 與 xab');
assert.strictEqual(applyRules(r, '中文ab中文'), '中文X中文', '中文緊鄰英數仍算整個字');
assert.strictEqual(parseRules('# 只有註解\n'), null);
assert.strictEqual(applyRules(null, 'abc'), 'abc');

// 真檔
const real = parseRules(fs.readFileSync('./dict/replacements.txt', 'utf8'));
assert.strictEqual(applyRules(real, '超過了black wheel的這個架構'), '超過了Blackwell的這個架構');
assert.strictEqual(applyRules(real, '所謂的Black Will呢'), '所謂的Blackwell呢');
assert.strictEqual(applyRules(real, '唱進臺北大虐戰'), '唱進臺北大巨蛋');
assert.strictEqual(applyRules(real, 'U阿O比就唱進'), 'YOASOBI就唱進');
// IVOD 試行（對照公報）收的規則
assert.strictEqual(applyRules(real, '張景生說史獅級災難'), '張景森說史詩級災難');
assert.strictEqual(applyRules(real, '需不需要做宜朗的高鐵'), '需不需要做宜蘭的高鐵');
// 正常詞不能被換
// 試行時因為會跨詞誤觸而不收的：長官光臨、景觀管理、宣佈會議、主動知會、通情達理
for (const s of ['扶不起的阿斗', 'NVDR 是存託憑證', 'Jason 說', '黑色的輪子 black wheels', '長官光臨', '景觀管理', '宣佈會議', '主動知會', '通情達理']) {
  assert.strictEqual(applyRules(real, s), s, `不該改：${s}`);
}

console.log('replace: 22 checks passed');
