import { ANALYSIS_HZ, type BandFeatures, type BeatGrid } from "./onsetDetection";

export type BeatCandidateDiagnostic = {
  bpm: number;
  lag: number;
  phase: number;
  corr1: number;
  corr2: number;
  corrScore: number;
  prior: number;
  onBeatShare: number;
  halfBeatShare: number;
  gridShare: number;
  lowOnBeatShare: number;
  highOnBeatShare: number;
  highHalfBeatShare: number;
  beatOccupancy: number;
  lowBeatsPerBar: number;
  score: number;
};

export type BeatConfidenceFactors = {
  periodicity: number;
  gridFit: number;
  clarity: number;
  stationarity: number;
  durationSupport: number;
  octaveCertainty: number;
  signalQuality: number;
};

export type BeatGridDiagnostics = {
  grid: BeatGrid;
  uncertainty: number;
  factors: BeatConfidenceFactors;
  candidates: BeatCandidateDiagnostic[];
};

const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);

const MIN_LAG = 33; // ~181.8 BPM
const MAX_LAG = 85; // ~70.6 BPM
const PRIOR_CENTER_LAG = 6000 / 118; // ~118 BPM perceptual center
const PHASE_BINS = 96;
const HALF_BINS = PHASE_BINS / 2;

const FALLBACK_GRID: BeatGrid = { bpm: 120, firstBeat: 0, confidence: 0 };

function fallbackDiagnostics(signalQuality: number): BeatGridDiagnostics {
  return {
    grid: { ...FALLBACK_GRID },
    uncertainty: 1,
    factors: {
      periodicity: 0,
      gridFit: 0,
      clarity: 0,
      stationarity: 0,
      durationSupport: 0,
      octaveCertainty: 0,
      signalQuality: clamp01(signalQuality),
    },
    candidates: [],
  };
}

/**
 * Estimates constant 4/4 tempo, first downbeat, and calibrated beat-grid confidence
 * with conservative octave/syncopation candidate scoring and stationarity diagnostics.
 */
export function estimateBeatGridWithDiagnostics(features: BandFeatures): BeatGridDiagnostics {
  const { lowOnset, midOnset, highOnset, count } = features;
  if (count < 80 || features.rmsPeak < 0.006) {
    return fallbackDiagnostics(features.signalQuality);
  }

  // Normalize each band with absolute floors matching onsetDetection.ts so quiet noise
  // never inflates, while giving mid-band backbeats balanced visibility alongside low/high.
  let maxLow = 0;
  let maxMid = 0;
  let maxHigh = 0;
  for (let i = 0; i < count; i++) {
    if (lowOnset[i] > maxLow) maxLow = lowOnset[i];
    if (midOnset[i] > maxMid) maxMid = midOnset[i];
    if (highOnset[i] > maxHigh) maxHigh = highOnset[i];
  }
  const lowScale = Math.max(0.035, maxLow);
  const midScale = Math.max(0.035, maxMid);
  const highScale = Math.max(0.03, maxHigh);

  const compOnset = new Float32Array(count);
  const activeIdxList: number[] = [];
  const activeCombList: number[] = [];
  const activeLowList: number[] = [];
  const activeMidList: number[] = [];
  const activeHighList: number[] = [];

  let totalComb = 0;
  let totalLow = 0;
  let totalMid = 0;
  let totalHigh = 0;
  let startEdgeEnergy = 0;

  for (let i = 0; i < count; i++) {
    const l = lowOnset[i] / lowScale;
    const m = midOnset[i] / midScale;
    const h = highOnset[i] / highScale;
    const rawComb = 0.95 * l + 0.72 * m + 0.9 * h;
    if (rawComb > 0) {
      // Concave log compression reduces half-tempo correlation bias when alternating beats
      // have different amplitudes (e.g. strong kick on 1/3 and softer click on 2/4).
      const c = Math.log1p(3.5 * rawComb);
      compOnset[i] = c;
      activeIdxList.push(i);
      activeCombList.push(c);
      activeLowList.push(l);
      activeMidList.push(m);
      activeHighList.push(h);
      totalComb += c;
      totalLow += l;
      totalMid += m;
      totalHigh += h;
      if (i <= 3) startEdgeEnergy += c;
    }
  }

  const activeCount = activeIdxList.length;
  if (activeCount < 4 || totalComb / count < 1e-5) {
    return fallbackDiagnostics(features.signalQuality);
  }

  const activeIdx = Int32Array.from(activeIdxList);
  const activeComb = Float32Array.from(activeCombList);
  const activeLow = Float32Array.from(activeLowList);
  const activeMid = Float32Array.from(activeMidList);
  const activeHigh = Float32Array.from(activeHighList);

  const lowWeight = clamp01(totalLow / (0.22 * totalComb + 1e-6));
  const lowActive = lowWeight > 0.25 && totalLow > 0.4;

  // Light 3-tap smoothing prevents sharp 10 ms pulses from losing correlation at fractional lags.
  const smooth = new Float32Array(count);
  let smoothSum = 0;
  for (let i = 0; i < count; i++) {
    const v =
      (i > 0 ? 0.22 * compOnset[i - 1] : 0) +
      0.56 * compOnset[i] +
      (i + 1 < count ? 0.22 * compOnset[i + 1] : 0);
    smooth[i] = v;
    smoothSum += v;
  }

  const mean = smoothSum / count;
  if (mean < 1e-5) {
    return fallbackDiagnostics(features.signalQuality);
  }

  const centered = new Float32Array(count);
  let totalVar = 0;
  for (let i = 0; i < count; i++) {
    const d = smooth[i] - mean;
    centered[i] = d;
    totalVar += d * d;
  }
  if (totalVar < 1e-9) {
    return fallbackDiagnostics(features.signalQuality);
  }

  const corrCache = new Float64Array(MAX_LAG * 2 + 2);
  corrCache.fill(-1);

  function corr(lag: number): number {
    if (lag <= 0 || lag >= count - 4) return 0;
    if (lag < corrCache.length && corrCache[lag] >= 0) return corrCache[lag];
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
    const r = a <= 1e-10 || b <= 1e-10 || cross <= 0 ? 0 : cross / Math.sqrt(a * b);
    if (lag < corrCache.length) corrCache[lag] = r;
    return r;
  }

  const priorOf = (lag: number) => 1 - 0.18 * Math.abs(Math.log(lag / PRIOR_CENTER_LAG));

  const scores = new Float64Array(MAX_LAG + 1);
  const c1Arr = new Float64Array(MAX_LAG + 1);
  const c2Arr = new Float64Array(MAX_LAG + 1);
  const allScores: number[] = [];

  for (let lag = MIN_LAG; lag <= MAX_LAG; lag++) {
    const c1 = corr(lag);
    const c2 = corr(2 * lag);
    c1Arr[lag] = c1;
    c2Arr[lag] = c2;
    // Gate harmonic c2 support when fundamental c1 is near zero (e.g. 60 BPM sparse clicks at 120 BPM).
    const c1Support = clamp01((c1 + 0.04) / 0.16);
    const base = c1 + 0.42 * c2 * c1Support;
    const s = base * priorOf(lag);
    scores[lag] = s;
    allScores.push(s);
  }

  allScores.sort((a, b) => a - b);
  const medianScore = allScores[Math.floor(allScores.length * 0.5)] || 0;

  const peaks: Array<{ lag: number; score: number }> = [];
  for (let lag = MIN_LAG; lag <= MAX_LAG; lag++) {
    const left = lag > MIN_LAG ? scores[lag - 1] : 0;
    const right = lag < MAX_LAG ? scores[lag + 1] : 0;
    if (scores[lag] >= left && scores[lag] >= right && scores[lag] > 0.04) {
      peaks.push({ lag, score: scores[lag] });
    }
  }
  peaks.sort((a, b) => b.score - a.score);
  if (!peaks.length || peaks[0].score < 0.07) {
    return fallbackDiagnostics(features.signalQuality);
  }

  const candidateLags = new Set<number>();
  for (const p of peaks.slice(0, 5)) {
    candidateLags.add(p.lag);
    for (const mult of [0.5, 2 / 3, 1.5, 2]) {
      const rel = Math.round(p.lag * mult);
      if (rel >= MIN_LAG && rel <= MAX_LAG) {
        const minRelScore = mult === 0.5 || mult === 2 ? 0.025 : 0.05;
        if (scores[rel] > minRelScore) {
          candidateLags.add(rel);
        }
      }
    }
  }

  // Reusable histogram buffers for fast sparse phase evaluation.
  const histComb = new Float64Array(PHASE_BINS);
  const histLow = new Float64Array(PHASE_BINS);
  const histMid = new Float64Array(PHASE_BINS);
  const histHigh = new Float64Array(PHASE_BINS);
  const smoothComb = new Float64Array(PHASE_BINS);

  const evalFinePeak = (q10: number): { bpm: number; peak: number; bestBin: number } => {
    const lag = 60000 / q10;
    const invLagBins = PHASE_BINS / lag;
    histComb.fill(0);
    for (let k = 0; k < activeCount; k++) {
      const bin = Math.floor((activeIdx[k] % lag) * invLagBins) % PHASE_BINS;
      histComb[bin] += activeComb[k];
    }
    let bestBin = 0;
    let bestPeak = 0;
    for (let i = 0; i < PHASE_BINS; i++) {
      let total = 0;
      for (let d = -4; d <= 4; d++) {
        total += (5 - Math.abs(d)) * histComb[(i + d + PHASE_BINS) % PHASE_BINS];
      }
      if (total > bestPeak) {
        bestPeak = total;
        bestBin = i;
      }
    }
    return { bpm: q10 / 10, peak: bestPeak, bestBin };
  };

  const windowSum = (hist: Float64Array, center: number, radius: number): number => {
    let s = 0;
    for (let d = -radius; d <= radius; d++) {
      s += hist[(center + d + PHASE_BINS) % PHASE_BINS];
    }
    return s;
  };

  const refineBin = (hist: Float64Array, center: number): number => {
    let wSum = 0;
    let oSum = 0;
    for (let d = -2; d <= 2; d++) {
      const w = hist[(center + d + PHASE_BINS) % PHASE_BINS];
      wSum += w;
      oSum += d * w;
    }
    return (center + (wSum > 0 ? oSum / wSum : 0) + PHASE_BINS) % PHASE_BINS;
  };

  type EvaluatedCandidate = BeatCandidateDiagnostic & {
    lowHalfBeatShare: number;
    halfBeatComplement: number;
    occupiedBeats: number;
    barComb: [number, number, number, number];
    barLow: [number, number, number, number];
    barMid: [number, number, number, number];
    barHigh: [number, number, number, number];
  };

  const evaluated: EvaluatedCandidate[] = [];
  const seenQ10 = new Set<number>();

  for (const candLag of candidateLags) {
    const approxBpm = 6000 / candLag;
    const minQ = Math.max(700, Math.round(approxBpm * 10) - 28);
    const maxQ = Math.min(1820, Math.round(approxBpm * 10) + 28);
    let bestQ = Math.round(approxBpm * 10);
    let bestPeak = -1;
    let bestBin = 0;
    for (let q = minQ; q <= maxQ; q++) {
      const res = evalFinePeak(q);
      if (res.peak > bestPeak) {
        bestPeak = res.peak;
        bestQ = q;
        bestBin = res.bestBin;
      }
    }
    if (seenQ10.has(bestQ)) continue;
    seenQ10.add(bestQ);

    const bpm = bestQ / 10;
    const lag = 6000 / bpm;
    const invLagBins = PHASE_BINS / lag;

    // Populate multi-band cyclic phase histograms at the refined tempo.
    histComb.fill(0);
    histLow.fill(0);
    histMid.fill(0);
    histHigh.fill(0);
    for (let k = 0; k < activeCount; k++) {
      const bin = Math.floor((activeIdx[k] % lag) * invLagBins) % PHASE_BINS;
      histComb[bin] += activeComb[k];
      histLow[bin] += activeLow[k];
      histMid[bin] += activeMid[k];
      histHigh[bin] += activeHigh[k];
    }

    for (let i = 0; i < PHASE_BINS; i++) {
      let total = 0;
      for (let d = -4; d <= 4; d++) {
        total += (5 - Math.abs(d)) * histComb[(i + d + PHASE_BINS) % PHASE_BINS];
      }
      smoothComb[i] = total;
    }

    // Compare primary combined-onset peak against its half-beat opposite to fix
    // syncopated / offbeat-heavy 180-degree phase inversions when low pulses anchor the beat.
    const oppCenter = (bestBin + HALF_BINS) % PHASE_BINS;
    let oppBin = oppCenter;
    let oppBest = -1;
    for (let d = -3; d <= 3; d++) {
      const idx = (oppCenter + d + PHASE_BINS) % PHASE_BINS;
      if (smoothComb[idx] > oppBest) {
        oppBest = smoothComb[idx];
        oppBin = idx;
      }
    }

    const combOn0 = windowSum(histComb, bestBin, 5) / (totalComb + 1e-9);
    const combOnHalf = windowSum(histComb, oppBin, 5) / (totalComb + 1e-9);
    const lowOn0 = totalLow > 1e-6 ? windowSum(histLow, bestBin, 5) / totalLow : 0;
    const lowOnHalf = totalLow > 1e-6 ? windowSum(histLow, oppBin, 5) / totalLow : 0;

    let chosenBin = bestBin;
    let flippedByLowAnchor = false;
    if (lowActive && combOnHalf >= 0.18) {
      const anchor0 = 0.55 * combOn0 + 0.45 * lowWeight * lowOn0;
      const anchorHalf = 0.55 * combOnHalf + 0.45 * lowWeight * lowOnHalf;
      if (anchorHalf > anchor0 + 0.04 && lowOnHalf > lowOn0 + 0.3) {
        chosenBin = oppBin;
        flippedByLowAnchor = true;
      }
    }

    const refinedBin = flippedByLowAnchor
      ? refineBin(histLow, chosenBin)
      : refineBin(histComb, chosenBin);
    let phase = ((refinedBin + 0.5) * lag) / PHASE_BINS;
    // Only wrap a phase very near the end of the first beat to 0 when real onset energy exists near t=0.
    if (phase > lag - 1.2 && startEdgeEnergy > 0.15) {
      phase = 0;
    }

    const halfBin = (chosenBin + HALF_BINS) % PHASE_BINS;
    const onBeatShare = windowSum(histComb, chosenBin, 5) / (totalComb + 1e-9);
    const halfBeatShare = windowSum(histComb, halfBin, 5) / (totalComb + 1e-9);
    const gridShare = clamp01(onBeatShare + halfBeatShare);
    const lowOnBeatShare = totalLow > 1e-6 ? windowSum(histLow, chosenBin, 5) / totalLow : 0;
    const lowHalfBeatShare = totalLow > 1e-6 ? windowSum(histLow, halfBin, 5) / totalLow : 0;
    const highOnBeatShare = totalHigh > 1e-6 ? windowSum(histHigh, chosenBin, 5) / totalHigh : 0;
    const highHalfBeatShare = totalHigh > 1e-6 ? windowSum(histHigh, halfBin, 5) / totalHigh : 0;
    const midOnBeatShare = totalMid > 1e-6 ? windowSum(histMid, chosenBin, 5) / totalMid : 0;
    const midHalfBeatShare = totalMid > 1e-6 ? windowSum(histMid, halfBin, 5) / totalMid : 0;

    // Band complementarity between on-beat and half-beat: high when half-beat carries a
    // non-low band (mid or high) that does NOT co-occur on the on-beat (alternating backbeat).
    const halfMidExcl = midHalfBeatShare * (1 - clamp01(midOnBeatShare / (midHalfBeatShare + 1e-6)));
    const halfHighExcl = highHalfBeatShare * (1 - clamp01(highOnBeatShare / (highHalfBeatShare + 1e-6)));
    const halfBeatComplement = Math.max(halfMidExcl, halfHighExcl);

    // 4-beat bar profile and beat occupancy across the active portion of the track.
    const barComb: [number, number, number, number] = [0, 0, 0, 0];
    const barLow: [number, number, number, number] = [0, 0, 0, 0];
    const barMid: [number, number, number, number] = [0, 0, 0, 0];
    const barHigh: [number, number, number, number] = [0, 0, 0, 0];
    const numBeats = Math.max(1, Math.floor((count - phase) / lag) + 1);
    const beatHit = new Uint8Array(numBeats);
    const tol = Math.min(4.5, Math.max(2.5, lag * 0.12));

    let firstActiveBeat = numBeats;
    let lastActiveBeat = -1;
    for (let k = 0; k < activeCount; k++) {
      const idx = activeIdx[k];
      const beat = Math.round((idx - phase) / lag);
      if (beat >= 0 && beat < numBeats && Math.abs(idx - (phase + beat * lag)) <= tol) {
        const slot = beat % 4;
        barComb[slot] += activeComb[k];
        barLow[slot] += activeLow[k];
        barMid[slot] += activeMid[k];
        barHigh[slot] += activeHigh[k];
        if (activeComb[k] > 0.12) {
          beatHit[beat] = 1;
          if (beat < firstActiveBeat) firstActiveBeat = beat;
          if (beat > lastActiveBeat) lastActiveBeat = beat;
        }
      }
    }

    let occupiedBeats = 0;
    const activeSpanBeats = lastActiveBeat >= firstActiveBeat ? lastActiveBeat - firstActiveBeat + 1 : 0;
    if (activeSpanBeats > 0) {
      for (let b = firstActiveBeat; b <= lastActiveBeat; b++) {
        occupiedBeats += beatHit[b];
      }
    }
    const beatOccupancy = activeSpanBeats > 0 ? occupiedBeats / activeSpanBeats : 0;

    const barLowSum = barLow[0] + barLow[1] + barLow[2] + barLow[3];
    let lowBeatsPerBar = 0;
    if (barLowSum > 1e-6) {
      for (let s = 0; s < 4; s++) {
        if (barLow[s] >= 0.12 * barLowSum) lowBeatsPerBar++;
      }
    }

    const nearestLag = Math.max(MIN_LAG, Math.min(MAX_LAG, Math.round(lag)));
    let corrScore = scores[nearestLag];
    let corr1 = c1Arr[nearestLag];
    let corr2 = c2Arr[nearestLag];
    for (const d of [-1, 1]) {
      const nLag = nearestLag + d;
      if (nLag >= MIN_LAG && nLag <= MAX_LAG && scores[nLag] > corrScore) {
        corrScore = scores[nLag];
        corr1 = c1Arr[nLag];
        corr2 = c2Arr[nLag];
      }
    }

    const prior = priorOf(lag);
    const corrTerm = clamp01(corrScore / 1.3);
    const gridFitTerm = 0.52 * onBeatShare + 0.48 * gridShare;
    const occFactor = 0.45 + 0.55 * clamp01(beatOccupancy / 0.82);

    let lowMetricAdj = 0;
    if (lowActive) {
      if (lowBeatsPerBar >= 2 && lowOnBeatShare >= 0.65) {
        lowMetricAdj += 0.04;
      } else if (lowBeatsPerBar === 1 && lowOnBeatShare >= 0.8 && bpm > 145) {
        // Low pulse hitting only 1 in 4 beats at >145 BPM strongly indicates double-tempo subdivision.
        lowMetricAdj -= 0.14;
      } else if (lowOnBeatShare < 0.4) {
        lowMetricAdj -= 0.05;
      }
    }

    const score = (0.58 * corrTerm + 0.42 * gridFitTerm) * prior * occFactor + lowMetricAdj;

    evaluated.push({
      bpm,
      lag,
      phase,
      corr1,
      corr2,
      corrScore,
      prior,
      onBeatShare,
      halfBeatShare,
      gridShare,
      lowOnBeatShare,
      lowHalfBeatShare,
      highOnBeatShare,
      highHalfBeatShare,
      beatOccupancy,
      lowBeatsPerBar,
      halfBeatComplement,
      occupiedBeats,
      score,
      barComb,
      barLow,
      barMid,
      barHigh,
    });
  }

  if (!evaluated.length) {
    return fallbackDiagnostics(features.signalQuality);
  }

  evaluated.sort((a, b) => b.score - a.score);
  let chosen = evaluated[0];
  let octaveCertainty = 1;

  // Conservative octave disambiguation between the top candidate and any in-range 0.5x / 2x partner.
  const octavePartner = evaluated.find(
    c =>
      c !== chosen &&
      ((c.bpm / chosen.bpm >= 1.92 && c.bpm / chosen.bpm <= 2.08) ||
        (chosen.bpm / c.bpm >= 1.92 && chosen.bpm / c.bpm <= 2.08)),
  );

  if (octavePartner && octavePartner.score >= chosen.score * 0.65) {
    const slow = chosen.bpm < octavePartner.bpm ? chosen : octavePartner;
    const fast = chosen.bpm < octavePartner.bpm ? octavePartner : chosen;

    const slowHasSubdivisionStream =
      lowActive &&
      slow.lowOnBeatShare > 0.78 &&
      slow.highOnBeatShare > 0.28 &&
      slow.highHalfBeatShare > 0.28 &&
      slow.gridShare > 0.75;

    const fastHasSparseLow =
      lowActive &&
      fast.lowBeatsPerBar <= 1 &&
      slow.lowBeatsPerBar >= 2 &&
      slow.lowOnBeatShare > 0.78 &&
      fast.bpm > 140;

    const fastIsCleanBackbeat =
      fast.onBeatShare > 0.8 &&
      fast.halfBeatShare < 0.14 &&
      fast.beatOccupancy > 0.8 &&
      fast.corr1 > 0.25 &&
      (!lowActive || fast.lowBeatsPerBar >= 2) &&
      slow.halfBeatComplement > 0.55 &&
      fast.prior >= slow.prior - 0.025;

    if (slowHasSubdivisionStream || fastHasSparseLow) {
      chosen = slow;
    } else if (fastIsCleanBackbeat) {
      chosen = fast;
    } else {
      // Genuine octave ambiguity without decisive metric structure: stay with higher score
      // but reduce confidence conservatively when both octaves are nearly tied.
      const gap = (chosen.score - octavePartner.score) / (chosen.score + 1e-6);
      octaveCertainty = 0.72 + 0.28 * clamp01(gap / 0.18);
    }
  }

  // Downbeat selection across the 4 beats of the chosen bar, weighting low pulses highest.
  const accent = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) {
    accent[s] = 1.8 * chosen.barLow[s] + 0.85 * chosen.barMid[s] + 0.55 * chosen.barHigh[s];
  }
  const peakAccent = Math.max(...accent);
  const offset = peakAccent > 0 ? accent.findIndex(v => v >= 0.93 * peakAccent) : 0;

  // --- Calibrated Confidence Factors ---
  const prominence = clamp01((chosen.corrScore - medianScore) / 0.5);
  const c1Gate = clamp01((chosen.corr1 + 0.04) / 0.26);
  const periodicity = clamp01(chosen.corrScore / 1.22) * (0.4 + 0.6 * prominence) * c1Gate;

  // Grid fit: excess energy explained by beat + 8th-note slots above uniform expectation.
  const gridExcess = clamp01((chosen.gridShare - 0.26) / 0.66);
  const onBeatExcess = clamp01((chosen.onBeatShare - 0.14) / 0.42);
  const gridFit = (0.32 + 0.68 * gridExcess) * (0.28 + 0.72 * onBeatExcess);
  const offGridShare = 1 - chosen.gridShare;

  // Non-octave competitor clarity: penalize when a strong unrelated tempo peak explains off-grid energy.
  let strongestNonOctaveScore = 0;
  for (const p of peaks) {
    const ratio = p.lag / chosen.lag;
    const nearSelf = ratio >= 0.92 && ratio <= 1.08;
    const nearOctave = (ratio >= 0.46 && ratio <= 0.54) || (ratio >= 1.85 && ratio <= 2.15);
    if (!nearSelf && !nearOctave && p.score > strongestNonOctaveScore) {
      strongestNonOctaveScore = p.score;
    }
  }
  const compRatio = strongestNonOctaveScore / (chosen.corrScore + 1e-6);
  const ambiguityPenalty =
    clamp01((compRatio - 0.42) / 0.42) * clamp01((offGridShare - 0.05) / 0.22);
  const clarity = 1 - 0.68 * ambiguityPenalty;

  // Temporal stationarity and coverage across equal time windows.
  const numWin = Math.max(2, Math.min(8, Math.round(features.duration / 4)));
  const winLen = count / numWin;
  const winTotal = new Float64Array(numWin);
  const winOnBeat = new Float64Array(numWin);
  const winHalfBeat = new Float64Array(numWin);
  const phaseTol = Math.max(0.11, 5 / PHASE_BINS);

  for (let k = 0; k < activeCount; k++) {
    const idx = activeIdx[k];
    const w = Math.min(numWin - 1, Math.floor(idx / winLen));
    const v = activeComb[k];
    winTotal[w] += v;
    const rel = (((idx - chosen.phase) / chosen.lag) % 1 + 1) % 1;
    const distOn = Math.min(rel, 1 - rel);
    const distHalf = Math.abs(rel - 0.5);
    if (distOn <= phaseTol) winOnBeat[w] += v;
    else if (distHalf <= phaseTol) winHalfBeat[w] += v;
  }

  let maxWinEnergy = 0;
  for (let w = 0; w < numWin; w++) {
    if (winTotal[w] > maxWinEnergy) maxWinEnergy = winTotal[w];
  }
  const activeWinThreshold = maxWinEnergy * 0.12;
  const onBeatTarget = Math.max(0.18, chosen.onBeatShare * 0.65);

  let activeWins = 0;
  let lockedWinScoreSum = 0;
  let onBeatRatioSum = 0;
  let onBeatRatioSqSum = 0;

  for (let w = 0; w < numWin; w++) {
    if (winTotal[w] <= activeWinThreshold || maxWinEnergy <= 1e-6) continue;
    activeWins++;
    const wOn = winOnBeat[w] / winTotal[w];
    const wGrid = (winOnBeat[w] + winHalfBeat[w]) / winTotal[w];
    const wGridLock = clamp01((wGrid - 0.32) / 0.45);
    const wPhaseLock = clamp01(wOn / onBeatTarget);
    lockedWinScoreSum += wGridLock * wPhaseLock;
    onBeatRatioSum += wOn;
    onBeatRatioSqSum += wOn * wOn;
  }

  const activeConsistency = activeWins > 0 ? lockedWinScoreSum / activeWins : 0;
  const trackCoverage = numWin > 0 ? lockedWinScoreSum / numWin : 0;
  const coverageFactor = Math.pow(clamp01(trackCoverage / 0.52), 1.3);

  // Detect bimodal phase inversions across active windows (e.g. 180-deg phase jump mid-track).
  let phaseStability = 1;
  if (activeWins >= 2) {
    const meanOn = onBeatRatioSum / activeWins;
    const varOn = Math.max(0, onBeatRatioSqSum / activeWins - meanOn * meanOn);
    const stdOn = Math.sqrt(varOn);
    phaseStability = 1 - 0.72 * clamp01((stdOn - 0.16) / 0.24);
  }

  const stationarity = activeConsistency * coverageFactor * phaseStability;
  // Require enough observed beats before reporting peak certainty on very short clips.
  const durationSupport = 0.4 + 0.6 * clamp01(chosen.occupiedBeats / 14);

  const rawConf =
    periodicity *
    (0.28 + 0.72 * gridFit) *
    clarity *
    (0.12 + 0.88 * stationarity) *
    durationSupport *
    octaveCertainty;
  const confidence = clamp01(rawConf * (0.25 + 0.75 * features.signalQuality));

  const factors: BeatConfidenceFactors = {
    periodicity,
    gridFit,
    clarity,
    stationarity,
    durationSupport,
    octaveCertainty,
    signalQuality: features.signalQuality,
  };

  if (confidence < 0.08) {
    return {
      grid: { ...FALLBACK_GRID },
      uncertainty: 1,
      factors,
      candidates: evaluated,
    };
  }

  const firstBeat = (chosen.phase + chosen.lag * Math.max(0, offset)) / ANALYSIS_HZ;
  return {
    grid: {
      bpm: chosen.bpm,
      firstBeat,
      confidence,
    },
    uncertainty: clamp01(1 - confidence),
    factors,
    candidates: evaluated,
  };
}

/**
 * Drop-in calibrated beat-grid estimator preserving the exact BeatGrid contract.
 */
export function estimateBeatGridCalibrated(features: BandFeatures): BeatGrid {
  return estimateBeatGridWithDiagnostics(features).grid;
}
