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
// IVOD 2026-11-30（社福＋財政）收的規則
assert.strictEqual(applyRules(real, '前交通部長賀成旦也好'), '前交通部長賀陳旦也好');
assert.strictEqual(applyRules(real, '在衛護部的主政之下'), '在衛福部的主政之下');
assert.strictEqual(applyRules(real, '慢性處方間的領取率'), '慢性處方箋的領取率');
assert.strictEqual(applyRules(real, '我要問你催哨者保護法'), '我要問你吹哨者保護法');
assert.strictEqual(applyRules(real, '不能一顆罰金的加重'), '不能易科罰金的加重');
assert.strictEqual(applyRules(real, '行政院版本的才畫法'), '行政院版本的財劃法');
// 主計 AI 課程錄音 2026-12-04 收的規則與擋下的反例
assert.strictEqual(applyRules(real, '一定要登打受講補捐助對象'), '一定要登打受獎補捐助對象');
assert.strictEqual(applyRules(real, '做成提案會診表交給長官'), '做成提案彙總表交給長官');
assert.strictEqual(applyRules(real, '請各位長光指教'), '請各位長官指教');
assert.strictEqual(applyRules(real, '工程市場與基層市民'), '工程市場與基層市民', '程市、層市不單收');
assert.strictEqual(applyRules(real, '寫了一個拍攝的程市，再去寫層市，你的開旋程市，寫程市'), '寫了一個拍攝的程式，再去寫程式，你的開旋程式，寫程式');
assert.strictEqual(applyRules(real, '直接把P過來的那種層序，一個人可以修改程次'), '直接把P過來的那種程式，一個人可以修改程式');
for (const s of ['工程次長', '課程次數', '議程次序', '層序走訪', '作業層次', '工程市府要負責', '審議流程市議會', '每一層市面上', '高層市長', '我們的程市長']) {
  assert.strictEqual(applyRules(real, s), s, '程市、層市、程次、層序 跨詞不能改');
}
assert.strictEqual(applyRules(real, '體檢合格、時機合適、完成票選'), '體檢合格、時機合適、完成票選', '檢合、機合、成票不收');
assert.strictEqual(applyRules(real, '偷學了一點簡單的城次，還有去做城次的調整，在那邊搬城次'), '偷學了一點簡單的程式，還有去做程式的調整，在那邊搬程式');
for (const s of ['快遞師傅來了', '已經超越協商層次', '水平管費用', '首都城次要道路', '李坤城次長', '他進城次數很多', '接受講補習']) {
  assert.strictEqual(applyRules(real, s), s, '正常說法不能被改');
}
// IVOD 2026-12-01（外交國防＋教育文化）收的規則
assert.strictEqual(applyRules(real, '因為採畫法的影響'), '因為財劃法的影響');
assert.strictEqual(applyRules(real, '開中名義就是第一個'), '開宗明義就是第一個');
assert.strictEqual(applyRules(real, '做這樣跌床駕物的事情'), '做這樣疊床架屋的事情');
assert.strictEqual(applyRules(real, '因為戰鬥加級的預算卡住'), '因為戰鬥加給的預算卡住');
assert.strictEqual(applyRules(real, '比如說邱國政部長所講的'), '比如說邱國正部長所講的');
// IVOD 2026-12-01 精簡模式（Zipformer）收的規則
assert.strictEqual(applyRules(real, '構成一個武裝攻給的程度'), '構成一個武裝攻擊的程度');
assert.strictEqual(applyRules(real, '這幾年經濟暢望但是'), '這幾年經濟暢旺但是');
assert.strictEqual(applyRules(real, '要到教育部來澄情'), '要到教育部來陳情');
assert.strictEqual(applyRules(real, '民營航庫也會一起邀請'), '民營行庫也會一起邀請');
assert.strictEqual(applyRules(real, '臺北市嵩山區'), '臺北市松山區');
// 台灣新聞直播實測（2026-12-02）收的長詞規則
assert.strictEqual(applyRules(real, '透過石農教育推廣黑豆'), '透過食農教育推廣黑豆');
assert.strictEqual(applyRules(real, '抽樣送往一蘭大學檢驗'), '抽樣送往宜蘭大學檢驗');
assert.strictEqual(applyRules(real, '為入港農會帶來產銷價值'), '為鹿港農會帶來產銷價值');
assert.strictEqual(applyRules(real, '浦發現金有沒有機會'), '普發現金有沒有機會');
assert.strictEqual(applyRules(real, '面對立位補選的壓力'), '面對立委補選的壓力');
assert.strictEqual(applyRules(real, '有一小股東北氣風南下'), '有一小股東北季風南下');
assert.strictEqual(applyRules(real, '三里鷗聯名商品'), '三麗鷗聯名商品');
assert.strictEqual(applyRules(real, 'TBBS新聞臺'), 'TVBS新聞臺');
// 蒸餾學生模型 IVOD 實測（2026-12-03）收的規則
assert.strictEqual(applyRules(real, '希望校師會不要設立'), '希望校事會不要設立');
assert.strictEqual(applyRules(real, '公立醫院的接斃者'), '公立醫院的揭弊者');
assert.strictEqual(applyRules(real, '透過共理會的核准'), '透過共擬會的核准');
assert.strictEqual(applyRules(real, '高頻二塊今年要動工'), '高屏二快今年要動工');
assert.strictEqual(applyRules(real, '通過國民聯金法修正'), '通過國民年金法修正');
assert.strictEqual(applyRules(real, '學術加起的部分還在跟全序部與人事行政總數談'), '學術加給的部分還在跟銓敘部與人事行政總處談');
// 主計實測（2026-12-03）收的規則
assert.strictEqual(applyRules(real, '網頁版去世別化與去識頻化的工具'), '網頁版去識別化與去識別化的工具');
assert.strictEqual(applyRules(real, '臺東縣政府指事處與金門縣組機處'), '臺東縣政府主計處與金門縣主計處');
assert.strictEqual(applyRules(real, '稽核通知申付表與財產徵減表、少描彈'), '稽核通知聲復表與財產增減表、掃描檔');
assert.strictEqual(applyRules(real, '第一次最加減與第二次最加檢預算'), '第一次追加減與第二次追加減預算');
// TVBS 新聞直播實測（2026-12-03）收的規則
assert.strictEqual(applyRules(real, '低中害飲食可降低自癌因子與致癌肌轉'), '地中海飲食可降低致癌因子與致癌機轉');
assert.strictEqual(applyRules(real, '胃底線與胃息藥的追蹤'), '胃底腺與胃息肉的追蹤');
assert.strictEqual(applyRules(real, '死悲單字會影響質壓發展，新學策與評良方式重視同整分析與同整應用'), '死背單字會影響職涯發展，新學測與評量方式重視統整分析與統整應用');
// 正常詞不能被換
// 試行與本輪因為會跨詞誤觸或為正常詞而不收的：長官光臨、景觀管理、宣佈會議、主動知會、通情達理、打樁機、審核時間…
for (const s of [
  '扶不起的阿斗', 'NVDR 是存託憑證', 'Jason 說', '黑色的輪子 black wheels',
  '長官光臨', '景觀管理', '宣佈會議', '主動知會', '通情達理',
  '打樁機', '審核時間', '辦公時間', '神秘醫師', '病患人數', '只詢問', '受控於人', '新聞報道',
  '兩次處方間隔', '各處方間的差異', '催哨',
  '增加級距', '他又突然變卦了', '警察局證明', '民航庫存', '已竟全功', '飲食要素',
  '進攻給予壓力', '心情舒暢望著遠方', '預算按照進度', '答應應該做', '沒有盟友', '這一步會很難', '了解運作', '郵局線上', '互相試探', '指示辦理', '執政候選人',
  '石門區嵩山里', '中嶽嵩山',
  '一蘭拉麵', '貨輪船隻入港', '上海浦發銀行', '基龍米克斯',
  '業主記得要簽約', '抽籤成功了', '例行公式推導', '手機處於關機狀態', '總數共有十筆',
  '教學策略很重要', '大家共同整理環境', '批評良心過意不去', '青藏高原氣候', '貝多芬第九號交響曲',
]) {
  assert.strictEqual(applyRules(real, s), s, `不該改：${s}`);
}

console.log('replace: 83 checks passed');
