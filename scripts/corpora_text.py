"""把 data/corpora 的語料抽成一行一段的純文字 data/corpora/_text/*.txt，給 build_keep_words.js 掃（找修正器會誤改的正確文字）。
來源都是公文書（著作權法第 9 條）：lawsgraphify（法規）、subunit_budget（附屬單位預算書）、cec_115_*（選舉公報，亂碼 ≥1% 的檔略過）。
跑法：python3 scripts/corpora_text.py && node scripts/build_keep_words.js && python3 scripts/build_homophones.py data/mcbopomofo <commit>"""
import json, os, re

C = 'data/corpora'; OUT = f'{C}/_text'
os.makedirs(OUT, exist_ok=True)


def strings(x):
    if isinstance(x, str): yield x
    elif isinstance(x, (list, dict)):
        for v in (x.values() if isinstance(x, dict) else x): yield from strings(v)


budget = [s for s in strings(json.load(open(f'{C}/subunit_budget/subunit_funds.json', encoding='utf-8'))) if re.search(r'[一-鿿]{4}', s)]
election = [t for d in ['cec_115_mayor', 'cec_115_council'] for f in sorted(os.listdir(f'{C}/{d}'))
            for t in [open(f'{C}/{d}/{f}', encoding='utf-8', errors='replace').read()] if t.count('�') < len(t) / 100]
for name, text in [('laws', open(f'{C}/lawsgraphify/lawsgraphify.txt', encoding='utf-8').read()),
                   ('budget', '\n'.join(budget)), ('election', '\n'.join(election))]:
    open(f'{OUT}/{name}.txt', 'w', encoding='utf-8').write(text)
    print(f'{name}: {len(text)} 字')
