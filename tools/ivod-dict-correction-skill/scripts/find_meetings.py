"""列出「公報已刊出、而且有 IVOD 委員片段」的委員會會議，給 ivod_pairs.py 當 --meeting。

用法：python3 find_meetings.py [--term 11] [--session 4] [--limit 20] [--done <data/ivod 目錄>]
  --done 會略過已經收集過（目錄已存在）的會議。
公報通常在會後數週才刊出，所以挑一兩個會期前的會議最穩。
"""
import argparse, json, os, time, urllib.error, urllib.parse, urllib.request

API = 'https://ly.govapi.tw/v2'


def get(url):
    # g0v API 有限流：每次請求間隔一下，遇到 429 就退避重試
    for attempt in range(5):
        time.sleep(0.5)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 4:
                raise
            time.sleep(5 * (attempt + 1))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--term', type=int, default=11, help='屆')
    ap.add_argument('--session', type=int, required=True, help='會期')
    ap.add_argument('--limit', type=int, default=20)
    ap.add_argument('--done', default='')
    a = ap.parse_args()
    done = set(os.listdir(a.done)) if a.done and os.path.isdir(a.done) else set()
    q = urllib.parse.urlencode({'屆': a.term, '會期': a.session, '會議種類': '委員會', 'limit': 100})
    shown = 0
    for m in get(f'{API}/meets?{q}')['meets']:
        code = m['會議代碼']
        if code in done or not m.get('公報發言紀錄'):
            continue
        ivods = get(f'{API}/ivods?' + urllib.parse.urlencode({'會議資料.會議代碼': code, 'limit': 100}))['ivods']
        clips = [i for i in ivods if i['影片種類'] == 'Clip' and int(i['影片長度']) >= 300]
        if not clips:
            continue
        minutes = sum(int(i['影片長度']) for i in clips) / 60
        title = (m.get('會議標題') or '').replace('立法院', '')[:40]
        print(f'{code}\t{m["日期"][0]}\t{len(clips)} 段 {minutes:.0f} 分\t{title}')
        shown += 1
        if shown >= a.limit:
            break


if __name__ == '__main__':
    main()
