"""從 ly-dashboard 的資料產生 dict/extra-ly.txt（立委姓名、部會首長、機關簡稱）。

語音辨識最常錯的是專有名詞，而 McBopomofo 字典不收人名與機關簡稱（金管會、衛福部）。
只取 2–4 個中文字的詞（homophone.js 的 MAX_WORD）；原住民族名的羅馬拼音部分去掉、只留漢字。

跑法：
  python3 scripts/build_ly_terms.py <ly-dashboard 目錄> <ly-dashboard commit>
  python3 scripts/build_homophones.py <McBopomofo/Source/Data 目錄> <McBopomofo commit>
"""
import json, re, sys

src, commit = sys.argv[1], sys.argv[2]
CJK = re.compile(r'^[一-鿿]{2,4}$')
terms = {}

def add(word, kind):
    word = re.sub(r'[^一-鿿].*$', '', word.strip())  # 「伍麗華 Saidhai．Tahovecahe」→「伍麗華」
    if CJK.match(word):
        terms.setdefault(word, kind)

votes = json.load(open(f'{src}/server/legislator-votes.json', encoding='utf-8'))
for race in votes['races']:
    for c in race['candidates']:
        if c.get('elected'):
            add(c['name'], '立委')
for committees in json.load(open(f'{src}/server/committee-seats.json', encoding='utf-8'))['sessions'].values():
    for seat in committees.values():
        for name in seat.get('members', []) + seat.get('conveners', []):
            add(name, '立委')
for o in json.load(open(f'{src}/server/officials.json', encoding='utf-8'))['officials']:
    add(o['name'], '首長')
fund = json.load(open(f'{src}/server/fund-config.json', encoding='utf-8'))
for alias, full in fund['aliases'].items():
    add(alias, '機關'); add(full, '機關')
for name in fund['names'] + fund['agencies']:
    add(name, '機關')
for old, new in re.findall(r"^\s+([^\s/:]+): '([^']+)'", open(f'{src}/server/agency-names.mjs', encoding='utf-8').read(), re.M):
    add(old, '機關'); add(new, '機關')

with open('dict/extra-ly.txt', 'w', encoding='utf-8') as out:
    out.write(f'# 由 scripts/build_ly_terms.py 從 cormort/ly-dashboard（{commit[:12]}）產生，請不要手改；手動加詞請改 extra-words.txt\n')
    for kind in ('立委', '首長', '機關'):
        out.write(f'# {kind}\n')
        out.writelines(f'{w}\n' for w in sorted(w for w, k in terms.items() if k == kind))
print({k: sum(v == k for v in terms.values()) for k in ('立委', '首長', '機關')})
