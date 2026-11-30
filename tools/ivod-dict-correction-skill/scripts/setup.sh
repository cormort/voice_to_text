#!/usr/bin/env bash
# 建好字典矯正流程需要的本機環境（都在 repo 的 data/ 底下，已在 .gitignore）：
#   data/.venv        Python：sherpa-onnx、numpy、opencc
#   data/models       SenseVoice int8（model.int8.onnx、tokens.txt）＋ silero_vad.onnx
#   data/mcbopomofo   McBopomofo Source/Data（BPMFBase.txt、BPMFMappings.txt、phrase.occ、LICENSE.txt）
# 已存在的檔案會略過，重跑很便宜。用法：bash setup.sh [repo 路徑，預設 ~/Dev/Work/voice_to_text]
set -euo pipefail
REPO="${1:-$HOME/Dev/Work/voice_to_text}"
D="$REPO/data"
mkdir -p "$D/models" "$D/mcbopomofo"

fetch() {  # fetch <url> <dest>：已存在就略過
  if [ -s "$2" ]; then echo "  有了  $(basename "$2")"; return; fi
  echo "  下載  $(basename "$2")"; curl -sfL --retry 3 -o "$2.part" "$1" && mv "$2.part" "$2"
}

echo "模型"
SV=https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main
fetch "$SV/model.int8.onnx" "$D/models/model.int8.onnx"     # 約 240 MB；注意不要用 2025-09-09 那版（粵語微調）
fetch "$SV/tokens.txt" "$D/models/tokens.txt"
fetch https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx "$D/models/silero_vad.onnx"

echo "McBopomofo（MIT；與 dict/homophones.tsv 同一個 commit）"
MC=https://raw.githubusercontent.com/openvanilla/McBopomofo/83bef8397287639eb321f25fe420a95f42303c72
for f in BPMFBase.txt BPMFMappings.txt phrase.occ; do fetch "$MC/Source/Data/$f" "$D/mcbopomofo/$f"; done
fetch "$MC/LICENSE.txt" "$D/mcbopomofo/LICENSE.txt"

echo "Python 環境"
if [ ! -x "$D/.venv/bin/python" ]; then
  if command -v uv >/dev/null; then uv venv -q "$D/.venv"; else python3 -m venv "$D/.venv"; fi
fi
if ! "$D/.venv/bin/python" -c 'import sherpa_onnx, numpy, opencc' 2>/dev/null; then
  if command -v uv >/dev/null; then VIRTUAL_ENV="$D/.venv" uv pip install -q sherpa-onnx numpy opencc
  else "$D/.venv/bin/pip" install -q sherpa-onnx numpy opencc; fi
fi
"$D/.venv/bin/python" -c 'import sherpa_onnx; print("  sherpa-onnx", sherpa_onnx.__version__)'
command -v ffmpeg >/dev/null && echo "  ffmpeg OK" || echo "  ⚠ 找不到 ffmpeg（brew install ffmpeg）"
echo "完成：$D"
