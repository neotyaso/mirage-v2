export const ANALYSIS_HZ = 100;

export type BeatGrid = {
  bpm: number;
  firstBeat: number;
  confidence: number;
};

export type BandFeatures = {
  count: number;
  rate: number;
  duration: number;
  level: Float32Array;
  bass: Float32Array;
  bright: Float32Array;
  voice: Float32Array;
  lowRms: Float32Array;
  midRms: Float32Array;
  highRms: Float32Array;
  lowOnset: Float32Array;
  midOnset: Float32Array;
  highOnset: Float32Array;
  lowJump: Float32Array;
  highJump: Float32Array;
  combinedOnset: Float32Array;
  rmsMean: number;
  rmsPeak: number;
  signalQuality: number;
};

export type BarAccent = {
  lowAccent: number;
  highAccent: number;
  accentConfidence: number;
};

export type BarAccentResult = {
  bars: BarAccent[];
  overallConfidence: number;
};

const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);

function computeAdaptiveBandOnset(
  rms: Float32Array,
  rawFlux: Float32Array,
  stdWeight: number,
  absFloor: number,
  minRelJump: number,
  relJumpSpan: number,
): { onset: Float32Array; jump: Float32Array } {
  const n = rms.length;
  const onset = new Float32Array(n);
  const jump = new Float32Array(n);
  if (n < 3) return { onset, jump };

  const prefixFlux = new Float64Array(n + 1);
  const prefixFluxSq = new Float64Array(n + 1);
  const prefixRms = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const f = rawFlux[i];
    prefixFlux[i + 1] = prefixFlux[i] + f;
    prefixFluxSq[i + 1] = prefixFluxSq[i] + f * f;
    prefixRms[i + 1] = prefixRms[i] + rms[i];
  }

  const radius = 12; // +/- 120 ms window around each 10 ms frame
  for (let i = 1; i < n; i++) {
    const f = rawFlux[i];
    if (f <= absFloor) continue;
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n, i + radius + 1);
    const span = hi - lo;
    const meanFlux = (prefixFlux[hi] - prefixFlux[lo]) / span;
    const meanSq = (prefixFluxSq[hi] - prefixFluxSq[lo]) / span;
    const variance = Math.max(0, meanSq - meanFlux * meanFlux);
    const stdFlux = Math.sqrt(variance);

    // Compare against the local pre-onset + neighborhood RMS so stationary noise
    // (whose frame-to-frame RMS fluctuates only ~8-18% around its mean) is gated out.
    const preLo = Math.max(0, i - 10);
    const preHi = Math.max(preLo + 1, i);
    const preRms = (prefixRms[preHi] - prefixRms[preLo]) / (preHi - preLo);
    const localRms = (prefixRms[hi] - prefixRms[lo]) / span;
    const refRms = Math.max(localRms * 0.72, preRms);
    const relJump = f / (refRms + 0.012);
    const jumpGate = clamp01((relJump - minRelJump) / relJumpSpan);
    if (jumpGate <= 0) continue;

    // Continuous narrowband noise fluctuates around ~2-3x meanFlux; real impulsive attacks
    // (even 16th-note subdivisions) spike 5-18x above the 250 ms local mean flux.
    const promGate = clamp01((f / (meanFlux + 0.004) - 2.1) / 1.5);
    if (promGate <= 0) continue;

    const threshold = meanFlux + stdWeight * stdFlux + absFloor;
    const excess = f - threshold;
    if (excess > 0) {
      onset[i] = excess * jumpGate * promGate;
      jump[i] = jumpGate * promGate;
    }
  }
  return { onset, jump };
}

/**
 * Extracts 10 ms multi-band features (low/mid/high energy, spectral flux, adaptive
 * low/high transient onsets, and mid-band periodicity voice cue) from mono PCM.
 */
export function extractBandFeatures(pcm: Float32Array, rate: number, duration: number): BandFeatures {
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 8000;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : pcm.length / safeRate;
  const count = Math.max(1, Math.ceil(safeDuration * ANALYSIS_HZ));

  const level = new Float32Array(count);
  const bass = new Float32Array(count);
  const bright = new Float32Array(count);
  const voice = new Float32Array(count);
  const lowRms = new Float32Array(count);
  const midRms = new Float32Array(count);
  const highRms = new Float32Array(count);
  const rawLowFlux = new Float32Array(count);
  const rawMidFlux = new Float32Array(count);
  const rawHighFlux = new Float32Array(count);

  const lowAlpha = 1 - Math.exp((-2 * Math.PI * 155) / safeRate);
  const highAlpha = 1 - Math.exp((-2 * Math.PI * 2450) / safeRate);
  let lo = 0;
  let hi = 0;
  let prevLowRms = 0;
  let prevMidRms = 0;
  let prevHighRms = 0;
  let prev2LowRms = 0;
  let prev2HighRms = 0;
  let rmsSum = 0;
  let rmsPeak = 0;

  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * safeRate) / ANALYSIS_HZ);
    const end = Math.min(pcm.length, Math.floor(((i + 1) * safeRate) / ANALYSIS_HZ));
    let sumA = 0;
    let sumB = 0;
    let sumC = 0;
    let sumAll = 0;
    for (let j = from; j < end; j++) {
      const sample = pcm[j];
      lo += lowAlpha * (sample - lo);
      hi += highAlpha * (sample - hi);
      const mid = hi - lo;
      const high = sample - hi;
      sumA += lo * lo;
      sumB += mid * mid;
      sumC += high * high;
      sumAll += sample * sample;
    }

    const n = Math.max(1, end - from);
    const invSqrtN = 1 / Math.sqrt(n);
    const a = Math.sqrt(sumA);
    const b = Math.sqrt(sumB);
    const c = Math.sqrt(sumC);
    const total = a + b + c + 1e-7;
    const frameRms = Math.sqrt(sumAll / n);

    level[i] = Math.log1p(10 * (a + b + c));
    bass[i] = a / total;
    bright[i] = c / total;

    const lRms = a * invSqrtN;
    const mRms = b * invSqrtN;
    const hRms = c * invSqrtN;
    lowRms[i] = lRms;
    midRms[i] = mRms;
    highRms[i] = hRms;

    rmsSum += frameRms;
    if (frameRms > rmsPeak) rmsPeak = frameRms;

    // Ignore frame 0 startup step so steady tones/noise don't inject an artificial edge transient.
    if (i >= 1) {
      // Narrowband (<155 Hz) noise has high 10 ms RMS variance (~1.5 cycles/frame).
      // Mild 2-frame (~20 ms) smoothing suppresses stochastic noise blips while keeping real kicks intact.
      const lowEnvNow = 0.65 * lRms + 0.35 * prevLowRms;
      const lowEnvPrev = i >= 2 ? 0.65 * prevLowRms + 0.35 * prev2LowRms : prevLowRms;
      const lowStep1 = Math.max(0, lowEnvNow - lowEnvPrev);
      const lowStep2 = i >= 2 ? Math.max(0, lowEnvNow - prev2LowRms) : 0;
      const midStep1 = Math.max(0, mRms - prevMidRms);
      const highStep1 = Math.max(0, hRms - prevHighRms);
      const highStep2 = i >= 2 ? Math.max(0, hRms - prev2HighRms) : 0;

      // Cross-band bleed suppression: if a frame is overwhelmingly low-frequency,
      // attenuate small filter-transient leakage into high flux and vice versa.
      const lowShare = lRms / (lRms + mRms + hRms + 1e-6);
      const highShare = hRms / (lRms + mRms + hRms + 1e-6);
      const lowClean = Math.max(lowStep1, 0.5 * lowStep2) * (highShare > 0.78 ? 0.25 : 1);
      const highClean = Math.max(highStep1, 0.55 * highStep2) * (lowShare > 0.8 ? 0.25 : 1);

      rawLowFlux[i] = lowClean;
      rawMidFlux[i] = midStep1;
      rawHighFlux[i] = highClean;
    }

    prev2LowRms = prevLowRms;
    prev2HighRms = prevHighRms;
    prevLowRms = lRms;
    prevMidRms = mRms;
    prevHighRms = hRms;

    // Sustained periodic mid-band energy as a lightweight vocal cue.
    if (i % 4 === 0 && b > 0.045 && b / total > 0.36 && from > safeRate / 20) {
      let periodic = 0;
      const minLag = Math.max(2, Math.floor(safeRate / 440));
      const maxLag = Math.floor(safeRate / 90);
      for (let lag = minLag; lag <= maxLag; lag += 2) {
        let dot = 0;
        let norm = 1e-8;
        const limitJ = Math.max(lag + 6, Math.floor(from - safeRate * 0.028));
        for (let j = from; j > limitJ; j -= 3) {
          const x = pcm[j] - pcm[j - 5];
          const y = pcm[j - lag] - pcm[j - lag - 5];
          dot += 2 * x * y;
          norm += x * x + y * y;
        }
        const corr = dot / norm;
        if (corr > periodic) periodic = corr;
      }
      voice[i] = clamp01((periodic - 0.28) * 2) * clamp01((b / total - 0.32) * 3);
    }
  }

  // Gate weak narrowband low-frequency fluctuations occurring inside loud broadband noise.
  // In broadband noise, local (mid + high) RMS is high while rawLowFlux / localBroadRms stays ~0.08-0.14.
  const prefixBroad = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) {
    prefixBroad[i + 1] = prefixBroad[i] + midRms[i] + highRms[i];
  }
  const broadRadius = 12;
  for (let i = 1; i < count; i++) {
    const f = rawLowFlux[i];
    if (f <= 0) continue;
    const lo = Math.max(0, i - broadRadius);
    const hi = Math.min(count, i + broadRadius + 1);
    const localBroad = (prefixBroad[hi] - prefixBroad[lo]) / (hi - lo);
    const broadRatio = f / (localBroad + 0.02);
    const gate = clamp01((broadRatio - 0.16) / 0.18);
    rawLowFlux[i] = f * gate;
  }

  const lowAdaptive = computeAdaptiveBandOnset(lowRms, rawLowFlux, 1.1, 0.006, 0.34, 0.3);
  const midAdaptive = computeAdaptiveBandOnset(midRms, rawMidFlux, 0.95, 0.004, 0.26, 0.3);
  const highAdaptive = computeAdaptiveBandOnset(highRms, rawHighFlux, 1.0, 0.0035, 0.22, 0.28);

  // Normalize each band's onset curve with an absolute floor before merging for tempo estimation
  // so backbeat patterns (kick on 1/3 + hi-hat/snare on 2/4) keep full beat-rate correlation.
  let maxLowO = 0;
  let maxMidO = 0;
  let maxHighO = 0;
  for (let i = 0; i < count; i++) {
    if (lowAdaptive.onset[i] > maxLowO) maxLowO = lowAdaptive.onset[i];
    if (midAdaptive.onset[i] > maxMidO) maxMidO = midAdaptive.onset[i];
    if (highAdaptive.onset[i] > maxHighO) maxHighO = highAdaptive.onset[i];
  }
  const lowScale = Math.max(0.035, maxLowO);
  const midScale = Math.max(0.035, maxMidO);
  const highScale = Math.max(0.03, maxHighO);

  const combinedOnset = new Float32Array(count);
  let onsetEnergy = 0;
  let activeFrames = 0;
  for (let i = 0; i < count; i++) {
    const c =
      0.95 * (lowAdaptive.onset[i] / lowScale) +
      0.5 * (midAdaptive.onset[i] / midScale) +
      0.95 * (highAdaptive.onset[i] / highScale);
    combinedOnset[i] = c;
    onsetEnergy += c;
    if (c > 0.06) activeFrames++;
  }

  const rmsMean = rmsSum / count;
  const ampQuality = clamp01((rmsPeak - 0.006) / 0.06);
  const onsetDensity = activeFrames / count;
  const transientQuality = clamp01(onsetEnergy / (count * 0.008 + 1e-6)) * clamp01(onsetDensity / 0.008);
  const signalQuality = ampQuality * transientQuality;

  return {
    count,
    rate: safeRate,
    duration: safeDuration,
    level,
    bass,
    bright,
    voice,
    lowRms,
    midRms,
    highRms,
    lowOnset: lowAdaptive.onset,
    midOnset: midAdaptive.onset,
    highOnset: highAdaptive.onset,
    lowJump: lowAdaptive.jump,
    highJump: highAdaptive.jump,
    combinedOnset,
    rmsMean,
    rmsPeak,
    signalQuality,
  };
}

/**
 * Estimates constant 4/4 tempo (BPM), first downbeat time (seconds), and beat grid confidence.
 * Uses zero-mean normalized autocorrelation on lightly smoothed adaptive onsets and
 * candidate phase-histogram refinement to reject noise and fractional-lag subharmonic errors.
 */
export function estimateBeatGrid(features: BandFeatures): BeatGrid {
  const { combinedOnset, lowOnset, midOnset, highOnset, count } = features;
  if (count < 80 || features.rmsPeak < 0.006) {
    return { bpm: 120, firstBeat: 0, confidence: 0 };
  }

  // Light 3-tap smoothing prevents sharp 10 ms pulses from losing correlation at non-integer lags
  // (e.g., 138 BPM = 43.48 frames/beat).
  const smooth = new Float32Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const v =
      (i > 0 ? 0.22 * combinedOnset[i - 1] : 0) +
      0.56 * combinedOnset[i] +
      (i + 1 < count ? 0.22 * combinedOnset[i + 1] : 0);
    smooth[i] = v;
    sum += v;
  }

  const mean = sum / count;
  if (mean < 1e-5) {
    return { bpm: 120, firstBeat: 0, confidence: 0 };
  }

  const centered = new Float32Array(count);
  let totalVar = 0;
  for (let i = 0; i < count; i++) {
    const d = smooth[i] - mean;
    centered[i] = d;
    totalVar += d * d;
  }
  if (totalVar < 1e-9) {
    return { bpm: 120, firstBeat: 0, confidence: 0 };
  }

  const minLag = 33; // ~181.8 BPM
  const maxLag = 85; // ~70.6 BPM

  function corr(lag: number): number {
    if (lag >= count - 4) return 0;
    let cross = 0;
    let a = 0;
    let b = 0;
    for (let i = lag; i < count; i++) {
      const x = centered[i];
      const y = centered[i - lag];
      cross += x * y;
      a += x * x;
      b += y * y;
    }
    if (a <= 1e-10 || b <= 1e-10 || cross <= 0) return 0;
    return cross / Math.sqrt(a * b);
  }

  const scores = new Float64Array(maxLag + 1);
  const rawCorrs = new Float64Array(maxLag + 1);
  const allScores: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    const c1 = corr(lag);
    const c2 = corr(2 * lag);
    const base = c1 + 0.45 * c2;
    rawCorrs[lag] = base;
    const prior = 1 - 0.16 * Math.abs(Math.log(lag / 50));
    const s = base * prior;
    scores[lag] = s;
    allScores.push(s);
  }

  allScores.sort((a, b) => a - b);
  const medianScore = allScores[Math.floor(allScores.length * 0.5)] || 0;

  // Gather top local maxima in the autocorrelation curve, plus harmonic relatives.
  const candidateLags = new Set<number>();
  const peaks: Array<{ lag: number; score: number }> = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    const left = lag > minLag ? scores[lag - 1] : 0;
    const right = lag < maxLag ? scores[lag + 1] : 0;
    if (scores[lag] >= left && scores[lag] >= right && scores[lag] > 0.04) {
      peaks.push({ lag, score: scores[lag] });
    }
  }
  peaks.sort((a, b) => b.score - a.score);
  if (!peaks.length || peaks[0].score < 0.08) {
    return { bpm: 120, firstBeat: 0, confidence: 0 };
  }

  for (const p of peaks.slice(0, 4)) {
    candidateLags.add(p.lag);
    for (const mult of [0.5, 2 / 3, 1.5, 2]) {
      const rel = Math.round(p.lag * mult);
      if (rel >= minLag && rel <= maxLag && scores[rel] > 0.05) {
        candidateLags.add(rel);
      }
    }
  }

  const bins = 96;
  const histogram = new Float64Array(bins);
  const evalBpm = (q10: number) => {
    const lag = 60000 / q10;
    histogram.fill(0);
    let histTotal = 0;
    for (let i = 0; i < count; i++) {
      const v = combinedOnset[i];
      if (v <= 0) continue;
      const bin = Math.floor((((i % lag) / lag) * bins)) % bins;
      histogram[bin] += v;
      histTotal += v;
    }
    let bestBin = 0;
    let bestPeak = 0;
    for (let i = 0; i < bins; i++) {
      let total = 0;
      for (let d = -4; d <= 4; d++) {
        total += (5 - Math.abs(d)) * histogram[(i + d + bins) % bins];
      }
      if (total > bestPeak) {
        bestPeak = total;
        bestBin = i;
      }
    }
    // Parabolic / centroid refinement within +/- 2 bins for sub-frame phase accuracy.
    let weightSum = 0;
    let offsetSum = 0;
    for (let d = -2; d <= 2; d++) {
      const w = histogram[(bestBin + d + bins) % bins];
      weightSum += w;
      offsetSum += d * w;
    }
    const refinedBin = (bestBin + (weightSum > 0 ? offsetSum / weightSum : 0) + bins) % bins;
    const phase = ((refinedBin + 0.5) * lag) / bins;
    // Normalized concentration: peak vs uniform expectation (weight sum of triangular kernel = 25).
    const concentration = histTotal > 0 ? bestPeak / (histTotal * (25 / bins) * 12) : 0;
    return { bpm: q10 / 10, phase, peak: bestPeak, concentration: clamp01(concentration) };
  };

  let bestCombined = -1;
  let chosen = { bpm: 120, phase: 0, concentration: 0, corrScore: 0 };

  for (const candLag of candidateLags) {
    const approxBpm = 6000 / candLag;
    const minQ = Math.max(700, Math.round(approxBpm * 10) - 28);
    const maxQ = Math.min(1820, Math.round(approxBpm * 10) + 28);
    let localBest = { bpm: approxBpm, phase: 0, peak: 0, concentration: 0 };
    for (let q = minQ; q <= maxQ; q++) {
      const res = evalBpm(q);
      if (res.peak > localBest.peak) localBest = res;
    }
    const lagFloat = 6000 / localBest.bpm;
    const nearestLag = Math.max(minLag, Math.min(maxLag, Math.round(lagFloat)));
    const corrScore = Math.max(
      scores[nearestLag],
      nearestLag > minLag ? scores[nearestLag - 1] : 0,
      nearestLag < maxLag ? scores[nearestLag + 1] : 0,
    );
    const prior = 1 - 0.16 * Math.abs(Math.log(lagFloat / 50));
    const combined = (0.72 * corrScore + 0.28 * localBest.concentration * prior) * (0.8 + 0.2 * localBest.concentration);
    if (combined > bestCombined) {
      bestCombined = combined;
      chosen = {
        bpm: localBest.bpm,
        phase: localBest.phase,
        concentration: localBest.concentration,
        corrScore,
      };
    }
  }

  const lag = 6000 / chosen.bpm;
  let phase = chosen.phase;
  if (phase > lag - 2) phase = 0;

  // Choose downbeat from 4-beat accents, weighting low-frequency transients (kick/downbeat) highest.
  const accent = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    const beat = Math.round((i - phase) / lag);
    if (beat >= 0 && Math.abs(i - phase - beat * lag) < 4) {
      accent[beat % 4] += 1.8 * lowOnset[i] + 0.85 * midOnset[i] + 0.55 * highOnset[i];
    }
  }
  const peakAccent = Math.max(...accent);
  const offset = peakAccent > 0 ? accent.findIndex(v => v >= 0.93 * peakAccent) : 0;

  const prominence = clamp01((chosen.corrScore - medianScore) / 0.55);
  const rawConf = clamp01(chosen.corrScore / 1.35) * (0.45 + 0.55 * prominence) * (0.35 + 0.65 * chosen.concentration);
  const confidence = clamp01(rawConf * (0.25 + 0.75 * features.signalQuality));

  if (confidence < 0.08) {
    return { bpm: 120, firstBeat: 0, confidence: 0 };
  }

  return {
    bpm: chosen.bpm,
    firstBeat: (phase + lag * Math.max(0, offset)) / ANALYSIS_HZ,
    confidence,
  };
}

/**
 * Estimates bar-resolution low/high transient accents and per-bar accent confidence.
 */
export function estimateBarAccents(features: BandFeatures, grid: BeatGrid, barCount: number): BarAccentResult {
  const safeBars = Math.max(1, barCount);
  const barLenSec = 240 / Math.max(40, grid.bpm);
  const beatFrames = (60 / Math.max(40, grid.bpm)) * ANALYSIS_HZ;
  const { lowOnset, highOnset, lowJump, highJump, count } = features;

  const rawLow = new Float64Array(safeBars);
  const rawHigh = new Float64Array(safeBars);
  const rawConf = new Float64Array(safeBars);

  for (let b = 0; b < safeBars; b++) {
    const start = Math.max(0, Math.floor((grid.firstBeat + b * barLenSec) * ANALYSIS_HZ));
    const end = Math.min(count, Math.floor((grid.firstBeat + (b + 1) * barLenSec) * ANALYSIS_HZ));
    const len = end - start;
    if (len <= 0) continue;

    // Partition each bar into 8 eighth-note slots and capture the peak transient per slot.
    // This gives a consistent accent estimate whether kicks/hats hit on 4 beats or 8 subdivisions.
    const slots = 8;
    let lowSlotSum = 0;
    let highSlotSum = 0;
    let lowPeakBar = 0;
    let highPeakBar = 0;
    let jumpWeightedSum = 0;
    let onsetWeightSum = 0;
    let alignedOnsetSum = 0;

    for (let s = 0; s < slots; s++) {
      const sFrom = start + Math.floor((s * len) / slots);
      const sEnd = Math.min(end, start + Math.floor(((s + 1) * len) / slots));
      let slotLowMax = 0;
      let slotHighMax = 0;
      for (let t = sFrom; t < sEnd; t++) {
        const lo = lowOnset[t];
        const hi = highOnset[t];
        if (lo > slotLowMax) slotLowMax = lo;
        if (hi > slotHighMax) slotHighMax = hi;
        if (lo > lowPeakBar) lowPeakBar = lo;
        if (hi > highPeakBar) highPeakBar = hi;

        const tot = lo + hi;
        if (tot > 0) {
          const j = (lo * lowJump[t] + hi * highJump[t]) / tot;
          jumpWeightedSum += j * tot;
          onsetWeightSum += tot;
          // Check alignment to eighth-note grid (0.5 beat spacing, +/- 35 ms tolerance).
          const relBeat = (t - grid.firstBeat * ANALYSIS_HZ) / beatFrames;
          const distHalfBeat = Math.abs(relBeat * 2 - Math.round(relBeat * 2)) * (beatFrames * 0.5);
          if (distHalfBeat <= 3.5) alignedOnsetSum += tot;
        }
      }
      lowSlotSum += slotLowMax;
      highSlotSum += slotHighMax;
    }

    const lowAvg = lowSlotSum / slots;
    const highAvg = highSlotSum / slots;
    // Blend average slot strength and peak hit so both dense and sparse strong accents register cleanly.
    rawLow[b] = 0.65 * lowAvg + 0.35 * lowPeakBar;
    rawHigh[b] = 0.65 * highAvg + 0.35 * highPeakBar;

    const peakStrength = Math.max(lowPeakBar, highPeakBar);
    const snrScore = clamp01((peakStrength - 0.004) / 0.032);
    const meanJump = onsetWeightSum > 0 ? jumpWeightedSum / onsetWeightSum : 0;
    const gridAlign = onsetWeightSum > 0 ? alignedOnsetSum / onsetWeightSum : 0;
    const gridSupport = 0.22 + 0.78 * clamp01(grid.confidence / 0.35);
    const rhythmFactor = (0.5 + 0.5 * gridAlign) * gridSupport;
    rawConf[b] = clamp01(snrScore * (0.25 + 0.75 * meanJump) * rhythmFactor);
  }

  // Normalize across the track with an absolute floor and cross-band reference so silence/noise
  // never inflates to 1.0 and weak secondary bands do not overshadow the dominant transient band.
  const sortedLow = Array.from(rawLow).sort((a, b) => a - b);
  const sortedHigh = Array.from(rawHigh).sort((a, b) => a - b);
  const p92Low = sortedLow[Math.min(safeBars - 1, Math.floor(safeBars * 0.92))] || 0;
  const p92High = sortedHigh[Math.min(safeBars - 1, Math.floor(safeBars * 0.92))] || 0;
  const dominantP92 = Math.max(p92Low, p92High);
  const lowScale = Math.max(0.06, 0.55 * p92Low + 0.45 * dominantP92);
  const highScale = Math.max(0.045, 0.55 * p92High + 0.45 * dominantP92);

  const bars: BarAccent[] = [];
  let confSum = 0;
  let activeConfSum = 0;
  let activeCount = 0;
  for (let b = 0; b < safeBars; b++) {
    const lowAccent = clamp01(rawLow[b] / lowScale);
    const highAccent = clamp01(rawHigh[b] / highScale);
    const accentConfidence = rawConf[b];
    bars.push({ lowAccent, highAccent, accentConfidence });
    confSum += accentConfidence;
    if (lowAccent > 0.15 || highAccent > 0.15) {
      activeConfSum += accentConfidence;
      activeCount++;
    }
  }

  const overallConfidence =
    activeCount > 0
      ? clamp01(0.65 * (activeConfSum / activeCount) + 0.35 * (confSum / safeBars))
      : clamp01(confSum / safeBars);

  return { bars, overallConfidence };
}
