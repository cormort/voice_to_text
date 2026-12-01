"""把 data/ivod/<會議>/ 的片段切成「一句音訊 ↔ 公報原文」配對，當微調資料（見 docs/finetune-feasibility.md）。

  1. silero VAD（與網站同參數：0.8 秒靜音／最長 15 秒）切句，SenseVoice 轉寫每句，存起訖時間
     → <會議>/segments.json（有快取）
  2. 整段 ASR 與公報裡該委員發言段落逐字對齊（同 ivod_pairs.py），每句對應到公報的一段原文；
     兩端字元都要對上，匹配率 = 對上字數 / max(句長, 公報段長)
  3. 寫 manifest（jsonl：wav、start、end、text＝公報原文含標點、asr、ratio、meeting）

用法：data/.venv/bin/python scripts/ivod_segments.py --model-dir data/models [--ivod data/ivod] \\
          [--min-ratio 0.85] --out data/finetune/manifest.jsonl
"""
import argparse, difflib, glob, json, os, re, sys, wave
sys.path.insert(0, os.path.dirname(__file__))
from ivod_pairs import LABEL, NON_TEXT


def segment(mdir, model_dir):
    path = f'{mdir}/segments.json'
    done = json.load(open(path)) if os.path.exists(path) else {}
    clips = [c for c in json.load(open(f'{mdir}/clips.json')) if os.path.exists(f'{mdir}/audio/{c["id"]}.wav')]
    todo = [c for c in clips if str(c['id']) not in done]
    if todo:
        import numpy as np, sherpa_onnx, opencc
        rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(model=f'{model_dir}/model.int8.onnx', tokens=f'{model_dir}/tokens.txt',
                                                            language='auto', use_itn=True, num_threads=8)
        cc = opencc.OpenCC('s2twp')
        cfg = sherpa_onnx.VadModelConfig()
        cfg.silero_vad.model = f'{model_dir}/silero_vad.onnx'
        cfg.silero_vad.min_silence_duration = 0.8
        cfg.silero_vad.max_speech_duration = 15
        cfg.sample_rate = 16000
    for c in todo:
        w = wave.open(f'{mdir}/audio/{c["id"]}.wav')
        audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
        vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=60)
        segs = []

        def drain():
            while not vad.empty():
                f = vad.front
                s = rec.create_stream(); s.accept_waveform(16000, f.samples); rec.decode_stream(s)
                segs.append([round(f.start / 16000, 3), round((f.start + len(f.samples)) / 16000, 3), cc.convert(s.result.text).strip()])
                vad.pop()
        for i in range(0, len(audio), 512):
            vad.accept_waveform(audio[i:i + 512]); drain()
        vad.flush(); drain()
        done[str(c['id'])] = segs
        json.dump(done, open(path, 'w'), ensure_ascii=False, indent=0)
        print(f'  {c["id"]} {len(segs)} 句', flush=True)
    return clips, done


SPEAKER = re.compile(r'^[^\n：]{2,12}：', re.M)


def normmap(s):
    """正規化（去標點、台→臺）並記住每個字在原字串的位置。"""
    keep = [(i, ch) for i, ch in enumerate(s) if not NON_TEXT.match(ch)]
    return ''.join(ch for _, ch in keep).replace('台', '臺'), [i for i, _ in keep]


def align_clip(name, segs, gaz, labels):
    """回傳 [(seg, ref_text, ratio)]，以及整段 (hyp, ref) 供算 clip 層級 CER。"""
    parts = [normmap(t)[0] for _, _, t in segs]
    hyp = ''.join(parts)
    best = None
    for k, (pos, who) in enumerate(labels):
        if who != name or (k and labels[k - 1][1] == name):
            continue
        end = next((p for p, w in labels[k + 1:] if w != name), len(gaz))
        body = gaz[pos:end]
        body = SPEAKER.sub('', body)             # 去掉「X委員YY：」「莊部長翠雲：」等講者標籤（沒唸出來）
        ref, idx = normmap(body)
        sm = difflib.SequenceMatcher(None, hyp, ref, autojunk=False)
        score = sum(b.size for b in sm.get_matching_blocks())
        if not best or score > best[0]:
            best = (score, body, ref, idx, sm)
    if not best or not hyp:
        return [], None
    _, body, ref, idx, sm = best
    h2r = {}
    for b in sm.get_matching_blocks():
        for j in range(b.size):
            h2r[b.a + j] = b.b + j
    out, off = [], 0
    for seg, p in zip(segs, parts):
        a, b = off, off + len(p); off = b
        hit = [i for i in range(a, b) if i in h2r]
        if len(p) < 2 or not hit:
            continue
        # 兩端沒對上的字（多半是「呃」「好」等公報刪掉的贅字）不進標註，但算進分母
        r0, r1 = h2r[hit[0]], h2r[hit[-1]] + 1
        if r1 <= r0:
            continue
        matched = sum(1 for i in range(a, b) if i in h2r and r0 <= h2r[i] < r1)
        ratio = matched / max(len(p), r1 - r0)
        # 原文含標點：從第一個字到最後一個字，再帶上緊接的一個標點
        s0, s1 = idx[r0], idx[r1 - 1] + 1
        if s1 < len(body) and body[s1] in '，。？！、；：':
            s1 += 1
        text = re.sub(r'\s+', '', body[s0:s1])
        out.append((seg, text, ratio))
    return out, (hyp, ref)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--model-dir', required=True)
    ap.add_argument('--ivod', default='data/ivod')
    ap.add_argument('--min-ratio', type=float, default=0.85)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    rows, clipref = [], {}
    for mdir in sorted(glob.glob(f'{args.ivod}/*/')):
        mdir = mdir.rstrip('/'); code = os.path.basename(mdir)
        if not os.path.exists(f'{mdir}/gazette.txt'):
            continue
        print(code, flush=True)
        clips, segsall = segment(mdir, args.model_dir)
        gaz = open(f'{mdir}/gazette.txt', encoding='utf-8').read()
        labels = [(m.start(), m.group(1) + m.group(2)) for m in LABEL.finditer(gaz)]
        tot = kept = 0.0
        for c in clips:
            segs = segsall[str(c['id'])]
            tot += sum(e - s for s, e, _ in segs)
            al, whole = align_clip(re.sub(r'[^一-鿿]', '', c['name']), segs, gaz, labels)
            if whole:
                clipref[f'{code}/{c["id"]}'] = {'hyp': whole[0], 'ref': whole[1]}
            for (s, e, t), text, ratio in al:
                rows.append({'meeting': code, 'wav': os.path.abspath(f'{mdir}/audio/{c["id"]}.wav'), 'start': s, 'end': e,
                             'text': text, 'asr': t, 'ratio': round(ratio, 3)})
                if ratio >= args.min_ratio:
                    kept += e - s
        print(f'  語音 {tot / 3600:.2f} h，ratio≥{args.min_ratio} 留 {kept / 3600:.2f} h', flush=True)
    with open(args.out, 'w', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    json.dump(clipref, open(os.path.join(os.path.dirname(args.out), 'clipref.json'), 'w'), ensure_ascii=False)
    print(f'{len(rows)} 句（全部，含 ratio）→ {args.out}')


if __name__ == '__main__':
    sys.exit(main())
