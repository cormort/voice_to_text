"""用 BlackBear-ASR（OpenFormosa，1.3B，Apache-2.0）解碼 sensevoice_ft.py prep 產生的 test.jsonl，
dump 格式與 `sensevoice_ft.py eval --dump` 相同，方便同一把尺比較（docs/finetune-feasibility.md 第 8 節）。

只在本機 Mac（MLX）跑：權重 5.4 GB，放不進瀏覽器。環境另外裝（需要 Python 3.12）：
  git clone https://github.com/OpenFormosa/blackbear-asr data/ext/blackbear-asr
  uv venv -p 3.12 data/bbvenv && VIRTUAL_ENV=data/bbvenv uv pip install -e "data/ext/blackbear-asr[mlx]"
權重在 HF OpenFormosa/blackbear-asr（gated，填表自動核准），整包下載到一個資料夾後用 --model 指過去。

用法（可中斷續跑；MLX／MPS 快取會越積越多，連續跑約 280 句會 OOM，所以每 150 句換新程序）：
  for i in $(seq 10); do HF_HUB_OFFLINE=1 data/bbvenv/bin/python scripts/eval_blackbear.py \\
      data/finetune/sv_all/test.jsonl data/finetune/bb.json --model data/blackbear-asr --max-new 150; done
  data/.venv/bin/python scripts/eval_blackbear.py --score data/finetune/bb.json   # 算 CER（不需要 BlackBear 環境）
"""
import argparse, json, os, sys, time

ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument('jsonl', nargs='?')
ap.add_argument('dump')
ap.add_argument('--model', default='OpenFormosa/blackbear-asr')
ap.add_argument('--max-new', type=int, help='這個程序最多再解碼幾句')
ap.add_argument('--score', action='store_true', help='只對 dump 算 CER')
a = ap.parse_args()

if a.score:
    import opencc
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from sensevoice_ft import cer, NUMBER
    cc = opencc.OpenCC('s2twp')
    P = [(cc.convert(h).lower(), r.lower(), q, m) for h, r, q, m in json.load(open(a.dump))]
    print(f'{len(P)} 句  CER {cer([(h, r) for h, r, *_ in P]):.2%}  ratio≥0.8 {cer([(h, r) for h, r, q, _ in P if q >= 0.8]):.2%}'
          f'  參考無數字 {cer([(h, r) for h, r, *_ in P if not NUMBER.search(r)]):.2%}')
    for m in sorted({m for *_, m in P}):
        print(f'  {m}: CER {cer([(h, r) for h, r, _, mm in P if mm == m]):.2%}')
    sys.exit()

import torch, mlx.core as mx
from blackbear_ice.api import BlackBearASR

rows = [json.loads(l) for l in open(a.jsonl, encoding='utf-8')]
out = json.load(open(a.dump)) if os.path.exists(a.dump) else []
if len(out) >= len(rows):
    sys.exit(print('done', len(out)))
asr = BlackBearASR.from_pretrained(a.model, decoder='mlx')
t0, audio_s = time.time(), 0.0
for j in rows[len(out):][:a.max_new]:
    text = asr.transcribe(j['source'])
    torch.mps.empty_cache(); mx.clear_cache()
    out.append((text if isinstance(text, str) else str(text), j['target'], j['ratio'], j['key'].split('_')[0]))
    audio_s += j['source_len'] / 100
    if len(out) % 20 == 0:
        json.dump(out, open(a.dump, 'w'), ensure_ascii=False, indent=0)
        print(f'{len(out)}/{len(rows)}  RTF {(time.time() - t0) / audio_s:.3f}', flush=True)
json.dump(out, open(a.dump, 'w'), ensure_ascii=False, indent=0)
print('done', len(out), f'RTF {(time.time() - t0) / max(audio_s, 1):.3f}')
