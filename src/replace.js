// 精確替換清單（dict/replacements.txt）：同音字修正管不到的錯 —— 外文名（black wheel→Blackwell）、
// 不是同音的誤聽（臺北大虐戰→臺北大巨蛋）—— 用「看到這串字就換」處理。
//
// 格式：一行一條，`錯1,錯2=正確`，`#` 之後是註解（來源、次數、審核狀態）。
//   - 長的觸發字先比對，避免短規則吃掉長規則的開頭
//   - 英數觸發字不分大小寫、而且要整個字（NVDR 不會比對到 NVDRX 裡）；中文直接子字串比對
// 規則是全站使用者共用的，收錄前要人工審過（見 dict/replacements.txt 開頭的說明）。

const LATIN = /^[\x20-\x7e]+$/;
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseRules(text) {
  const map = new Map();   // 觸發字（英文轉小寫）→ 正確
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const to = line.slice(eq + 1).trim();
    if (!to) continue;
    for (const from of line.slice(0, eq).split(/[,，]/).map(s => s.trim()).filter(Boolean)) {
      map.set(LATIN.test(from) ? from.toLowerCase() : from, to);
    }
  }
  if (!map.size) return null;
  const triggers = [...map.keys()].sort((a, b) => b.length - a.length);
  const pattern = triggers.map(t => (LATIN.test(t) ? `(?<![A-Za-z0-9])${escape(t)}(?![A-Za-z0-9])` : escape(t))).join('|');
  return { map, re: new RegExp(pattern, 'gi') };
}

function applyRules(rules, text) {
  if (!rules || !text) return text;
  return text.replace(rules.re, m => rules.map.get(m) ?? rules.map.get(m.toLowerCase()) ?? m);
}

export { parseRules, applyRules };
