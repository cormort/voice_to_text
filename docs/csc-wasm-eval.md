# 事後語意檢誤與 WASM MacBERT-CSC 評估報告（A/B 實測）

2026-12-02。本文件記錄在真實瀏覽器 WASM 環境對 `MacBERT-CSC`（中文拼字糾錯模型）進行 A/B 測試的實測數據，以及對「Chrome 內建 AI diff 檢誤」、「LLM WASM」、「LLM ASR」與現有字典管線的架構評估。

## 結論

- **不建議導入 `Xenova/macbert4csc-base-chinese`（`int8` WASM，約 103 MB）**（簡體語料且無讀音約束，在 `eval/asr-noisy.json` 全閥值無正向改善，誤改率達 1.0%–22.0%）。
- **「未訓練台灣繁中 Masked-LM ＋ 現有同音字鎖（`dict/homophones.tsv`）」表現顯著成立**：
  - **`ckiplab/bert-base-chinese`（未訓練、409 MB FP32／int8 約 103 MB）＋ `CHANGE=4` 鎖**在雙重 0 誤改門檻（`m*=15.65`）下，就把 `sensevoice` 修到 **-4**（64→60）、`whisper_base_single` **-9**、`whisper_base_live` **-7**，優於網站現有 0 誤改字典（`-3 / -8 / -7`）。
  - 放進檢誤頁時，`bert-base`＋`CHANGE=2` 在 `m=6` 可把公報誤標降到 **1.30 處／千字**（不到現有 `maybe` 層 `2.92` 的一半）且 `whisper` 修正量翻倍至 **-16**；`m=10` 誤標只剩 **0.16 處／千字**（`clean=1/1550`）且 `sensevoice` 維持 **-4**。
  - **`ckiplab/bert-tiny-chinese`（46 MB FP32／int8 約 12 MB）** 在未訓練狀態下 `m*` 達 21.8–22.1（0 誤改時 `sensevoice=0`），無法直接取代現有字典；若要兼具 `tiny` 體積與 `base` 穩定度，需對 `bert-tiny` 做專門微調。
- **建議路線**：維持現有輕量字典（[dict/replacements.txt](../dict/replacements.txt) + [dict/homophones.tsv](../dict/homophones.tsv)）＋ [proofread.html](../proofread.html) 底色檢誤為主力；檢誤頁可選載入 `ckiplab/bert-base-chinese`（`int8` ~103 MB，先不進主畫面）取代或補強同音字排序。

---

## 1. A/B 實測設定（MacBERT-CSC WASM vs 現有字典）

- **測試環境**：Chromium（`ego-browser`）、`@huggingface/transformers@3.8.1`、`device: 'wasm'`（單執行緒 WASM）。
- **對照組 A（現有字典）**：`dict/replacements.txt` + `dict/homophones.tsv`（5.4 MB），依 `src/replace.js` → `src/homophone.js` 順序執行。
- **實驗組 B（WASM MacBERT-CSC）**：
  - 模型：`Xenova/macbert4csc-base-chinese`（`onnx/model_int8.onnx` 103,126,077 bytes，含 tokenizer/vocab 約 103.6 MB）。
  - 繁簡對齊方式：逐字以 OpenCC `tw → cn` 轉成簡體送入 `AutoModelForMaskedLM`，僅在預測 logit 超過原字 `margin`（測試 `0`、`2.0`、`4.0`）且為有效單一漢字時，以 `cn → twp` 轉回繁體並替換該位置，避免未修改字被覆蓋或破壞 `臺` 字。
- **評估資料**：
  1. `eval/asr-noisy.json`（`whisper_base_live` 10 句、`whisper_base_single` 9 句、`sensevoice` 9 句，與 `reference` 計算正規化編輯距離）。
  2. `eval/clean-zh.txt` 前 200 句正確中文。
  3. `eval/gazette/LCIDC01_1150701_00010.txt` 前 200 行立法院公報。

---

## 2. 實測數據

### 2.1 體積、下載與推論延遲

| 指標 | A：現有字典 | B：MacBERT-CSC (`int8` WASM) |
|---|---|---|
| 檔案大小 | **5.4 MB** | **103.1 MB**（ONNX 權重，含 tokenizer 約 103.6 MB） |
| 首次下載實測 | 同源快取隨頁載入 | 8 執行緒分段自 HuggingFace 下載耗時 **241.63 秒** |
| 初始化建索引／載入 | **187 ms** | **837 ms**（本機快取狀態） |
| `whisper_base_live`（10 句） | **5 ms** | **3,882 ms** |
| `whisper_base_single`（9 句） | **4 ms** | **2,354 ms** |
| `sensevoice`（9 句） | **4 ms** | **2,514 ms** |
| 正確句子平均每句耗時 | **< 0.5 ms** | **60 ms／句** |

### 2.2 雜訊語音修正效果（編輯距離，越低越好）

| 引擎 | 句數 | 修正前 | A：現有字典 | B (`margin ≥ 0`) | B (`margin ≥ 2`) | B (`margin ≥ 4`) | A + B (`margin ≥ 2`) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `whisper_base_live` | 10 | 390 | **383 (-7)** | 395 (+5) | 390 (0) | 390 (0) | 384 (-6) |
| `whisper_base_single` | 9 | 185 | **177 (-8)** | 187 (+2) | 185 (0) | 185 (0) | 178 (-7) |
| `sensevoice` | 9 | 64 | **61 (-3)** | 72 (+8) | 65 (+1) | 64 (0) | 62 (-2) |

觀察：`多名立委執巡財政部長`、`例委執詢` 等典型同音誤聽，現有字典皆正確修為 `質詢`，MacBERT-CSC 在各閥值下皆未修正，並在 `margin = 0` 與 `margin = 2` 額外改壞正確字。

### 2.3 正確中文誤改率

| 測試集 | 樣本數 | A：現有字典 | B (`margin ≥ 0`) | B (`margin ≥ 2`) | B (`margin ≥ 4`) |
|---|---:|---:|---:|---:|---:|
| `eval/clean-zh.txt` | 200 句 | **0（0%）** | 18（9.0%） | 5（2.5%） | 2（1.0%） |
| `eval/gazette/LCIDC01_1150701_00010.txt` | 200 行 | **0（0%）** | 44（22.0%） | 20（10.0%） | 3（1.5%） |

### 2.4 典型誤改實例（MacBERT-CSC `margin ≥ 2`）

- **簡體語料對台灣用語不熟**：
  - `批次轉寫音檔／影片` → `批次轉寫影檔／影片`
  - `逐段重試` → `逐斷重試`
  - `譯文大字` → `譯文大譯`
  - `只留最近兩句` → `只記最近兩句`
  - `討論事項` → `討論時項`
- **簡繁合一與專有名詞破壞**：
  - `處長余宗學` → `處長餘宗學`（簡體「余／餘」合併導致繁體還原錯字）
  - `林委員國成` → `林委員申成`
  - `國防部國防採購室` → `國防部國防採購暨`
  - `貳、精進政府採購效率` → `二、精進政府採購效率`

若要讓 BERT-CSC 發揮正面作用，必須滿足兩個前提：**1) 以台灣繁體中文語料重新微調**，且 **2) 限制其只能在「同音／近音候選集」內做 Reranker 選字**，不可全詞表自由替換。

---

## 3. 未訓練台灣繁中 Masked-LM（`ckiplab`）＋ 同音字鎖實測

依前述兩項前提調整架構：改用台灣繁體中文預訓練 Masked-LM（`ckiplab/bert-tiny-chinese` 與 `ckiplab/bert-base-chinese`），**共用現有字典的同音字鎖（`dict/homophones.tsv` + `keep-words.txt` + `candidates()` 候選集合）**，僅將可疑片段遮罩（`[MASK]`）並用模型對數機率差（`logP(cand) - logP(orig) >= m`）取代原本的詞頻／聲調排序。

- **評估資料（全量對標 `scripts/eval_dict.js`）**：
  - `eval/asr-noisy.json`（含 `whisper_base_live`、`whisper_base_single`、`sensevoice`）。
  - `eval/clean-zh.txt` + reference 子句共 **1,550 句**正確文字。
  - `eval/gazette/*.txt` 全部 **24,014 行**立法院公報（共 **1,329,318 個中文字 = 1,329.32 千字**）。
- **計算環境**：Apple M4 MPS（`torch 2.15.0`），以 `CHANGE=4 / 2 / 0` 產生候選集合並掃描信心門檻 `m`。

### 3.1 網站基準（純字典各 `CHANGE` 門檻）

| 設定 | `clean-zh` 誤改 | 公報誤標（處／千字） | `whisper_base_live` | `whisper_base_single` | `sensevoice` |
|---|---:|---:|---:|---:|---:|
| **網站自動修正（`CHANGE=7`）** | **0 / 1550** | **0.00**（0 處） | **-7**（390→383） | **-8**（185→177） | **-3**（64→61） |
| **檢誤頁 `maybe` 層（`CHANGE=4`）** | 11 / 1550 | **2.92**（3,875 處） | -9（390→381） | -11（185→174） | -5（64→59） |
| `CHANGE=2`（純字典） | 43 / 1550 | 6.13（8,151 處） | -16（390→374） | -12（185→173） | -4（64→60） |
| `CHANGE=0`（純字典） | 103 / 1550 | 11.31（15,031 處） | -16（390→374） | -12（185→173） | +1（64→65） |

### 3.2 「雙重 0 誤改門檻（`m*`）」公平對決

找出同時讓 `clean-zh = 0/1550` 且 `gazette = 0/24014` 的最小信心差 `m*`：

| 模型（未訓練＋鎖） | 候選鎖 | 0 誤改門檻 `m*` | `whisper_base_live` | `whisper_base_single` | `sensevoice` |
|---|---|---:|---:|---:|---:|
| `ckiplab/bert-tiny-chinese` | `CHANGE=4` | 21.82 | 0（390） | -3（182） | 0（64） |
| `ckiplab/bert-tiny-chinese` | `CHANGE=2` | 22.14 | 0（390） | -3（182） | 0（64） |
| `ckiplab/bert-tiny-chinese` | `CHANGE=0` | 22.14 | 0（390） | -3（182） | 0（64） |
| **`ckiplab/bert-base-chinese`** | **`CHANGE=4`** | **15.65** | **-7（383）** | **-9（176）** | **-4（60）** |
| `ckiplab/bert-base-chinese` | `CHANGE=2` | 19.99 | -7（383） | -8（177） | -1（63） |
| `ckiplab/bert-base-chinese` | `CHANGE=0` | 19.99 | **-9（381）** | -8（177） | -1（63） |
| `hfl/chinese-macbert-base`（`t2s`） | `CHANGE=4` | 15.96 | -3（387） | -3（182） | 0（64） |
| `hfl/chinese-macbert-base`（`t2s`） | `CHANGE=2` | 19.09 | -2（388） | -3（182） | 0（64） |
| `hfl/chinese-macbert-base`（`t2s`） | `CHANGE=0` | 19.09 | -2（388） | -3（182） | 0（64） |

### 3.3 不同門檻 `m` 的檢誤頁折衷點（對標現有 `maybe` 層 `2.92 處／千字`）

| 模型＋鎖 | 門檻 `m` | `clean-zh` | 公報誤標（處／千字） | `whisper_base_live` | `whisper_base_single` | `sensevoice` |
|---|---:|---:|---:|---:|---:|---:|
| `bert-tiny` + `CHANGE=4` | 0 | 11 / 1550 | **2.40**（3,192 處） | -9 | -10 | **-5** |
| `bert-tiny` + `CHANGE=2` | 4 | 13 / 1550 | **2.77**（3,678 處） | -12 | -9 | -3 |
| `bert-tiny` + `CHANGE=0` | 0 | 62 / 1550 | 6.80（9,042 處） | -19 | -16 | -2 |
| **`bert-base` + `CHANGE=4`** | **0** | 10 / 1550 | **1.95**（2,586 處） | -8 | **-12** | **-5** |
| **`bert-base` + `CHANGE=4`** | **12** | **0 / 1550** | **0.04**（48 處） | -7 | -9 | **-4** |
| **`bert-base` + `CHANGE=2`** | **2** | 15 / 1550 | **2.58**（3,427 處） | **-16** | **-17** | -3 |
| **`bert-base` + `CHANGE=2`** | **6** | **2 / 1550** | **1.30**（1,728 處） | **-16** | **-16** | -3 |
| **`bert-base` + `CHANGE=2`** | **10** | **1 / 1550** | **0.16**（210 處） | **-12** | **-13** | **-4** |
| `bert-base` + `CHANGE=0` | 6 | 9 / 1550 | **1.50**（1,994 處） | **-18** | **-20** | -1 |
| `hfl/macbert-base` (`t2s`) + `CHANGE=4` | 4 | 1 / 1550 | **1.11**（1,478 處） | -9 | -9 | -4 |
| `hfl/macbert-base` (`t2s`) + `CHANGE=2` | 6 | 1 / 1550 | **0.85**（1,129 處） | -11 | -11 | -3 |
| `hfl/macbert-base` (`t2s`) + `CHANGE=2` | 10 | 1 / 1550 | **0.12**（166 處） | -7 | -9 | -1 |
| `hfl/macbert-base` (`t2s`) + `CHANGE=0` | 6 | 5 / 1550 | **0.97**（1,293 處） | -15 | -13 | -2 |

- `bert-base` 掃描全公報（`CHANGE=4`）約 66.7 秒、（`CHANGE=2`）約 224.4 秒；`bert-tiny` 分別約 18.6 秒與 42.8 秒。
- **關鍵差距**：`bert-tiny` 在未訓練狀態下碰到少數人名／專有名詞（例如「許委員智傑」切分後誤判為「支解／只接」）容易給出極端分數，把 `m*` 撐到 ~22；`bert-base` 則能在幾乎不誤改下大幅提升修正率。

### 3.4 其他候選 Masked-LM 靜態評估（未下載實測）

針對常見中文預訓練 Masked-LM，以 `eval/clean-zh.txt` 內的 850 個常用繁中字檢查其 `vocab.txt` 覆蓋率與架構適配性：

| 模型 | 架構 | FP32（int8 預估） | `vocab` 大小 | 繁中缺字（850 字） | 評估結論 |
|---|---|---:|---:|---:|---|
| **`ckiplab/bert-base-chinese`**（已實測） | `BertForMaskedLM` | 409 MB（~103 MB） | 21,128 | **0** | 台灣繁體語料原生訓練，實測表現最佳 |
| `hfl/chinese-macbert-base`（已實測 `t2s`） | `BertForMaskedLM` | 411.6 MB（~103 MB） | 21,128 | **0** | **實測全線落後 `ckiplab/bert-base-chinese`**：`m*` 達 15.96–19.09 時 `sensevoice=0`、`whisper` 僅 `-2/-3`；即使在 `CHANGE=2, m=10`（0.12 處／千字）也僅 `-7/-9/-1`，不如 `ckiplab` 同門檻的 `-12/-13/-4` |
| `hfl/chinese-roberta-wwm-ext` | `BertForMaskedLM` | 411.6 MB（~103 MB） | 21,128 | **0** | 同為簡體 WWM 預訓練，繁中語料覆蓋弱於 `ckiplab`，暫不優先 |
| `IDEA-CCNL/Erlangshen-DeBERTa-v2-97M-Chinese` | `DebertaV2ForMaskedLM` | 195.3 MB（~50–98 MB） | 12,800 | **319（缺 37.5%）** | **不建議**：詞表缺大量繁中常用字（`並`、`個`、`們`、`傳`、`優`、`儲`…全變 `[UNK]`），且 DeBERTa-v2 相對位置注意力在瀏覽器 ONNX/WASM 推論較重 |

---

## 4. 其他語意強化方案比較

| 方案 | 支援範圍 | 額外下載 | 優點 | 主要限制／風險 |
|---|---|---:|---|---|
| **現有字典＋近音模糊／熱詞** | 全瀏覽器、手機可跑 | 0–數 MB | 極快（< 1 ms）、零誤改可控、已內建詞頻與保護詞機制 | 無法分辨同音且均為合法詞的純語意錯誤（`在/再`、`的/得`） |
| **Chrome 內建 AI（`LanguageModel` diff 檢誤）** | 僅桌機 Chrome（需 16 GB RAM、4 GB+ VRAM、22 GB 可用空間） | 瀏覽器內建 Gemini Nano | 具備上下文語意理解、不佔網站快取配額；搭配字級 LCS diff＋高改動比例丟棄防護可避免亂潤稿 | 手機／Safari／Firefox 不可用；需使用者點擊觸發與切段處理；對台灣冷門專有名詞仍弱於字典 |
| **生成式 LLM WASM（如 0.5B–0.6B）** | 跨瀏覽器 | 350–450 MB | 不綁 Chrome 硬體門檻、具備一定語意校對能力 | 下載大、純 CPU WASM 解碼慢（約 5–15 tok/s，1000 字需逾 1 分鐘），且易擅自改寫句子 |
| **Speech-LLM（LLM ASR，如 Qwen2-Audio / Omni）** | 需伺服器或高階本機算力 | 2–5 GB+ | 聲學＋語意一體解碼，可吃專有名詞 prompt，先天準確率最高 | 無法在瀏覽器端離線穩定執行，超過瀏覽器記憶體與 Cache Storage 安全上限 |

---

## 5. 建議後續優先順序

1. **短期（純前端、零體積負擔）**：
   - 持續以台灣公文書與語料擴充 `dict/extra-words.txt`（本輪已從選舉公報、LawsGraphify 259 部法規與基金、附屬單位預算會計科目及 OpenCC `TWPhrases` 實測補齊並通過 `eval_dict.js --check` 0 誤改）。
   - 在 [proofread.html](../proofread.html) 的「可能是同音字」與候選彈窗加入**台灣近音模糊群組**（`ㄣ↔ㄥ`、`ㄓㄔㄕ↔ㄗㄘㄙ`、`ㄈ↔ㄏ`、`ㄢ↔ㄤ`、`ㄌ↔ㄋ`），並在解碼端導入 Whisper `initial_prompt` / Zipformer `hotwords`。
2. **中期（檢誤頁可選增強，不進主畫面預設下載）**：
   - **路線 A（免訓練立即有效）**：將 `ckiplab/bert-base-chinese` 匯出 `int8` ONNX（約 103 MB），作為 [proofread.html](../proofread.html) 使用者主動勾選才下載的檢誤重排器（`CHANGE=2, m=6..10` 可把誤標砍半以上並顯著提升修正率；`CHANGE=4, m=12..15.65` 可逼近 0 誤改且 `sensevoice` 達 -4）。
   - **路線 B（桌機漸進增強）**：偵測 `'LanguageModel' in self` 可用時提供 Chrome 內建 AI「AI 語意檢誤」按鈕（分段推論＋字級 diff＋編輯距離過大棄用）。
3. **長期（若要縮小體積至 ~12 MB）**：
   - 以排除 `eval/gazette` 後的台灣語料搭配真實 ASR 錯字分布（`ivod_pairs`、`eval/rejected-pairs.txt`）微調 `ckiplab/bert-tiny-chinese`，目標是把 `bert-tiny` 的 `m*` 壓低至 `bert-base` 水準，再考慮進入主畫面自動修正。

---

## 6. 實作落地與蒸餾學生模型三層聯測（2026-12-02）

已將路線 A 落地至 [proofread.html](../proofread.html)（[bert-worker.js](../bert-worker.js)、[src/bert-tokenizer.js](../src/bert-tokenizer.js)、[scripts/export_bert_onnx.py](../scripts/export_bert_onnx.py)），並將 per-channel QUInt8 量化後的 `ckiplab/bert-base-chinese`（`model_int8.onnx` 120.0 MB + `vocab.txt` 107 KB，與 FP32 `[MASK]` cosine similarity 達 **0.9980–0.9982**）託管於 `cormort/ckiplab-bert-base-chinese-onnx`（原授權 GPL-3.0），另支援本機離線匯入。

### 6.1 蒸餾學生模型 ＋ `v60` 字典 ＋ BERT 量化評估（6 場 IVOD 分層抽樣 300 句）

從 6 場立院 IVOD 會議各等距抽 50 句（共 **300 句、88.6 分鐘音訊、22,005 參考字**），以蒸餾學生模型（BlackBear-ASR 蒸餾之 SenseVoiceSmall int8，4 執行緒 RTF 0.012）依序疊加 `v60` 字典與 `model_int8.onnx`（680 個候選片段耗時 16.1 秒）：

| 組合 | 總編輯距離 | CER | 對比原版 SenseVoice | 對比學生原輸出 |
|---|---:|---:|---:|---:|
| 原版 SenseVoice（未後處理） | 6,703 | 30.46% | — | +529 |
| 原版 SenseVoice ＋ `v60` 字典 | 6,660 | 30.27% | -43 | +486 |
| **蒸餾學生模型（未後處理）** | **6,174** | **28.06%** | **-529**（-2.40%） | — |
| **蒸餾學生 ＋ `v60` 字典** | **6,141** | **27.91%** | **-562**（-2.55%） | **-33** |
| **蒸餾學生 ＋ `v60` 字典 ＋ BERT（`m≥6` 紫底）** | **6,130** | **27.86%** | **-573**（-2.60%） | **-44** |
| 蒸餾學生 ＋ `v60` 字典 ＋ BERT（`m≥2` 含灰底全收） | 6,148 | 27.94% | -555 | -26 |

- **三層單調互補**：`v60` 字典在學生輸出上仍穩定修掉 -33 字（如 `包租貸管→代`、`鍾嘉斌→佳濱`、`公股航庫→行庫`、`出口暢望→暢旺`）；BERT（`m≥6`）再補 -11 淨修正，抓出字典不敢自動動的語境錯字（`資本市足率→適`、`雲端載聚→具`、`工程太換→汰`、`擇其→這期`）。
- **門檻分級驗證**：`m≥2` 灰底若全數自動接受反而讓編輯距離回升（6,130 → 6,148），驗證介面將紫底（`m≥6`）納入「全部接受」、灰底留給人工逐條檢視的設計合理。
- **線上瀏覽器實測（`stt-shell-v60`，4 執行緒 WASM）**：實測蒸餾學生輸出貼入 `proofread.html` 並啟用 BERT 檢誤，命中快取後耗時 **1.56 秒**，9 處測試錯字（紅底 4、藍底 2、紫底 3）全數命中且 0 誤標。

---

## 7. fuzzy 任務篩選 A/B（2026-12-03）

`collectSemanticTasks` 送進 BERT 的任務以 fuzzy（近音非詞）佔多數；乾淨公報上很多是跨詞、人名、日期碎片（`屆第→接地`、`時至→實質`、`人及→人際`），BERT 會濾掉，但仍要付一次推論。2026-12-03 起預設：

- `fuzzyMinFreq=40`：近音候選中至少一個詞頻 ≥ 40 才送 BERT（`?fuzzyMinFreq=0` 可關閉）。
- `fuzzyPerFrom=0`：同一個 2 字片段不限次數（`?fuzzyPerFrom=N` 可限制）。

檢誤頁可直接用網址參數實驗：`proofread.html?fuzzyMinFreq=100`（積極）或 `=0`（全量）。

### 7.1 500 行抽樣（門檻掃描）

**設定**：BERT-base FP32（MPS；網頁版 int8 餘弦相似度 0.998）、`semanticDiff=6 / maybeDiff=2`；公報均勻抽 500 行（30,407 字）、`clean-zh` 均勻抽 500 句（8,778 字）、`eval/asr-noisy.json` 三引擎；IVOD 已知錯誤從 `data/ivod/*/pairs.json` 均勻抽 400 對（1,178 對中），以「全部接受後與參考句的編輯距離」判斷原本的修正是否保留。

| 篩選 | 公報任務 | 公報誤標（語意＋可能，處/千字） | clean 誤標（處/千字） | whisper_live / single / sensevoice | IVOD 保留修正 |
|---|---:|---:|---:|---|---:|
| 無 | 619 | 1.91 | 1.14 | 372 / 167 / 60 | 82/82 |
| **`fuzzyMinFreq=40`（預設）** | **432** | **1.71** | **1.03** | **372 / 167 / 60** | **82/82** |
| `fuzzyMinFreq=50` | 421 | 1.71 | 1.03 | 372 / 167 / 60 | 81/82 |
| `fuzzyMinFreq=100` | 372 | 1.55 | 0.91 | 372 / 167 / 60 | 81/82 |
| `fuzzyMinFreq=300` | 280 | 1.38 | 0.91 | 372 / 167 / 60 | 80/82 |
| `fuzzyPerFrom=1` | 506 | 1.71 | 1.03 | 372 / 167 / 60 | 82/82 |

- 字典基準（無 BERT）三引擎為 383 / 177 / 61；BERT 全量為 372 / 167 / 60。
- 40 是保守點：少送 30% 任務、誤標 1.91→1.71，IVOD 400 對已知修正 **82/82 全留**。
- 100 是積極點：少送 40%、誤標降到 1.55，但 IVOD 少 1 個修正（`在邊預算→在編預算`）。
- `fuzzyPerFrom` 在此抽樣幾乎無效（同一段文字內同片段很少重複）。

### 7.2 全量公報＋300 句 IVOD 確認

用 `scripts/eval_semantic_tasks.mjs --full-gazette` 重跑（BERT-base FP32 MPS；公報 1,548,103 字元（含標點）、300 句 IVOD 取 `data/finetune/sv_all/test.jsonl` 六場各 50 句、參考 24,782 字；與 6.1 的 22,005 字抽樣版本略有差異）：

| 項目 | `fuzzyMinFreq=0` | `fuzzyMinFreq=40` |
|---|---:|---:|
| 公報任務 | 31,093 | 20,997（-32%） |
| 公報誤標（語意＋可能，處/千字元） | 1.54 | **1.36** |
| 公報 semantic／maybe | 623／1,761 | 562／1,540 |
| clean 誤標（處/千字元） | 1.02 | **0.91** |
| 300 句 IVOD 編輯距離（字典 6,529） | 6,520 | **6,520** |
| whisper_live / single / sensevoice | 372 / 167 / 60 | **372 / 167 / 60** |

另以一份 62,923 字的真實逐字稿（`proofread.txt`）實測：任務 1,826→1,198（-34%）、建議 343→317；消失的 26 條中 24 條是灰底、2 條紫底（`八則→把著`、`莊任→撞人`）經人工看皆為誤判，沒有真修正被丟掉。

**結論**：40 在 300 句 IVOD 與三引擎 ASR 上沒有退步，全量公報誤標下降約 12%、任務少 32%，因此設為預設；`fuzzyPerFrom` 維持 0。要更積極可手動加 `?fuzzyMinFreq=100`，但會少掉少數已知修正。

**重現**：

```bash
node scripts/eval_semantic_tasks.mjs                    # 抽樣（約 1 分鐘）
node scripts/eval_semantic_tasks.mjs --full-gazette      # 全量（BERT 約 10 分鐘）
node scripts/eval_semantic_tasks.mjs --text path/to.txt  # 額外文字 0 vs 40
```

需要有 `transformers`／`torch` 的 Python（預設 `data/bbvenv/bin/python`，否則 `python3`）；沒有 `data/finetune/sv_all/test.jsonl` 時會退回 `data/ivod/*/pairs.json`，兩者都沒有就自動略過 IVOD 段。

### 7.3 實作與驗收紀錄（2026-12-03）

**實作**（`main` 上 `1563a85` → `a6a4dca`）：

- `bert-worker.js`：worker script 載入失敗（CDN 被擋等）時 reject 載入 promise、terminate 並重建 worker；模型下載在 `content-length` 可信時先配置剛好大小（120 MB 峰值約少一半）；評分只算每個遮罩位置的 logsumexp，不再為每個位置配置詞表大小的 Float32Array。
- `src/proofread.js`：預設 `fuzzyMinFreq=40`、`fuzzyPerFrom=0`；`viewEpoch` 防止下載模型期間的「檢查／編輯」被舊分析覆蓋；沒有語意任務時不再留下未複核的 fuzzy／confusion；`fuzzyPieces` 不再重算近音候選。
- `scripts/eval_semantic_tasks.mjs`＋`.py`：可重跑 0/40/100；`--full-gazette`、`--text`；沒有 IVOD 資料時自動略過。
- `sw.js` 升至 `stt-shell-v63`。

**測試**（macOS；Node v26.13.1；BERT 評估用 Python 3.12＋torch 2.11＋transformers 5.14，M4 MPS）：

| 指令 | 結果 |
|---|---|
| `node test_proofread.js` | ok（含預設 40、fuzzyCands、無任務不留下未複核建議等新斷言） |
| `node test_replace.js` | 83 checks passed |
| `node test_homophone.js` | 47 checks passed |
| `node test_worker_fallback.js` | **17 passed, 0 failed**；BERT 案例 `loads=1→2 disabled=false/false`、無未捕捉例外 |
| `node scripts/eval_dict.js --check` | 正確文字 **0 / 1,550** 句；公報 **0 / 24,014** 行 |
| `node tools/ivod-dict-correction-skill/scripts/check_rules.js .` | 58 檔、56,126 行，**0 行被改動** |
| 完整 CI 套件（`for f in $(grep -oE ... test.yml)`） | **exit 0**；`test_speech_perf` 最長阻塞 <500 ms；`test_whistle_engine`／`test_underdog` fixture 依設計略過 |

**評估**：見 7.2。全量公報 31,093 → 20,997 任務（-32%）、誤標 1.54 → 1.36 處/千字元；300 句 IVOD 編輯距離 6,520 → 6,520（字典 6,529）；三引擎 ASR 372/167/60 不變；`clean-zh` 1.02 → 0.91。另以 62,923 字真實逐字稿實測，任務 1,826 → 1,198、建議 343 → 317，消失的 2 條紫底經人工看皆為誤判。

**上線驗證**（2026-12-03）：

- `main` 已推送至 `a6a4dca`。
- 線上 Pages 確認 `sw.js` 為 `stt-shell-v63`、`src/proofread.js` 含 `DEFAULT_FUZZY_MIN_FREQ = 40`、`bert-worker.js` 含 `logSumAt`。

**注意**：A/B 使用 FP32 BERT（網頁版 int8 餘弦相似度 0.998）；300 句 IVOD 取自 `data/finetune/sv_all/test.jsonl` 六場各 50 句（參考 24,782 字），與 6.1 的 22,005 字版本抽樣略有差異；公報誤標以總字元（含標點）計。若要再調整預設，應以同一份資料重跑 7.2 的指令。

### 7.4 語境視窗 A/B（64 vs 48／32／24）與 Worker 推論優化（2026-12-03）

以實際網頁版 `data/bert-base-chinese-onnx/model_int8.onnx`（CPU 4 執行緒、`BATCH=4`、`fuzzyMinFreq=40`）對 1,706 個任務（公報 500 行＋`clean-zh` 500 句＋三引擎 ASR＋6.2 萬字真實逐字稿）做視窗長度與排序分批 A/B：

| 設定 | 耗時 | 相對加速 | 公報誤標（處/千字） | 公報 semantic／maybe | clean 誤標 | ASR（wl/ws/sv） |
|---|---:|---:|---:|---|---:|---|
| `half=64` 未排序 | 43.94s | 1.00× | 2.04 | 14／41 | 0.79 | 375 / 171 / 61 |
| **`half=64` 排序分批（採用）** | 44.53s | 0.99× | **2.04** | **14／41** | **0.79** | 375 / 171 / 61 |
| `half=48` 排序分批 | 37.20s | 1.18× | 2.12 | 17／40 | 1.02 | 374 / 171 / 60 |
| `half=32` 排序分批 | 26.07s | 1.69× | 2.49 | 21／46 | 0.79 | 374 / 169 / 61 |
| `half=24` 排序分批 | 20.11s | 2.19× | 2.75 | 27／47 | 0.68 | 373 / 169 / 60 |

- **結論**：縮短視窗雖可加速 1.69–2.19×，但公報 semantic 誤標明顯上升（`half=32` 從 14 升至 21，+50%；真實逐字稿也會出現 `痛點→同點`、`陳市→成事` 等語境不足誤判）。因此**維持 `half=64` 不縮短**。
- **改採零損優化（`bert-worker.js`）**：
  1. 依 `inputIds.length` 排序後再切 `BATCH=4`，消除短句混長句時的無效 padding。
  2. 加入 4,096 筆 LRU 評分快取（重載／切換模型時清空），使用者編輯長逐字稿後重跑「語意檢查」時，未改動段落直接 0 ms 命中。
