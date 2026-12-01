---
name: ivod-dict-correction
description: >-
  voice_to_text（~/Dev/Work/voice_to_text，cormort.github.io/voice_to_text）的辨識字典矯正流程：
  拿立法院 IVOD 委員質詢影音跑 SenseVoice，逐字對照公報紀錄，找出辨識錯字（人名、機關、地名、
  同音誤聽），經人工審核後寫進 dict/replacements.txt（或 dict/extra-words.txt），驗證、升 SW 版本、提交。
  只要使用者想「矯正字典」「收集辨識錯字」「再跑一輪 IVOD／公報」「加替換規則」「改善中文逐字稿準確度」
  「把錯字變成字典檔」「審 review.tsv」，或提到 replacements.txt、rejected-pairs.txt、ivod_pairs、
  ivod_candidates，就用這個 skill —— 即使沒有明講 IVOD 或公報也一樣。
---

# IVOD × 公報 字典矯正

**為什麼這樣做**：讓 AI 自己猜「哪裡辨識錯」會產生假修正，而字典是全站共用的，假修正會擴散給每個使用者。
立法院公報是委員質詢的逐字紀錄（公文，不受著作權保護），拿它當正確答案對照 SenseVoice 的輸出，
錯字就是「兩邊讀音相同或相近、字卻不同」的地方 —— 有憑有據，不靠猜。

流程的腳本都已在 repo（`scripts/ivod_pairs.py`、`scripts/ivod_candidates.js`、`scripts/eval_dict.js`），
這個 skill 補上環境建置、挑會議、審核準則與收尾。所有資料放在 repo 的 `data/`（已 gitignore）。

```
REPO=~/Dev/Work/voice_to_text
SK=~/.claude/skills/ivod-dict-correction/scripts
```

## 0. 環境（第一次或換機器時）

```bash
bash $SK/setup.sh            # data/.venv、data/models（SenseVoice＋silero）、data/mcbopomofo；已有的會略過
```

SenseVoice 一定要用 `2024-07-17` 那版（`2025-09-09` 是粵語微調）。轉寫設定與網站一致（silero VAD 0.8 秒靜音／
最長 15 秒、OpenCC s2twp），這樣收到的錯字才是使用者在網站上真正看到的錯字。

## 1. 挑會議

```bash
python3 $SK/find_meetings.py --session 4 --done $REPO/data/ivod      # --session 填會期；已收過的會略過
```

- 公報在會後數週才刊出，挑一兩個會期前的會議。
- 換不同委員會（財政、交通、社福、外交…），各委員會的專有名詞不同，收穫才多。
- 一輪 2–3 場、每場 `--max-clips 6`（約 1–1.5 小時音訊）就夠審一次；先問使用者要跑幾場。

## 2. 收集（耗時，背景執行）

```bash
cd $REPO && data/.venv/bin/python scripts/ivod_pairs.py \
  --meeting 委員會-11-4-26-22 --meeting 委員會-11-4-20-19 \
  --model-dir data/models --mcbopomofo data/mcbopomofo --max-clips 6
```

約每小時音訊 5 分鐘（多半在下載）。
每一步都有快取，中斷了重跑就好。印出的「對齊率」低於 0.6 的片段，
多半是公報段落找錯或片段不是質詢，可以忽略。

**收集精簡模式（Zipformer）的錯字**：`--model-dir data/models-zip/<zipformer 目錄> --vad data/models/silero_vad.onnx --out data/ivod-zip`，
`data/ivod-zip/<會議>/` 先用符號連結指向 `data/ivod/<會議>/` 的 `clips.json`、`gazette.txt`、`audio`（不必重下載）；
彙整用 `node scripts/ivod_candidates.js --data data/ivod-zip`。字典全站共用，規則對 SenseVoice 也生效，收窄觸發字的標準不變。

## 3. 彙整成審核表

```bash
cd $REPO && node scripts/ivod_candidates.js        # → data/ivod/review.tsv，終端機列出 candidate
```

狀態意義：`candidate` 待審；`already-fixed` 現有字典已修好（代表之前的規則有效）；`rejected` 之前審過不收；
`in-dict-word`／`corpus-hit` 錯的那串是正常詞或出現在正確文字；`no-word-window` 擴不成詞（人名、多詞，
可人工看看）；`ortho/context` 用字差異（佈/布、他/它），規則改不了。

## 4. 審核（最重要的一步）

工具只能擋掉「錯的那串本身是詞」或「出現在公報裡」的情況，**擋不到跨詞誤觸** —— 這要靠你逐條想。
對每個 candidate 問：**這串字有沒有可能在正常句子裡出現？** 尤其是 2 字的：

| 被擋下的例子 | 會撞到的正常句子 |
|---|---|
| 官光→觀光 | 長**官光**臨 |
| 觀管→觀光 | 景**觀管**理 |
| 佈會→部會 | 宣**佈會**議 |
| 動知→動支 | 主**動知**會 |
| 書長→署長 | 秘**書長** |
| 通情→通勤 | **通情**達理 |

其他不收的類型：錯的那串是正常詞或術語（利差、依蘭）、可能是人名（葉澤山、董市長）、
只出現在擴詞視窗、ASR 實際沒出現過（count 0）。3 字以上、組合罕見的（觀光鼠、張景生、賀城誕）通常安全。

把結果整理成表給使用者決定：**建議收／再看看／不收**，每條附理由與 review.tsv 的例句。
**沒經使用者同意不要寫進字典**：規則一上線就影響所有使用者。

使用者決定後：
- 收的 → `dict/replacements.txt`，同一個正確詞的變體寫在一行，附來源：
  `賀城誕,賀成旦=賀陳旦   # IVOD 委員會-11-4-23-15；2 次；已審`
- 不收的 → `eval/rejected-pairs.txt`，附理由（`官光=觀光  # 長官光臨`），下一輪就不會再冒出來。
- 正確詞是字典沒收的 2–4 字中文詞、而且錯法很多種（同音字都可能）→ 也可以放 `dict/extra-words.txt`，
  讓同音字修正自己處理；改了就要重跑 `python3 scripts/build_homophones.py data/mcbopomofo 83bef8397287639eb321f25fe420a95f42303c72`。

## 5. 驗證

```bash
cd $REPO
node $SK/check_rules.js .               # 套到所有公報（eval/gazette 進 repo、CI 也跑；data/ 本機的）＋ clean-zh：必須 0 行被改動
node scripts/eval_dict.js --check        # 評估集：0 誤改、修正後不能變差
```

在 `test_replace.js` 補 1–2 條新規則的正例，和被擋下規則的反例（例：`長官光臨` 不能被改）。
跑全部測試：`for f in $(grep -oE "test_[a-z_]+\.js" .github/workflows/test.yml | sort -u); do node $f || echo FAIL $f; done`
（`test_speech_perf.js` 偶爾因網路逾時失敗，重跑一次再判斷）。

## 6. 收尾

- **升 `sw.js` 的 `CACHE` 版本**並在檔頭加一行說明 —— 字典與替換清單被 Service Worker 以 cache-first 存在外殼快取，
  不升版的話已開過網站的使用者會一直拿到舊字典。
- 提交訊息寫清楚：會議代碼、分鐘數、差異 → 候選 → 收錄的漏斗、不收的理由、驗證結果。
- 收集到的新公報純文字可以複製進 `eval/gazette/`（公文、無著作權問題），讓 CI 的誤改檢查越來越嚴。
  **加了公報或改了替換清單，要重跑** `node scripts/build_keep_words.js` 與 `build_homophones.py` ——
  同音字修正會把公報裡的名字、用語誤改（郭委員昱晴→籲請、臺美→太美），保護詞清單就是從公報產生來擋這個的；
  沒重跑的話 `eval_dict.js --check` 的「公報誤改」會失敗。
- **只有使用者要求才 commit／push**（「Commit only」就不要 push）。push 後等 CI 與 Pages，確認線上 `sw.js` 版本與
  `dict/replacements.txt` 內容已更新。
- 如果是沒有人在旁邊的 agent（Codex、agy 等非互動執行）：照 repo 根目錄的 `AGENTS.md`——只改替換清單／rejected／
  test_replace／eval/gazette，開 `dict/ivod-YYYYMMDD` 分支與 PR，PR 內容用 AGENTS.md 的格式，不升 `sw.js`、不推 main。

## 已知的坑

- IVOD 的 CDN 擋 ffmpeg 預設 UA（403）—— 腳本已帶瀏覽器 UA。g0v API 有限流（429）—— find_meetings 已退避重試。
- 公報是「整理過」的逐字稿（刪贅字、潤句），所以大部分差異不是辨識錯；只看讀音相近的那些。
- 新聞直播的逐字稿不要放進 repo（著作權）；公報可以當正確文字語料，但也只放在 `data/`。
- 單場會議的錯字大多只出現 1 次；收集越多場，次數高的規則越可信。
