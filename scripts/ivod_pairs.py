"""從立法院 IVOD ＋ 公報逐字紀錄收集「辨識錯 → 正確」的同音差異（矯正計畫 Phase 1–2A）。

流程（每一步都有快取，重跑只補沒做完的）：
  1. LY API（g0v）查會議的 IVOD 片段與公報純文字
  2. ffmpeg 下載片段音訊（16 kHz mono；CDN 會擋 ffmpeg 預設 UA，所以帶瀏覽器 UA）
  3. SenseVoice（sherpa-onnx）＋ silero VAD（停頓分句、最長 15 秒）轉寫，OpenCC s2twp —— 與網站輸出一致
  4. 每位委員的片段對照公報裡「X委員YY：」那一段，逐字對齊，留下「讀音相同或相近」的差異

用法：
  python3 scripts/ivod_pairs.py --meeting 委員會-11-4-23-15 [--meeting …] \\
      --model-dir <含 model.int8.onnx、tokens.txt、silero_vad.onnx 的目錄> \\
      --mcbopomofo <McBopomofo Source/Data 目錄> [--out data/ivod] [--min-seconds 300] [--max-clips 0]

需要：ffmpeg、pip install sherpa-onnx numpy opencc
模型：SenseVoice int8（huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17 的
      model.int8.onnx、tokens.txt）＋ silero_vad.onnx（github.com/k2-fsa/sherpa-onnx/releases 的 asr-models）
輸出：<out>/<會議代碼>/{clips.json, audio/*.wav, asr.json, gazette.txt, pairs.json}
接著跑 node scripts/ivod_candidates.js 彙整成審核表。
"""
import argparse, collections, difflib, json, os, re, subprocess, sys, time, urllib.error, urllib.parse, urllib.request

API = 'https://ly.govapi.tw/v2'
UA = 'Mozilla/5.0'


def get_json(url):
    # g0v API 有限流：同時查多場會議會回 429，退避重試（蒸餾 notebook 平行下載時實際遇到）
    for k in range(8):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 or k == 7:
                raise
            time.sleep(15 * (k + 1))


def get_text(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=120) as r:
        return r.read().decode('utf-8', 'replace')


def fetch_meeting(code, out, min_seconds, max_clips):
    os.makedirs(f'{out}/audio', exist_ok=True)
    q = urllib.parse.quote(code)
    if not os.path.exists(f'{out}/gazette.txt'):
        meet = get_json(f'{API}/meets/{q}')
        meet = meet.get('data', meet)
        urls = [u for g in meet.get('公報發言紀錄') or [] for u in g.get('txt_files') or []]
        if not urls:
            print(f'  {code}：公報尚未刊出，略過'); return None
        open(f'{out}/gazette.txt', 'w', encoding='utf-8').write('\n'.join(get_text(u) for u in urls))
    if not os.path.exists(f'{out}/clips.json'):
        ivods = get_json(f'{API}/ivods?{urllib.parse.urlencode({"會議資料.會議代碼": code, "limit": 100})}')['ivods']
        clips = [{'id': i['IVOD_ID'], 'name': i['委員名稱'], 'seconds': i['影片長度'], 'url': i['video_url']}
                 for i in ivods if i['影片種類'] == 'Clip' and int(i['影片長度']) >= min_seconds]
        clips.sort(key=lambda c: -int(c['seconds']))
        json.dump(clips[:max_clips] if max_clips else clips, open(f'{out}/clips.json', 'w'), ensure_ascii=False, indent=1)
    clips = json.load(open(f'{out}/clips.json'))
    for c in clips:
        wav = f'{out}/audio/{c["id"]}.wav'
        if not os.path.exists(wav):
            # 先寫 .part 再改名：下載中斷時不會留下半個 wav（之後的執行會把它當成已下載）
            subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-user_agent', UA, '-i', c['url'],
                            '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', wav + '.part'], check=True)
            os.replace(wav + '.part', wav)
    return clips


def transcribe(out, clips, model_dir, vad=None):
    path = f'{out}/asr.json'
    done = json.load(open(path)) if os.path.exists(path) else {}
    todo = [c for c in clips if str(c['id']) not in done]
    if not todo:
        return done
    import wave, numpy as np, sherpa_onnx, opencc
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from sensevoice_ft import load_recognizer
    # 預設是網站的 SenseVoice；--model-dir 指向 zipformer 目錄時改用精簡模式的模型（只支援離線模型）
    rec, online = load_recognizer(model_dir, 'model.int8.onnx', 4)
    assert not online, '串流模型請先用 sensevoice_ft.py eval'
    cc = opencc.OpenCC('s2twp')
    cfg = sherpa_onnx.VadModelConfig()
    cfg.silero_vad.model = vad or f'{model_dir}/silero_vad.onnx'
    cfg.silero_vad.min_silence_duration = 0.8      # 與網站的 VAD 一致：0.8 秒靜音或滿 15 秒收一段
    cfg.silero_vad.max_speech_duration = 15
    cfg.sample_rate = 16000
    for c in todo:
        w = wave.open(f'{out}/audio/{c["id"]}.wav')
        audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
        vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=60)
        segs = []

        def drain():
            while not vad.empty():
                s = rec.create_stream(); s.accept_waveform(16000, vad.front.samples); rec.decode_stream(s)
                text = cc.convert(s.result.text).strip()
                if text:
                    segs.append(text)
                vad.pop()
        for i in range(0, len(audio), 512):
            vad.accept_waveform(audio[i:i + 512]); drain()
        vad.flush(); drain()
        done[str(c['id'])] = segs
        json.dump(done, open(path, 'w'), ensure_ascii=False, indent=1)
    return done


def load_readings(mcbopomofo):
    tones, fuzzy = re.compile('[ˊˇˋ˙]'), str.maketrans('ㄤㄥㄓㄔㄕㄈㄋ', 'ㄢㄣㄗㄘㄙㄏㄌ')
    readings = collections.defaultdict(set)
    for line in open(f'{mcbopomofo}/BPMFBase.txt', encoding='utf-8'):
        p = line.split()
        if len(p) >= 2 and len(p[0]) == 1:
            readings[p[0]].add(tones.sub('', p[1]).translate(fuzzy))   # 不分聲調、台灣口音常混的音視為相同
    return readings


NON_TEXT = re.compile(r'[^一-鿿0-9A-Za-z]')
norm = lambda s: NON_TEXT.sub('', s).replace('台', '臺')
LABEL = re.compile(r'^([一-鿿])委員([一-鿿]{1,3})[^：\n]{0,12}：', re.M)


def align(out, clips, asr, readings, code):
    gaz = open(f'{out}/gazette.txt', encoding='utf-8').read()
    labels = [(m.start(), m.group(1) + m.group(2)) for m in LABEL.finditer(gaz)]
    alike = lambda a, b: len(a) == len(b) and all(readings[x] & readings[y] for x, y in zip(a, b))
    pairs, stats = [], []
    for c in clips:
        name = re.sub(r'[^一-鿿]', '', c['name'])
        hyp = norm(''.join(asr.get(str(c['id']), [])))
        best = None
        # 這位委員在公報裡每一段發言（到下一位委員的標籤為止），挑對得最好的那段
        for k, (pos, who) in enumerate(labels):
            if who != name or (k and labels[k - 1][1] == name):
                continue
            end = next((p for p, w in labels[k + 1:] if w != name), len(gaz))
            ref = norm(gaz[pos:end])
            sm = difflib.SequenceMatcher(None, hyp, ref, autojunk=False)
            score = sum(b.size for b in sm.get_matching_blocks())
            if not best or score > best[0]:
                best = (score, ref, sm)
        if not best or not hyp:
            print(f'  {name}：公報裡找不到對應段落，略過'); continue
        score, ref, sm = best
        stats.append({'clip': c['id'], 'name': name, 'asr_chars': len(hyp), 'matched': round(score / len(hyp), 3)})
        for op, i1, i2, j1, j2 in sm.get_opcodes():
            a, b = hyp[i1:i2], ref[j1:j2]
            if op == 'replace' and 1 <= len(a) <= 6 and alike(a, b):
                pairs.append({'wrong': a, 'right': b, 'meeting': code, 'clip': c['id'],
                              'hyp_left': hyp[max(0, i1 - 6):i1], 'hyp_right': hyp[i2:i2 + 6],
                              'ref_left': ref[max(0, j1 - 6):j1], 'ref_right': ref[j2:j2 + 6]})
    json.dump({'stats': stats, 'pairs': pairs}, open(f'{out}/pairs.json', 'w'), ensure_ascii=False, indent=1)
    return stats, pairs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--meeting', action='append', required=True)
    ap.add_argument('--model-dir', required=True, help='SenseVoice 目錄；精簡模式給 zipformer 目錄（路徑含 zipformer）')
    ap.add_argument('--vad', help='silero_vad.onnx（預設在 --model-dir 裡）')
    ap.add_argument('--mcbopomofo', required=True)
    ap.add_argument('--out', default='data/ivod')
    ap.add_argument('--min-seconds', type=int, default=300, help='略過太短的片段（多半是程序發言）')
    ap.add_argument('--max-clips', type=int, default=0, help='每場最多取幾段（0＝全部，長的優先）')
    args = ap.parse_args()
    readings = load_readings(args.mcbopomofo)
    for code in args.meeting:
        out = f'{args.out}/{code}'
        print(f'{code}')
        clips = fetch_meeting(code, out, args.min_seconds, args.max_clips)
        if not clips:
            continue
        asr = transcribe(out, clips, args.model_dir, args.vad)
        stats, pairs = align(out, clips, asr, readings, code)
        minutes = sum(int(c['seconds']) for c in clips) / 60
        print(f'  {len(clips)} 段、{minutes:.0f} 分鐘；同音差異 {len(pairs)} 筆；對齊率 ' +
              ', '.join(f'{s["name"]} {s["matched"]}' for s in stats))


if __name__ == '__main__':
    sys.exit(main())
