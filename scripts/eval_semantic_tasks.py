"""BERT 語意檢誤候選評分（scripts/eval_semantic_tasks.mjs 的第二段）。

讀 mjs 產生的 tasks.json（每個文字片段的 left／from／right／cands），用
ckiplab/bert-base-chinese 對每個候選算遮罩位置的對數機率差，輸出 scores.json。
沒有 transformers/torch 時直接說明安裝方式，不做任何事。

用法（由 mjs 自動呼叫，也可單獨跑已經產生的 tasks.json）：
  python3 scripts/eval_semantic_tasks.py --tasks /tmp/eval/tasks.json --out /tmp/eval/scores.json

需要：transformers、torch（或 onnxruntime，見 docs/csc-wasm-eval.md）。
"""
import argparse
import json
import sys
import time

try:
    import torch
    from transformers import BertForMaskedLM, BertTokenizer
except ImportError as error:
    print(f'缺少 torch／transformers：{error}', file=sys.stderr)
    print('請先安裝，例如：uv pip install --python data/bbvenv/bin/python torch transformers', file=sys.stderr)
    sys.exit(2)


def pick_device(name):
    if name != 'auto':
        return torch.device(name)
    if torch.backends.mps.is_available():
        return torch.device('mps')
    if torch.cuda.is_available():
        return torch.device('cuda')
    return torch.device('cpu')


def build(tok, texts, half=64):
    tasks = []
    for key, entry in texts.items():
        for task in entry.get('tasks') or []:
            ln = len(task['from'])
            left = tok(task.get('left', ''), add_special_tokens=False)['input_ids'][-half:]
            right = tok(task.get('right', ''), add_special_tokens=False)['input_ids'][:half]
            cands = []
            for cand in task['cands']:
                ids = tok(cand, add_special_tokens=False)['input_ids']
                if len(ids) == ln:
                    cands.append((cand, ids))
            if not cands:
                continue
            ids = [tok.cls_token_id] + left + [tok.mask_token_id] * ln + right + [tok.sep_token_id]
            tasks.append({
                'key': key,
                'id': task['id'],
                'ln': ln,
                'cands': cands,
                'ids': ids,
                'mask': 1 + len(left),
            })
    # 長度相近的一起跑，減少 padding
    tasks.sort(key=lambda task: len(task['ids']))
    return tasks


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tasks', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--model', default='ckiplab/bert-base-chinese')
    parser.add_argument('--batch', type=int, default=16)
    parser.add_argument('--device', default='auto', help='auto／mps／cuda／cpu')
    args = parser.parse_args()

    payload = json.load(open(args.tasks, encoding='utf-8'))
    texts = payload.get('texts') or {}
    device = pick_device(args.device)
    print(f'載入 {args.model}（{device}）…', flush=True)
    tok = BertTokenizer.from_pretrained(args.model)
    model = BertForMaskedLM.from_pretrained(args.model).to(device).eval()

    tasks = build(tok, texts)
    print(f'評分 {len(tasks)} 個候選片段…', flush=True)
    scores = {}
    started = time.time()
    with torch.inference_mode():
        for offset in range(0, len(tasks), args.batch):
            batch = tasks[offset:offset + args.batch]
            width = max(len(task['ids']) for task in batch)
            input_ids = torch.zeros((len(batch), width), dtype=torch.long)
            attention = torch.zeros((len(batch), width), dtype=torch.long)
            for i, task in enumerate(batch):
                input_ids[i, :len(task['ids'])] = torch.tensor(task['ids'])
                attention[i, :len(task['ids'])] = 1
            logits = model(
                input_ids=input_ids.to(device),
                attention_mask=attention.to(device),
            ).logits
            for i, task in enumerate(batch):
                rows = logits[i, task['mask']:task['mask'] + task['ln']].float().cpu()
                log_probs = torch.log_softmax(rows, dim=-1)
                item = {}
                for cand, ids in task['cands']:
                    item[cand] = float(sum(log_probs[k, ids[k]] for k in range(task['ln'])))
                scores.setdefault(task['key'], {})[str(task['id'])] = item
            if offset % (args.batch * 20) == 0:
                done = offset + len(batch)
                print(f'  {done}/{len(tasks)}（{time.time() - started:.1f}s）', flush=True)

    json.dump(scores, open(args.out, 'w', encoding='utf-8'), ensure_ascii=False)
    print(f'完成：{len(tasks)} 個片段、{time.time() - started:.1f}s → {args.out}', flush=True)


if __name__ == '__main__':
    main()
