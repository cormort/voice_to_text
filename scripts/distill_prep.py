"""蒸餾資料準備：BlackBear-ASR（老師）幫沒有標註的 IVOD 音訊寫字，拿來微調 SenseVoice（學生）。
流程與結果見 docs/finetune-feasibility.md；Colab 上的完整步驟在 notebooks/sensevoice_distill_colab.ipynb。

  segment：VAD 切句（與網站同參數：0.8 秒靜音／最長 15 秒），每句存成 wav、寫 manifest
      python scripts/distill_prep.py segment <ivod 目錄> <輸出目錄> --model-dir <含 silero_vad.onnx>
  label：老師逐句轉寫，結果附加到 labels.jsonl（可中斷續跑；要在 BlackBear 環境執行）
      python scripts/distill_prep.py label <輸出目錄>/manifest.jsonl <輸出目錄>/labels.jsonl --model <BlackBear 權重>
  filter：去掉老師出錯的句子，標註轉簡體，寫 FunASR/SenseVoice 的 train/val jsonl
      python scripts/distill_prep.py filter <輸出目錄>/labels.jsonl <輸出目錄> [--wav-dir <這台切出的 wav>]
      （標註在 Mac mini 做、訓練在 Colab：Colab 重新下載＋切句，key 相同，用 --wav-dir 對應）
  testset：依 sensevoice_ft.py prep 產生的 test.jsonl，從原始片段重新切出測試句（換機器時不用搬 wav）
      python scripts/distill_prep.py testset test.jsonl <ivod 目錄> <輸出目錄>
"""
import argparse, glob, json, os, random, re, sys, wave

CJK = re.compile(r'[一-鿿]')
FILLER_ONLY = re.compile(r'^[\s，。、？！…呃嗯啊哈喔欸]*$')


def write_wav(path, samples_i16, rate=16000):
    w = wave.open(path, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
    w.writeframes(samples_i16.tobytes()); w.close()


def segment(a):
    import numpy as np, sherpa_onnx
    cfg = sherpa_onnx.VadModelConfig()
    cfg.silero_vad.model = f'{a.model_dir}/silero_vad.onnx'
    cfg.silero_vad.min_silence_duration = 0.8
    cfg.silero_vad.max_speech_duration = 15
    cfg.sample_rate = 16000
    os.makedirs(f'{a.out}/wav', exist_ok=True)
    path = f'{a.out}/manifest.jsonl'
    done = {json.loads(l)['clip'] for l in open(path)} if os.path.exists(path) else set()
    total = 0.0
    with open(path, 'a', encoding='utf-8') as man:
        for wav_path in sorted(glob.glob(f'{a.ivod}/*/audio/*.wav')):
            meeting, clip = wav_path.split('/')[-3], os.path.basename(wav_path)[:-4]
            if f'{meeting}_{clip}' in done:
                continue
            w = wave.open(wav_path)
            pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
            vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=120)
            rows = []

            def drain():
                while not vad.empty():
                    f = vad.front
                    if len(f.samples) >= 16000:                     # < 1 秒多半是咳嗽、雜音
                        key = f'{meeting}_{clip}_{int(f.start / 16)}'
                        out = os.path.abspath(f'{a.out}/wav/{key}.wav')
                        write_wav(out, pcm[f.start:f.start + len(f.samples)])
                        rows.append({'key': key, 'source': out, 'seconds': round(len(f.samples) / 16000, 2),
                                     'meeting': meeting, 'clip': f'{meeting}_{clip}'})
                    vad.pop()
            x = pcm.astype(np.float32) / 32768
            for i in range(0, len(x), 512):
                vad.accept_waveform(x[i:i + 512]); drain()
            vad.flush(); drain()
            man.writelines(json.dumps(r, ensure_ascii=False) + '\n' for r in rows)   # 整個片段切完才寫，續跑不會重複
            man.flush()
            total += sum(r['seconds'] for r in rows)
            print(f'  {meeting} {clip}: {len(rows)} 句', flush=True)
    print(f'本次新增 {total / 3600:.2f} h → {path}')


def pinyin(s):
    from pypinyin import lazy_pinyin, Style
    return ' ' + ' '.join(lazy_pinyin(s, style=Style.TONE3)) + ' '


def hotword_cands(text, terms, k=5):
    """第一遍結果裡讀音（含聲調）吻合、字卻不同的詞：老師可能聽錯的專有名詞（裁劃法→財劃法）。
    BlackBear 訓練時一次只給 1–7 個熱詞、上限 32，所以不能整張詞表丟進去（docs 第 9 節）。"""
    s = pinyin(''.join(CJK.findall(text)))
    return [t for t, p in terms if p in s and t not in text][:k]


def label(a):
    import torch
    from blackbear_ice.api import BlackBearASR
    rows = [json.loads(l) for l in open(a.manifest, encoding='utf-8')]
    done = {json.loads(l)['key'] for l in open(a.labels)} if os.path.exists(a.labels) else set()
    todo = [r for r in rows if r['key'] not in done][:a.max_new]
    if not todo:
        return print('全部標完', len(done))
    terms = []
    if a.hotwords:
        words = {l.split('#')[0].strip() for l in open(a.hotwords, encoding='utf-8')}
        terms = [(w, pinyin(w)) for w in sorted(words) if len(w) >= 2 and len(CJK.findall(w)) == len(w)]
        print('熱詞表', len(terms), '個詞')
    asr = BlackBearASR.from_pretrained(a.model, **({'decoder': 'mlx'} if a.mlx else {}))
    batch = []
    for n, r in enumerate(todo, 1):
        text = str(asr.transcribe(r['source']))
        hw = hotword_cands(text, terms) if terms else []
        if hw:                                                       # 第二遍：只對可能聽錯的句子帶熱詞重解
            text = str(asr.transcribe(r['source'], hotwords=hw))
        batch.append(json.dumps({**r, 'text': text, **({'hotwords': hw} if hw else {})}, ensure_ascii=False) + '\n')
        if n % 50 == 0 or n == len(todo):
            # 每批開檔、寫入、關檔：Colab 的 Drive 掛載要關檔才會同步，一直開著的話整步做完前在 Drive 上看不到進度
            with open(a.labels, 'a', encoding='utf-8') as out:
                out.writelines(batch)
            batch = []
            print(f'  {len(done) + n}/{len(rows)}', flush=True)
            if a.mlx:                                                # MLX／MPS 快取會越積越多（見 eval_blackbear.py）
                import mlx.core as mx; torch.mps.empty_cache(); mx.clear_cache()
    print('本次標了', len(todo))


def looped(text, n=8):
    """同一段 n 字在句子裡出現兩次以上 —— 老師的語言模型鬼打牆（docs 第 8 節：1,348 句裡 13 句）。"""
    t = ''.join(CJK.findall(text))
    return any(t.count(t[i:i + n]) >= 2 for i in range(0, max(0, len(t) - n), 2))


def verdict(r, min_cps, max_cps):
    """回傳 None（收）或不收的原因。"""
    text = r['text'].strip()
    chars = len(CJK.findall(text))
    if not text or '沒有語音' in text or FILLER_ONLY.match(text):
        return 'empty'
    if looped(text):
        return 'loop'
    cps = chars / r['seconds']
    if cps < min_cps:
        return 'too-few-chars'        # 寫到一半就停（第 8 節：7 句），或大段沒說話
    if cps > max_cps:
        return 'too-many-chars'
    return None


def filter_(a):
    import opencc
    from collections import Counter
    t2s = opencc.OpenCC('t2s')      # 標註要簡體：SenseVoice 原本就輸出簡體（docs 第 4 節，繁體標註 CER 27%→39%）
    rows = [json.loads(l) for l in open(a.labels, encoding='utf-8')]
    if a.wav_dir:     # 標註在別台機器做的（例如 Mac mini）：改指向這台重新切出的同名句子，沒有的丟掉
        rows = [{**r, 'source': os.path.abspath(f'{a.wav_dir}/{r["key"]}.wav')} for r in rows]
    reasons, keep = Counter(), []
    for r in rows:
        why = 'no-wav' if not os.path.exists(r['source']) else verdict(r, a.min_cps, a.max_cps)
        reasons[why or 'kept'] += 1
        if not why:
            keep.append(r)
    random.seed(0)
    split = {'train': [], 'val': []}
    for r in keep:
        text = t2s.convert(r['text'].strip())
        split['val' if random.random() < 0.02 else 'train'].append({
            'key': r['key'], 'source': r['source'], 'source_len': int(r['seconds'] * 100), 'target': text,
            'target_len': len(text), 'text_language': '<|zh|>', 'emo_target': '<|NEUTRAL|>',
            'event_target': '<|Speech|>', 'with_or_wo_itn': '<|withitn|>'})
    for k, v in split.items():
        with open(f'{a.out}/{k}.jsonl', 'w', encoding='utf-8') as f:
            f.writelines(json.dumps(j, ensure_ascii=False) + '\n' for j in v)
    hours = lambda rs: sum(r['seconds'] for r in rs) / 3600
    print(f'老師標了 {len(rows)} 句 {hours(rows):.2f} h；收 {len(keep)} 句 {hours(keep):.2f} h；', dict(reasons))
    print(f'train {len(split["train"])} 句、val {len(split["val"])} 句 → {a.out}')


def testset(a):
    """從原始片段依 key（會議_片段_起點毫秒）與 source_len 重新切出測試句。"""
    import numpy as np
    os.makedirs(f'{a.out}/wav', exist_ok=True)
    rows = [json.loads(l) for l in open(a.jsonl, encoding='utf-8')]
    cache, out = {}, []
    for j in rows:
        meeting, clip, ms = j['key'].rsplit('_', 2)
        src = f'{a.ivod}/{meeting}/audio/{clip}.wav'
        if src not in cache:
            w = wave.open(src); cache = {src: np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)}
        start = int(ms) * 16
        path = os.path.abspath(f'{a.out}/wav/{j["key"]}.wav')
        if not os.path.exists(path):
            write_wav(path, cache[src][start:start + j['source_len'] * 160])
        out.append({**j, 'source': path})
    with open(f'{a.out}/test.jsonl', 'w', encoding='utf-8') as f:
        f.writelines(json.dumps(j, ensure_ascii=False) + '\n' for j in out)
    print(f'{len(out)} 句 → {a.out}/test.jsonl')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('segment'); p.add_argument('ivod'); p.add_argument('out'); p.add_argument('--model-dir', required=True)
    p = sub.add_parser('label'); p.add_argument('manifest'); p.add_argument('labels')
    p.add_argument('--model', default='OpenFormosa/blackbear-asr'); p.add_argument('--max-new', type=int)
    p.add_argument('--mlx', action='store_true', help='在 Mac 上用 MLX 解碼')
    p.add_argument('--hotwords', help='專有名詞表（一行一詞，例如 dict/extra-words.txt）：讀音吻合的句子帶熱詞重解；需要 pypinyin')
    p = sub.add_parser('filter'); p.add_argument('labels'); p.add_argument('out')
    p.add_argument('--min-cps', type=float, default=2.0, help='每秒中文字數下限（國語約 4–5 字/秒）')
    p.add_argument('--max-cps', type=float, default=9.0)
    p.add_argument('--wav-dir', help='標註是別台機器做的時候，這台切句的 wav 目錄（依 key 對應）')
    p = sub.add_parser('testset'); p.add_argument('jsonl'); p.add_argument('ivod'); p.add_argument('out')
    a = ap.parse_args()
    {'segment': segment, 'label': label, 'filter': filter_, 'testset': testset}[a.cmd](a)


if __name__ == '__main__':
    assert looped('那縣市現在就是如同我剛剛所詢問的這個那縣市現在就是如同我剛剛所') and not looped('部長好，今天其實有幾位委員大概有提到')
    assert verdict({'text': '（沒有語音）', 'seconds': 3}, 2, 9) == 'empty'
    assert verdict({'text': '譬如說在我們過去', 'seconds': 15}, 2, 9) == 'too-few-chars'
    assert verdict({'text': '部長好，今天其實有幾位委員大概有提到', 'seconds': 4}, 2, 9) is None
    sys.exit(main())
