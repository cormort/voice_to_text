---
name: sensevoice-finetune
description: >-
  voice_to_text（~/Dev/Work/voice_to_text）的 SenseVoiceSmall 微調流程：把 IVOD 片段與公報逐字紀錄切成
  「一句音訊 ↔ 公報原文」資料集，在 Colab GPU 上用 FunASR 微調、匯出成 sherpa-onnx int8，跟網站現用模型比 CER。
  使用者提到「微調／fine-tune SenseVoice」「訓練辨識模型」「用 IVOD／公報資料訓練」「Colab 訓練」
  「匯出 sherpa-onnx」「比較 CER」「資料夠不夠訓練」，或提到 ivod_segments、sensevoice_ft、
  sensevoice_export、finetune-feasibility，就用這個 skill。只想加字典規則時用 ivod-dict-correction。
---

# SenseVoice 微調（IVOD × 公報）

**先看結論**：`docs/finetune-feasibility.md`。2026-12 第一次實測只有 1.7 h 訓練資料，CER 從 27.0% 降到 25.7%，
而且進步幾乎都來自「刪掉贅字」，同音誤聽沒有修正。所以**這個流程的目的是量測，不是直接換模型**。
網站模型（HF `cormort/sherpa-sensevoice`、`sw.js`）要換，必須使用者明確同意，而且 IVOD 授權要先確認
（著作權聲明寫「僅供個人、非商業用途」）。

```
REPO=~/Dev/Work/voice_to_text          # data/ 在這裡（gitignored）
```

## 1. 資料：一句音訊 ↔ 公報原文

前提：`data/ivod/<會議>/` 已經有 `clips.json`、`audio/*.wav`、`gazette.txt`。這些用 ivod-dict-correction skill
或 `scripts/ivod_pairs.py` 收集。環境用 `tools/ivod-dict-correction-skill/scripts/setup.sh` 建立。

```bash
cd $REPO
data/.venv/bin/python scripts/ivod_segments.py --model-dir data/models --out data/finetune/manifest.jsonl
```

- 用 VAD 切句（參數跟網站相同），存到 `segments.json`（有快取，M4 上每小時音訊約 1 分鐘）。再把每句對到公報原文，
  ratio = 對上的字數 ÷ max(句長, 公報段長)。輸出會印每場「語音 h／ratio≥0.85 保留 h」。
- **門檻用 0.8**：0.75–0.85 的差異大多是公報刪贅字或修正錯字，這些仍是好標註；低於 0.75 就開始混進改寫和插話。
  每場會議約可保留 0.4 h。
- 把公報講者標籤（`莊部長翠雲：`）去掉。沒去掉的話，標註會多出沒唸出來的字，ratio 也會變低。

## 2. 切分與基準

```bash
data/.venv/bin/python scripts/sensevoice_ft.py prep data/finetune/manifest.jsonl data/finetune/sv --test 委員會-11-4-35-28
data/.venv/bin/python scripts/sensevoice_ft.py eval data/finetune/sv/test.jsonl --model-dir data/models --dump data/finetune/base_test.json
```

- **測試集要整場會議留出來**（`--test` 可以給多次），不要隨機抽句子，否則同一位講者、同一個議題會同時出現在
  訓練集和測試集。測試集門檻放寬到 0.6，另外輸出 `test_clean`。
- **`prep` 會把標註轉成簡體（OpenCC t2s），這一步不可省略。** SenseVoice 原本輸出簡體，網站再轉繁體。
  第一輪直接用繁體標註，CER 從 27% 惡化到 39%：資料太少，模型學不會換字體，CTC 遇到繁簡不同的字
  （們、個、預、機…）就直接輸出 blank，整個字漏掉。
- 用 CER 比較時，看的是**同一份 test.jsonl 的相對變化**。測試句是用基準模型的對齊結果挑的，CER 天生偏低；
  CER 裡也混了公報刪贅字造成的差異。

## 3. Colab 訓練

這台 Mac 不訓練：FunASR 照 CUDA 寫，這裡的網路也常常下載不了 torch。用 `notebooks/sensevoice_finetune_colab.ipynb`。

```bash
tar -C data/finetune -cf data/finetune/sv.tar sv     # 約 370 MB
```

把 `sv.tar`、`scripts/sensevoice_ft.py`、`scripts/sensevoice_export.py` 放到 Drive 的 `MyDrive/voice_to_text_ft/`。

- **Drive 帳號必須跟 Colab 登入的帳號相同**。如果是別的帳號分享過來的資料夾，掛載後在 `MyDrive` 看不到，
  要先在 Drive 用「整理 → 新增捷徑」放進「我的雲端硬碟」。不要用 `files.upload()` 從本機傳，實測每分鐘約 4%，太慢。
- 選 GPU（T4 就夠；L4 常常配不到，會自動改用 T4）。實測：下載 936 MB 權重約 3.5 分鐘，
  1.7 h × 10 epoch 約 11 分鐘，匯出約 1 分鐘，用 Colab CPU 評估 285 句約 4 分鐘。
- 參數：lr 5e-5、10 epoch、batch 6000 tokens。FunASR 1.4 沒有 acc 指標，不會產生 `avg`／`best` checkpoint，
  直接用 `model.pt.ep10`（2.6 GB，含 optimizer 狀態）。
- **每一步做完就把結果寫進 Drive**（`MyDrive/sv_ft_out/…`）。執行階段會斷線；斷線後如果重新連上的是同一台 VM，
  `/content` 還在（看 GPU UUID 是否相同），可以直接接著跑，不用重新訓練。
- 不要在匯出或評估跑到一半時按「中斷執行」：中斷會送到正在跑的子程序（KeyboardInterrupt），結果白跑。
  要看進度，開 Colab 下方的「終端機」，`grep current_val /content/train.log`。
- 驗證 loss（`current_val`）可以當健康檢查：簡體標註從約 111 開始下降。如果開頭是幾百（第一輪是 576），
  代表標註的字體跟模型對不上。

## 4. 匯出 sherpa-onnx int8

`scripts/sensevoice_export.py <SenseVoice repo> <sherpa-onnx 的 export-onnx.py> <checkpoint>`，輸出寫在目前目錄。

- 這支腳本沿用 sherpa-onnx 官方的匯出腳本（metadata、QUInt8 都照它），只換上微調後的權重。
  log 裡要看到 `load_state_dict: <All keys matched successfully>`。
- torch ≥2.9 匯出 ONNX 預設走 dynamo（需要 `onnxscript`），腳本已經強制改用 `dynamo=False`。pip 也要裝 `onnxscript`。
- 成功時 `model.int8.onnx` 是 239,233,841 bytes，跟網站現用模型一樣大。`tokens.txt` 不會變。

## 5. 評估與判讀

```bash
python sensevoice_ft.py eval sv/test.jsonl --model-dir <ft 目錄> --dump test_hyp.json
```

除了 CER，也要看錯在哪裡：比較基準和微調後的 `test_hyp.json`，算漏字、多字的數量和贅字（啊呃哈…）的數量，
再對幾句看原文。

- 漏字暴增，而且漏的大多是繁簡不同的字 → 標註字體錯了，回到第 2 步。
- 只有贅字減少，同音字（韌性／任性）沒有修正 → 資料量不夠，模型只學到公報寫法。這種結果不值得換模型，
  字典矯正就能處理大部分。
- 值得考慮換模型的條件：同音字、專有名詞有改善，而且 `test`（≥0.6）的 CER 相對降低兩成以上，
  測試集要用 2–3 整場會議。估計至少要約 10 h 可用資料（約 25 場會議）。

## 6. 收尾

- 把結果補進 `docs/finetune-feasibility.md`：每場可用的時數、各輪 CER、失敗原因。
- 在分支上 commit，不要 push 到 `main`。HF 上傳、網站換模型、升 SW 版本都要使用者明確同意，
  IVOD 授權也要先確認。
- 提醒使用者關閉 Colab 執行階段（「執行階段 → 中斷連線並刪除執行階段」），也可以刪掉 Drive 上用不到的 2.6 GB checkpoint。

## 用 ego-browser 代為操作 Colab 時

- 授權 Drive、瀏覽器通知權限這類提示要交給使用者處理（`task.handOff()`），不要代按。
- 把程式碼貼進儲存格：先點最後一個 code cell 的編輯區，`keyboard.paste()`，再按 `Shift+Enter`。
  右側終端機開著時版面會變窄，貼上可能失敗，執行到的會是空白儲存格，所以要截圖確認。
- 頁面上的「執行中」字串不是可靠的完成訊號。等結果時用固定間隔截圖，或查 Drive 上的輸出檔。
