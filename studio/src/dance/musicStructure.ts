import type { DanceStyle } from "./dance";
import type { SectionId } from "./show";

export type StructureBarInput = {
  startBar: number;
  energy: number;
  bass: number;
  brightness: number;
  vocal: number;
  change: number;
  lowAccent: number;
  highAccent: number;
  accentConfidence: number;
};

export type StructureContext = {
  rhythmConfidence: number;
  accentConfidence: number;
  signalQuality: number;
  dynamicRange: number;
};

export type RecurringSectionSummary = {
  startBar: number;
  /** Inclusive ending bar index. */
  endBar: number;
  bars: number;
  energy: number;
  recurrence: number;
  confidence: number;
  group: number;
};

export type BarStructureDecision = {
  id: SectionId;
  style: DanceStyle;
  chorus: boolean;
  recurrence: number;
  recurringEnergetic: boolean;
  sectionConfidence: number;
};

export type StructureAnalysisResult = {
  bars: BarStructureDecision[];
  recurringSections: RecurringSectionSummary[];
  structureConfidence: number;
};

const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);

function barSimilarity(a: StructureBarInput, b: StructureBarInput): number {
  const dist =
    1.35 * Math.abs(a.energy - b.energy) +
    0.85 * Math.abs(a.bass - b.bass) +
    0.85 * Math.abs(a.brightness - b.brightness) +
    0.7 * Math.abs(a.lowAccent - b.lowAccent) +
    0.7 * Math.abs(a.highAccent - b.highAccent) +
    0.35 * Math.abs(a.vocal - b.vocal);
  return Math.exp(-dist / 0.9);
}

/**
 * Analyses bar-resolution musical structure:
 * - recurring energetic sections (4-bar, 8-bar, or longer repeated high-energy phrases)
 * - section labels (intro, build, drop, break, outro), chorus flags, and dance style
 * - per-bar and track-level structure confidence with silence/noise rejection
 */
export function analyseMusicStructure(
  bars: StructureBarInput[],
  context: StructureContext,
): StructureAnalysisResult {
  const num = bars.length;
  if (num === 0) {
    return { bars: [], recurringSections: [], structureConfidence: 0 };
  }

  const sortedE = bars.map(b => b.energy).sort((a, b) => a - b);
  const lowQ = sortedE[Math.floor(num * 0.25)] || 0;
  const highQ = sortedE[Math.min(num - 1, Math.floor(num * 0.85))] || 0;
  const energyContrast = Math.max(0, highQ - lowQ);
  const contrastScore = clamp01((energyContrast - 0.1) / 0.35);

  const musicalEvidence = clamp01(
    Math.max(context.rhythmConfidence, context.accentConfidence * 0.9) *
      (0.25 + 0.75 * context.signalQuality),
  );
  const dynamicScore = clamp01((context.dynamicRange - 0.08) / 0.45);
  const validMusic = musicalEvidence >= 0.18 && dynamicScore >= 0.15;

  // Threshold above the quiet quartile so songs where 50%+ of bars are chorus still qualify.
  const energeticFloor = Math.min(0.72, Math.max(0.5, lowQ + 0.18));

  // Precompute bar-to-bar self-similarity matrix (N is small, typically 16-128 bars).
  const sim = new Float32Array(num * num);
  for (let i = 0; i < num; i++) {
    sim[i * num + i] = 1;
    for (let j = i + 1; j < num; j++) {
      const s = barSimilarity(bars[i], bars[j]);
      sim[i * num + j] = s;
      sim[j * num + i] = s;
    }
  }

  const recurrence = new Float64Array(num);
  const bestLag = new Int32Array(num);
  bestLag.fill(-1);

  // Detect repeated 4-bar blocks (overlapping matches naturally extend to 8, 12, 16+ bars).
  const blockLen = 4;
  if (num >= blockLen * 2 && validMusic && energyContrast >= 0.14) {
    for (let i = 0; i + blockLen <= num; i++) {
      let eI = 0;
      let minEI = 1;
      for (let k = 0; k < blockLen; k++) {
        const e = bars[i + k].energy;
        eI += e;
        if (e < minEI) minEI = e;
      }
      eI /= blockLen;
      if (eI < energeticFloor || minEI < Math.max(0.42, energeticFloor - 0.12)) continue;

      for (let j = i + blockLen; j + blockLen <= num; j++) {
        let eJ = 0;
        let minEJ = 1;
        for (let k = 0; k < blockLen; k++) {
          const e = bars[j + k].energy;
          eJ += e;
          if (e < minEJ) minEJ = e;
        }
        eJ /= blockLen;
        if (eJ < energeticFloor || minEJ < Math.max(0.42, energeticFloor - 0.12)) continue;

        let simSum = 0;
        let minPairSim = 1;
        let accentSum = 0;
        for (let k = 0; k < blockLen; k++) {
          const s = sim[(i + k) * num + (j + k)];
          simSum += s;
          if (s < minPairSim) minPairSim = s;
          accentSum += Math.max(bars[i + k].accentConfidence, bars[j + k].accentConfidence);
        }
        const blockSim = simSum / blockLen;
        if (blockSim < 0.54 || minPairSim < 0.36) continue;

        const blockEnergy = 0.5 * (eI + eJ);
        const energyFactor = clamp01((blockEnergy - lowQ - 0.1) / 0.45);
        const accentFactor = clamp01(0.45 + 0.55 * (accentSum / blockLen));
        const lag = j - i;
        const phraseBonus = lag % 4 === 0 ? 1.04 : 1.0;

        for (let k = 0; k < blockLen; k++) {
          const pairS = sim[(i + k) * num + (j + k)];
          // Per-bar score combines block cohesion and individual bar match so build bars
          // at the edge of a repeated phrase don't leak into the energetic section.
          const barScoreI = clamp01(
            (0.65 * blockSim + 0.35 * pairS) * energyFactor * accentFactor * phraseBonus,
          );
          const barScoreJ = barScoreI;

          const bi = bars[i + k];
          const bj = bars[j + k];
          // Guard against a rising build bar immediately before the energetic plateau.
          const isBuildEdgeI =
            i + k + 1 < num &&
            bi.energy < eI - 0.14 &&
            bars[i + k + 1].energy - bi.energy > 0.14;
          const isBuildEdgeJ =
            j + k + 1 < num &&
            bj.energy < eJ - 0.14 &&
            bars[j + k + 1].energy - bj.energy > 0.14;

          if (!isBuildEdgeI && bi.energy >= energeticFloor && barScoreI > recurrence[i + k]) {
            recurrence[i + k] = barScoreI;
            bestLag[i + k] = lag;
          }
          if (!isBuildEdgeJ && bj.energy >= energeticFloor && barScoreJ > recurrence[j + k]) {
            recurrence[j + k] = barScoreJ;
            bestLag[j + k] = -lag;
          }
        }
      }
    }
  }

  // Extract contiguous runs of recurring energetic bars (minimum 4 bars per occurrence).
  const recurringFlag = new Uint8Array(num);
  const rawRuns: Array<{ startBar: number; endBar: number }> = [];
  let runStart = -1;
  for (let i = 0; i <= num; i++) {
    const active = i < num && recurrence[i] >= 0.48 && bars[i].energy >= energeticFloor;
    if (active && runStart === -1) {
      runStart = i;
    } else if (!active && runStart !== -1) {
      if (i - runStart >= 4) {
        rawRuns.push({ startBar: runStart, endBar: i - 1 });
      }
      runStart = -1;
    }
  }

  // Trim a leading ramp/build bar if it is noticeably weaker and spectrally distinct
  // from the energetic plateau immediately following it.
  for (const run of rawRuns) {
    while (run.endBar - run.startBar + 1 > 4) {
      const head = run.startBar;
      const next = head + 1;
      let bodyESum = 0;
      let bodySimSum = 0;
      let bodyCount = 0;
      for (let t = next; t <= run.endBar; t++) {
        bodyESum += bars[t].energy;
        bodySimSum += sim[head * num + t];
        bodyCount++;
      }
      const bodyMeanE = bodyESum / Math.max(1, bodyCount);
      const headToBodySim = bodySimSum / Math.max(1, bodyCount);
      const energyStep = bars[next].energy - bars[head].energy;
      const bassStep = bars[next].bass - bars[head].bass;
      const isLeadingBuild =
        bars[head].energy < bodyMeanE - 0.04 &&
        (energyStep > 0.04 || bassStep > 0.06) &&
        headToBodySim < 0.72;
      if (!isLeadingBuild) break;
      run.startBar++;
    }
    for (let t = run.startBar; t <= run.endBar; t++) recurringFlag[t] = 1;
  }

  // Require at least 2 occurrences so a single run isn't mislabeled as recurring.
  if (rawRuns.length < 2) {
    recurringFlag.fill(0);
    rawRuns.length = 0;
  }

  // Group similar recurring runs together (0-indexed group IDs).
  const recurringSections: RecurringSectionSummary[] = [];
  const groupReps: StructureBarInput[][] = [];
  for (const run of rawRuns) {
    const len = run.endBar - run.startBar + 1;
    let eSum = 0;
    let rSum = 0;
    let aSum = 0;
    for (let t = run.startBar; t <= run.endBar; t++) {
      eSum += bars[t].energy;
      rSum += recurrence[t];
      aSum += bars[t].accentConfidence;
    }
    const meanE = eSum / len;
    const meanRec = rSum / len;
    const meanAcc = aSum / len;
    const sectionConf = clamp01(
      meanRec * (0.45 + 0.55 * contrastScore) * (0.35 + 0.65 * musicalEvidence) * (0.6 + 0.4 * meanAcc),
    );

    // Match against existing groups using first 4 bars.
    const head = bars.slice(run.startBar, run.startBar + Math.min(4, len));
    let assignedGroup = -1;
    for (let g = 0; g < groupReps.length; g++) {
      const rep = groupReps[g];
      const cmpLen = Math.min(head.length, rep.length);
      let s = 0;
      for (let k = 0; k < cmpLen; k++) s += barSimilarity(head[k], rep[k]);
      if (s / Math.max(1, cmpLen) >= 0.58) {
        assignedGroup = g;
        break;
      }
    }
    if (assignedGroup === -1) {
      assignedGroup = groupReps.length;
      groupReps.push(head);
    }

    recurringSections.push({
      startBar: run.startBar,
      endBar: run.endBar,
      bars: len,
      energy: meanE,
      recurrence: meanRec,
      confidence: sectionConf,
      group: assignedGroup,
    });
  }

  // Detect drop onset hits (supporting both recurring choruses and one-off energetic drops).
  const hits = new Set<number>();
  for (const sec of recurringSections) {
    hits.add(sec.startBar);
  }

  let lastHit = -8;
  for (let i = 0; i < num; i++) {
    const bar = bars[i];
    if (!validMusic) break;
    if (i < 1 || i - lastHit < 6 || bar.energy < 0.55 || i + 1 >= num) continue;
    const before = bars.slice(Math.max(0, i - 3), i);
    const baseline = before.reduce((a, b) => a + b.energy, 0) / before.length;
    const previousBass = before.reduce((a, b) => a + b.bass, 0) / before.length;
    const rise = bar.energy - baseline;
    const bassRise = bar.bass - previousBass;
    if (bars[i + 1].energy < 0.48 || (rise < 0.16 && bassRise < 0.115)) continue;
    if (bar.change < 0.03 && bassRise < 0.09) continue;
    // Avoid placing a hit on a ramp bar immediately preceding a recurring section start.
    if (recurringFlag[i] === 0 && (hits.has(i + 1) || hits.has(i + 2))) continue;
    hits.add(i);
    lastHit = i;
  }

  // Map recurring section starts/spans for clean drop/build labeling.
  const recurringMap = new Map<number, RecurringSectionSummary>();
  for (const sec of recurringSections) {
    for (let t = sec.startBar; t <= sec.endBar; t++) recurringMap.set(t, sec);
  }

  const decisions: BarStructureDecision[] = [];
  let until = -1;
  for (let i = 0; i < num; i++) {
    const bar = bars[i];
    const sec = recurringMap.get(i);
    const isRecurring = sec !== undefined;
    if (hits.has(i)) {
      until = sec ? sec.endBar + 1 : i + 6;
    }
    if (!isRecurring && bar.change < -0.24 && bar.energy < 0.58) until = -1;
    if (!isRecurring && bar.energy < 0.32) until = -1;

    const upcomingHit = !isRecurring && (hits.has(i + 1) || hits.has(i + 2));
    const id: SectionId = upcomingHit
      ? "build"
      : isRecurring || i < until
        ? "drop"
        : i < 2
          ? "intro"
          : i >= num - 2 && bar.energy < 0.5
            ? "outro"
            : "break";

    const style: DanceStyle =
      bar.energy < 0.42
        ? "chill"
        : id === "drop"
          ? "hype"
          : bar.brightness > 0.095
            ? "cute"
            : "cool";

    const barSectionConf = sec
      ? clamp01(
          recurrence[i] *
            (0.45 + 0.55 * contrastScore) *
            (0.35 + 0.65 * musicalEvidence) *
            (0.6 + 0.4 * bar.accentConfidence),
        )
      : validMusic
        ? clamp01(0.45 * musicalEvidence * (0.35 + 0.65 * contrastScore) * (0.5 + 0.5 * bar.accentConfidence))
        : 0;

    decisions.push({
      id,
      style,
      chorus: isRecurring,
      recurrence: validMusic ? clamp01(recurrence[i]) : 0,
      recurringEnergetic: isRecurring,
      sectionConfidence: barSectionConf,
    });
  }

  let structureConfidence = 0;
  if (recurringSections.length >= 2) {
    const avgSecConf =
      recurringSections.reduce((sum, s) => sum + s.confidence, 0) / recurringSections.length;
    structureConfidence = clamp01(avgSecConf * (0.5 + 0.5 * contrastScore));
  } else if (validMusic && hits.size > 0) {
    structureConfidence = clamp01(0.45 * musicalEvidence * contrastScore);
  }

  return {
    bars: decisions,
    recurringSections,
    structureConfidence,
  };
}
