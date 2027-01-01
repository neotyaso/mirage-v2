// Restrained analytic volumetric scattering and falloff for the six VEIL
// concert shafts. Runs inside the existing veilFocus fragment pass using the
// synchronized concertGLSL geometry (lamp, landing, profile, gel, wash) with
// zero extra passes, render targets, textures, or per-frame allocations.

export const ATMOSPHERE_PARAMS = {
  coreWidthBase: 0.031,
  coreWidthSlope: 0.031,
  laneWidthTighten: 0.58,
  hazeWidthMult: 2.35,
  hazeWidthDepth: 0.22,
  hazeWidthBias: 0.055,
  hazeLaneAtten: 0.42,
  axialGain: 1.48,
  axialDilution: 0.22,
  axialExtinction: 0.11,
  pathSin2Floor: 0.65,
  viewNearMin: 0.18,
  viewNearMax: 1.35,
  viewExtinction: 0.045,
  viewExtinctionStart: 2.5,
  corePhaseG: 0.14,
  hazePhaseG: 0.28,
  endFadeStart: 0.88,
  endFadeEnd: 1.06,
  faceCenterY: 1.54,
  faceRadiusX: 0.42,
  faceRadiusY: 0.38,
  faceRadiusZ: 0.55,
  faceCoreSuppress: 0.22,
  faceHazeSuppress: 0.54,
  coreGain: 1.82,
  hazeGain: 0.27,
  coreRollOff: 0.28,
  hazeRollOff: 0.65,
  coreHotLift: 0.048,
  hazeChromaMix: 0.22,
  blackoutHazeSuppress: 0.35,
} as const;

function f(value: number): string {
  const s = Number(value.toFixed(6)).toString();
  return s.includes(".") ? s : `${s}.0`;
}

const P = ATMOSPHERE_PARAMS;
const coreG2 = P.corePhaseG * P.corePhaseG;
const hazeG2 = P.hazePhaseG * P.hazePhaseG;

/**
 * Analytic scattering/falloff GLSL block meant to be injected right after
 * `concertGLSL` in `veilFocus.ts`. Uses `lamp`, `landing`, `profile`, `gel`,
 * and `wash` from `concertGLSL` plus Three.js's built-in `cameraPosition`.
 */
export const atmosphereGLSL = `
  // Analytic single-shaft core + soft haze scattering along the closest
  // approach between the view ray and the tapered shaft from lamp to landing.
  vec2 veilShaftAtmosphere(vec3 ray, float side, float lane) {
    vec3 src = lamp(side, lane);
    vec3 dst = landing(side, lane);
    vec3 span = dst - src;
    float beamLen = length(span);
    vec3 axis = span / max(.001, beamLen);
    vec3 offset = cameraPosition - src;
    float alignment = dot(ray, axis);
    float sin2 = max(.001, 1. - alignment * alignment);
    float t = (alignment * dot(offset, axis) - dot(offset, ray)) / sin2;
    vec3 q = offset + t * ray;
    float axial = dot(q, axis);
    float depth = max(0., axial);
    vec3 delta = q - depth * axis;
    float d2 = dot(delta, delta);

    float width = (${f(P.coreWidthBase)} + ${f(P.coreWidthSlope)} * depth) * (1. - ${f(P.laneWidthTighten)} * abs(lane));
    float coreProfile = profile(d2 / (width * width), lane);

    float hazeWidth = width * (${f(P.hazeWidthMult)} + ${f(P.hazeWidthDepth)} * depth) + ${f(P.hazeWidthBias)};
    float hazeProfile = exp(-d2 / (hazeWidth * hazeWidth)) * (1. - ${f(P.hazeLaneAtten)} * abs(lane));

    // Cone-flux dilution and Beer-Lambert axial attenuation along the shaft.
    float axialAtten = ${f(P.axialGain)} / (1. + ${f(P.axialDilution)} * depth) * exp(-${f(P.axialExtinction)} * depth);
    // Bounded ray path thickness through the beam and subtle aerial depth fade.
    float pathFactor = 1. / sqrt(sin2 + ${f(P.pathSin2Floor)});
    float viewAtten = smoothstep(${f(P.viewNearMin)}, ${f(P.viewNearMax)}, t)
      * exp(-${f(P.viewExtinction)} * max(0., t - ${f(P.viewExtinctionStart)}));

    // Restrained Henyey-Greenstein forward scattering (cosScatter = dot(axis, -ray)).
    float cosScatter = -alignment;
    float corePhase = pow(${f(1 + coreG2)} / max(.2, ${f(1 + coreG2)} - ${f(2 * P.corePhaseG)} * cosScatter), 1.5);
    float hazePhase = pow(${f(1 + hazeG2)} / max(.2, ${f(1 + hazeG2)} - ${f(2 * P.hazePhaseG)} * cosScatter), 1.5);

    float altitude = cameraPosition.y + t * ray.y;
    float floorFade = smoothstep(.04, .42, altitude);
    float endFade = 1. - smoothstep(beamLen * ${f(P.endFadeStart)}, beamLen * ${f(P.endFadeEnd)}, axial);
    float altitudeLift = .56 + .44 * smoothstep(.12, 2.1, altitude);
    float lampFade = smoothstep(0., .65, depth);
    float hazeStrat = smoothstep(.15, 1.35, depth) * smoothstep(.08, .68, altitude)
      * (1. - .26 * smoothstep(3.4, 5.2, altitude));

    float envelope = pathFactor * viewAtten * axialAtten * floorFade * endFade;
    float core = coreProfile * envelope * corePhase * lampFade * altitudeLift;
    float haze = hazeProfile * envelope * hazePhase * hazeStrat;
    return vec2(core, haze);
  }

  // Combine all six concert shafts with face-corridor restraint and smooth
  // highlight roll-off so overlapping beams stay deep and never milk blacks.
  vec3 veilAtmosphere(vec3 ray) {
    if (wash.z <= .001) return vec3(0.);
    vec2 total = vec2(0.);
    for (int i = -1; i <= 1; ++i) {
      float lane = float(i);
      total += veilShaftAtmosphere(ray, -1., lane) + veilShaftAtmosphere(ray, 1., lane);
    }

    vec3 toHead = vec3(0., ${f(P.faceCenterY)}, 0.) - cameraPosition;
    float headT = max(0., dot(toHead, ray));
    vec3 headMiss = (cameraPosition + headT * ray - vec3(0., ${f(P.faceCenterY)}, 0.))
      / vec3(${f(P.faceRadiusX)}, ${f(P.faceRadiusY)}, ${f(P.faceRadiusZ)});
    float faceZone = exp(-dot(headMiss, headMiss)) * smoothstep(0., .25, headT);

    float hazeDim = 1. - ${f(P.blackoutHazeSuppress)} * smoothstep(.62, .92, wash.w);
    float rawCore = ${f(P.coreGain)} * total.x * wash.z * (1. - ${f(P.faceCoreSuppress)} * faceZone);
    float rawHaze = ${f(P.hazeGain)} * total.y * wash.z * hazeDim * (1. - ${f(P.faceHazeSuppress)} * faceZone);

    float coreEnergy = rawCore / (1. + ${f(P.coreRollOff)} * rawCore);
    float hazeEnergy = rawHaze / (1. + ${f(P.hazeRollOff)} * rawHaze);

    vec3 coreTint = gel + vec3(${f(P.coreHotLift)}) * smoothstep(.18, .95, coreEnergy);
    vec3 hazeTint = mix(gel, gel * gel, ${f(P.hazeChromaMix)});
    return coreTint * coreEnergy + hazeTint * hazeEnergy;
  }
`;

export type Vec3Tuple = readonly [number, number, number];

export type ConcertRigSnapshot = {
  wash: readonly [number, number, number, number];
  landingZ: number;
  landing?: (side: number, lane: number) => Vec3Tuple;
  gel: Vec3Tuple;
};

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** CPU mirror of `lamp(side, lane)` in `veilConcert.ts` (`concertGLSL`). */
export function shaftLampPosition(side: number, lane: number): [number, number, number] {
  return [side * (3.6 + lane * 0.17), 4.55, -4.15];
}

/** CPU mirror of `landing(side, lane)` in `veilConcert.ts` (`concertGLSL`). */
export function shaftLandingPosition(
  side: number,
  lane: number,
  washX: number,
  washY: number,
  landingZ: number,
): [number, number, number] {
  return [side * (washX + lane * washY), 0.14, landingZ - lane * 0.52];
}

/** CPU mirror of `profile(r2, lane)` in `veilConcert.ts` (`concertGLSL`). */
export function shaftProfile(r2: number, lane: number): number {
  const core = Math.exp(-r2);
  return (core + 0.15 * Math.exp(-0.17 * r2)) * (1 - 0.34 * Math.abs(lane));
}

/**
 * Pure analytic reference implementation of `veilShaftAtmosphere` for
 * deterministic testing and calibration against `atmosphereGLSL`.
 */
export function evaluateShaftAtmosphere(
  cameraPos: Vec3Tuple,
  ray: Vec3Tuple,
  side: number,
  lane: number,
  rig: ConcertRigSnapshot,
): { core: number; haze: number; depth: number; t: number; cosScatter: number } {
  const [sx, sy, sz] = shaftLampPosition(side, lane);
  const [dx, dy, dz] = rig.landing?.(side, lane)
    ?? shaftLandingPosition(side, lane, rig.wash[0], rig.wash[1], rig.landingZ);
  const spanX = dx - sx;
  const spanY = dy - sy;
  const spanZ = dz - sz;
  const beamLen = Math.hypot(spanX, spanY, spanZ);
  const invLen = 1 / Math.max(0.001, beamLen);
  const ax = spanX * invLen;
  const ay = spanY * invLen;
  const az = spanZ * invLen;

  const ox = cameraPos[0] - sx;
  const oy = cameraPos[1] - sy;
  const oz = cameraPos[2] - sz;

  const alignment = ray[0] * ax + ray[1] * ay + ray[2] * az;
  const sin2 = Math.max(0.001, 1 - alignment * alignment);
  const oDotA = ox * ax + oy * ay + oz * az;
  const oDotR = ox * ray[0] + oy * ray[1] + oz * ray[2];
  const t = (alignment * oDotA - oDotR) / sin2;

  const qx = ox + t * ray[0];
  const qy = oy + t * ray[1];
  const qz = oz + t * ray[2];
  const axial = qx * ax + qy * ay + qz * az;
  const depth = Math.max(0, axial);

  const delX = qx - depth * ax;
  const delY = qy - depth * ay;
  const delZ = qz - depth * az;
  const d2 = delX * delX + delY * delY + delZ * delZ;

  const width = (P.coreWidthBase + P.coreWidthSlope * depth) * (1 - P.laneWidthTighten * Math.abs(lane));
  const coreProfile = shaftProfile(d2 / (width * width), lane);

  const hazeWidth = width * (P.hazeWidthMult + P.hazeWidthDepth * depth) + P.hazeWidthBias;
  const hazeProfile = Math.exp(-d2 / (hazeWidth * hazeWidth)) * (1 - P.hazeLaneAtten * Math.abs(lane));

  const axialAtten = (P.axialGain / (1 + P.axialDilution * depth)) * Math.exp(-P.axialExtinction * depth);
  const pathFactor = 1 / Math.sqrt(sin2 + P.pathSin2Floor);
  const viewAtten = smoothstep(P.viewNearMin, P.viewNearMax, t)
    * Math.exp(-P.viewExtinction * Math.max(0, t - P.viewExtinctionStart));

  const cosScatter = -alignment;
  const corePhase = Math.pow((1 + coreG2) / Math.max(0.2, 1 + coreG2 - 2 * P.corePhaseG * cosScatter), 1.5);
  const hazePhase = Math.pow((1 + hazeG2) / Math.max(0.2, 1 + hazeG2 - 2 * P.hazePhaseG * cosScatter), 1.5);

  const altitude = cameraPos[1] + t * ray[1];
  const floorFade = smoothstep(0.04, 0.42, altitude);
  const endFade = 1 - smoothstep(beamLen * P.endFadeStart, beamLen * P.endFadeEnd, axial);
  const altitudeLift = 0.56 + 0.44 * smoothstep(0.12, 2.1, altitude);
  const lampFade = smoothstep(0, 0.65, depth);
  const hazeStrat = smoothstep(0.15, 1.35, depth) * smoothstep(0.08, 0.68, altitude)
    * (1 - 0.26 * smoothstep(3.4, 5.2, altitude));

  const envelope = pathFactor * viewAtten * axialAtten * floorFade * endFade;
  const core = coreProfile * envelope * corePhase * lampFade * altitudeLift;
  const haze = hazeProfile * envelope * hazePhase * hazeStrat;
  return { core, haze, depth, t, cosScatter };
}

/**
 * Pure analytic reference implementation of `veilAtmosphere` across all six
 * concert shafts, returning linear RGB plus decomposed core/haze energies.
 */
export function evaluateVeilAtmosphere(
  cameraPos: Vec3Tuple,
  ray: Vec3Tuple,
  rig: ConcertRigSnapshot,
): { rgb: [number, number, number]; coreEnergy: number; hazeEnergy: number; faceZone: number } {
  if (rig.wash[2] <= 0.001) {
    return { rgb: [0, 0, 0], coreEnergy: 0, hazeEnergy: 0, faceZone: 0 };
  }
  let totalCore = 0;
  let totalHaze = 0;
  for (let lane = -1; lane <= 1; lane++) {
    const left = evaluateShaftAtmosphere(cameraPos, ray, -1, lane, rig);
    const right = evaluateShaftAtmosphere(cameraPos, ray, 1, lane, rig);
    totalCore += left.core + right.core;
    totalHaze += left.haze + right.haze;
  }

  const toHeadX = -cameraPos[0];
  const toHeadY = P.faceCenterY - cameraPos[1];
  const toHeadZ = -cameraPos[2];
  const headT = Math.max(0, toHeadX * ray[0] + toHeadY * ray[1] + toHeadZ * ray[2]);
  const missX = (cameraPos[0] + headT * ray[0]) / P.faceRadiusX;
  const missY = (cameraPos[1] + headT * ray[1] - P.faceCenterY) / P.faceRadiusY;
  const missZ = (cameraPos[2] + headT * ray[2]) / P.faceRadiusZ;
  const faceZone = Math.exp(-(missX * missX + missY * missY + missZ * missZ)) * smoothstep(0, 0.25, headT);

  const hazeDim = 1 - P.blackoutHazeSuppress * smoothstep(0.62, 0.92, rig.wash[3]);
  const rawCore = P.coreGain * totalCore * rig.wash[2] * (1 - P.faceCoreSuppress * faceZone);
  const rawHaze = P.hazeGain * totalHaze * rig.wash[2] * hazeDim * (1 - P.faceHazeSuppress * faceZone);

  const coreEnergy = rawCore / (1 + P.coreRollOff * rawCore);
  const hazeEnergy = rawHaze / (1 + P.hazeRollOff * rawHaze);

  const hotLift = P.coreHotLift * smoothstep(0.18, 0.95, coreEnergy);
  const [gr, gg, gb] = rig.gel;
  const mixChroma = (c: number) => c + (c * c - c) * P.hazeChromaMix;
  const rgb: [number, number, number] = [
    (gr + hotLift) * coreEnergy + mixChroma(gr) * hazeEnergy,
    (gg + hotLift) * coreEnergy + mixChroma(gg) * hazeEnergy,
    (gb + hotLift) * coreEnergy + mixChroma(gb) * hazeEnergy,
  ];
  return { rgb, coreEnergy, hazeEnergy, faceZone };
}
