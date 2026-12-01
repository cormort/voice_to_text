"""產生同音字修正用的字典 dict/homophones.tsv。

來源：openvanilla/McBopomofo 的 Source/Data（MIT，全文見 dict/McBopomofo-LICENSE.txt）
  - BPMFBase.txt     單字讀音（只取 big5 常用字）
  - BPMFMappings.txt 詞的讀音（只取 2–4 字）
  - phrase.occ       詞頻
另外併入 dict/extra-*.txt（extra-words.txt 手動自訂詞、extra-ly.txt 由 build_ly_terms.py 產生的立委與機關名），
一行一詞，讀音由逐字讀音推算、詞頻給 EXTRA_FREQ；有字典沒收的字（多半是人名罕用字）就略過並列出。

跑法：
  python3 scripts/build_homophones.py <McBopomofo/Source/Data 目錄> <McBopomofo commit>
重建後要把 sw.js 的 CACHE 升版：字典被 SW 以 cache-first 存在外殼快取，不升版使用者拿不到新字典。

輸出每行：字或詞<TAB>讀音（音節以空白分、多個讀音以 ; 分）<TAB>次數
"""
import collections, glob, itertools, sys

# 自訂詞的詞頻。要高到「換成這個詞」贏過「保留兩個單字」：實測「社福」給 200 時
# 換字分數 -18.63 輸給「舍」＋「福」的 -18.33，約 700 以上才會改，取 1000。
# 修正只會替換「不是詞」的片段，所以詞頻給高不會把字典裡的正確詞改掉。
EXTRA_FREQ = 1000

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

skipped = []
for line in (l for f in sorted(glob.glob('dict/extra-*.txt')) for l in open(f, encoding='utf-8')):
    w = line.strip()
    if not w or w.startswith('#'):
        continue
    if not (2 <= len(w) <= 4 and all(c in readings for c in w)):
        skipped.append(w)
        continue
    for combo in itertools.islice(itertools.product(*(readings[c] for c in w)), 8):
        if ' '.join(combo) not in readings[w]:
            readings[w].append(' '.join(combo))
    freq[w] = max(freq[w], EXTRA_FREQ)

# 保護詞（dict/keep-words.txt，scripts/build_keep_words.js 產生）：讀音留空、詞頻 0，只讓修正器認成「是詞、不要動」
keep = set()
try:
    for line in open('dict/keep-words.txt', encoding='utf-8'):
        w = line.strip()
        if w and not w.startswith('#') and w not in readings:
            keep.add(w)
except FileNotFoundError:
    pass

with open('dict/homophones.tsv', 'w', encoding='utf-8') as out:
    out.write(f'# openvanilla/McBopomofo Source/Data（{commit[:12]}，MIT，見 McBopomofo-LICENSE.txt）＋ extra-*.txt；由 scripts/build_homophones.py 產生\n')
    for w in sorted(readings):
        out.write(f'{w}\t{";".join(readings[w])}\t{freq.get(w, 0)}\n')
    for w in sorted(keep):
        out.write(f'{w}\t\t0\n')
print(len(readings), 'entries +', len(keep), 'keep words; skipped:', ' '.join(skipped) or 'none')
