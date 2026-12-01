"""SenseVoice 微調的資料準備與 CER 評估（見 docs/finetune-feasibility.md）。

  prep：依 ivod_segments.py 的 manifest 切出每句 wav，寫 FunASR/SenseVoice 格式的 train/val/test jsonl
        python scripts/sensevoice_ft.py prep data/finetune/manifest.jsonl data/finetune/sv \\
            --test 委員會-11-4-35-28 [--min-ratio 0.8]
  eval：用 sherpa-onnx 模型解碼 test.jsonl，算 CER（OpenCC s2twp、去標點、台→臺、英文不分大小寫）與 RTF。
        SenseVoice（基準或微調後匯出的 int8）、zipformer CTC（離線／串流）、串流 transducer 都可以
        data/.venv/bin/python scripts/sensevoice_ft.py eval data/finetune/sv/test.jsonl --model-dir data/models
"""
import argparse, json, os, random, re, sys, wave

NON_TEXT = re.compile(r'[^一-鿿0-9A-Za-z]')
norm = lambda s: NON_TEXT.sub('', s).replace('台', '臺')


def prep(a):
    import opencc
    # 標註轉簡體：SenseVoice 原本就輸出簡體，網站再 s2twp。用繁體標註訓練時，1.7 h 資料學不會換字體，
    # 繁簡不同的字（們、個、預、機…）會被 CTC 吃成 blank、整個漏掉（第一輪 CER 27%→39%）。
    # 只轉訓練／驗證集；測試集保留公報原文，eval 拿它跟 s2twp 後的輸出比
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
        j = {'key': key, 'source': path, 'source_len': int((r['end'] - r['start']) * 100), 'target': r['text'] if test else t2s.convert(r['text']),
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


def load_recognizer(d, model, threads, itn=''):
    """回傳 (recognizer, 是否串流)。依目錄裡的檔案判斷模型種類：
    encoder*.onnx → 串流 transducer；路徑含 zipformer → zipformer CTC（含 streaming 為串流）；其餘當 SenseVoice。"""
    import glob, sherpa_onnx
    g = lambda pat: (sorted(glob.glob(f'{d}/**/{pat}', recursive=True)) or [None])[0]
    tokens = g('tokens.txt')
    if g('encoder*.onnx'):
        return sherpa_onnx.OnlineRecognizer.from_transducer(
            tokens=tokens, encoder=g('encoder*int8.onnx') or g('encoder*.onnx'), decoder=g('decoder*.onnx'),
            joiner=g('joiner*int8.onnx') or g('joiner*.onnx'), num_threads=threads, decoding_method='greedy_search',
            rule_fsts=itn), True
    if 'zipformer' in d and 'streaming' in d:
        return sherpa_onnx.OnlineRecognizer.from_zipformer2_ctc(tokens=tokens, model=g(model), num_threads=threads, rule_fsts=itn), True
    if 'zipformer' in d:
        return sherpa_onnx.OfflineRecognizer.from_zipformer_ctc(model=g(model), tokens=tokens, num_threads=threads, rule_fsts=itn), False
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(model=f'{d}/{model}', tokens=tokens,
                                                         language='auto', use_itn=True, num_threads=threads), False


NUMBER = re.compile(r'[0-9]|[零〇一二兩三四五六七八九十百千萬億兆]{2,}')


def evaluate(a):
    import time, numpy as np, opencc
    rec, online = load_recognizer(a.model_dir, a.model, a.threads, a.itn)
    punct = None
    if a.punct:     # SenseVoice 自帶標點；zipformer 要另外加（CER 不看標點，這裡量的是速度與實際輸出）
        import sherpa_onnx
        punct = sherpa_onnx.OfflinePunctuation(sherpa_onnx.OfflinePunctuationConfig(
            model=sherpa_onnx.OfflinePunctuationModelConfig(ct_transformer=a.punct, num_threads=a.threads)))
    cc = opencc.OpenCC('s2twp')
    rows = [json.loads(l) for l in open(a.jsonl, encoding='utf-8')]
    out, audio_s, t0 = [], 0.0, time.time()
    for j in rows:
        w = wave.open(j['source'])
        x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
        audio_s += len(x) / 16000
        s = rec.create_stream()
        s.accept_waveform(16000, x)
        if online:
            s.accept_waveform(16000, np.zeros(int(0.66 * 16000), dtype=np.float32))   # 尾端補靜音，讓最後幾個字吐出來
            s.input_finished()
            while rec.is_ready(s):
                rec.decode_stream(s)
            text = rec.get_result(s)
        else:
            rec.decode_stream(s)
            text = s.result.text
        if punct and text:
            text = punct.add_punctuation(text)
        # 英文字母不分大小寫（zipformer 輸出全大寫）
        out.append((cc.convert(text).lower(), j['target'].lower(), j['ratio'], j['key'].split('_')[0]))
    rtf = (time.time() - t0) / audio_s
    print(f'{a.model_dir}  {a.jsonl}  {"串流" if online else "離線"}  threads={a.threads}')
    for t in (0.0, 0.8, 0.85):
        sub = [(h, r) for h, r, q, _ in out if q >= t]
        if sub:
            print(f'  ratio≥{t}: {len(sub)} 句  CER {cer(sub):.2%}')
    meetings = sorted({m for *_, m in out})
    if len(meetings) > 1:
        for m in meetings:
            sub = [(h, r) for h, r, _, mm in out if mm == m]
            print(f'    {m}: {len(sub)} 句  CER {cer(sub):.2%}')
    # 公報數字多用阿拉伯數字，沒有 ITN 的模型（zipformer）寫中文數字會被算錯；另列參考答案不含數字的句子
    sub = [(h, r) for h, r, *_ in out if not NUMBER.search(r)]
    print(f'  參考無數字: {len(sub)} 句  CER {cer(sub):.2%}')
    print(f'  RTF {rtf:.3f}（{audio_s / 60:.1f} 分鐘音訊）')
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
    e.add_argument('--model', default='model.int8.onnx', help='模型檔名（zipformer 可用萬用字元，如 *.onnx）')
    e.add_argument('--threads', type=int, default=1, help='比速度時固定 1（接近瀏覽器 WASM）')
    e.add_argument('--itn', default='', help='數字轉換規則 FST（sherpa-onnx 的 itn_zh_number.fst），zipformer 用')
    e.add_argument('--punct', default='', help='標點模型 ct-transformer 的 model.onnx，zipformer 用')
    e.add_argument('--dump')
    a = ap.parse_args()
    prep(a) if a.cmd == 'prep' else evaluate(a)


if __name__ == '__main__':
    assert edits('kitten', 'sitting') == 3 and cer([('台北', '臺北市')]) == 1 / 3
    sys.exit(main())
