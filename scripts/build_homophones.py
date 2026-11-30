"""產生同音字修正用的字典 dict/homophones.tsv。

來源：openvanilla/McBopomofo 的 Source/Data（MIT，全文見 dict/McBopomofo-LICENSE.txt）
  - BPMFBase.txt     單字讀音（只取 big5 常用字）
  - BPMFMappings.txt 詞的讀音（只取 2–4 字）
  - phrase.occ       詞頻

跑法：
  python3 scripts/build_homophones.py <McBopomofo/Source/Data 目錄> <McBopomofo commit>

輸出每行：字或詞<TAB>讀音（音節以空白分、多個讀音以 ; 分）<TAB>次數
"""
import collections, sys

src, commit = sys.argv[1], sys.argv[2]
freq = collections.Counter()
for line in open(f'{src}/phrase.occ', encoding='utf-8'):
    w, c = line.split()
    freq[w] = max(freq[w], int(c))

readings = collections.defaultdict(list)
for line in open(f'{src}/BPMFBase.txt', encoding='utf-8'):
    p = line.split()
    if len(p) >= 5 and len(p[0]) == 1 and p[4] == 'big5' and p[1] not in readings[p[0]]:
        readings[p[0]].append(p[1])
for line in open(f'{src}/BPMFMappings.txt', encoding='utf-8'):
    p = line.split()
    w, syl = p[0], ' '.join(p[1:])
    if 2 <= len(w) <= 4 and len(p) - 1 == len(w) and syl not in readings[w]:
        readings[w].append(syl)

with open('dict/homophones.tsv', 'w', encoding='utf-8') as out:
    out.write(f'# openvanilla/McBopomofo Source/Data（{commit[:12]}，MIT，見 McBopomofo-LICENSE.txt）；由 scripts/build_homophones.py 產生\n')
    for w in sorted(readings):
        out.write(f'{w}\t{";".join(readings[w])}\t{freq.get(w, 0)}\n')
print(len(readings), 'entries')
