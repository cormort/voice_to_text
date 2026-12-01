# AGENTS.md

給在這個 repo 工作的 AI agent（Codex、Antigravity／Gemini、Claude 等）。網站是 <https://cormort.github.io/voice_to_text/>，
`main` 一推就部署給所有使用者，所以下面的規則是為了保護正在使用的人。

## 通用

- 不要直接 push 到 `main`。開分支、開 PR，由維護者審核後合併。
- 改完跑測試：`for f in $(grep -oE "test_[a-z_]+\.js" .github/workflows/test.yml | sort -u); do node $f || echo FAIL $f; done`
  （`test_speech_perf.js`、`test_worker_fallback.js` 需要 playwright，偶爾因網路逾時失敗，重跑一次再判斷）。
- 不要把 `data/`（音訊、逐字稿、模型）或新聞內容加進 git。

## 辨識字典矯正（最常交給 agent 的工作）

**完整流程與審核準則在 [`tools/ivod-dict-correction-skill/SKILL.md`](tools/ivod-dict-correction-skill/SKILL.md)，開工前先讀。**
摘要：立法院 IVOD 影音跑 SenseVoice → 對照公報逐字紀錄 → 找出讀音相近的辨識錯字 → 審核 → 寫進字典。

### 你可以改的檔案（只有這些）

| 檔案 | 放什麼 |
|---|---|
| `dict/replacements.txt` | 收的規則：`錯1,錯2=正確   # IVOD <會議代碼>；<次數> 次；agent 審` |
| `eval/rejected-pairs.txt` | 不收的候選與理由：`官光=觀光  # 長官光臨` |
| `test_replace.js` | 新規則的正例 1–2 條、被擋下規則的反例 |
| `eval/gazette/*.txt` | 可以新增公報純文字（讓誤改檢查更嚴）；不要改既有的 |
| `dict/keep-words.txt`、`dict/homophones.tsv` | **只能由腳本重新產生**：新增公報或改了替換清單後，跑 `node scripts/build_keep_words.js` 再跑 `python3 scripts/build_homophones.py data/mcbopomofo 83bef8397287639eb321f25fe420a95f42303c72`（否則 CI 的公報誤改檢查會失敗） |

**不要動** 網站程式（`src/`、`index.html`、`sw.js`）、`dict/extra-*.txt`、CI 設定；`dict/homophones.tsv` 不要手改。
`sw.js` 的版本由維護者在合併時升。

### 審核：最容易出錯的地方

2 字的觸發字會「跨詞誤觸」：`官光=觀光` 看起來合理，卻會把「長**官光**臨」改壞；`書長=署長` 會改壞「秘**書長**」。
自動檢查（`check_rules.js`）只擋得到「剛好出現在公報裡」的誤觸，這種要你自己想：
**這串字有沒有可能出現在任何正常句子裡？** 有疑慮就放進 `rejected-pairs.txt` 或列為「再看看」，不要收。
錯的那串本身是正常詞、術語或人名（利差、依蘭、葉澤山）也不收。

### 提交前必須通過

```bash
node tools/ivod-dict-correction-skill/scripts/check_rules.js .   # 正確文字 0 行被改動
node scripts/eval_dict.js --check                                  # 評估集 0 誤改、不變差；公報經完整修正 0 行被改動
node test_replace.js
```

### 分支與 PR

- 分支：`dict/ivod-YYYYMMDD`
- PR 標題：`dict: IVOD <會議代碼…> 新增 N 條替換規則`
- PR 內容照這個格式（維護者靠它審）：

```markdown
## 來源
會議：委員會-11-4-26-22（社福委員會 2026-01-29）、…；共 N 段、M 分鐘

## 漏斗
同音差異 X 組 → candidate Y → 收 Z、再看看 W、不收 V

## 收的規則
| 規則 | 次數 | 例句（ASR ／ 公報） | 為什麼不會誤觸 |
|---|---|---|---|

## 再看看（沒收，請維護者決定）
| 規則 | 疑慮 |
|---|---|

## 不收（已寫進 eval/rejected-pairs.txt）
| 規則 | 理由 |
|---|---|

## 檢查
- check_rules：… 行正確文字 0 行被改動
- eval_dict --check：通過
- 測試：全部通過
```
