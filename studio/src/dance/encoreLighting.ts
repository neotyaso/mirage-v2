import type { Direction } from "./direction";
import {
  clampLanePoint,
  createLightingScratch,
  defaultLanePoints,
  laneIndex,
  LANES,
  LIGHTING_BOUNDS,
  samplePatternLanesInto,
  selectLightingPattern,
  SIDES,
  type LightingPattern,
  type LightingScratch,
  type RigTarget,
  type SixLanePoints,
} from "./lightingPatterns";

export type EncoreRgb = { r: number; g: number; b: number };

export type EncorePhraseKind =
  | "idle"
  | "build_outside_in"
  | "downbeat_open"
  | "first_drop_phrase"
  | "second_drop_wave"
  | "second_drop_converge"
  | "closeup_restraint"
  | "blackout_gather"
  | "dusk_calm";

export type EncorePhraseState = {
  dropEpisode: number;
  dropStartBeat: number;
  prevDrop: boolean;
  prevBeat: number;
  hasPrevBeat: boolean;
  prevClose: boolean;
  closeExitBeat: number;
  hasCloseExit: boolean;
  prevCutIndex: number;
  cutCount: number;
};

export type EncoreEvalResult = {
  target: RigTarget;
  color: EncoreRgb;
  highlightLuma: number;
  phraseKind: EncorePhraseKind;
};

export type EncoreScratch = {
  lighting: LightingScratch;
  altLanes: SixLanePoints;
  auxLanes: SixLanePoints;
  smoothTargetLanes: SixLanePoints;
  state: EncorePhraseState;
  result: EncoreEvalResult;
};

export const ENCORE_HIGHLIGHT_LIMITS = {
  maxStrength: 1.38,
  maxEffectiveLuma: 0.88,
  maxChannel: 0.98,
  closeupDim: 0.58,
} as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(a: number, b: number, t: number): number {
  return (1 - t) * a + t * b;
}

function smoothstep(x: number, min: number, max: number): number {
  if (x <= min) return 0;
  if (x >= max) return 1;
  const t = (x - min) / (max - min);
  return t * t * (3 - 2 * t);
}

// Exact Three.js SRGBToLinear channel conversion so linear RGB matches THREE.Color(hex).
function srgbChannelToLinear(c: number): number {
  return c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
}

function hexToLinearRgb(hex: number): Readonly<EncoreRgb> {
  return {
    r: srgbChannelToLinear(((hex >> 16) & 0xff) / 255),
    g: srgbChannelToLinear(((hex >> 8) & 0xff) / 255),
    b: srgbChannelToLinear((hex & 0xff) / 255),
  };
}

const GEL_LINEAR: Record<Direction["light"], Readonly<EncoreRgb>> = {
  silk: hexToLinearRgb(0xff9162),
  pearl: hexToLinearRgb(0xffe9d3),
  gold: hexToLinearRgb(0xffc877),
  rouge: hexToLinearRgb(0xff5746),
  dusk: hexToLinearRgb(0x928cff),
};

const WARM_GOLD_BRIDGE = hexToLinearRgb(0xffd490);
const SOFT_PEARL = hexToLinearRgb(0xffe6cc);

export function linearLuminance(rgb: Readonly<EncoreRgb>): number {
  return 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
}

function mixRgbInto(
  a: Readonly<EncoreRgb>,
  b: Readonly<EncoreRgb>,
  t: number,
  out: EncoreRgb,
): void {
  const k = clamp(t, 0, 1);
  out.r = lerp(a.r, b.r, k);
  out.g = lerp(a.g, b.g, k);
  out.b = lerp(a.b, b.b, k);
}

function lerpLanesInto(a: SixLanePoints, b: SixLanePoints, t: number, out: SixLanePoints): void {
  const k = clamp(t, 0, 1);
  for (let i = 0; i < 6; i++) {
    out[i].x = lerp(a[i].x, b[i].x, k);
    out[i].z = lerp(a[i].z, b[i].z, k);
  }
}

export function readReducedMotionQuery(): MediaQueryList | null {
  if (typeof globalThis.matchMedia !== "function") return null;
  return globalThis.matchMedia("(prefers-reduced-motion: reduce)");
}

function isReducedMotionPreferred(): boolean {
  return Boolean(readReducedMotionQuery()?.matches);
}

export function isEncoreLightingEnabled(search?: string, reducedMotion?: boolean): boolean {
  const reduced = reducedMotion ?? isReducedMotionPreferred();
  if (reduced) return false;
  const query = search ?? (typeof globalThis.location?.search === "string" ? globalThis.location.search : "");
  return query ? new URLSearchParams(query).get("encore") === "1" : false;
}

export function createEncorePhraseState(): EncorePhraseState {
  return {
    dropEpisode: 0,
    dropStartBeat: 0,
    prevDrop: false,
    prevBeat: 0,
    hasPrevBeat: false,
    prevClose: false,
    closeExitBeat: -100,
    hasCloseExit: false,
    prevCutIndex: -1,
    cutCount: 0,
  };
}

export function resetEncoreState(state: EncorePhraseState): void {
  state.dropEpisode = 0;
  state.dropStartBeat = 0;
  state.prevDrop = false;
  state.prevBeat = 0;
  state.hasPrevBeat = false;
  state.prevClose = false;
  state.closeExitBeat = -100;
  state.hasCloseExit = false;
  state.prevCutIndex = -1;
  state.cutCount = 0;
}

export function createEncoreScratch(): EncoreScratch {
  const lighting = createLightingScratch();
  return {
    lighting,
    altLanes: defaultLanePoints(),
    auxLanes: defaultLanePoints(),
    smoothTargetLanes: defaultLanePoints(),
    state: createEncorePhraseState(),
    result: {
      target: lighting.target,
      color: { r: GEL_LINEAR.silk.r, g: GEL_LINEAR.silk.g, b: GEL_LINEAR.silk.b },
      highlightLuma: linearLuminance(GEL_LINEAR.silk),
      phraseKind: "idle",
    },
  };
}

function isCloseShot(cue: Direction): boolean {
  return cue.shot === "portrait" || cue.shot === "closeup_pan";
}

function isBuildCandidate(drop: boolean, cue: Direction, safeBeat: number): boolean {
  if (drop || cue.blackout || isCloseShot(cue) || cue.light === "dusk") return false;
  if (cue.energy !== undefined && cue.energy >= 0.58) return true;
  // Standard score build windows (intro pre-drop side_orbit and mid-song build cuts).
  if (cue.shot === "side_orbit") return true;
  if (cue.shot === "dolly_in" && safeBeat >= 16) return true;
  return false;
}

export function advanceEncoreState(
  state: EncorePhraseState,
  beat: number,
  drop: boolean,
  cue: Direction,
): void {
  const safeBeat = Number.isFinite(beat) ? beat : 0;
  const safeCutBeat = Number.isFinite(cue.beat) ? cue.beat : safeBeat;
  const close = isCloseShot(cue);

  // Detect track loop wrap or rewind so phrasing restarts cleanly.
  if (state.hasPrevBeat && safeBeat < state.prevBeat - 4) {
    resetEncoreState(state);
  }

  if (drop && !state.prevDrop) {
    state.dropEpisode += 1;
    state.dropStartBeat = safeCutBeat;
  } else if (drop && state.dropEpisode === 0) {
    state.dropEpisode = safeBeat >= 128 ? 2 : 1;
    state.dropStartBeat = safeCutBeat;
  }

  if (state.prevClose && !close) {
    state.closeExitBeat = safeCutBeat;
    state.hasCloseExit = true;
  }

  if (cue.index !== state.prevCutIndex) {
    state.prevCutIndex = cue.index;
    state.cutCount += 1;
  }

  state.prevDrop = drop;
  state.prevClose = close;
  state.prevBeat = safeBeat;
  state.hasPrevBeat = true;
}

// Gradual outside-in build: outer lanes (+1) lead inward first, followed by center (0) and inner (-1).
function writeOutsideInBuildLanes(
  beat: number,
  gather: number,
  out: SixLanePoints,
): void {
  const g = clamp(gather, 0, 1);
  const baseZ = lerp(-0.86, 0.24, g);
  for (const side of SIDES) {
    for (const lane of LANES) {
      const start = lane > 0 ? 0.0 : lane === 0 ? 0.14 : 0.28;
      const end = lane > 0 ? 0.72 : lane === 0 ? 0.86 : 1.0;
      const laneGather = smoothstep(g, start, end);
      const startX = lane > 0 ? 3.52 : lane === 0 ? 2.24 : 1.12;
      const endX = lane > 0 ? 1.44 : lane === 0 ? 0.90 : 0.42;
      const sway = 0.09 * Math.sin(beat * Math.PI / 4 - lane * 0.62) * (1 - 0.55 * laneGather);
      const x = side * (lerp(startX, endX, laneGather) + sway);
      const z = baseZ - lane * 0.54 + 0.05 * Math.cos(beat * Math.PI / 4 + lane * 0.55);
      clampLanePoint(out[laneIndex(side, lane)], x, z);
    }
  }
}

// Downbeat open: staggered inside-out bloom from the gathered stance to full stage width.
function writeDownbeatOpenLanes(
  beat: number,
  openT: number,
  releaseOpen: number,
  parity: number,
  out: SixLanePoints,
): void {
  const t = clamp(openT, 0, 1);
  const baseZ = lerp(0.24, -0.74 + 0.14 * parity, t);
  for (const side of SIDES) {
    for (const lane of LANES) {
      const start = lane < 0 ? 0.0 : lane === 0 ? 0.10 : 0.20;
      const end = lane < 0 ? 0.70 : lane === 0 ? 0.84 : 1.0;
      const laneOpen = smoothstep(t, start, end);
      const startX = lane > 0 ? 1.44 : lane === 0 ? 0.90 : 0.42;
      const targetX = (lane > 0 ? 3.62 : lane === 0 ? 2.28 : 1.04) + 0.22 * releaseOpen;
      const shimmer = 0.10 * Math.sin(beat * Math.PI / 4 - lane * 0.55 * parity);
      const x = side * (lerp(startX, targetX, laneOpen) + shimmer);
      const z = baseZ - lane * 0.54 - lane * lane * 0.12
        + 0.08 * Math.cos(beat * Math.PI / 4 + lane * 0.65);
      clampLanePoint(out[laneIndex(side, lane)], x, z);
    }
  }
}

// Second-drop alternating left/right wave: left and right banks smoothly trade lead with lane stagger.
function writeAlternatingLRWaveLanes(
  beat: number,
  cutBeat: number,
  progress: number,
  cutIndex: number,
  elevated: boolean,
  out: SixLanePoints,
): void {
  const parity = cutIndex % 2 === 0 ? 1 : -1;
  const localBeat = beat - cutBeat;
  const altPhase = localBeat * Math.PI / 4;
  const altSin = Math.sin(altPhase) * parity;
  const cutArc = Math.sin(progress * Math.PI);
  const depthBias = elevated ? -0.22 : 0.04;

  for (const side of SIDES) {
    const sideLead = 0.5 + 0.5 * side * altSin;
    const bankX = side * (1.22 + 0.96 * (1 - sideLead) + (elevated ? 0.28 : 0));
    const laneSpan = 0.58 + 0.28 * (1 - sideLead);
    const bankZ = -0.52 + depthBias + (0.96 + 0.22 * cutArc) * sideLead;

    for (const lane of LANES) {
      const ripple = Math.sin(altPhase * 1.5 - lane * 0.85 * side + cutIndex * 0.6);
      const sweepX = (0.56 * sideLead + 0.16) * ripple;
      const x = bankX + side * lane * laneSpan + sweepX;
      const z = bankZ - lane * 0.52 + 0.12 * Math.cos(altPhase - lane * 0.72 * side);
      clampLanePoint(out[laneIndex(side, lane)], x, z);
    }
  }
}

// Second-drop controlled convergence: calm, disciplined inward focus with guaranteed Z-layering.
function writeControlledConvergenceLanes(
  beat: number,
  progress: number,
  cutIndex: number,
  out: SixLanePoints,
): void {
  const parity = cutIndex % 2 === 0 ? 1 : -1;
  const tighten = smoothstep(progress, 0.06, 0.76);
  const innerX = lerp(0.86, 0.42, tighten);
  const spread = lerp(0.56, 0.34, tighten);
  const baseZ = lerp(-0.18, 0.40, tighten);

  for (const side of SIDES) {
    for (const lane of LANES) {
      const breath = 0.07 * Math.sin(beat * Math.PI / 4 * parity + lane * 0.65);
      const x = side * (innerX + (lane + 1) * spread) + breath * 0.45;
      const z = baseZ - lane * 0.56 - lane * lane * 0.10
        + 0.05 * Math.cos(beat * Math.PI / 4 + lane * 0.45);
      clampLanePoint(out[laneIndex(side, lane)], x, z);
    }
  }
}

// Modulate base patterns subtly per cut so recurring shot types avoid repetitive trajectories.
function applyCutVariation(
  lanes: SixLanePoints,
  pattern: LightingPattern,
  beat: number,
  progress: number,
  cutIndex: number,
  hot: boolean,
): void {
  const parity = cutIndex % 2 === 0 ? 1 : -1;
  const triad = (cutIndex % 3) - 1; // -1, 0, +1
  const cutArc = Math.sin(progress * Math.PI);
  const scale = hot ? 1 : 0.45;

  for (const side of SIDES) {
    for (const lane of LANES) {
      const p = lanes[laneIndex(side, lane)];
      let dx = 0;
      let dz = 0;
      if (pattern === "wave") {
        // Alternate wave lean and add gentle horizon opening late in the cut.
        dx = parity * (0.28 * cutArc * scale) + side * (0.22 * smoothstep(progress, 0.55, 0.95) * scale);
        dz = 0.18 * triad * cutArc * scale;
      } else if (pattern === "cross") {
        dx = side * (0.18 * parity * cutArc * scale);
        dz = 0.22 * parity * Math.sin(beat * Math.PI / 4 + lane * 0.5) * scale;
      } else if (pattern === "converge") {
        dx = side * (0.16 * (1 - smoothstep(progress, 0.15, 0.80)) * scale) + 0.09 * parity * cutArc * scale;
        dz = 0.16 * triad * (1 - 0.4 * progress) * scale;
      } else {
        // "fan"
        const arcDir = parity > 0 ? smoothstep(progress, 0.15, 0.85) : 1 - smoothstep(progress, 0.15, 0.85);
        dx = side * (0.24 * (arcDir - 0.5) * scale);
        dz = 0.20 * (arcDir - 0.5) * scale;
      }
      clampLanePoint(p, p.x + dx, p.z + dz);
    }
  }
}

function softCap(value: number, limit: number): number {
  if (value <= 0) return 0;
  const knee = limit * 0.82;
  if (value <= knee) return value;
  const headroom = Math.max(1e-6, limit - knee);
  const excess = (value - knee) / headroom;
  return knee + headroom * (excess / (1 + excess));
}

function evaluateEncoreColorInto(
  cue: Direction,
  progress: number,
  drop: boolean,
  release: number,
  isSecondDrop: boolean,
  phraseKind: EncorePhraseKind,
  out: EncoreRgb,
): void {
  const close = isCloseShot(cue);
  const anticipation = Boolean(cue.blackout);
  const base = GEL_LINEAR[cue.light];

  if (cue.light === "dusk") {
    out.r = base.r;
    out.g = base.g;
    out.b = base.b;
    return;
  }

  const phraseBreath = 0.5 - 0.5 * Math.cos(progress * Math.PI * 2);
  const lateLift = smoothstep(progress, 0.52, 0.94);
  const downbeatGlow = clamp(release, 0, 1);
  const secondWarmth = isSecondDrop ? 0.08 : 0;

  if (cue.light === "pearl") {
    // Gentle warm gold-to-pearl entry on close-ups and pearl cuts.
    const entryWarmth = 0.10 * (1 - smoothstep(progress, 0.0, 0.45));
    mixRgbInto(SOFT_PEARL, WARM_GOLD_BRIDGE, entryWarmth, out);
  } else if (cue.light === "gold") {
    const pearlMix = close || anticipation
      ? 0.08
      : drop
        ? clamp(0.10 + 0.16 * phraseBreath + 0.10 * downbeatGlow + 0.08 * lateLift + secondWarmth, 0, 0.42)
        : clamp(0.06 + 0.10 * phraseBreath, 0, 0.22);
    mixRgbInto(base, SOFT_PEARL, pearlMix, out);
  } else if (cue.light === "rouge") {
    if (anticipation) {
      // Keep blackout crimson deep and quiet.
      mixRgbInto(base, WARM_GOLD_BRIDGE, 0.06 * smoothstep(progress, 0.65, 0.95), out);
    } else if (close) {
      mixRgbInto(base, WARM_GOLD_BRIDGE, 0.12, out);
    } else {
      const goldMix = drop
        ? clamp(0.10 + 0.18 * phraseBreath + 0.12 * downbeatGlow + secondWarmth, 0, 0.36)
        : clamp(0.08 + 0.14 * progress, 0, 0.24);
      const pearlMix = drop
        ? clamp(0.04 + 0.10 * phraseBreath + 0.08 * lateLift, 0, 0.20)
        : clamp(0.02 + 0.06 * lateLift, 0, 0.10);
      mixRgbInto(base, WARM_GOLD_BRIDGE, goldMix, out);
      mixRgbInto(out, SOFT_PEARL, pearlMix, out);
    }
  } else {
    // "silk"
    const buildBoost = phraseKind === "build_outside_in" ? 0.14 * progress : 0;
    const goldMix = close || anticipation
      ? 0.05
      : clamp(0.06 + 0.14 * phraseBreath + buildBoost, 0, 0.28);
    const pearlMix = close || anticipation
      ? 0
      : clamp(0.03 + 0.08 * lateLift + (drop ? 0.05 * phraseBreath : 0), 0, 0.16);
    mixRgbInto(base, WARM_GOLD_BRIDGE, goldMix, out);
    mixRgbInto(out, SOFT_PEARL, pearlMix, out);
  }

  // Clamp peak channel strictly below white blowout.
  const maxCh = ENCORE_HIGHLIGHT_LIMITS.maxChannel;
  out.r = clamp(out.r, 0, maxCh);
  out.g = clamp(out.g, 0, maxCh);
  out.b = clamp(out.b, 0, maxCh);
}

function applySafeHighlightLimits(
  rawStrength: number,
  color: Readonly<EncoreRgb>,
  close: boolean,
  anticipation: boolean,
  rampScale: number,
): number {
  if (close || anticipation) return 0;
  const luma = linearLuminance(color);
  const lumaLimit = ENCORE_HIGHLIGHT_LIMITS.maxEffectiveLuma / Math.max(0.35, luma);
  const limit = Math.min(ENCORE_HIGHLIGHT_LIMITS.maxStrength, lumaLimit);
  return softCap(rawStrength * clamp(rampScale, 0, 1), limit);
}

export function evaluateEncoreLightingInto(
  beat: number,
  drop: boolean,
  cue: Direction,
  release: number,
  scratch: EncoreScratch,
): EncoreEvalResult {
  const safeBeat = Number.isFinite(beat) ? beat : 0;
  const safeCutBeat = Number.isFinite(cue.beat) ? cue.beat : safeBeat;
  const progress = clamp(Number.isFinite(cue.progress) ? cue.progress : 0, 0, 1);
  const close = isCloseShot(cue);
  const anticipation = Boolean(cue.blackout);
  const hot = drop && !close && !anticipation;

  advanceEncoreState(scratch.state, safeBeat, drop, cue);

  const breath = smoothstep(progress, 0.68, 0.98);
  const open = smoothstep(progress, 0, 0.24);
  const releaseOpen = hot ? Math.max(1 - open, clamp(release, 0, 1) * 0.65) : 0;
  const silhouette = anticipation ? smoothstep(progress, 0.68, 0.94) : 0;

  const isSecondDrop = drop && scratch.state.dropEpisode >= 2 && scratch.state.dropEpisode % 2 === 0;
  const beatsSinceDrop = drop ? Math.max(0, safeBeat - scratch.state.dropStartBeat) : 99;
  const buildCandidate = isBuildCandidate(drop, cue, safeBeat);

  const target = scratch.lighting.target;
  const lanes = target.lanes;
  const altLanes = scratch.altLanes;
  const auxLanes = scratch.auxLanes;
  const parity = scratch.state.prevCutIndex % 2 === 0 ? 1 : -1;

  let pattern: LightingPattern = selectLightingPattern(drop, cue);
  let phraseKind: EncorePhraseKind = "idle";

  if (anticipation) {
    // Quietly finish outside-in gather during blackout while keeping strength strictly 0.
    phraseKind = "blackout_gather";
    pattern = "fan";
    const gather = 0.65 + 0.35 * smoothstep(progress, 0.0, 0.90);
    writeOutsideInBuildLanes(safeBeat, gather, lanes);
  } else if (close) {
    phraseKind = "closeup_restraint";
    pattern = cue.light === "dusk" ? "fan" : selectLightingPattern(drop, cue);
    samplePatternLanesInto(pattern, safeBeat, false, 0, lanes);
  } else if (cue.light === "dusk") {
    phraseKind = "dusk_calm";
    pattern = "fan";
    samplePatternLanesInto("fan", safeBeat, false, 0, lanes);
  } else if (buildCandidate) {
    // Gradual outside-in build across pre-drop cuts.
    phraseKind = "build_outside_in";
    pattern = "converge";
    const baseGather = cue.shot === "dolly_in" && safeBeat >= 128 ? 0.38 + 0.50 * progress : 0.12 + 0.68 * progress;
    writeOutsideInBuildLanes(safeBeat, baseGather, lanes);
  } else if (hot && isSecondDrop) {
    // Second drop: downbeat open -> alternating L/R wave and controlled convergence.
    const wantConverge =
      cue.shot === "low_hero"
      || (cue.shot === "dolly_in" && progress >= 0.56);

    if (cue.shot === "dolly_in") {
      // Long 16-beat cut: alternating L/R wave smoothly transitioning into controlled convergence.
      const convMix = smoothstep(progress, 0.48, 0.72);
      writeAlternatingLRWaveLanes(safeBeat, safeCutBeat, progress, cue.index, false, lanes);
      if (convMix > 0) {
        writeControlledConvergenceLanes(safeBeat, smoothstep(progress, 0.48, 1.0), cue.index, altLanes);
        lerpLanesInto(lanes, altLanes, convMix, lanes);
      }
      pattern = convMix >= 0.5 ? "converge" : "wave";
      phraseKind = convMix >= 0.5 ? "second_drop_converge" : "second_drop_wave";
    } else if (wantConverge) {
      writeControlledConvergenceLanes(safeBeat, progress, cue.index, lanes);
      pattern = "converge";
      phraseKind = "second_drop_converge";
    } else {
      const elevated = cue.shot === "high_stage";
      writeAlternatingLRWaveLanes(safeBeat, safeCutBeat, progress, cue.index, elevated, lanes);
      // Gently breathe toward convergence at the tail of side_orbit ahead of close-up.
      if (cue.shot === "side_orbit" && progress > 0.68) {
        const tailMix = smoothstep(progress, 0.68, 0.98) * 0.48;
        writeControlledConvergenceLanes(safeBeat, progress, cue.index, altLanes);
        lerpLanesInto(lanes, altLanes, tailMix, lanes);
      }
      pattern = "wave";
      phraseKind = "second_drop_wave";
    }

    // Open smoothly from gathered build stance on the 2nd drop downbeat.
    if (beatsSinceDrop < 4.0) {
      const openT = smoothstep(beatsSinceDrop, 0.0, 2.1);
      const blendToMain = smoothstep(beatsSinceDrop, 1.9, 4.0);
      writeDownbeatOpenLanes(safeBeat, openT, releaseOpen, parity, auxLanes);
      lerpLanesInto(auxLanes, lanes, blendToMain, lanes);
      if (blendToMain < 0.5) {
        pattern = "fan";
        phraseKind = "downbeat_open";
      }
    }
  } else if (hot) {
    // First drop: downbeat open + cut-varied musical phrasing without repetitive loops.
    phraseKind = "first_drop_phrase";
    const crossMix = cue.shot === "wide_pull"
      ? smoothstep(progress, 0.28, 0.48) * (1 - smoothstep(progress, 0.72, 0.90))
      : 0;
    if (crossMix > 0 && crossMix < 1) {
      samplePatternLanesInto("fan", safeBeat, hot, releaseOpen, lanes);
      samplePatternLanesInto("cross", safeBeat, hot, releaseOpen, scratch.lighting.blendLanes);
      lerpLanesInto(lanes, scratch.lighting.blendLanes, crossMix, lanes);
      pattern = crossMix >= 0.5 ? "cross" : "fan";
    } else if (cue.shot === "dolly_in") {
      // Evolve across long dolly_in cuts by blending wave -> wide fan late in the cut.
      samplePatternLanesInto("wave", safeBeat, hot, releaseOpen, lanes);
      const lateOpen = smoothstep(progress, 0.56, 0.92) * 0.42;
      if (lateOpen > 0) {
        samplePatternLanesInto("fan", safeBeat, hot, releaseOpen, altLanes);
        lerpLanesInto(lanes, altLanes, lateOpen, lanes);
      }
      pattern = "wave";
    } else {
      samplePatternLanesInto(pattern, safeBeat, hot, releaseOpen, lanes);
    }

    applyCutVariation(lanes, pattern, safeBeat, progress, cue.index, true);

    if (beatsSinceDrop < 4.0) {
      const openT = smoothstep(beatsSinceDrop, 0.0, 2.2);
      const blendToMain = smoothstep(beatsSinceDrop, 2.0, 4.0);
      writeDownbeatOpenLanes(safeBeat, openT, releaseOpen, parity, auxLanes);
      lerpLanesInto(auxLanes, lanes, blendToMain, lanes);
      if (blendToMain < 0.5) {
        pattern = "fan";
        phraseKind = "downbeat_open";
      }
    }
  } else {
    // Calm intro / outro non-build.
    phraseKind = "idle";
    samplePatternLanesInto(pattern, safeBeat, false, 0, lanes);
    applyCutVariation(lanes, pattern, safeBeat, progress, cue.index, false);
  }

  // Optional learned-song highAccent spread (clamped inside deck bounds).
  if (hot && cue.highAccent) {
    const spread = 1 + 0.34 * clamp(cue.highAccent, 0, 1);
    for (const side of SIDES) {
      const center = lanes[laneIndex(side, 0)].x;
      for (const lane of LANES) {
        const point = lanes[laneIndex(side, lane)];
        point.x = clamp(center + (point.x - center) * spread, -LIGHTING_BOUNDS.maxX, LIGHTING_BOUNDS.maxX);
      }
    }
  }

  // Color transition (gold/rouge -> warm pearl with close-up & dusk restraint).
  const color = scratch.result.color;
  evaluateEncoreColorInto(cue, progress, drop, release, isSecondDrop, phraseKind, color);

  // Smooth strength envelope with safe highlight limits and zero flashes.
  const phase = Math.cos(safeBeat * Math.PI / 4);
  const lift = 0.5 - 0.5 * Math.cos(safeBeat * Math.PI / 2);
  const beatLift = 0.5 + 0.5 * Math.cos(2 * Math.PI * safeBeat);
  const bassLift = 0.14 * (cue.lowAccent ?? 0) * beatLift;
  const energyScale = cue.energy === undefined ? 1 : 0.86 + 0.20 * clamp(cue.energy, 0, 1);

  const downbeatRamp = drop ? 0.38 + 0.62 * smoothstep(beatsSinceDrop, 0.0, 0.80) : 1;
  const closeExitRamp = scratch.state.hasCloseExit
    ? smoothstep(safeBeat - scratch.state.closeExitBeat, 0.0, 1.5)
    : 1;
  const rampScale = Math.min(downbeatRamp, closeExitRamp);

  let rawStrength: number;
  if (hot) {
    const convergeCalm = phraseKind === "second_drop_converge" ? 0.90 : 1.0;
    rawStrength = (0.92 + bassLift + 0.18 * phase + 0.14 * (1 - lift) + 0.20 * clamp(release, 0, 1))
      * energyScale * convergeCalm;
  } else if (buildCandidate) {
    // Subtle, flash-free pre-drop lift.
    rawStrength = lerp(0.14, 0.28, smoothstep(progress, 0.1, 0.95));
  } else {
    rawStrength = close || anticipation ? 0 : 0.14;
  }

  const strength = applySafeHighlightLimits(rawStrength, color, close, anticipation, rampScale);

  // Preserve blackout (>=0.76..0.91) and keep non-blackout close-up dim strictly below stageScene's 0.76 blackout trigger.
  const dim = anticipation
    ? 0.15 + 0.76 * breath
    : cue.light === "dusk"
      ? 0.72
      : close
        ? ENCORE_HIGHLIGHT_LIMITS.closeupDim
        : hot
          ? 0.46
          : buildCandidate
            ? lerp(0.06, 0.22, progress)
            : 0;

  target.pattern = pattern;
  target.strength = strength;
  target.dim = dim;
  target.silhouette = silhouette;
  target.releaseOpen = releaseOpen;

  scratch.result.target = target;
  scratch.result.highlightLuma = linearLuminance(color) * strength;
  scratch.result.phraseKind = phraseKind;
  return scratch.result;
}

export function evaluateEncoreLighting(
  beat: number,
  drop: boolean,
  cue: Direction,
  release: number,
  state?: Partial<EncorePhraseState>,
): EncoreEvalResult {
  const scratch = createEncoreScratch();
  if (state) Object.assign(scratch.state, state);
  const res = evaluateEncoreLightingInto(beat, drop, cue, release, scratch);
  return {
    target: {
      pattern: res.target.pattern,
      lanes: res.target.lanes.map(p => ({ x: p.x, z: p.z })) as SixLanePoints,
      strength: res.target.strength,
      dim: res.target.dim,
      silhouette: res.target.silhouette,
      releaseOpen: res.target.releaseOpen,
    },
    color: { r: res.color.r, g: res.color.g, b: res.color.b },
    highlightLuma: res.highlightLuma,
    phraseKind: res.phraseKind,
  };
}
