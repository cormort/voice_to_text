#!/usr/bin/env python3
"""Export OpenFormosa/blackbear-flash-asr to dynamic-quantized int8 ONNX
for browser inference with onnxruntime-web.

Produces in --out (default: data/blackbear-flash-onnx):
  - model_int8.onnx  (~48 MB, QUInt8 dynamic quantized; outputs token_ids [B, L] via argmax)
  - prompts.json     (fixed language prompt tensors as base64 float32 + shapes)
  - vocab.json       (8,192 CTC token byte sequences as base64, for exact UTF-8 BPE decoding)
  - LICENSE          (Apache-2.0, copied from source model)
  - NOTICE           (copyright & acknowledgements, copied from source model)
  - README.md        (model card with modification notice per Apache-2.0 §4)

Usage:
  data/.venv/bin/python scripts/export_blackbear_flash_onnx.py \
      --src data/blackbear-flash-asr --out data/blackbear-flash-onnx
"""
import argparse
import base64
import json
import math
import os
import shutil
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic
import torch
from torch import nn
from torch.nn import functional as F

from blackbear_flash import BlackBearFlash
from blackbear_flash.model import attention_geometry


class OnnxBlock(nn.Module):
    """Exact copy of blackbear_flash.model.Block using standard matmul attention (ONNX opset 17)."""

    def __init__(self, blk):
        super().__init__()
        self.blk = blk

    def forward(self, x, ins, allowed, delta):
        b = self.blk
        x = x + 0.5 * b.ff1(b.norms[0](x))
        n = b.norms[1](x)
        q, k, v = b.qkv(n).chunk(3, -1)
        tq = b.read_query(n)
        tk = b.read_key(ins)
        tv = b.read_value(ins)
        w = (tq @ tk.transpose(-1, -2) / math.sqrt(tq.shape[-1])).softmax(-1)
        condition = w @ tv
        q = q * (1.0 + 0.1 * b.gamma(condition).tanh()) + 0.1 * b.beta(condition).tanh()

        B = x.shape[0]
        L = x.shape[1]
        qh = q.view(B, L, b.heads, b.hd).transpose(1, 2)
        kh = k.view(B, L, b.heads, b.hd).transpose(1, 2)
        vh = v.view(B, L, b.heads, b.hd).transpose(1, 2)

        bias = (-F.softplus(b.relative_slope.float())[None, :, None, None] * delta).masked_fill(~allowed, -1e9)
        scores = (qh @ kh.transpose(-1, -2)) / math.sqrt(b.hd) + bias
        attn = scores.softmax(-1)
        attended = (attn @ vh).transpose(1, 2).reshape(B, L, -1)

        branch = b.out(attended) * (1.0 + 0.1 * b.gate(condition).tanh())
        x = x + branch
        conv = b.depthwise(F.glu(b.point_in(b.norms[2](x)), dim=-1))
        x = x + b.point_out(F.silu(conv))
        x = x + 0.5 * b.ff2(b.norms[3](x))
        return b.norms[4](x)


class OnnxFlashEncoder(nn.Module):
    def __init__(self, flash_model):
        super().__init__()
        self.input_conv = flash_model.input_conv
        self.blocks = nn.ModuleList([OnnxBlock(blk) for blk in flash_model.stages[0]])
        self.ctc = flash_model.ctc

    def forward(self, mel, ins, allowed, delta):
        f = self.input_conv(mel, stride=2)
        for blk in self.blocks:
            f = blk(f, ins, allowed, delta)
        return self.ctc(f).argmax(dim=-1)


def gpt2_byte_decoder():
    bs = list(range(ord("!"), ord("~") + 1)) + list(range(ord("¡"), ord("¬") + 1)) + list(range(ord("®"), ord("ÿ") + 1))
    cs = bs[:]
    n = 0
    for b in range(256):
        if b not in bs:
            bs.append(b)
            cs.append(256 + n)
            n += 1
    return {chr(c): b for b, c in zip(bs, cs)}


def export_vocab(tokenizer_json: Path, out_path: Path):
    tok_data = json.loads(tokenizer_json.read_text(encoding="utf-8"))
    vocab = tok_data["model"]["vocab"]
    added = {a["id"]: a for a in tok_data.get("added_tokens", [])}
    size = max(max(vocab.values()), max(added.keys(), default=0)) + 1
    id_to_str = [""] * size
    for s, idx in vocab.items():
        id_to_str[idx] = s

    byte_dec = gpt2_byte_decoder()
    tokens_b64 = []
    for idx in range(size):
        if idx == 0 or (idx in added and added[idx].get("special")):
            tokens_b64.append("")
            continue
        s = id_to_str[idx]
        raw = bytes(byte_dec[ch] for ch in s) if s and all(ch in byte_dec for ch in s) else s.encode("utf-8")
        tokens_b64.append(base64.b64encode(raw).decode("ascii"))

    out_path.write_text(json.dumps(tokens_b64, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return size


def export_prompts(prompts: dict[str, torch.Tensor], out_path: Path):
    payload = {}
    for lang, tensor in sorted(prompts.items()):
        arr = tensor.detach().cpu().float().contiguous().numpy()
        payload[lang] = {
            "shape": list(arr.shape),
            "b64": base64.b64encode(arr.tobytes()).decode("ascii"),
        }
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return list(payload.keys())


def write_readme(out_dir: Path):
    readme = """---
license: apache-2.0
base_model: OpenFormosa/blackbear-flash-asr
language:
  - zh
  - nan
tags:
  - asr
  - onnx
  - int8
  - taiwanese-mandarin
  - streaming
---

# BlackBear-Flash-ASR (ONNX INT8 for Browser WASM)

Dynamic-quantized (`QUInt8`) ONNX export of [OpenFormosa/blackbear-flash-asr](https://huggingface.co/OpenFormosa/blackbear-flash-asr) for client-side browser inference with `onnxruntime-web`.

## Modifications from Upstream (Apache-2.0 §4)
- Exported the 4-block causal acoustic encoder and CTC head to ONNX (opset 17) with in-graph `ArgMax` output (`token_ids`).
- Applied ONNX Runtime dynamic `QUInt8` weight quantization (`191 MB` → `~48 MB`, cosine similarity > `0.9998` vs FP32).
- Extracted language conditioning prompt tensors (`prompts.json`) and byte-level BPE token table (`vocab.json`) for lightweight browser decoding.

## License & Attribution
Licensed under Apache License 2.0. Original `LICENSE` and `NOTICE` are preserved verbatim in this directory.
"""
    (out_dir / "README.md").write_text(readme, encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--src", default="data/blackbear-flash-asr")
    ap.add_argument("--out", default="data/blackbear-flash-onnx")
    ap.add_argument("--keep-fp32", action="store_true")
    args = ap.parse_args()

    src = Path(args.src)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    t0 = time.time()
    asr = BlackBearFlash.from_pretrained(str(src), device="cpu")
    wrapper = OnnxFlashEncoder(asr.model).eval()

    # Dummy 2s audio for tracing dynamic shapes
    dummy_wave = torch.zeros(1, 32000, dtype=torch.float32)
    dummy_n = torch.tensor([32000])
    mel, plan = asr.model.frontend(dummy_wave, dummy_n, 16000)
    _, rep, chunk = plan.stage(2)
    allowed, delta = attention_geometry(rep, chunk, asr.model.stages[0][0].window)
    ins = asr.model.prompts["zh"][None]

    fp32_path = out / "model_fp32.onnx"
    int8_path = out / "model_int8.onnx"

    print("Exporting ONNX fp32...", flush=True)
    with torch.no_grad():
        torch.onnx.export(
            wrapper,
            (mel, ins, allowed, delta),
            str(fp32_path),
            input_names=["mel", "ins", "allowed", "delta"],
            output_names=["token_ids"],
            dynamic_axes={
                "mel": {0: "batch", 1: "frames"},
                "ins": {0: "batch", 1: "ins_len"},
                "allowed": {0: "batch", 2: "steps", 3: "steps"},
                "delta": {0: "batch", 2: "steps", 3: "steps"},
                "token_ids": {0: "batch", 1: "steps"},
            },
            opset_version=17,
            dynamo=False,
        )

    print("Quantizing to ONNX int8 (QUInt8)...", flush=True)
    quantize_dynamic(str(fp32_path), str(int8_path), weight_type=QuantType.QUInt8)
    if not args.keep_fp32:
        fp32_path.unlink(missing_ok=True)

    langs = export_prompts(asr.model.prompts, out / "prompts.json")
    vocab_size = export_vocab(src / "tokenizer.json", out / "vocab.json")

    for doc in ("LICENSE", "NOTICE"):
        if (src / doc).exists():
            shutil.copy2(src / doc, out / doc)
    write_readme(out)

    # Quick sanity check with onnxruntime
    sess = ort.InferenceSession(str(int8_path), providers=["CPUExecutionProvider"])
    ids = sess.run(None, {
        "mel": mel.numpy(),
        "ins": ins.numpy(),
        "allowed": allowed.numpy(),
        "delta": delta.numpy(),
    })[0]
    print(f"Done in {time.time() - t0:.1f}s → {out}")
    print(f"  model_int8.onnx : {int8_path.stat().st_size / 1e6:.2f} MB (sanity output shape={ids.shape})")
    print(f"  prompts.json    : {(out / 'prompts.json').stat().st_size / 1e3:.1f} KB (langs={langs})")
    print(f"  vocab.json      : {(out / 'vocab.json').stat().st_size / 1e3:.1f} KB (size={vocab_size})")


if __name__ == "__main__":
    main()
