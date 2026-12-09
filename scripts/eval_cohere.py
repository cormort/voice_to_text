"""用 Cohere Transcribe 2（2B，Apache-2.0）解碼測試集的 300 句子集（6 場各等距 50 句），
跟 BlackBear、SenseVoice 在同一批句子上比 CER（docs/finetune-feasibility.md）。

環境（transformers 5.27 起內建 cohere_asr_v2）：
  uv venv -p 3.12 data/ctvenv
  VIRTUAL_ENV=data/ctvenv uv pip install torch "transformers[audio]>=5.27" opencc soundfile librosa
  hf download CohereLabs/cohere-transcribe-2.0 --local-dir data/cohere-transcribe-2.0 --exclude "assets/*" --exclude "tests/*"

用法（可中斷續跑）：
  data/ctvenv/bin/python scripts/eval_cohere.py data/finetune/sv_all/test.jsonl data/finetune/zip_all/ct2.json --model data/cohere-transcribe-2.0
  data/ctvenv/bin/python scripts/eval_cohere.py --score data/finetune/zip_all/ct2.json   # 同一批句子對比 bb.json、sv.json
"""
import argparse, json, os, sys, time

ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument('jsonl', nargs='?')
ap.add_argument('dump')
ap.add_argument('--model', default='CohereLabs/cohere-transcribe-2.0')
ap.add_argument('--per', type=int, default=50, help='每場抽幾句')
ap.add_argument('--mode', default='verbatim', choices=['verbatim', 'clean'])
ap.add_argument('--max-new', type=int)
ap.add_argument('--score', action='store_true')
a = ap.parse_args()


def subset(n_rows, metas, per):
    """每場會議等距抽 per 句，回傳原測試集的索引。"""
    idx = []
    for m in sorted(set(metas)):
        ii = [i for i in range(n_rows) if metas[i] == m]
        idx += [ii[k * len(ii) // per] for k in range(min(per, len(ii)))]
    return idx


if a.score:
    import opencc
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from sensevoice_ft import cer, NUMBER
    cc = opencc.OpenCC('s2twp')
    out = json.load(open(a.dump))
    d = os.path.dirname(a.dump)
    keep = [i for i, *_ in out]
    for name, P in [('Cohere-2', [(h, r, q, m) for _, h, r, q, m in out])] + [
            (n, [json.load(open(f'{d}/{f}'))[i] for i in keep]) for n, f in [('BlackBear', 'bb.json'), ('SenseVoice', 'sv.json')]
            if os.path.exists(f'{d}/{f}')]:
        P = [(cc.convert(h).lower(), r.lower(), q, m) for h, r, q, m in P]
        print(f'{name:10s} {len(P)} 句  CER {cer([(h, r) for h, r, *_ in P]):.2%}  ratio≥0.8 {cer([(h, r) for h, r, q, _ in P if q >= 0.8]):.2%}'
              f'  參考無數字 {cer([(h, r) for h, r, *_ in P if not NUMBER.search(r)]):.2%}')
        for m in sorted({m for *_, m in P}):
            print(f'    {m}: {cer([(h, r) for h, r, _, mm in P if mm == m]):.2%}')
    sys.exit()

import torch
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

rows = [json.loads(l) for l in open(a.jsonl, encoding='utf-8')]
idx = subset(len(rows), [j['key'].split('_')[0] for j in rows], a.per)
out = json.load(open(a.dump)) if os.path.exists(a.dump) else []
todo = idx[len(out):][:a.max_new]
if not todo:
    sys.exit(print('done', len(out)))
dev = 'mps' if torch.backends.mps.is_available() else 'cpu'
proc = AutoProcessor.from_pretrained(a.model)
model = AutoModelForSpeechSeq2Seq.from_pretrained(a.model, dtype=torch.bfloat16).to(dev).eval()
t0, audio_s = time.time(), 0.0
for i in todo:
    j = rows[i]
    src = j['source'].replace('/Dev/Work/voice_to_text/', '/Dev/voice_to_text/')   # 測試集是在舊路徑產生的
    inp = proc.apply_transcription_request(src, language='zh', transcript_mode=a.mode).to(dev, dtype=model.dtype)
    with torch.no_grad():
        ids = model.generate(**inp)
    text = proc.decode(ids, skip_special_tokens=True, audio_chunk_index=inp['audio_chunk_index'])[0]
    out.append((i, text, j['target'], j['ratio'], j['key'].split('_')[0]))
    audio_s += j['source_len'] / 100
    if len(out) % 20 == 0:
        json.dump(out, open(a.dump, 'w'), ensure_ascii=False, indent=0)
        print(f'{len(out)}/{len(idx)}  RTF {(time.time() - t0) / audio_s:.3f}', flush=True)
json.dump(out, open(a.dump, 'w'), ensure_ascii=False, indent=0)
print('done', len(out), f'RTF {(time.time() - t0) / max(audio_s, 1):.3f}')
