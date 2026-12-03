// BlackBear-Flash-ASR 前端特徵提取（16 kHz → 24 kHz 多相重取樣、600 點 RFFT log-Mel、
// 區塊因果注意力幾何）與 Byte-level BPE CTC 解碼。
// 算術與 OpenFormosa/blackbear-flash-asr 的 model.py 完全對齊，不依賴任何外部套件。
'use strict';

const TARGET_RATE = 24000;
const N_MELS = 128;
const WIN_LENGTH = 600;
const HOP_LENGTH = 240;
const CHUNK_MS = 640;
const LEFT_WINDOW_SAMPLES = 2560 * TARGET_RATE / 1000; // 61440
const RADIUS = 16;
const BIG = 1e12;

// ------------------------------------------------------------------ Radix-2 FFT + Bluestein N=600
const FFT_M = 2048; // >= 2 * WIN_LENGTH - 1 (1199)
const BIT_REV = new Uint16Array(FFT_M);
const TW_COS = new Float64Array(FFT_M / 2);
const TW_SIN = new Float64Array(FFT_M / 2);
{
  const bits = 11; // log2(2048)
  for (let i = 0; i < FFT_M; i++) {
    let x = i, r = 0;
    for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    BIT_REV[i] = r;
  }
  for (let k = 0; k < FFT_M / 2; k++) {
    const a = -2 * Math.PI * k / FFT_M;
    TW_COS[k] = Math.cos(a);
    TW_SIN[k] = Math.sin(a);
  }
}

function fftInPlace(re, im, inverse) {
  const n = FFT_M;
  for (let i = 0; i < n; i++) {
    const j = BIT_REV[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sign = inverse ? -1 : 1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, tw = 0; j < half; j++, tw += step) {
        const wr = TW_COS[tw];
        const wi = sign * TW_SIN[tw];
        const u = i + j;
        const v = u + half;
        const tr = wr * re[v] - wi * im[v];
        const ti = wr * im[v] + wi * re[v];
        re[v] = re[u] - tr;
        im[v] = im[u] - ti;
        re[u] += tr;
        im[u] += ti;
      }
    }
  }
  if (inverse) {
    const inv = 1 / n;
    for (let i = 0; i < n; i++) { re[i] *= inv; im[i] *= inv; }
  }
}

// Precompute Bluestein chirp tables for N = 600
const CHIRP_COS = new Float64Array(WIN_LENGTH);
const CHIRP_SIN = new Float64Array(WIN_LENGTH);
const B_FFT_RE = new Float64Array(FFT_M);
const B_FFT_IM = new Float64Array(FFT_M);
{
  for (let k = 0; k < WIN_LENGTH; k++) {
    const angle = Math.PI * ((k * k) % (2 * WIN_LENGTH)) / WIN_LENGTH;
    CHIRP_COS[k] = Math.cos(angle);
    CHIRP_SIN[k] = Math.sin(angle);
  }
  B_FFT_RE[0] = 1;
  B_FFT_IM[0] = 0;
  for (let k = 1; k < WIN_LENGTH; k++) {
    B_FFT_RE[k] = CHIRP_COS[k];
    B_FFT_IM[k] = CHIRP_SIN[k];
    B_FFT_RE[FFT_M - k] = CHIRP_COS[k];
    B_FFT_IM[FFT_M - k] = CHIRP_SIN[k];
  }
  fftInPlace(B_FFT_RE, B_FFT_IM, false);
}

// Precompute Hann window (periodic, matching torch.hann_window(600)) and 128-bin Mel filterbank
const HANN_WINDOW = new Float32Array(WIN_LENGTH);
for (let i = 0; i < WIN_LENGTH; i++) {
  HANN_WINDOW[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WIN_LENGTH);
}

const N_BINS = WIN_LENGTH / 2 + 1; // 301
const MEL_FILTERS = new Float32Array(N_BINS * N_MELS);
{
  const melMax = 2595 * Math.log10(1 + (TARGET_RATE / 2) / 700);
  const points = new Float64Array(N_MELS + 2);
  for (let i = 0; i < N_MELS + 2; i++) {
    const m = (melMax * i) / (N_MELS + 1);
    points[i] = 700 * (Math.pow(10, m / 2595) - 1);
  }
  for (let b = 0; b < N_BINS; b++) {
    const hz = (b * TARGET_RATE) / WIN_LENGTH;
    const row = b * N_MELS;
    for (let m = 0; m < N_MELS; m++) {
      const lo = (hz - points[m]) / (points[m + 1] - points[m]);
      const hi = (points[m + 2] - hz) / (points[m + 2] - points[m + 1]);
      MEL_FILTERS[row + m] = Math.max(0, Math.min(lo, hi));
    }
  }
}

// ------------------------------------------------------------------ Polyphase Resampler
function gcd(a, b) {
  while (b) { const t = a % b; a = b; b = t; }
  return a;
}

function sinc(x) {
  if (Math.abs(x) < 1e-12) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

const kernelCache = new Map();
function polyphaseKernel(sourceRate) {
  if (kernelCache.has(sourceRate)) return kernelCache.get(sourceRate);
  const g = gcd(sourceRate, TARGET_RATE);
  const p = sourceRate / g;
  const q = TARGET_RATE / g;
  const cutoff = 0.95 * Math.min(1, TARGET_RATE / sourceRate);
  const shifts = [];
  let maxShift = 0;
  for (let r = 0; r < q; r++) {
    const s = Math.floor((r * p) / q);
    shifts.push(s);
    if (s > maxShift) maxShift = s;
  }
  const kLen = RADIUS * 2 + maxShift;
  const kernels = [];
  for (let r = 0; r < q; r++) {
    const row = new Float32Array(kLen);
    const pos = (r * sourceRate) / TARGET_RATE;
    const frac = pos - Math.floor(pos);
    const w = new Float64Array(2 * RADIUS);
    let sum = 0;
    for (let i = 0; i < 2 * RADIUS; i++) {
      const off = -RADIUS + 1 + i;
      const d = frac - off;
      if (Math.abs(d) < RADIUS) {
        const val = cutoff * sinc(d * cutoff) * (0.5 + 0.5 * Math.cos((Math.PI * d) / RADIUS));
        w[i] = val;
        sum += val;
      }
    }
    const sh = shifts[r];
    for (let i = 0; i < 2 * RADIUS; i++) row[sh + i] = w[i] / sum;
    kernels.push(row);
  }
  const entry = { kernels, kLen, p, q };
  kernelCache.set(sourceRate, entry);
  return entry;
}

function resampleTo24k(wave, sourceRate, nOut) {
  if (sourceRate === TARGET_RATE) return wave;
  const { kernels, kLen, p, q } = polyphaseKernel(sourceRate);
  const m = Math.ceil(nOut / q);
  const out = new Float32Array(m * q);
  const padLeft = RADIUS - 1;
  const wLen = wave.length;
  for (let t = 0; t < m; t++) {
    const srcBase = t * p - padLeft;
    const outBase = t * q;
    for (let r = 0; r < q; r++) {
      const k = kernels[r];
      let acc = 0;
      for (let j = 0; j < kLen; j++) {
        const idx = srcBase + j;
        if (idx >= 0 && idx < wLen) acc += wave[idx] * k[j];
      }
      out[outBase + r] = acc;
    }
  }
  return out;
}

// ------------------------------------------------------------------ Frame Plan & Log-Mel
function framePlan(nSrc, sourceRate) {
  const nOut = Math.floor((nSrc * TARGET_RATE + sourceRate - 1) / sourceRate);
  const nFull = Math.max(0, Math.floor((nOut - WIN_LENGTH) / HOP_LENGTH) + 1);
  const nFrames = nOut > 0 ? nFull + 1 : 0;
  const repEnd = new Float64Array(nFrames);
  const chunk = new Float64Array(nFrames);
  const step = CHUNK_MS * 24;
  const fullChunksEnd = Math.floor(nOut / step) * step;
  const lastChunk = Math.floor(nOut / step) + 1;

  for (let k = 0; k < nFrames; k++) {
    const start = k * HOP_LENGTH;
    const end = Math.min(start + WIN_LENGTH, nOut);
    const complete = (end - start) === WIN_LENGTH;
    let avail, eof;
    if (sourceRate !== TARGET_RATE) {
      const center = Math.floor((Math.max(0, end - 1) * sourceRate) / TARGET_RATE);
      avail = Math.floor((Math.min(center + RADIUS + 1, nSrc) * TARGET_RATE + sourceRate - 1) / sourceRate);
      eof = !complete || (center + RADIUS + 1 > nSrc);
    } else {
      avail = end;
      eof = !complete;
    }
    repEnd[k] = end;
    const regular = !eof && avail <= fullChunksEnd;
    chunk[k] = regular ? Math.floor((avail + step - 1) / step) : lastChunk;
  }

  // stage(2): stride-2 downsampling
  const nSteps = Math.floor((nFrames + 1) / 2);
  const repStage = new Float64Array(nSteps);
  const chunkStage = new Float64Array(nSteps);
  for (let i = 0; i < nSteps; i++) {
    repStage[i] = repEnd[i * 2];
    chunkStage[i] = chunk[i * 2];
  }
  return { nOut, nFrames, nSteps, repStage, chunkStage };
}

function computeFeatures(wave, sourceRate = 16000) {
  const nSrc = wave.length;
  const plan = framePlan(nSrc, sourceRate);
  const { nOut, nFrames, nSteps, repStage, chunkStage } = plan;
  if (nFrames === 0) {
    return {
      mel: new Float32Array(0),
      frames: 0,
      steps: 0,
      allowed: new Uint8Array(0),
      delta: new Float32Array(0),
    };
  }

  const y24 = resampleTo24k(wave, sourceRate, nOut);
  const total = (nFrames - 1) * HOP_LENGTH + WIN_LENGTH;
  const y = new Float32Array(total);
  const copyLen = Math.min(nOut, y24.length, total);
  for (let i = 0; i < copyLen; i++) y[i] = y24[i];

  const mel = new Float32Array(nFrames * N_MELS);
  const aRe = new Float64Array(FFT_M);
  const aIm = new Float64Array(FFT_M);
  const power = new Float32Array(N_BINS);

  for (let f = 0; f < nFrames; f++) {
    const off = f * HOP_LENGTH;
    aRe.fill(0);
    aIm.fill(0);
    for (let k = 0; k < WIN_LENGTH; k++) {
      const sample = y[off + k] * HANN_WINDOW[k];
      aRe[k] = sample * CHIRP_COS[k];
      aIm[k] = -sample * CHIRP_SIN[k];
    }
    fftInPlace(aRe, aIm, false);
    for (let i = 0; i < FFT_M; i++) {
      const r = aRe[i] * B_FFT_RE[i] - aIm[i] * B_FFT_IM[i];
      const im = aRe[i] * B_FFT_IM[i] + aIm[i] * B_FFT_RE[i];
      aRe[i] = r;
      aIm[i] = im;
    }
    fftInPlace(aRe, aIm, true);
    for (let b = 0; b < N_BINS; b++) {
      const re = aRe[b] * CHIRP_COS[b] + aIm[b] * CHIRP_SIN[b];
      const im = aIm[b] * CHIRP_COS[b] - aRe[b] * CHIRP_SIN[b];
      power[b] = re * re + im * im;
    }

    const rowBase = f * N_MELS;
    let sum = 0;
    for (let m = 0; m < N_MELS; m++) {
      let acc = 0;
      for (let b = 0; b < N_BINS; b++) {
        const w = MEL_FILTERS[b * N_MELS + m];
        if (w !== 0) acc += power[b] * w;
      }
      const v = Math.log(acc > 1e-10 ? acc : 1e-10);
      mel[rowBase + m] = v;
      sum += v;
    }
    const mean = sum / N_MELS;
    let varSum = 0;
    for (let m = 0; m < N_MELS; m++) {
      const d = mel[rowBase + m] - mean;
      varSum += d * d;
    }
    const std = Math.max(Math.sqrt(varSum / N_MELS), 1e-5);
    const invStd = 1 / std;
    for (let m = 0; m < N_MELS; m++) {
      mel[rowBase + m] = (mel[rowBase + m] - mean) * invStd;
    }
  }

  // Attention geometry: allowed [1, 1, L, L] (bool/uint8), delta [1, 1, L, L] (float32)
  const L = nSteps;
  const allowed = new Uint8Array(L * L);
  const delta = new Float32Array(L * L);
  for (let i = 0; i < L; i++) {
    const qT = repStage[i];
    const qC = chunkStage[i];
    const row = i * L;
    for (let j = 0; j < L; j++) {
      const kT = repStage[j];
      const ok = chunkStage[j] <= qC && kT >= qT - LEFT_WINDOW_SAMPLES;
      allowed[row + j] = ok ? 1 : 0;
      delta[row + j] = ok ? Math.abs(qT - kT) / TARGET_RATE : 0;
    }
  }

  return { mel, frames: nFrames, steps: nSteps, allowed, delta };
}

// ------------------------------------------------------------------ Base64 & CTC BPE Decoding
function decodeBase64(b64) {
  if (!b64) return new Uint8Array(0);
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function buildVocabTable(tokensB64) {
  return tokensB64.map(decodeBase64);
}

function parsePrompts(promptsJson) {
  const out = {};
  for (const [lang, item] of Object.entries(promptsJson)) {
    const bytes = decodeBase64(item.b64);
    const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    out[lang] = { shape: item.shape, data };
  }
  return out;
}

const utf8Decoder = new TextDecoder('utf-8');

function decodeCtcTokens(tokenIds, vocabTable) {
  const collapsed = [];
  let last = -1;
  let totalBytes = 0;
  for (let i = 0; i < tokenIds.length; i++) {
    const id = Number(tokenIds[i]);
    if (id !== last && id > 0 && id < vocabTable.length) {
      const piece = vocabTable[id];
      if (piece.length) {
        collapsed.push(piece);
        totalBytes += piece.length;
      }
    }
    last = id;
  }
  const merged = new Uint8Array(totalBytes);
  let off = 0;
  for (let i = 0; i < collapsed.length; i++) {
    merged.set(collapsed[i], off);
    off += collapsed[i].length;
  }
  return utf8Decoder.decode(merged).trim();
}

export {
  TARGET_RATE,
  N_MELS,
  WIN_LENGTH,
  HOP_LENGTH,
  computeFeatures,
  buildVocabTable,
  parsePrompts,
  decodeCtcTokens,
};
