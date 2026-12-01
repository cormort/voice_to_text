"""SenseVoice 微調的資料準備與 CER 評估（見 docs/finetune-feasibility.md）。

  prep：依 ivod_segments.py 的 manifest 切出每句 wav，寫 FunASR/SenseVoice 格式的 train/val/test jsonl
        python scripts/sensevoice_ft.py prep data/finetune/manifest.jsonl data/finetune/sv \\
            --test 委員會-11-4-35-28 [--min-ratio 0.8]
  eval：用 sherpa-onnx 模型（基準或微調後匯出的 int8）解碼 test.jsonl，算 CER（OpenCC s2twp、去標點、台→臺）
        data/.venv/bin/python scripts/sensevoice_ft.py eval data/finetune/sv/test.jsonl --model-dir data/models
"""
import argparse, json, os, random, re, sys, wave

NON_TEXT = re.compile(r'[^一-鿿0-9A-Za-z]')
norm = lambda s: NON_TEXT.sub('', s).replace('台', '臺')


def prep(a):
    import opencc
    # 標註轉簡體：SenseVoice 原本就輸出簡體，網站再 s2twp。用繁體標註訓練時，1.7 h 資料學不會換字體，
    # 繁簡不同的字（們、個、預、機…）會被 CTC 吃成 blank、整個漏掉（第一輪 CER 27%→39%）
    t2s = opencc.OpenCC('t2s')
    rows = [json.loads(l) for l in open(a.manifest, encoding='utf-8')]
    os.makedirs(f'{a.out}/wav', exist_ok=True)
    random.seed(0)
    split = {'train': [], 'val': [], 'test': [], 'test_clean': []}
    for r in rows:
        test = r['meeting'] in a.test
        if r['ratio'] < (a.test_min_ratio if test else a.min_ratio):
            continue
        key = f'{r["meeting"]}_{os.path.basename(r["wav"])[:-4]}_{int(r["start"] * 1000)}'
        path = os.path.abspath(f'{a.out}/wav/{key}.wav')
        if not os.path.exists(path):
            src = wave.open(r['wav'])
            src.setpos(int(r['start'] * 16000))
            dst = wave.open(path, 'wb'); dst.setparams(src.getparams())
            dst.writeframes(src.readframes(int((r['end'] - r['start']) * 16000))); dst.close()
        j = {'key': key, 'source': path, 'source_len': int((r['end'] - r['start']) * 100), 'target': t2s.convert(r['text']),
             'target_len': len(r['text']), 'text_language': '<|zh|>', 'emo_target': '<|NEUTRAL|>',
             'event_target': '<|Speech|>', 'with_or_wo_itn': '<|withitn|>', 'ratio': r['ratio'], 'asr': r['asr']}
        if test:
            split['test'].append(j)
            if r['ratio'] >= a.min_ratio:
                split['test_clean'].append(j)
        else:
            split['val' if random.random() < 0.05 else 'train'].append(j)
    for k, v in split.items():
        with open(f'{a.out}/{k}.jsonl', 'w', encoding='utf-8') as f:
            f.writelines(json.dumps(j, ensure_ascii=False) + '\n' for j in v)
        print(f'{k}: {len(v)} 句 {sum(j["source_len"] for j in v) / 360000:.2f} h')


def edits(a, b):
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def cer(pairs):
    return sum(edits(norm(h), norm(r)) for h, r in pairs) / sum(len(norm(r)) for _, r in pairs)


def evaluate(a):
    import numpy as np, sherpa_onnx, opencc
    rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(model=f'{a.model_dir}/{a.model}', tokens=f'{a.model_dir}/tokens.txt',
                                                        language='auto', use_itn=True, num_threads=8)
    cc = opencc.OpenCC('s2twp')
    rows = [json.loads(l) for l in open(a.jsonl, encoding='utf-8')]
    out = []
    for j in rows:
        w = wave.open(j['source'])
        s = rec.create_stream()
        s.accept_waveform(16000, np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768)
        rec.decode_stream(s)
        out.append((cc.convert(s.result.text), j['target'], j['ratio']))
    print(f'{a.model_dir}/{a.model}  {a.jsonl}')
    for t in (0.0, 0.8, 0.85):
        sub = [(h, r) for h, r, q in out if q >= t]
        if sub:
            print(f'  ratio≥{t}: {len(sub)} 句  CER {cer(sub):.2%}')
    if a.dump:
        json.dump(out, open(a.dump, 'w'), ensure_ascii=False, indent=0)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('prep'); p.add_argument('manifest'); p.add_argument('out')
    p.add_argument('--test', action='append', required=True, help='整場留作測試的會議代碼')
    p.add_argument('--min-ratio', type=float, default=0.8)
    p.add_argument('--test-min-ratio', type=float, default=0.6, help='測試集放寬，另出 test_clean（≥min-ratio）')
    e = sub.add_parser('eval'); e.add_argument('jsonl'); e.add_argument('--model-dir', required=True)
    e.add_argument('--model', default='model.int8.onnx'); e.add_argument('--dump')
    a = ap.parse_args()
    prep(a) if a.cmd == 'prep' else evaluate(a)


if __name__ == '__main__':
    assert edits('kitten', 'sitting') == 3 and cer([('台北', '臺北市')]) == 1 / 3
    sys.exit(main())
