import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { analyseMusic } from "../src/dance/musicMap";
import { estimateBeatGrid, extractBandFeatures } from "../src/dance/onsetDetection";
import { estimateBeatGridWithDiagnostics } from "../src/dance/beatConfidence";

const RATE = 8000;

type Split = "dev" | "heldout";
type PulseKind = "low" | "high" | "mid";
type BarEvent = { beat: number; kind: PulseKind; gain: number };

type RhythmicFixture = {
  name: string;
  split: Split;
  group: "clean" | "octave" | "syncopated" | "noisy";
  trueBpm: number;
  trueOffset: number;
  duration: number;
  pcm: Float32Array;
  maxPhaseMs?: number;
  minConf?: number;
};

type NegativeFixture = {
  name: string;
  split: Split;
  group: "noise" | "ambiguous" | "weak";
  duration: number;
  pcm: Float32Array;
  maxConf: number;
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lowPulse(t: number): number {
  if (t < 0 || t > 0.11) return 0;
  return Math.exp(-t * 34) * Math.sin(2 * Math.PI * (62 + 88 * Math.exp(-t * 42)) * t);
}

function highTick(t: number, idx: number, rand?: () => number): number {
  if (t < 0 || t > 0.04) return 0;
  const sign = idx % 2 === 0 ? 1 : -1;
  const jitter = rand ? 0.55 + 0.45 * (rand() * 2 - 1) : 0.85;
  return Math.exp(-t * 95) * sign * jitter;
}

function midClick(t: number): number {
  if (t < 0 || t > 0.03) return 0;
  return Math.exp(-t * 110) * Math.sin(2 * Math.PI * 780 * t);
}

function addPulse(buf: Float32Array, timeSec: number, kind: PulseKind, gain: number, rand?: () => number) {
  const start = Math.floor(timeSec * RATE);
  const len = kind === "low" ? Math.ceil(0.11 * RATE) : Math.ceil(0.045 * RATE);
  for (let k = 0; k < len; k++) {
    const idx = start + k;
    if (idx < 0 || idx >= buf.length) continue;
    const t = idx / RATE - timeSec;
    if (t < 0) continue;
    const v = kind === "low" ? lowPulse(t) : kind === "high" ? highTick(t, idx, rand) : midClick(t);
    buf[idx] += gain * v;
  }
}

function clampPcm(buf: Float32Array) {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] > 1) buf[i] = 1;
    else if (buf[i] < -1) buf[i] = -1;
  }
}

function makePattern(opts: {
  bpm: number;
  offset: number;
  duration: number;
  seed: number;
  barEvents: BarEvent[];
  noiseGain?: number;
  coloredNoise?: boolean;
  jitterSec?: number;
}): Float32Array {
  const rand = mulberry32(opts.seed);
  const buf = new Float32Array(Math.floor(RATE * opts.duration));
  const beatDur = 60 / opts.bpm;
  const bars = Math.ceil((opts.duration - opts.offset) / (beatDur * 4)) + 2;

  for (let bar = 0; bar < bars; bar++) {
    for (const ev of opts.barEvents) {
      const jitter = opts.jitterSec ? (rand() * 2 - 1) * opts.jitterSec : 0;
      const t = opts.offset + (bar * 4 + ev.beat) * beatDur + jitter;
      if (t >= 0 && t < opts.duration) addPulse(buf, t, ev.kind, ev.gain, rand);
    }
  }

  if (opts.noiseGain && opts.noiseGain > 0) {
    let prev = 0;
    for (let i = 0; i < buf.length; i++) {
      const w = rand() * 2 - 1;
      if (opts.coloredNoise) {
        prev = 0.82 * prev + 0.18 * w;
        buf[i] += prev * opts.noiseGain * 2.4;
      } else {
        buf[i] += w * opts.noiseGain;
      }
    }
  }
  clampPcm(buf);
  return buf;
}

function beatPhaseErrorMs(estFirstBeat: number, trueOffset: number, trueBpm: number): number {
  const beatDur = 60 / trueBpm;
  let diff = (((estFirstBeat - trueOffset) % beatDur) + beatDur) % beatDur;
  if (diff > beatDur / 2) diff -= beatDur;
  return Math.abs(diff) * 1000;
}

function buildRhythmicFixtures(): RhythmicFixture[] {
  const out: RhythmicFixture[] = [];
  const backbeat = (g: number): BarEvent[] => [
    { beat: 0, kind: "low", gain: g },
    { beat: 1, kind: "high", gain: g * 0.68 },
    { beat: 2, kind: "low", gain: g * 0.84 },
    { beat: 3, kind: "high", gain: g * 0.68 },
  ];
  const eighths = (hGain: number): BarEvent[] => [
    { beat: 0, kind: "low", gain: 0.9 },
    { beat: 1, kind: "low", gain: 0.68 },
    { beat: 2, kind: "low", gain: 0.84 },
    { beat: 3, kind: "low", gain: 0.68 },
    ...[0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map(b => ({ beat: b, kind: "high" as const, gain: hGain })),
  ];
  const backbeatEighths = (hOff: number): BarEvent[] => [
    { beat: 0, kind: "low", gain: 0.88 },
    { beat: 1, kind: "high", gain: 0.7 },
    { beat: 2, kind: "low", gain: 0.8 },
    { beat: 3, kind: "high", gain: 0.7 },
    ...[0.5, 1.5, 2.5, 3.5].map(b => ({ beat: b, kind: "high" as const, gain: hOff })),
  ];
  const altWeak = (kind: PulseKind, gain: number): BarEvent[] => [
    { beat: 0, kind: "low", gain: 0.94 },
    { beat: 1, kind, gain },
    { beat: 2, kind: "low", gain: 0.85 },
    { beat: 3, kind, gain },
  ];
  const offbeatHeavy = (offKind: PulseKind, offGain: number): BarEvent[] => [
    { beat: 0, kind: "low", gain: 0.86 },
    { beat: 2, kind: "low", gain: 0.76 },
    ...[0.5, 1.5, 2.5, 3.5].map(b => ({ beat: b, kind: offKind, gain: offGain })),
  ];
  const pushedSync: BarEvent[] = [
    { beat: 0, kind: "low", gain: 0.92 },
    { beat: 1, kind: "high", gain: 0.64 },
    { beat: 1.5, kind: "low", gain: 0.73 },
    { beat: 2, kind: "low", gain: 0.77 },
    { beat: 3, kind: "high", gain: 0.64 },
    { beat: 3.5, kind: "low", gain: 0.69 },
  ];
  const tresillo: BarEvent[] = [
    { beat: 0, kind: "low", gain: 0.94 },
    { beat: 1.5, kind: "low", gain: 0.74 },
    { beat: 3, kind: "low", gain: 0.79 },
    { beat: 0, kind: "high", gain: 0.35 },
    { beat: 1, kind: "high", gain: 0.46 },
    { beat: 2, kind: "high", gain: 0.46 },
    { beat: 3, kind: "high", gain: 0.46 },
  ];

  // Dev split
  for (const [bpm, offset, gain, seed] of [
    [92, 0.18, 0.75, 101],
    [118, 0.37, 0.35, 102],
    [144, 0.11, 0.85, 103],
    [120, 0.488, 0.8, 104],
  ] as const) {
    out.push({
      name: `dev-clean-${bpm}`,
      split: "dev",
      group: "clean",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 24,
      pcm: makePattern({ bpm, offset, duration: 24, seed, barEvents: backbeat(gain) }),
      minConf: 0.65,
    });
  }
  for (const [bpm, offset, seed] of [[78, 0.22, 201], [86, 0.31, 202], [94, 0.14, 203]] as const) {
    out.push({
      name: `dev-8th-${bpm}`,
      split: "dev",
      group: "octave",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 28,
      pcm: makePattern({ bpm, offset, duration: 28, seed, barEvents: eighths(0.55) }),
      minConf: 0.6,
    });
  }
  out.push({
    name: "dev-backbeat8th-82",
    split: "dev",
    group: "octave",
    trueBpm: 82,
    trueOffset: 0.29,
    duration: 28,
    pcm: makePattern({ bpm: 82, offset: 0.29, duration: 28, seed: 220, barEvents: backbeatEighths(0.52) }),
    minConf: 0.6,
  });
  for (const [bpm, offset, kind, g, seed] of [
    [142, 0.19, "mid", 0.32, 211],
    [156, 0.27, "mid", 0.32, 212],
    [168, 0.08, "mid", 0.32, 213],
  ] as const) {
    out.push({
      name: `dev-halftrap-${bpm}`,
      split: "dev",
      group: "octave",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 24,
      pcm: makePattern({ bpm, offset, duration: 24, seed, barEvents: altWeak(kind, g) }),
      minConf: 0.45,
    });
  }
  for (const [bpm, offset, seed] of [[104, 0.21, 301], [126, 0.33, 302]] as const) {
    out.push({
      name: `dev-offbeat-${bpm}`,
      split: "dev",
      group: "syncopated",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 24,
      pcm: makePattern({ bpm, offset, duration: 24, seed, barEvents: offbeatHeavy("high", 0.78) }),
      minConf: 0.38,
    });
  }
  for (const [bpm, offset, seed] of [[112, 0.16, 311], [132, 0.28, 312]] as const) {
    out.push({
      name: `dev-pushed-${bpm}`,
      split: "dev",
      group: "syncopated",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 24,
      pcm: makePattern({ bpm, offset, duration: 24, seed, barEvents: pushedSync }),
      minConf: 0.45,
    });
  }
  out.push({
    name: "dev-tresillo-120",
    split: "dev",
    group: "syncopated",
    trueBpm: 120,
    trueOffset: 0.25,
    duration: 24,
    pcm: makePattern({ bpm: 120, offset: 0.25, duration: 24, seed: 320, barEvents: tresillo }),
    minConf: 0.5,
  });
  out.push({
    name: "dev-noisy-124",
    split: "dev",
    group: "noisy",
    trueBpm: 124,
    trueOffset: 0.22,
    duration: 24,
    pcm: makePattern({ bpm: 124, offset: 0.22, duration: 24, seed: 401, noiseGain: 0.14, barEvents: backbeat(0.85) }),
    minConf: 0.6,
  });

  // Held-out split (unseen BPMs, offsets, levels, seeds, and secondary timbres)
  for (const [bpm, offset, gain, seed] of [
    [97, 0.41, 0.6, 1101],
    [131, 0.09, 0.22, 1102],
    [153, 0.36, 0.85, 1103],
    [125, 0.472, 0.75, 1104],
  ] as const) {
    out.push({
      name: `held-clean-${bpm}`,
      split: "heldout",
      group: "clean",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 24,
      pcm: makePattern({ bpm, offset, duration: 24, seed, barEvents: backbeat(gain) }),
      minConf: 0.55,
    });
  }
  for (const [bpm, offset, seed] of [[81, 0.34, 1201], [89, 0.17, 1202], [101, 0.43, 1203]] as const) {
    out.push({
      name: `held-8th-${bpm}`,
      split: "heldout",
      group: "octave",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 28,
      pcm: makePattern({ bpm, offset, duration: 28, seed, barEvents: eighths(0.6) }),
      minConf: 0.6,
    });
  }
  for (const [bpm, offset, hOff, seed] of [[85, 0.44, 0.55, 1220], [88, 0.23, 0.68, 1221]] as const) {
    out.push({
      name: `held-backbeat8th-${bpm}`,
      split: "heldout",
      group: "octave",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 28,
      pcm: makePattern({ bpm, offset, duration: 28, seed, barEvents: backbeatEighths(hOff) }),
      minConf: 0.6,
    });
  }
  for (const [bpm, offset, kind, g, seed] of [
    [147, 0.13, "mid", 0.3, 1211],
    [154, 0.21, "low", 0.35, 1214],
    [160, 0.14, "high", 0.3, 1215],
    [171, 0.18, "mid", 0.3, 1213],
  ] as const) {
    out.push({
      name: `held-halftrap-${bpm}-${kind}`,
      split: "heldout",
      group: "octave",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 24,
      pcm: makePattern({ bpm, offset, duration: 24, seed, barEvents: altWeak(kind, g) }),
      minConf: 0.45,
    });
  }
  for (const [bpm, offset, kind, seed] of [
    [108, 0.38, "high", 1301],
    [115, 0.27, "mid", 1303],
    [134, 0.12, "high", 1302],
  ] as const) {
    out.push({
      name: `held-offbeat-${bpm}-${kind}`,
      split: "heldout",
      group: "syncopated",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 24,
      pcm: makePattern({ bpm, offset, duration: 24, seed, barEvents: offbeatHeavy(kind, 0.8) }),
      minConf: 0.38,
    });
  }
  for (const [bpm, offset, seed] of [[116, 0.23, 1311], [139, 0.15, 1312]] as const) {
    out.push({
      name: `held-pushed-${bpm}`,
      split: "heldout",
      group: "syncopated",
      trueBpm: bpm,
      trueOffset: offset,
      duration: 24,
      pcm: makePattern({ bpm, offset, duration: 24, seed, barEvents: pushedSync }),
      minConf: 0.45,
    });
  }
  out.push({
    name: "held-tresillo-128",
    split: "heldout",
    group: "syncopated",
    trueBpm: 128,
    trueOffset: 0.19,
    duration: 24,
    pcm: makePattern({ bpm: 128, offset: 0.19, duration: 24, seed: 1320, barEvents: tresillo }),
    minConf: 0.5,
  });
  out.push({
    name: "held-noisy-colored-114",
    split: "heldout",
    group: "noisy",
    trueBpm: 114,
    trueOffset: 0.31,
    duration: 24,
    pcm: makePattern({
      bpm: 114,
      offset: 0.31,
      duration: 24,
      seed: 1401,
      noiseGain: 0.14,
      coloredNoise: true,
      barEvents: backbeat(0.85),
    }),
    minConf: 0.6,
  });

  return out;
}

function buildNegativeFixtures(): NegativeFixture[] {
  const out: NegativeFixture[] = [];
  const bb = (g: number): BarEvent[] => [
    { beat: 0, kind: "low", gain: g },
    { beat: 1, kind: "high", gain: g * 0.76 },
    { beat: 2, kind: "low", gain: g * 0.92 },
    { beat: 3, kind: "high", gain: g * 0.76 },
  ];

  for (const [split, seedBase, bpmA, bpmB, burstSec] of [
    ["dev", 500, 96, 131, 6],
    ["heldout", 1500, 103, 141, 5],
  ] as const) {
    // White noise
    {
      const r = mulberry32(seedBase + 1);
      const pcm = Float32Array.from({ length: RATE * 24 }, () => (r() * 2 - 1) * 0.32);
      out.push({ name: `${split}-white-noise`, split, group: "noise", duration: 24, pcm, maxConf: 0.1 });
    }
    // AM-modulated broadband noise
    {
      const r = mulberry32(seedBase + 2);
      const modHz = split === "dev" ? 2.0 : 1.85;
      const pcm = Float32Array.from({ length: RATE * 24 }, (_, i) => {
        const env = 0.08 + 0.32 * (0.5 - 0.5 * Math.cos(2 * Math.PI * modHz * (i / RATE)));
        return (r() * 2 - 1) * env;
      });
      out.push({ name: `${split}-am-noise`, split, group: "noise", duration: 24, pcm, maxConf: 0.12 });
    }
    // Random Poisson clicks
    {
      const r = mulberry32(seedBase + 3);
      const pcm = new Float32Array(RATE * 24);
      let t = 0.12;
      const rateHz = split === "dev" ? 2.5 : 3.2;
      while (t < 23.8) {
        t += Math.max(0.05, -Math.log(Math.max(1e-6, r())) / rateHz);
        if (t < 23.8) addPulse(pcm, t, r() < 0.5 ? "low" : "high", 0.4 + 0.5 * r(), r);
      }
      clampPcm(pcm);
      out.push({ name: `${split}-random-clicks`, split, group: "noise", duration: 24, pcm, maxConf: 0.15 });
    }
    // Dual-tempo conflict
    {
      const a = makePattern({ bpm: bpmA, offset: 0.15, duration: 24, seed: seedBase + 10, barEvents: bb(0.55) });
      const b = makePattern({ bpm: bpmB, offset: 0.27, duration: 24, seed: seedBase + 11, barEvents: bb(0.55) });
      const pcm = new Float32Array(a.length);
      for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-1, Math.min(1, a[i] + b[i]));
      out.push({ name: `${split}-dual-tempo`, split, group: "ambiguous", duration: 24, pcm, maxConf: 0.35 });
    }
    // Tempo step mid-track
    {
      const a = makePattern({ bpm: bpmA, offset: 0.2, duration: 12, seed: seedBase + 12, barEvents: bb(0.8) });
      const b = makePattern({ bpm: bpmB + 6, offset: 0.15, duration: 12, seed: seedBase + 13, barEvents: bb(0.8) });
      const pcm = new Float32Array(a.length + b.length);
      pcm.set(a, 0);
      pcm.set(b, a.length);
      out.push({ name: `${split}-tempo-step`, split, group: "ambiguous", duration: 24, pcm, maxConf: 0.2 });
    }
    // Continuous tempo drift
    {
      const r = mulberry32(seedBase + 14);
      const pcm = new Float32Array(RATE * 24);
      let t = 0.2;
      let beat = 0;
      const b0 = split === "dev" ? 90 : 150;
      const b1 = split === "dev" ? 145 : 92;
      while (t < 23.9) {
        addPulse(pcm, t, beat % 2 === 0 ? "low" : "high", 0.75, r);
        t += 60 / (b0 + (b1 - b0) * (t / 24));
        beat++;
      }
      clampPcm(pcm);
      out.push({ name: `${split}-tempo-drift`, split, group: "ambiguous", duration: 24, pcm, maxConf: 0.15 });
    }
    // Mid-track 180-degree phase jump
    {
      const bpm = split === "dev" ? 120 : 112;
      const beatDur = 60 / bpm;
      const splitAt = Math.round(12 / beatDur) * beatDur;
      const a = makePattern({ bpm, offset: 0.1, duration: splitAt, seed: seedBase + 15, barEvents: bb(0.85) });
      const b = makePattern({
        bpm,
        offset: 0.1 + beatDur * 0.5,
        duration: 24 - splitAt,
        seed: seedBase + 16,
        barEvents: bb(0.85),
      });
      const pcm = new Float32Array(a.length + b.length);
      pcm.set(a, 0);
      pcm.set(b, a.length);
      out.push({ name: `${split}-phase-jump-180`, split, group: "ambiguous", duration: 24, pcm, maxConf: 0.35 });
    }
    // Short periodic burst inside long silence
    {
      const pcm = new Float32Array(RATE * 28);
      const burst = makePattern({ bpm: split === "dev" ? 120 : 132, offset: 0.1, duration: burstSec, seed: seedBase + 17, barEvents: bb(0.85) });
      pcm.set(burst, RATE * 10);
      out.push({ name: `${split}-short-burst-${burstSec}s`, split, group: "ambiguous", duration: 28, pcm, maxConf: 0.4 });
    }
    // Sparse 60 BPM clicks (out-of-range sub-tempo trap)
    {
      const pcm = makePattern({
        bpm: split === "dev" ? 60 : 58,
        offset: 0.2,
        duration: 24,
        seed: seedBase + 18,
        barEvents: [0, 1, 2, 3].map(beat => ({ beat, kind: "low", gain: 0.85 })),
      });
      out.push({ name: `${split}-sparse-subtempo`, split, group: "ambiguous", duration: 24, pcm, maxConf: 0.15 });
    }
    // Heavy jitter, buried low-SNR, and very weak amplitude
    out.push({
      name: `${split}-heavy-jitter`,
      split,
      group: "ambiguous",
      duration: 24,
      pcm: makePattern({ bpm: split === "dev" ? 118 : 126, offset: 0.2, duration: 24, seed: seedBase + 19, jitterSec: 0.095, barEvents: bb(0.8) }),
      maxConf: 0.2,
    });
    out.push({
      name: `${split}-buried-noise`,
      split,
      group: "weak",
      duration: 24,
      pcm: makePattern({ bpm: split === "dev" ? 120 : 112, offset: 0.2, duration: 24, seed: seedBase + 20, noiseGain: 0.42, barEvents: bb(0.22) }),
      maxConf: 0.15,
    });
    out.push({
      name: `${split}-very-weak-amp`,
      split,
      group: "weak",
      duration: 24,
      pcm: makePattern({ bpm: split === "dev" ? 120 : 112, offset: 0.2, duration: 24, seed: seedBase + 21, barEvents: bb(0.018) }),
      maxConf: 0.15,
    });
  }

  return out;
}

const rhythmicFixtures = buildRhythmicFixtures();
const negativeFixtures = buildNegativeFixtures();

let totalExtractMs = 0;
let totalGridMs = 0;
let totalTracks = 0;

for (const split of ["dev", "heldout"] as const) {
  const subset = rhythmicFixtures.filter(f => f.split === split);
  let bpmErrSum = 0;
  let maxBpmErr = 0;
  let phaseErrSum = 0;
  let maxPhaseErr = 0;
  let confSum = 0;
  let uncSum = 0;

  for (const fx of subset) {
    const t0 = performance.now();
    const feat = extractBandFeatures(fx.pcm, RATE, fx.duration);
    const t1 = performance.now();
    const diag = estimateBeatGridWithDiagnostics(feat);
    const t2 = performance.now();
    const direct = estimateBeatGrid(feat);

    totalExtractMs += t1 - t0;
    totalGridMs += t2 - t1;
    totalTracks++;

    assert.deepEqual(direct, diag.grid, `${fx.name}: estimateBeatGrid must match diagnostics.grid`);
    assert.ok(Number.isFinite(diag.grid.bpm) && Number.isFinite(diag.grid.firstBeat) && Number.isFinite(diag.grid.confidence));
    assert.ok(diag.grid.confidence >= 0 && diag.grid.confidence <= 1);
    assert.ok(Math.abs(diag.uncertainty - (1 - diag.grid.confidence)) < 1e-9);

    const bpmErr = Math.abs(diag.grid.bpm - fx.trueBpm);
    const phaseErr = beatPhaseErrorMs(diag.grid.firstBeat, fx.trueOffset, fx.trueBpm);
    bpmErrSum += bpmErr;
    phaseErrSum += phaseErr;
    if (bpmErr > maxBpmErr) maxBpmErr = bpmErr;
    if (phaseErr > maxPhaseErr) maxPhaseErr = phaseErr;
    confSum += diag.grid.confidence;
    uncSum += diag.uncertainty;

    assert.ok(bpmErr < 0.5, `${fx.name}: BPM err ${bpmErr.toFixed(2)} (true=${fx.trueBpm}, est=${diag.grid.bpm})`);
    assert.ok(
      phaseErr < (fx.maxPhaseMs ?? 12),
      `${fx.name}: phase err ${phaseErr.toFixed(1)}ms (true=${fx.trueOffset}, est=${diag.grid.firstBeat.toFixed(3)})`,
    );
    if (fx.minConf !== undefined) {
      assert.ok(diag.grid.confidence >= fx.minConf, `${fx.name}: conf ${diag.grid.confidence.toFixed(3)} < ${fx.minConf}`);
    }
  }

  const negSubset = negativeFixtures.filter(f => f.split === split);
  let negConfSum = 0;
  let negMaxConf = 0;
  for (const fx of negSubset) {
    const t0 = performance.now();
    const feat = extractBandFeatures(fx.pcm, RATE, fx.duration);
    const t1 = performance.now();
    const diag = estimateBeatGridWithDiagnostics(feat);
    const t2 = performance.now();

    totalExtractMs += t1 - t0;
    totalGridMs += t2 - t1;
    totalTracks++;

    assert.ok(diag.grid.confidence >= 0 && diag.grid.confidence <= 1);
    assert.ok(
      diag.grid.confidence <= fx.maxConf,
      `${fx.name}: spurious confidence ${diag.grid.confidence.toFixed(3)} > ${fx.maxConf}`,
    );
    negConfSum += diag.grid.confidence;
    if (diag.grid.confidence > negMaxConf) negMaxConf = diag.grid.confidence;
  }

  const meanRytConf = confSum / subset.length;
  const meanNegConf = negConfSum / negSubset.length;
  assert.ok(meanRytConf - meanNegConf > 0.55, `${split}: calibration gap too narrow (${meanRytConf.toFixed(3)} vs ${meanNegConf.toFixed(3)})`);

  console.log(
    `[${split.toUpperCase()}] rhythmic=${subset.length}/${subset.length} ` +
      `bpmErr(avg/max)=${(bpmErrSum / subset.length).toFixed(2)}/${maxBpmErr.toFixed(2)} BPM ` +
      `phaseErr(avg/max)=${(phaseErrSum / subset.length).toFixed(1)}/${maxPhaseErr.toFixed(1)} ms ` +
      `conf(ryt/negMax)=${meanRytConf.toFixed(3)}/${negMaxConf.toFixed(3)} ` +
      `unc(ryt/negAvg)=${(uncSum / subset.length).toFixed(3)}/${(1 - meanNegConf).toFixed(3)}`,
  );
}

// Monotonic calibration ladders (amplitude, SNR, and short clip duration support)
{
  const bb = (g: number): BarEvent[] => [
    { beat: 0, kind: "low", gain: g },
    { beat: 1, kind: "high", gain: g * 0.7 },
    { beat: 2, kind: "low", gain: g * 0.85 },
    { beat: 3, kind: "high", gain: g * 0.7 },
  ];
  const ampConfs = [0.04, 0.07, 0.12, 0.3, 0.8].map(g =>
    estimateBeatGrid(extractBandFeatures(makePattern({ bpm: 120, offset: 0.2, duration: 24, seed: 801, barEvents: bb(g) }), RATE, 24)).confidence,
  );
  for (let i = 1; i < ampConfs.length; i++) {
    assert.ok(ampConfs[i] >= ampConfs[i - 1], `amp ladder non-monotonic: ${ampConfs.map(v => v.toFixed(3)).join(", ")}`);
  }
  assert.ok(ampConfs[0] === 0 && ampConfs[4] > 0.85);

  const snrConfs = [0.5, 0.35, 0.22, 0.05].map(noiseGain =>
    estimateBeatGrid(extractBandFeatures(makePattern({ bpm: 120, offset: 0.2, duration: 24, seed: 802, noiseGain, barEvents: bb(0.5) }), RATE, 24)).confidence,
  );
  for (let i = 1; i < snrConfs.length; i++) {
    assert.ok(snrConfs[i] >= snrConfs[i - 1], `SNR ladder non-monotonic: ${snrConfs.map(v => v.toFixed(3)).join(", ")}`);
  }
  assert.ok(snrConfs[0] < 0.2 && snrConfs[3] > 0.85);

  const shortConf = estimateBeatGrid(
    extractBandFeatures(makePattern({ bpm: 120, offset: 0.1, duration: 2.5, seed: 803, barEvents: bb(0.85) }), RATE, 2.5),
  ).confidence;
  assert.ok(shortConf > 0.3 && shortConf < 0.75, `2.5s short clip should have bounded confidence, got ${shortConf.toFixed(3)}`);
}

// Grid override & fallback contract preservation
{
  const silentPcm = new Float32Array(RATE * 4);
  const fallback = analyseMusic({ pcm: silentPcm, rate: RATE, duration: 4 });
  assert.equal(fallback.bpm, 120);
  assert.equal(fallback.firstBeat, 0);
  assert.equal(fallback.confidence, 0);

  const override = { bpm: 134.5, firstBeat: 0.62, confidence: 1 };
  const overriddenSilent = analyseMusic({ pcm: silentPcm, rate: RATE, duration: 4, gridOverride: override });
  assert.equal(overriddenSilent.bpm, override.bpm);
  assert.equal(overriddenSilent.firstBeat, override.firstBeat);
  assert.equal(overriddenSilent.confidence, override.confidence);

  const noisyNeg = negativeFixtures.find(f => f.name === "heldout-dual-tempo")!;
  const overriddenNoisy = analyseMusic({ pcm: noisyNeg.pcm, rate: RATE, duration: noisyNeg.duration, gridOverride: override });
  assert.equal(overriddenNoisy.bpm, override.bpm);
  assert.equal(overriddenNoisy.firstBeat, override.firstBeat);
  assert.equal(overriddenNoisy.confidence, override.confidence);
}

console.log(
  `CPU budget (${totalTracks} tracks): estimateBeatGrid=${(totalGridMs / totalTracks).toFixed(2)} ms/track, ` +
    `extract+grid=${((totalExtractMs + totalGridMs) / totalTracks).toFixed(2)} ms/track`,
);
console.log("Beat confidence: octave/syncopation scoring, held-out evaluation, calibration ladders, and override/fallback passed");
