import { detectDrumEvents, type DrumEvent } from "./drumEvents";
import type { TrackSection } from "./show";
import {
  ANALYSIS_HZ,
  estimateBarAccents,
  estimateBeatGrid,
  extractBandFeatures,
} from "./onsetDetection";
import {
  analyseMusicStructure,
  type RecurringSectionSummary,
  type StructureBarInput,
} from "./musicStructure";

export type MusicRecurringSection = RecurringSectionSummary;

export type MusicAnalysisSummary = {
  /** Overall confidence of bar-resolution low/high transient accent estimates (0..1). */
  accentConfidence: number;
  /** Overall confidence of recurring energetic section / structure estimates (0..1). */
  structureConfidence: number;
  /** Track-level transient/amplitude signal quality (0..1); near 0 for silence and steady noise. */
  signalQuality: number;
};

export type MusicBar = TrackSection & {
  vocal: number;
  bass: number;
  brightness: number;
  change: number;
  chorus: boolean;
  /** Normalized low-band transient accent strength (0..1), e.g., kick or bass attack. */
  lowAccent?: number;
  /** Normalized high-band transient accent strength (0..1), e.g., snare, hi-hat, or clap. */
  highAccent?: number;
  /** Confidence of this bar's low/high transient accent estimates (0..1). */
  accentConfidence?: number;
  /** Bar-level recurring energetic match strength (0..1). */
  recurrence?: number;
  /** True when this bar belongs to a detected recurring energetic section. */
  recurringEnergetic?: boolean;
  /** Confidence of this bar's section and recurrence classification (0..1). */
  sectionConfidence?: number;
};

export type MusicMap = {
  bpm: number;
  firstBeat: number;
  duration: number;
  confidence: number;
  bars: MusicBar[];
  drums?: DrumEvent[];
  warmth?: number;
  /** Detected recurring energetic sections at bar resolution. */
  recurringSections?: MusicRecurringSection[];
  /** Aggregate confidence and signal quality summary for additive analysis fields. */
  analysis?: MusicAnalysisSummary;
};

export type Samples = {
  pcm: Float32Array;
  rate: number;
  duration: number;
  gridOverride?: Pick<MusicMap, "bpm" | "firstBeat" | "confidence">;
};

const limit = (x: number) => Math.max(0, Math.min(1, x));

// Integrate both channels before decimation; only transfer an analysis copy.
export function samplesOf(buffer: AudioBuffer): Samples {
  const step = Math.max(1, Math.floor(buffer.sampleRate / 8000));
  const pcm = new Float32Array(Math.ceil(buffer.length / step));
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  for (let i = 0; i < pcm.length; ++i) {
    let sum = 0;
    for (let j = i * step; j < Math.min(buffer.length, (i + 1) * step); j++) sum += left[j] + right[j];
    pcm[i] = sum / (2 * step);
  }
  return { pcm, rate: buffer.sampleRate / step, duration: buffer.duration };
}

export function analyseMusic({ pcm, rate, duration, gridOverride }: Samples): MusicMap {
  const features = extractBandFeatures(pcm, rate, duration);
  const timing = gridOverride ?? estimateBeatGrid(features);
  const safeBpm = Number.isFinite(timing.bpm) && timing.bpm > 0 ? timing.bpm : 120;
  const safeFirstBeat = Number.isFinite(timing.firstBeat) && timing.firstBeat >= 0 ? timing.firstBeat : 0;
  const grid = {
    bpm: safeBpm,
    firstBeat: safeFirstBeat,
    confidence: limit(timing.confidence),
  };

  const length = 240 / grid.bpm;
  const num = Math.max(1, Math.ceil(Math.max(0, features.duration - grid.firstBeat) / length));
  const { level, bass, bright, voice, count } = features;

  const sorted = level.slice().sort();
  const p12 = sorted[Math.floor(count * 0.12)] || 0;
  const p94 = sorted[Math.floor(count * 0.94)] || 0;
  const dynamicRange = Math.max(0, p94 - p12);
  const floor = p12 * 0.82;
  const ceiling = Math.max(p94, 0.5 * (sorted[count - 1] || 0));
  const nearSilent = features.rmsPeak < 0.004;

  const accentResult = estimateBarAccents(features, grid, num);
  const barInputs: StructureBarInput[] = [];

  for (let i = 0; i < num; i++) {
    const start = Math.max(0, Math.floor((grid.firstBeat + i * length) * ANALYSIS_HZ));
    const end = Math.min(count, Math.floor(start + length * ANALYSIS_HZ));
    const mean = (xs: Float32Array) => {
      if (end <= start) return 0;
      let sum = 0;
      for (let t = start; t < end; t++) sum += xs[t];
      return sum / (end - start);
    };
    const rawEnergy = nearSilent ? 0 : limit((mean(level) - floor) / Math.max(0.1, ceiling - floor));
    const energy = rawEnergy;
    const prevEnergy = barInputs[i - 1]?.energy ?? energy;
    const barAcc = accentResult.bars[i];
    barInputs.push({
      startBar: i,
      energy,
      brightness: nearSilent ? 0 : mean(bright),
      bass: nearSilent ? 0 : mean(bass),
      vocal: nearSilent ? 0 : limit(4 * mean(voice)),
      change: energy - prevEnergy,
      lowAccent: barAcc.lowAccent,
      highAccent: barAcc.highAccent,
      accentConfidence: barAcc.accentConfidence,
    });
  }

  const structure = analyseMusicStructure(barInputs, {
    rhythmConfidence: grid.confidence,
    accentConfidence: accentResult.overallConfidence,
    signalQuality: features.signalQuality,
    dynamicRange,
  });

  const bars: MusicBar[] = barInputs.map((input, i) => {
    const decision = structure.bars[i];
    return {
      startBar: input.startBar,
      id: decision.id,
      style: decision.style,
      energy: input.energy,
      brightness: input.brightness,
      bass: input.bass,
      vocal: input.vocal,
      change: input.change,
      chorus: decision.chorus,
      lowAccent: input.lowAccent,
      highAccent: input.highAccent,
      accentConfidence: input.accentConfidence,
      recurrence: decision.recurrence,
      recurringEnergetic: decision.recurringEnergetic,
      sectionConfidence: decision.sectionConfidence,
    };
  });

  return {
    bpm: grid.bpm,
    firstBeat: grid.firstBeat,
    duration: features.duration,
    confidence: grid.confidence,
    bars,
    drums: detectDrumEvents(pcm, rate, features),
    warmth: limit(.65 + bars.reduce((sum, b) => sum + b.bass - b.brightness, 0) / Math.max(1, bars.length)),
    recurringSections: structure.recurringSections,
    analysis: {
      accentConfidence: accentResult.overallConfidence,
      structureConfidence: structure.structureConfidence,
      signalQuality: features.signalQuality,
    },
  };
}
