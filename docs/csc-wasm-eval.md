# 事後語意檢誤與 WASM MacBERT-CSC 評估報告（A/B 實測）

2026-12-02。本文件記錄在真實瀏覽器 WASM 環境對 `MacBERT-CSC`（中文拼字糾錯模型）進行 A/B 測試的實測數據，以及對「Chrome 內建 AI diff 檢誤」、「LLM WASM」、「LLM ASR」與現有字典管線的架構評估。

## 結論

- **不建議導入 `Xenova/macbert4csc-base-chinese`（`int8` WASM，約 103 MB）。**
- 實測在 `eval/asr-noisy.json` 上，**MacBERT-CSC 在所有信心閥值下都沒有帶來正向改善**（`margin ≥ 0` 甚至全數退步，`margin ≥ 2 / 4` 為 0 改善），與現有字典串接後也比單用字典退步。
- 誤改率過高：因為底層是**簡體中文語料訓練**且**沒有讀音約束**，在正確台灣句子上誤改率達 **1.0%–9.0%**、立法院公報誤改率達 **1.5%–22.0%**（會把台灣術語與人名改壞，例如 `音檔→影檔`、`逐段重試→逐斷重試`、`余宗學→餘宗學`、`林委員國成→林委員申成`）。
- 資源與延遲落差顯著：模型大小是現有字典（5.4 MB）的 **19 倍**、8 執行緒實測下載耗時 **241.63 秒**、單句推論平均 **60 ms**（約為字典的 **120 倍以上**）。
- **建議路線**：維持現有輕量字典（[dict/replacements.txt](../dict/replacements.txt) + [dict/homophones.tsv](../dict/homophones.tsv)）＋ [proofread.html](../proofread.html) 底色檢誤為主力；若要補強語意層，優先選擇 **1) 台灣近音模糊候選／解碼熱詞**、**2) 桌機端漸進增強 Chrome 內建 `LanguageModel` diff 檢誤**。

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

## 3. 其他語意強化方案比較

| 方案 | 支援範圍 | 額外下載 | 優點 | 主要限制／風險 |
|---|---|---:|---|---|
| **現有字典＋近音模糊／熱詞** | 全瀏覽器、手機可跑 | 0–數 MB | 極快（< 1 ms）、零誤改可控、已內建詞頻與保護詞機制 | 無法分辨同音且均為合法詞的純語意錯誤（`在/再`、`的/得`） |
| **Chrome 內建 AI（`LanguageModel` diff 檢誤）** | 僅桌機 Chrome（需 16 GB RAM、4 GB+ VRAM、22 GB 可用空間） | 瀏覽器內建 Gemini Nano | 具備上下文語意理解、不佔網站快取配額；搭配字級 LCS diff＋高改動比例丟棄防護可避免亂潤稿 | 手機／Safari／Firefox 不可用；需使用者點擊觸發與切段處理；對台灣冷門專有名詞仍弱於字典 |
| **生成式 LLM WASM（如 0.5B–0.6B）** | 跨瀏覽器 | 350–450 MB | 不綁 Chrome 硬體門檻、具備一定語意校對能力 | 下載大、純 CPU WASM 解碼慢（約 5–15 tok/s，1000 字需逾 1 分鐘），且易擅自改寫句子 |
| **Speech-LLM（LLM ASR，如 Qwen2-Audio / Omni）** | 需伺服器或高階本機算力 | 2–5 GB+ | 聲學＋語意一體解碼，可吃專有名詞 prompt，先天準確率最高 | 無法在瀏覽器端離線穩定執行，超過瀏覽器記憶體與 Cache Storage 安全上限 |

---

## 4. 建議後續優先順序

1. **短期（純前端、零體積負擔）**：
   - 持續以台灣公文書與語料擴充 `dict/extra-words.txt`（本輪已從選舉公報、LawsGraphify 259 部法規與基金、附屬單位預算會計科目及 OpenCC `TWPhrases` 實測補齊並通過 `eval_dict.js --check` 0 誤改）。
   - 在 [proofread.html](../proofread.html) 的「可能是同音字」與候選彈窗加入**台灣近音模糊群組**（`ㄣ↔ㄥ`、`ㄓㄔㄕ↔ㄗㄘㄙ`、`ㄈ↔ㄏ`、`ㄢ↔ㄤ`、`ㄌ↔ㄋ`），並在解碼端導入 Whisper `initial_prompt` / Zipformer `hotwords`。
2. **中期（桌機漸進增強）**：
   - 在 `proofread.html` 偵測 `'LanguageModel' in self` 可用時提供「AI 語意檢誤」按鈕，採分段推論＋字級 diff 標色呈現＋編輯距離過大自動棄用機制，只補捉字典無法處理的純語意錯字。
