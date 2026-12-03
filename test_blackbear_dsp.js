// BlackBear-Flash-ASR 前端 DSP（重取樣、600 點 log-Mel、注意力幾何）與 CTC 解碼單元測試。
import assert from 'node:assert/strict';
import { computeFeatures, buildVocabTable, parsePrompts, decodeCtcTokens } from './src/blackbear-dsp.js';

// 1. 空音訊安全處理
{
  const empty = computeFeatures(new Float32Array(0), 16000);
  assert.equal(empty.frames, 0);
  assert.equal(empty.steps, 0);
  assert.equal(empty.mel.length, 0);
}

// 2. 1 秒 16 kHz 正弦波：驗證形狀、正規化（每幀均值 ~0、標準差 ~1）與 chunk-causal 遮罩
{
  const sr = 16000;
  const wave = new Float32Array(sr);
  for (let i = 0; i < sr; i++) wave[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
  const feat = computeFeatures(wave, sr);
  assert.equal(feat.frames, 99, '1s 16kHz -> 24000 samples -> floor((24000-600)/240)+2 = 99 frames');
  assert.equal(feat.steps, 50, 'stride-2 downsampling -> ceil(99/2) = 50 steps');
  assert.equal(feat.mel.length, 99 * 128);
  assert.equal(feat.allowed.length, 50 * 50);
  assert.equal(feat.delta.length, 50 * 50);

  // 每幀 log-Mel 皆無 NaN，且均值接近 0、標準差接近 1
  for (let f = 0; f < feat.frames; f++) {
    let sum = 0, sq = 0;
    for (let m = 0; m < 128; m++) {
      const v = feat.mel[f * 128 + m];
      assert.ok(Number.isFinite(v), `NaN/Inf at frame ${f} bin ${m}`);
      sum += v;
      sq += v * v;
    }
    const mean = sum / 128;
    const std = Math.sqrt(Math.max(0, sq / 128 - mean * mean));
    assert.ok(Math.abs(mean) < 1e-4, `frame ${f} mean=${mean}`);
    assert.ok(Math.abs(std - 1) < 1e-3, `frame ${f} std=${std}`);
  }

  // 對角線一定允許（自己可以看自己），且 delta[i, i] === 0
  for (let i = 0; i < feat.steps; i++) {
    assert.equal(feat.allowed[i * feat.steps + i], 1);
    assert.equal(feat.delta[i * feat.steps + i], 0);
  }
  // 跨 chunk 不可偷看未來（第 0 步不可看最後一步）
  assert.equal(feat.allowed[0 * feat.steps + (feat.steps - 1)], 0);
}

// 3. CTC greedy collapse + UTF-8 Byte-level BPE 解碼
{
  const enc = s => Buffer.from(s, 'utf8').toString('base64');
  // 模擬多字節中文被拆成兩個 byte token
  const taiBytes = Buffer.from('臺', 'utf8');
  const vocab = buildVocabTable([
    '',                                     // 0: blank
    taiBytes.subarray(0, 2).toString('base64'), // 1: 臺 的前 2 bytes
    taiBytes.subarray(2).toString('base64'),    // 2: 臺 的最後 1 byte
    enc('灣'),                              // 3: 灣
    enc('國語'),                            // 4: 國語
  ]);
  const text = decodeCtcTokens([0, 1, 1, 2, 0, 3, 3, 0, 4, 0], vocab);
  assert.equal(text, '臺灣國語');
}

// 4. prompts.json base64 解析
{
  const arr = new Float32Array([1.5, -2.25, 0.0, 3.75]);
  const b64 = Buffer.from(arr.buffer).toString('base64');
  const parsed = parsePrompts({ zh: { shape: [2, 2], b64 } });
  assert.deepEqual(parsed.zh.shape, [2, 2]);
  assert.deepEqual(Array.from(parsed.zh.data), [1.5, -2.25, 0.0, 3.75]);
}

console.log('blackbear-dsp: all checks passed');
