#!/usr/bin/env python3
"""Export ckiplab/bert-base-chinese (BertForMaskedLM) to dynamic-quantized int8 ONNX
for browser inference with onnxruntime-web.

Usage:
    data/.venv/bin/python scripts/export_bert_onnx.py [--out data/bert-base-chinese-onnx]
"""
import argparse
import os
import shutil
import time
import numpy as np
import torch
import onnxruntime as ort
from onnxruntime.quantization import quantize_dynamic, QuantType
from transformers import AutoTokenizer, AutoModelForMaskedLM


def export_model(model_id: str, out_dir: str) -> None:
    os.makedirs(out_dir, exist_ok=True)
    fp32_path = os.path.join(out_dir, "model_fp32.onnx")
    int8_path = os.path.join(out_dir, "model_int8.onnx")

    print(f"Loading {model_id}...")
    t0 = time.time()
    tokenizer = AutoTokenizer.from_pretrained(model_id)
    model = AutoModelForMaskedLM.from_pretrained(model_id, attn_implementation="eager")
    model.eval()
    print(f"Loaded in {time.time() - t0:.1f}s")

    # Save vocab.txt (one token per line, index = token ID) for lightweight browser tokenizer
    vocab = tokenizer.get_vocab()
    id_to_tok = [""] * len(vocab)
    for tok, idx in vocab.items():
        id_to_tok[idx] = tok
    with open(os.path.join(out_dir, "vocab.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(id_to_tok) + "\n")

    # Dummy inputs with dynamic batch & sequence length
    dummy = tokenizer("多名立委[MASK][MASK]財政部長", return_tensors="pt")
    input_names = ["input_ids", "attention_mask", "token_type_ids"]
    output_names = ["logits"]
    dynamic_axes = {
        "input_ids": {0: "batch", 1: "seq"},
        "attention_mask": {0: "batch", 1: "seq"},
        "token_type_ids": {0: "batch", 1: "seq"},
        "logits": {0: "batch", 1: "seq"},
    }

    print(f"Exporting FP32 ONNX -> {fp32_path}...")
    t1 = time.time()
    with torch.no_grad():
        torch.onnx.export(
            model,
            (dummy["input_ids"], dummy["attention_mask"], dummy["token_type_ids"]),
            fp32_path,
            input_names=input_names,
            output_names=output_names,
            dynamic_axes=dynamic_axes,
            opset_version=14,
            do_constant_folding=True,
            dynamo=False,
        )
    print(f"FP32 exported in {time.time() - t1:.1f}s ({os.path.getsize(fp32_path) / 1e6:.1f} MB)")

    print(f"Quantizing to QUInt8 (per_channel) -> {int8_path}...")
    t2 = time.time()
    quantize_dynamic(
        model_input=fp32_path,
        model_output=int8_path,
        weight_type=QuantType.QUInt8,
        per_channel=True,
        op_types_to_quantize=["MatMul", "Gemm", "Gather"],
    )
    print(f"Quantized in {time.time() - t2:.1f}s ({os.path.getsize(int8_path) / 1e6:.1f} MB)")

    # Remove intermediate FP32 model to save disk space
    os.remove(fp32_path)

    # Sanity check: compare PyTorch FP32 vs ONNX int8 on masked test sentence
    with torch.no_grad():
        pt_logits = model(**dummy).logits.numpy()
    sess = ort.InferenceSession(int8_path, providers=["CPUExecutionProvider"])
    ort_logits = sess.run(
        None,
        {
            "input_ids": dummy["input_ids"].numpy().astype(np.int64),
            "attention_mask": dummy["attention_mask"].numpy().astype(np.int64),
            "token_type_ids": dummy["token_type_ids"].numpy().astype(np.int64),
        },
    )[0]

    mask_positions = np.where(dummy["input_ids"].numpy()[0] == tokenizer.mask_token_id)[0]
    for pos in mask_positions:
        pt_top = tokenizer.decode([int(np.argmax(pt_logits[0, pos]))])
        ort_top = tokenizer.decode([int(np.argmax(ort_logits[0, pos]))])
        cos = float(
            np.dot(pt_logits[0, pos], ort_logits[0, pos])
            / (np.linalg.norm(pt_logits[0, pos]) * np.linalg.norm(ort_logits[0, pos]))
        )
        print(f"  [MASK]@{pos}: PT top1={pt_top!r}, ORT-int8 top1={ort_top!r}, cosine={cos:.5f}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="ckiplab/bert-base-chinese")
    ap.add_argument("--out", default="data/bert-base-chinese-onnx")
    args = ap.parse_args()
    export_model(args.model, args.out)


if __name__ == "__main__":
    main()
