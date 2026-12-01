"""把微調後的 SenseVoiceSmall checkpoint 匯出成 sherpa-onnx 用的 model.onnx / model.int8.onnx / tokens.txt。

沿用 sherpa-onnx 官方的 scripts/sense-voice/export-onnx.py（metadata、QUInt8 量化都照它），
只在 SenseVoiceSmall.from_pretrained 之後換上微調權重。輸出寫在目前目錄。
  cd <輸出目錄> && python sensevoice_export.py <SenseVoice repo> <export-onnx.py> <checkpoint，如 outputs/model.pt.avg5>
"""
import runpy, sys
import torch

repo, export_py, ckpt = sys.argv[1:4]
sys.path.insert(0, repo)
from model import SenseVoiceSmall  # noqa: E402（export-onnx.py 也 import 同一個 module，改這裡就生效）

orig = SenseVoiceSmall.from_pretrained


def from_pretrained(*a, **k):
    m, params = orig(*a, **k)
    sd = torch.load(ckpt, map_location='cpu')
    sd = sd.get('state_dict', sd)
    print('load_state_dict:', m.load_state_dict(sd, strict=True))
    return m, params


SenseVoiceSmall.from_pretrained = staticmethod(from_pretrained)

# torch ≥2.9 的 torch.onnx.export 預設走 dynamo（要 onnxscript，dynamic_axes 也不一定吃）；
# 官方腳本是照舊版 TorchScript 匯出寫的，固定走舊路徑
_export = torch.onnx.export
torch.onnx.export = lambda *a, **k: _export(*a, **{'dynamo': False, **k})
sys.argv = [export_py]
runpy.run_path(export_py, run_name='__main__')
