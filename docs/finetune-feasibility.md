# SenseVoiceSmall 微調可行性（IVOD × 公報）

2026-12-01。目前只是可行性評估：網站、字典、`sw.js`、HF 上的模型檔都還沒動。

## 結論

- **技術上可行，但資料還不夠。** 6 場會議切出 8.31 h 的語音，對齊後品質夠好、能當標註的只有 **2.47 h**（ratio ≥ 0.8）。扣掉留作測試的那場，訓練資料只剩 **1.70 h**。這個量多半只會讓模型學到公報的寫法（刪贅字、數字用阿拉伯數字）和少數專有名詞，很難穩定降低 CER，還有過擬合的風險。
- **訓練放 Colab，不在這台 Mac 上做。** 本機是 M4、24 GB 記憶體。FunASR 的 `train_ds.py` 是照 CUDA／torchrun 寫的，用 MPS 跑不是官方支援的路線。這次在本機連 torch wheel（132 MB）都下載不完，所以本機的小規模試跑沒有做。Colab 的 T4 就夠用（估計見「算力」一節）。
- **匯出路徑很清楚：** 照 sherpa-onnx 官方的 `scripts/sense-voice/export-onnx.py` 做，只換掉權重（`scripts/sensevoice_export.py`），就能輸出 `model.int8.onnx` 和 `tokens.txt`，格式跟網站現在用的一樣（QUInt8、metadata 相同）。**這一步還沒實際跑過**，要在 Colab notebook 的匯出那格驗證。
- **授權是最大的阻礙。** IVOD 的著作權聲明寫「僅供個人、非商業用途之使用」，而且沒有採用開放授權。研究用途做實驗大概沒問題，但要把微調後的模型公開放到 HF、讓網站使用之前，應該先向立法院確認（詳見下文）。
- **建議：** 先把 notebook 跑一次，確認流程和 int8 匯出都通，同時拿到第一組 CER 數字。要正式微調，至少要累積到 **約 10 h 可用資料（大約 25 場）**，比較理想的是 20 h 以上（約 50 場）。授權確認之前，字典矯正這條路照常進行；兩條路不衝突。

## 1. 資料集

`scripts/ivod_segments.py` 的流程：

1. 用跟網站相同的 VAD 參數切句（silero，0.8 s 靜音／最長 15 s），SenseVoice int8 解碼每一句，存下起訖時間 → `data/ivod/<會議>/segments.json`
2. 把整段 ASR 文字和公報裡「該委員發言段落」逐字對齊（difflib，跟 `ivod_pairs.py` 同一套方法）。先去掉公報裡沒唸出來的講者標籤（`莊部長翠雲：` 等），再把每一句對應回公報的原文（保留標點）。
3. 每句的 ratio = 對上的字數 ÷ max(ASR 句長, 公報對應段長)。句子兩端沒對上的字（多半是「呃」「好」這類公報會刪掉的贅字）不放進標註，但算進分母。
4. 輸出 `data/finetune/manifest.jsonl`，欄位有 wav、start、end、text（公報原文）、asr、ratio、meeting。

| 會議 | VAD 語音 h | 對齊 h | ≥0.75 | **≥0.8** | ≥0.85 |
|---|---|---|---|---|---|
| 委員會-11-4-15-21 | 1.12 | 0.31 | 0.25 | 0.21 | 0.16 |
| 委員會-11-4-20-19 | 1.22 | 1.22 | 0.66 | 0.42 | 0.22 |
| 委員會-11-4-22-15 | 1.71 | 1.14 | 0.76 | 0.35 | 0.19 |
| 委員會-11-4-23-15 | 1.13 | 1.11 | 0.52 | 0.31 | 0.16 |
| 委員會-11-4-26-22 | 1.68 | 1.67 | 0.83 | 0.54 | 0.22 |
| 委員會-11-4-35-28 | 1.46 | 1.46 | 0.92 | 0.63 | 0.33 |
| **合計** | **8.31** | 6.91 | 3.94 | **2.47** | 1.28 |

說明：

- 委員會-11-4-15-21 只下載了 6 段中的 3 段，而且大部分片段對不到公報段落。委員會-11-4-22-15 有一段的對齊率只有 0.07（這是先前 `pairs.json` 的結果），等於整段沒對上。
- **門檻選 0.8。** 抽查 0.75–0.85 這一段，差異主要是公報刪掉贅字和重複，以及公報把 ASR 的錯字改正了（例如 自助找停→自助找零、高頻2塊→高屏二快），這些都是好的標註。低於 0.75 就開始出現公報改寫句子、插入別人的發言。0.85 太嚴格，可用資料會砍半。
- 標註是公報的**繁體字和標點**，跟 SenseVoice 原本輸出的簡體不同。微調後模型會直接輸出繁體，網站目前的 s2twp 轉換對它不會造成影響。

切分（`scripts/sensevoice_ft.py prep`）：整場 **委員會-11-4-35-28** 留作測試集。其餘會議以 ratio ≥ 0.8 為門檻，train 404 句（1.70 h）、val 29 句（0.14 h）。測試集分兩組：`test` 放寬到 ratio ≥ 0.6，共 285 句（1.37 h）；`test_clean` 是 ratio ≥ 0.8 的 142 句（0.63 h）。

## 2. 授權

| 對象 | 條款 | 對訓練的意義 |
|---|---|---|
| IVOD 影音 | [ivod.ly.gov.tw/Copyright](https://ivod.ly.gov.tw/Copyright)：自訂的著作權聲明，**沒有**採用 OGDL 或 CC。原文「僅供個人、非商業用途之使用」；變更、重製、改作、散布等行為若是「以賺取利益」為目的，就不允許。沒有提到 AI 或機器學習。 | 網站本身不營利，但聲明沒有說可以重製或改作後公開散布（例如發布模型）。發布微調模型之前，應該先函詢立法院。 |
| 公報逐字紀錄 | 公文書，依著作權法第 9 條不受著作權保護 | 可以自由當作標註 |
| data.ly.gov.tw | [政府資料開放授權條款 v1](https://data.ly.gov.tw/principle.action)（相容 CC BY 4.0），必須標示出處 | 只涵蓋該平臺上的資料集，看不出包含 IVOD 影音 |
| www.ly.gov.tw | [資料開放宣告](https://www.ly.gov.tw/Pages/List.aspx?nodeid=10772)：可以再利用，但要註明出處；第 4 點又限定個人非營利用途，前後條文矛盾 | 不涵蓋 ivod 子網域 |
| SenseVoiceSmall | FunASR Model License：可以修改，要標示出處 | 沒問題 |

以上不是法律意見。

## 3. 基準 CER

在測試會議上，用網站現在的模型（sherpa-onnx `model.int8.onnx`）逐句解碼，比對公報原文。兩邊都先做 OpenCC s2twp、去標點、台→臺 的正規化（`scripts/sensevoice_ft.py eval`）：

| 子集 | 句數 | 基準 CER |
|---|---|---|
| ratio ≥ 0.6（`test`） | 285 | **26.90 %** |
| ratio ≥ 0.8（`test_clean`） | 142 | 17.40 % |
| ratio ≥ 0.85 | 79 | 13.22 % |

注意：測試句是依「基準 ASR 和公報對得多好」挑出來的，所以 clean 子集的 CER 天生偏低。CER 裡也混了公報刪贅字、改寫造成的差異，不全是辨識錯誤。比較微調前後時，要看同一組句子 CER 的**相對變化**；`test`（≥0.6）的選樣偏差最小。

## 4. 微調與匯出

- 做法：`notebooks/sensevoice_finetune_colab.ipynb`。這份 notebook 沿用 SenseVoice 官方 `finetune.sh` 的 FunASR `train_ds.py` 參數，資料少，所以改成 lr 5e-5、10 epoch，最後取最好的 3 個 checkpoint 平均。接著用 `scripts/sensevoice_export.py` 匯出 int8，再用 `sensevoice_ft.py eval` 拿同一份 `test.jsonl` 比較基準和微調後的 CER。
- 交接給 Colab：本機已經打包好 `data/finetune/sv.tar`（374 MB，裡面有切好的 wav 和 jsonl）。把它和 `scripts/sensevoice_ft.py`、`scripts/sensevoice_export.py` 一起放到 Google Drive 的 `MyDrive/voice_to_text_ft/`，然後依序執行 notebook。
- **微調後的 CER：還沒測。** 結果出來後補在這裡。
- 網站要換模型的話：把匯出的 `model.int8.onnx` 和 `tokens.txt` 上傳到 HF `cormort/sherpa-sensevoice` 的新路徑，再調整網站載入的 URL 和 SW 版本。**這些都要等 CER 確實改善、授權也確認之後才做。**

## 5. 算力與成本（估計，未實測）

- SenseVoiceSmall 約 234M 參數。1.7 h 資料 × 10 epoch，在 Colab 免費版的 T4 上估計十幾到幾十分鐘，免費額度就夠。
- 假如資料擴充到 20 h、跑 10 epoch：T4 大約幾個小時。Colab Pro 的 A100 大約 1 小時，耗用十幾個 compute units（Pro 月費約 US$10，含 100 units）。雲端 A100 的時租約 US$1–2/h，總成本不到 US$10。
- 結論：算力不是瓶頸，瓶頸是資料量和授權。

## 6. 需要多少場會議

目前每場平均可用約 **0.4 h**（ratio ≥ 0.8，6 場共 2.47 h）。

| 目標可用資料 | 約需會議數 | 預期效果 |
|---|---|---|
| ~2.5 h（現況） | 6 | 只能驗證流程。可能學到公報寫法，但 CER 改善不穩定 |
| ~10 h | ~25 | 有機會在立法院領域（人名、機關名、質詢口語）看到明顯改善 |
| ~20 h 以上 | ~50 | 比較可靠。測試集可以換成 2–3 整場 |

`ivod_pairs.py` 已經能批次抓資料，跑一場的成本主要是下載和 VAD 解碼（M4 上每小時音訊約 1 分鐘）。

## 檔案

- `scripts/ivod_segments.py`：切句、對齊、輸出 manifest
- `scripts/sensevoice_ft.py`：`prep`（切 wav、產生 FunASR jsonl）和 `eval`（用 sherpa-onnx 算 CER）
- `scripts/sensevoice_export.py`：把微調後的 checkpoint 匯出成 sherpa-onnx int8
- `notebooks/sensevoice_finetune_colab.ipynb`：Colab 上的訓練、匯出、評估流程
- 產出的資料在 `data/finetune/`（gitignored）：`manifest.jsonl`、`clipref.json`、`sv/`、`sv.tar`
