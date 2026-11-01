/**
 * Demo-grade frontal green-channel rPPG.
 *
 * Textbook POS-adjacent pipeline: centre ROI, mean green, detrend, autocorrelation BPM.
 * This is NOT Pulse-Derived Key, NOT Living Lock, NOT a face template.
 * Templates live in this tab's memory only. Nothing is uploaded.
 *
 * © 2026 ARTEK SAS — PATH™
 */

export const TEMPLATE_LEN = 128;
export const MIN_SECONDS = 8;
export const MIN_FRAMES = 90;
export const MIN_SNR = 1.25;
export const MATCH_UNLOCK = 0.5;
export const MATCH_REJECT = 0.3;
export const BPM_SLACK = 18;
export const BPM_MIN = 45;
export const BPM_MAX = 150;

export type PulseTemplate = {
  waveform: Float32Array;
  bpm: number;
  snr: number;
};

export type OwnerVerdict = "unlock" | "reject" | "uncertain" | "no_owner" | "bad_probe";

export type OwnerMatch = {
  verdict: OwnerVerdict;
  score: number;
};

export function detrend(xs: number[], window: number): number[] {
  const w = Math.max(3, Math.floor(window));
  const out = new Array<number>(xs.length);
  let acc = 0;
  for (let i = 0; i < xs.length; i++) {
    acc += xs[i];
    if (i >= w) acc -= xs[i - w];
    const n = i < w ? i + 1 : w;
    out[i] = xs[i] - acc / n;
  }
  return out;
}

export function meanFps(timestampsMs: number[]): number {
  if (timestampsMs.length < 2) return 30;
  const dt = (timestampsMs[timestampsMs.length - 1]! - timestampsMs[0]!) / 1000;
  if (!(dt > 0.2)) return 30;
  return (timestampsMs.length - 1) / dt;
}

export function autocorrBpm(xs: number[], fps: number): { bpm: number; snr: number } {
  const n = xs.length;
  if (n < 32 || !(fps > 8)) return { bpm: 0, snr: 0 };
  const minLag = Math.max(2, Math.round((fps * 60) / BPM_MAX));
  const maxLag = Math.min(n - 4, Math.round((fps * 60) / BPM_MIN));
  if (maxLag <= minLag) return { bpm: 0, snr: 0 };

  let energy = 0;
  for (const x of xs) energy += x * x;
  if (!(energy > 0)) return { bpm: 0, snr: 0 };

  let best = -Infinity;
  let bestLag = minLag;
  const scores: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    const m = n - lag;
    let acc = 0;
    let s0 = 0;
    let s1 = 0;
    for (let i = 0; i < m; i++) {
      const a = xs[i]!;
      const b = xs[i + lag]!;
      acc += a * b;
      s0 += a * a;
      s1 += b * b;
    }
    const v = s0 > 0 && s1 > 0 ? acc / Math.sqrt(s0 * s1) : 0;
    scores.push(v);
    if (v > best) {
      best = v;
      bestLag = lag;
    }
  }
  const others = scores
    .map((v, i) => ({ v, lag: minLag + i }))
    .filter((x) => Math.abs(x.lag - bestLag) > 2)
    .map((x) => Math.abs(x.v))
    .sort((a, b) => a - b);
  const med = others[Math.floor(others.length / 2)] ?? 0.2;
  if (bestLag <= minLag || bestLag >= maxLag) return { bpm: 0, snr: 0 };
  const bpm = (60 * fps) / bestLag;
  const snr = best / Math.max(med, 0.05);
  return { bpm, snr };
}

export function resample(xs: number[], len: number): Float32Array {
  const out = new Float32Array(len);
  if (xs.length === 0) return out;
  if (xs.length === 1) {
    out.fill(xs[0]!);
    return out;
  }
  const last = xs.length - 1;
  for (let i = 0; i < len; i++) {
    const t = (i / (len - 1)) * last;
    const i0 = Math.floor(t);
    const i1 = Math.min(last, i0 + 1);
    const f = t - i0;
    out[i] = xs[i0]! * (1 - f) + xs[i1]! * f;
  }
  return out;
}

export function zscore(xs: Float32Array): Float32Array {
  let mean = 0;
  for (const x of xs) mean += x;
  mean /= Math.max(1, xs.length);
  let v = 0;
  for (const x of xs) v += (x - mean) ** 2;
  const sd = Math.sqrt(v / Math.max(1, xs.length)) || 1;
  const out = new Float32Array(xs.length);
  for (let i = 0; i < xs.length; i++) out[i] = (xs[i]! - mean) / sd;
  return out;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d > 0 ? dot / d : 0;
}

export function templateFromSignal(green: number[], timestampsMs: number[]): PulseTemplate | null {
  if (green.length < MIN_FRAMES || timestampsMs.length !== green.length) return null;
  const spanSec = (timestampsMs[timestampsMs.length - 1]! - timestampsMs[0]!) / 1000;
  if (spanSec < MIN_SECONDS - 0.3) return null;
  let mean = 0;
  for (const g of green) mean += g;
  mean /= green.length;
  if (mean < 28) return null;
  const fps = meanFps(timestampsMs);
  const filtered = detrend(green, Math.round(fps * 1.2));
  const { bpm, snr } = autocorrBpm(filtered, fps);
  if (!(bpm >= BPM_MIN && bpm <= BPM_MAX) || snr < MIN_SNR) return null;
  return {
    waveform: zscore(resample(filtered, TEMPLATE_LEN)),
    bpm,
    snr,
  };
}

export function matchOwner(enrolled: PulseTemplate | null, probe: PulseTemplate | null): OwnerMatch {
  if (!enrolled) return { verdict: "no_owner", score: 0 };
  if (!probe) return { verdict: "bad_probe", score: 0 };
  const score = cosine(enrolled.waveform, probe.waveform);
  const bpmOk = Math.abs(enrolled.bpm - probe.bpm) <= BPM_SLACK;
  if (score >= MATCH_UNLOCK && bpmOk && probe.snr >= MIN_SNR) return { verdict: "unlock", score };
  if (score < MATCH_REJECT || !bpmOk) return { verdict: "reject", score };
  return { verdict: "uncertain", score };
}

/** Orthogonal waveform so a solo tester can see a stranger reject. */
export function strangerTemplate(enrolled: PulseTemplate): PulseTemplate {
  const out = new Float32Array(TEMPLATE_LEN);
  for (let i = 0; i < TEMPLATE_LEN; i++) {
    out[i] = Math.sin((2 * Math.PI * 5 * i) / TEMPLATE_LEN);
  }
  return {
    waveform: zscore(out),
    bpm: enrolled.bpm >= 90 ? 58 : 112,
    snr: enrolled.snr,
  };
}

export function roiMeanGreen(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): { green: number; pixels: number } | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const cw = 160;
  const ch = 120;
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const sx = vw * 0.3;
  const sy = vh * 0.18;
  const sw = vw * 0.4;
  const sh = vh * 0.5;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, cw, ch);
  const data = ctx.getImageData(0, 0, cw, ch).data;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    if (r > 45 && g > 28 && r >= b * 0.9) {
      sum += g;
      n++;
    }
  }
  if (n < 80) {
    let all = 0;
    for (let i = 0; i < data.length; i += 4) all += data[i + 1]!;
    return { green: all / (cw * ch), pixels: cw * ch };
  }
  return { green: sum / n, pixels: n };
}
