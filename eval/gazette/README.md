# 公報正確文字語料

立法院公報委員會紀錄（純文字，來源：g0v 立法院 API 的 `公報發言紀錄.txt_files`）。
公報是公文，依著作權法第 9 條不受著作權保護。

用途：`dict/replacements.txt` 的誤改檢查。這裡的每一行都是正確文字，任何一條替換規則改動了其中任何一行，
就代表那條規則會在正常句子裡誤觸（例：「官光=觀光」會把「長官光臨」改壞）。CI 用
`node tools/ivod-dict-correction-skill/scripts/check_rules.js .` 檢查。

想讓檢查更嚴就再加公報進來（`find_meetings.py` 找到的會議，公報純文字網址在 LY API 的會議資料裡）。
