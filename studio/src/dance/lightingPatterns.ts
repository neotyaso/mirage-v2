import type { Direction } from "./direction";

export type Side = -1 | 1;
export type Lane = -1 | 0 | 1;
export type LightingPattern = "fan" | "cross" | "converge" | "wave";

export type LanePoint = { x: number; z: number };
export type SixLanePoints = [
  LanePoint, LanePoint, LanePoint,
  LanePoint, LanePoint, LanePoint,
];

export type RigTarget = {
  pattern: LightingPattern;
  lanes: SixLanePoints;
  strength: number;
  dim: number;
  silhouette: number;
  releaseOpen: number;
};

export type LightingScratch = {
  target: RigTarget;
  blendLanes: SixLanePoints;
};

export const SIDES: readonly Side[] = [-1, 1];
export const LANES: readonly Lane[] = [-1, 0, 1];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(x: number, y: number, t: number): number {
  return (1 - t) * x + t * y;
}

function smoothstep(x: number, min: number, max: number): number {
  if (x <= min) return 0;
  if (x >= max) return 1;
  x = (x - min) / (max - min);
  return x * x * (3 - 2 * x);
}

// Keep every floor landing well inside the raised lacquer deck (|x| <= 6, z >= -2.7).
const MAX_X = 4.6;
const MIN_Z = -2.35;
const MAX_Z = 2.15;
export const LIGHTING_BOUNDS = {
  maxX: MAX_X,
  minZ: MIN_Z,
  maxZ: MAX_Z,
} as const;

export function laneIndex(side: Side, lane: Lane): number {
  return (side < 0 ? 0 : 3) + (lane + 1);
}

export function clampLanePoint(out: LanePoint, x: number, z: number): void {
  out.x = clamp(x, -MAX_X, MAX_X);
  out.z = clamp(z, MIN_Z, MAX_Z);
}

function setClampedPoint(out: LanePoint, x: number, z: number): void {
  clampLanePoint(out, x, z);
}

export function defaultLanePoints(): SixLanePoints {
  const out = new Array<LanePoint>(6) as SixLanePoints;
  for (const side of SIDES) {
    for (const lane of LANES) {
      out[laneIndex(side, lane)] = { x: 0, z: -1.18 - lane * .52 };
    }
  }
  return out;
}

export function createLightingScratch(): LightingScratch {
  return {
    target: {
      pattern: "fan",
      lanes: defaultLanePoints(),
      strength: 0,
      dim: 0,
      silhouette: 0,
      releaseOpen: 0,
    },
    blendLanes: defaultLanePoints(),
  };
}

function wideCrossBlend(drop: boolean, cue: Direction): number {
  if (!drop || cue.shot !== "wide_pull") return 0;
  return smoothstep(cue.progress, .18, .38) * (1 - smoothstep(cue.progress, .70, .88));
}

export function selectLightingPattern(drop: boolean, cue: Direction): LightingPattern {
  if (cue.blackout) return "fan";
  if (cue.shot === "wide_pull") {
    return wideCrossBlend(drop, cue) >= .5 ? "cross" : "fan";
  }
  if (cue.shot === "low_hero") return "converge";
  if (cue.shot === "dolly_in") return "wave";
  if (cue.shot === "side_orbit") {
    if (!drop) return "cross";
    return cue.light === "rouge" || Math.floor(cue.beat / 8) % 2 === 1 ? "cross" : "wave";
  }
  if (cue.shot === "high_stage") {
    return drop && cue.light === "rouge" ? "cross" : "fan";
  }
  return "fan";
}

function writePatternLanes(
  pattern: LightingPattern,
  beat: number,
  hot: boolean,
  releaseOpen: number,
  out: SixLanePoints,
): SixLanePoints {
  const phase = Math.cos(beat * Math.PI / 4);
  const quad = Math.sin(beat * Math.PI / 4);
  const lift = .5 - .5 * Math.cos(beat * Math.PI / 2);

  if (pattern === "fan") {
    const baseX = 1.15 + .55 * phase + .68 * releaseOpen;
    const spread = hot ? .86 + .34 * lift + .16 * releaseOpen : .46;
    const centerZ = -1.18 + 1.12 * (1 - smoothstep(Math.abs(baseX), .18, 1.45));
    for (const side of SIDES) {
      for (const lane of LANES) {
        const lagX = .13 * Math.sin(beat * Math.PI / 4 - lane * .65);
        const x = side * (baseX + lane * spread + lagX);
        const z = centerZ - lane * .54 - lane * lane * .18
          + .12 * Math.cos(beat * Math.PI / 4 + lane * .7);
        setClampedPoint(out[laneIndex(side, lane)], x, z);
      }
    }
    return out;
  }

  if (pattern === "cross") {
    const baseX = -.68 + .38 * phase;
    const spread = hot ? .66 + .24 * lift : .38;
    const centerZ = .68 + .48 * (1 - smoothstep(Math.abs(baseX), .15, 1.35));
    for (const side of SIDES) {
      for (const lane of LANES) {
        const curveX = .15 * Math.sin(beat * Math.PI / 4 + lane * .85);
        const x = side * (baseX + lane * spread + curveX);
        const z = centerZ - lane * .48 + lane * lane * .18 * (.5 - lift);
        setClampedPoint(out[laneIndex(side, lane)], x, z);
      }
    }
    return out;
  }

  if (pattern === "converge") {
    const baseX = .28 + .16 * quad;
    const spread = hot ? .34 + .12 * lift : .26;
    const centerZ = .42 + .34 * (1 - lift);
    for (const side of SIDES) {
      for (const lane of LANES) {
        const shimmer = .08 * Math.sin(beat * Math.PI / 2 + lane * 1.1);
        const x = side * (baseX + lane * spread + shimmer);
        const z = centerZ - lane * .62 - lane * lane * .24;
        setClampedPoint(out[laneIndex(side, lane)], x, z);
      }
    }
    return out;
  }

  // "wave": asymmetric left-to-right travelling ribbon across all six shafts.
  const baseSpan = hot ? 2.65 : 1.75;
  const sweepAmp = hot ? 1.15 : .62;
  const depthAmp = hot ? .85 : .45;
  for (const side of SIDES) {
    for (const lane of LANES) {
      const slot = side * (.55 + .28 * lane);
      const wavePhase = beat * Math.PI / 4 - slot * 1.65;
      const x = slot * baseSpan + sweepAmp * Math.sin(wavePhase);
      const z = -.25 + depthAmp * Math.cos(wavePhase) - lane * .46;
      setClampedPoint(out[laneIndex(side, lane)], x, z);
    }
  }
  return out;
}

export function samplePatternLanesInto(
  pattern: LightingPattern,
  beat: number,
  hot: boolean,
  releaseOpen: number,
  out: SixLanePoints,
): SixLanePoints {
  return writePatternLanes(pattern, beat, hot, releaseOpen, out);
}

export function samplePatternLanes(
  pattern: LightingPattern,
  beat: number,
  hot: boolean,
  releaseOpen: number,
): SixLanePoints {
  return writePatternLanes(pattern, beat, hot, releaseOpen, defaultLanePoints());
}

function evaluateVeilLightingCore(
  beat: number,
  drop: boolean,
  cue: Direction,
  release: number,
  target: RigTarget,
  blendLanes?: SixLanePoints,
): RigTarget {
  const safeBeat = Number.isFinite(beat) ? beat : 0;
  const progress = clamp(Number.isFinite(cue.progress) ? cue.progress : 0, 0, 1);
  const close = cue.shot === "portrait" || cue.shot === "closeup_pan";
  const anticipation = Boolean(cue.blackout);
  const hot = drop && !close && !anticipation;
  const breath = smoothstep(progress, .68, .98);
  const open = smoothstep(progress, 0, .24);
  const releaseOpen = hot ? Math.max(1 - open, clamp(release, 0, 1) * .65) : 0;
  const silhouette = anticipation ? smoothstep(progress, .68, .94) : 0;

  const pattern = selectLightingPattern(drop, cue);
  const lanes = target.lanes;
  const crossMix = wideCrossBlend(drop, cue);
  if (crossMix > 0 && crossMix < 1) {
    const crossLanes = blendLanes ?? defaultLanePoints();
    writePatternLanes("fan", safeBeat, hot, releaseOpen, lanes);
    writePatternLanes("cross", safeBeat, hot, releaseOpen, crossLanes);
    for (let i = 0; i < 6; i++) {
      lanes[i].x = lerp(lanes[i].x, crossLanes[i].x, crossMix);
      lanes[i].z = lerp(lanes[i].z, crossLanes[i].z, crossMix);
    }
  } else {
    writePatternLanes(pattern, safeBeat, hot, releaseOpen, lanes);
  }

  const phase = Math.cos(safeBeat * Math.PI / 4);
  const lift = .5 - .5 * Math.cos(safeBeat * Math.PI / 2);
  // Smooth beat envelope, not a trigger on every detected transient.
  const beatLift = .5 + .5 * Math.cos(2 * Math.PI * safeBeat);
  const bassLift = .16 * (cue.lowAccent ?? 0) * beatLift;
  if (hot && cue.highAccent) {
    const spread = 1 + .38 * cue.highAccent;
    for (const side of SIDES) {
      const center = lanes[laneIndex(side, 0)].x;
      for (const lane of LANES) {
        const point = lanes[laneIndex(side, lane)];
        point.x = clamp(center + (point.x - center) * spread, -MAX_X, MAX_X);
      }
    }
  }
  const energyScale = cue.energy === undefined ? 1 : .86 + .22 * clamp(cue.energy, 0, 1);
  const strength = hot
    ? clamp((.94 + bassLift + .22 * phase + .18 * (1 - lift) + .24 * clamp(release, 0, 1)) * energyScale, .65, 1.52)
    : close || anticipation ? 0 : .14;
  const dim = anticipation
    ? .15 + .76 * breath
    : cue.light === "dusk" ? .72
      : close ? .55
        : hot ? .46 : 0;

  target.pattern = pattern;
  target.strength = strength;
  target.dim = dim;
  target.silhouette = silhouette;
  target.releaseOpen = releaseOpen;
  return target;
}

export function evaluateVeilLightingInto(
  beat: number,
  drop: boolean,
  cue: Direction,
  release: number,
  scratch: LightingScratch,
): RigTarget {
  return evaluateVeilLightingCore(beat, drop, cue, release, scratch.target, scratch.blendLanes);
}

export function evaluateVeilLighting(
  beat: number,
  drop: boolean,
  cue: Direction,
  release: number,
): RigTarget {
  return evaluateVeilLightingCore(beat, drop, cue, release, {
    pattern: "fan",
    lanes: defaultLanePoints(),
    strength: 0,
    dim: 0,
    silhouette: 0,
    releaseOpen: 0,
  });
}
