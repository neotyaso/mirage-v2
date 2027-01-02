// Run from studio with: node --import tsx scripts/testLightingLoop.ts
import assert from "node:assert/strict";
import { Session } from "node:inspector";
import * as THREE from "three";
import { directionAt, type Direction } from "../src/dance/direction";
import {
  createLightingScratch,
  defaultLanePoints,
  evaluateVeilLighting,
  evaluateVeilLightingInto,
  laneIndex,
  LANES,
  samplePatternLanes,
  selectLightingPattern,
  SIDES,
  type Lane,
  type LanePoint,
  type LightingPattern,
  type RigTarget,
  type Side,
  type SixLanePoints,
} from "../src/dance/lightingPatterns";
import { sectionAtBar, TRACKS } from "../src/dance/show";
import { createVeilConcert } from "../src/dance/veilConcert";

// Independent reference implementation matching baseline commit 5fe20bdeeedd805f604a4f7b3bafa122a891006c.
const refSmoothstep = THREE.MathUtils.smoothstep;
const refClamp = THREE.MathUtils.clamp;
const REF_MAX_X = 4.6;
const REF_MIN_Z = -2.35;
const REF_MAX_Z = 2.15;
const refGels = {
  silk: new THREE.Color(0xff9162),
  pearl: new THREE.Color(0xffe9d3),
  gold: new THREE.Color(0xffc877),
  rouge: new THREE.Color(0xff5746),
  dusk: new THREE.Color(0x928cff),
};

function refClampPoint(x: number, z: number): LanePoint {
  return { x: refClamp(x, -REF_MAX_X, REF_MAX_X), z: refClamp(z, REF_MIN_Z, REF_MAX_Z) };
}

function refWideCrossBlend(drop: boolean, cue: Direction): number {
  if (!drop || cue.shot !== "wide_pull") return 0;
  return refSmoothstep(cue.progress, .18, .38) * (1 - refSmoothstep(cue.progress, .70, .88));
}

function refSelectPattern(drop: boolean, cue: Direction): LightingPattern {
  if (cue.blackout) return "fan";
  if (cue.shot === "wide_pull") return refWideCrossBlend(drop, cue) >= .5 ? "cross" : "fan";
  if (cue.shot === "low_hero") return "converge";
  if (cue.shot === "dolly_in") return "wave";
  if (cue.shot === "side_orbit") {
    if (!drop) return "cross";
    return cue.light === "rouge" || Math.floor(cue.beat / 8) % 2 === 1 ? "cross" : "wave";
  }
  if (cue.shot === "high_stage") return drop && cue.light === "rouge" ? "cross" : "fan";
  return "fan";
}

function refSamplePatternLanes(
  pattern: LightingPattern,
  beat: number,
  hot: boolean,
  releaseOpen: number,
): SixLanePoints {
  const phase = Math.cos(beat * Math.PI / 4);
  const quad = Math.sin(beat * Math.PI / 4);
  const lift = .5 - .5 * Math.cos(beat * Math.PI / 2);
  const out = new Array<LanePoint>(6) as SixLanePoints;

  if (pattern === "fan") {
    const baseX = 1.15 + .55 * phase + .68 * releaseOpen;
    const spread = hot ? .86 + .34 * lift + .16 * releaseOpen : .46;
    const centerZ = -1.18 + 1.12 * (1 - refSmoothstep(Math.abs(baseX), .18, 1.45));
    for (const side of SIDES) {
      for (const lane of LANES) {
        const lagX = .13 * Math.sin(beat * Math.PI / 4 - lane * .65);
        const x = side * (baseX + lane * spread + lagX);
        const z = centerZ - lane * .54 - lane * lane * .18
          + .12 * Math.cos(beat * Math.PI / 4 + lane * .7);
        out[laneIndex(side, lane)] = refClampPoint(x, z);
      }
    }
    return out;
  }

  if (pattern === "cross") {
    const baseX = -.68 + .38 * phase;
    const spread = hot ? .66 + .24 * lift : .38;
    const centerZ = .68 + .48 * (1 - refSmoothstep(Math.abs(baseX), .15, 1.35));
    for (const side of SIDES) {
      for (const lane of LANES) {
        const curveX = .15 * Math.sin(beat * Math.PI / 4 + lane * .85);
        const x = side * (baseX + lane * spread + curveX);
        const z = centerZ - lane * .48 + lane * lane * .18 * (.5 - lift);
        out[laneIndex(side, lane)] = refClampPoint(x, z);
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
        out[laneIndex(side, lane)] = refClampPoint(x, z);
      }
    }
    return out;
  }

  const baseSpan = hot ? 2.65 : 1.75;
  const sweepAmp = hot ? 1.15 : .62;
  const depthAmp = hot ? .85 : .45;
  for (const side of SIDES) {
    for (const lane of LANES) {
      const slot = side * (.55 + .28 * lane);
      const wavePhase = beat * Math.PI / 4 - slot * 1.65;
      const x = slot * baseSpan + sweepAmp * Math.sin(wavePhase);
      const z = -.25 + depthAmp * Math.cos(wavePhase) - lane * .46;
      out[laneIndex(side, lane)] = refClampPoint(x, z);
    }
  }
  return out;
}

function refEvaluateVeilLighting(
  beat: number,
  drop: boolean,
  cue: Direction,
  release: number,
): RigTarget {
  const safeBeat = Number.isFinite(beat) ? beat : 0;
  const progress = refClamp(Number.isFinite(cue.progress) ? cue.progress : 0, 0, 1);
  const close = cue.shot === "portrait" || cue.shot === "closeup_pan";
  const anticipation = Boolean(cue.blackout);
  const hot = drop && !close && !anticipation;
  const breath = refSmoothstep(progress, .68, .98);
  const open = refSmoothstep(progress, 0, .24);
  const releaseOpen = hot ? Math.max(1 - open, refClamp(release, 0, 1) * .65) : 0;
  const silhouette = anticipation ? refSmoothstep(progress, .68, .94) : 0;

  const pattern = refSelectPattern(drop, cue);
  let lanes: SixLanePoints;
  const crossMix = refWideCrossBlend(drop, cue);
  if (crossMix > 0 && crossMix < 1) {
    const a = refSamplePatternLanes("fan", safeBeat, hot, releaseOpen);
    const b = refSamplePatternLanes("cross", safeBeat, hot, releaseOpen);
    lanes = a.map((p, i) => ({
      x: THREE.MathUtils.lerp(p.x, b[i].x, crossMix),
      z: THREE.MathUtils.lerp(p.z, b[i].z, crossMix),
    })) as SixLanePoints;
  } else {
    lanes = refSamplePatternLanes(pattern, safeBeat, hot, releaseOpen);
  }

  const phase = Math.cos(safeBeat * Math.PI / 4);
  const lift = .5 - .5 * Math.cos(safeBeat * Math.PI / 2);
  const beatLift = .5 + .5 * Math.cos(2 * Math.PI * safeBeat);
  const bassLift = .16 * (cue.lowAccent ?? 0) * beatLift;
  if (hot && cue.highAccent) {
    const spread = 1 + .38 * cue.highAccent;
    for (const side of SIDES) {
      const center = lanes[laneIndex(side, 0)].x;
      for (const lane of LANES) {
        const point = lanes[laneIndex(side, lane)];
        point.x = refClamp(center + (point.x - center) * spread, -REF_MAX_X, REF_MAX_X);
      }
    }
  }
  const energyScale = cue.energy === undefined ? 1 : .86 + .22 * refClamp(cue.energy, 0, 1);
  const strength = hot
    ? refClamp((.94 + bassLift + .22 * phase + .18 * (1 - lift) + .24 * refClamp(release, 0, 1)) * energyScale, .65, 1.52)
    : close || anticipation ? 0 : .14;
  const dim = anticipation
    ? .15 + .76 * breath
    : cue.light === "dusk" ? .72
      : close ? .55
        : hot ? .46 : 0;

  return { pattern, lanes, strength, dim, silhouette, releaseOpen };
}

function createReferenceConcert() {
  const wash = new THREE.Vector4(0, 0, 0, 0);
  const tint = new THREE.Color(0xffc877);
  const landingZ = { value: -1.18 };
  const laneInner = new THREE.Vector4(0, 0, 0, 0);
  const laneCenter = new THREE.Vector4(0, 0, 0, 0);
  const laneOuter = new THREE.Vector4(0, 0, 0, 0);
  const uniforms = {
    landingZ,
    wash: { value: wash },
    gel: { value: tint },
    laneInner: { value: laneInner },
    laneCenter: { value: laneCenter },
    laneOuter: { value: laneOuter },
  };
  const rest = defaultLanePoints();
  const lanes = defaultLanePoints();
  let pattern: LightingPattern = "fan";
  let silhouette = 0;
  let release = 0;
  let armed = 0;

  function packDelta(vec: THREE.Vector4, lane: Lane, left: LanePoint, right: LanePoint) {
    const baseZ = landingZ.value - lane * .52;
    vec.set(
      left.x - (-1 * (wash.x + lane * wash.y)),
      left.z - baseZ,
      right.x - (wash.x + lane * wash.y),
      right.z - baseZ,
    );
  }

  return {
    uniforms, wash, tint,
    get pattern(): LightingPattern { return pattern; },
    get silhouette(): number { return silhouette; },
    get release(): number { return release; },
    landing(side: Side, lane: Lane, out = new THREE.Vector3()) {
      const pair = lane < -.5 ? laneInner : lane > .5 ? laneOuter : laneCenter;
      const dx = side < 0 ? pair.x : pair.z;
      const dz = side < 0 ? pair.y : pair.w;
      return out.set(side * (wash.x + lane * wash.y) + dx, .14, landingZ.value - lane * .52 + dz);
    },
    update(dt: number, beat: number, drop: boolean, cue?: Direction) {
      if (!cue) {
        landingZ.value = -1.18;
        wash.set(0, 0, 0, 0);
        laneInner.set(0, 0, 0, 0);
        laneCenter.set(0, 0, 0, 0);
        laneOuter.set(0, 0, 0, 0);
        tint.copy(refGels.silk);
        for (let i = 0; i < lanes.length; i++) Object.assign(lanes[i], rest[i]);
        pattern = "fan";
        silhouette = 0;
        release = 0;
        armed = 0;
        return;
      }
      const safeDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
      const k = 1 - Math.exp(-safeDt * 9);
      const kEnv = 1 - Math.exp(-safeDt * 10);
      const close = cue.shot === "portrait" || cue.shot === "closeup_pan";
      const anticipation = Boolean(cue.blackout);
      const hot = drop && !close && !anticipation;
      const progress = refClamp(Number.isFinite(cue.progress) ? cue.progress : 0, 0, 1);

      const silhouetteTarget = anticipation ? refSmoothstep(progress, .68, .94) : 0;
      silhouette += (silhouetteTarget - silhouette) * kEnv;
      if (anticipation) {
        armed += (Math.max(armed, silhouetteTarget) - armed) * kEnv;
      } else if (hot) {
        armed *= Math.exp(-safeDt * 2.8);
      } else {
        armed *= Math.exp(-safeDt * 6);
      }
      const releaseTarget = hot ? armed : 0;
      release += (releaseTarget - release) * kEnv;

      const target = refEvaluateVeilLighting(beat, drop, cue, release);
      for (let i = 0; i < 6; i++) {
        lanes[i].x += (target.lanes[i].x - lanes[i].x) * k;
        lanes[i].z += (target.lanes[i].z - lanes[i].z) * k;
      }

      const lIn = lanes[laneIndex(-1, -1)], lMid = lanes[laneIndex(-1, 0)], lOut = lanes[laneIndex(-1, 1)];
      const rIn = lanes[laneIndex(1, -1)], rMid = lanes[laneIndex(1, 0)], rOut = lanes[laneIndex(1, 1)];
      wash.x = .5 * (rMid.x - lMid.x);
      wash.y = .25 * ((rOut.x - rIn.x) - (lOut.x - lIn.x));
      landingZ.value = .5 * (lMid.z + rMid.z);
      packDelta(laneInner, -1, lIn, rIn);
      packDelta(laneCenter, 0, lMid, rMid);
      packDelta(laneOuter, 1, lOut, rOut);

      wash.z += (target.strength - wash.z) * k;
      wash.w += (target.dim - wash.w) * k;
      tint.lerp(refGels[cue.light], k);
      pattern = target.pattern;
    },
  };
}

type RigLike = ReturnType<typeof createReferenceConcert>;

function assertTargetExact(actual: RigTarget, expected: RigTarget, label: string) {
  assert.equal(actual.pattern, expected.pattern, `${label}: pattern mismatch`);
  assert.equal(actual.strength, expected.strength, `${label}: strength mismatch`);
  assert.equal(actual.dim, expected.dim, `${label}: dim mismatch`);
  assert.equal(actual.silhouette, expected.silhouette, `${label}: silhouette mismatch`);
  assert.equal(actual.releaseOpen, expected.releaseOpen, `${label}: releaseOpen mismatch`);
  for (let i = 0; i < 6; i++) {
    assert.equal(actual.lanes[i].x, expected.lanes[i].x, `${label}: lane[${i}].x mismatch`);
    assert.equal(actual.lanes[i].z, expected.lanes[i].z, `${label}: lane[${i}].z mismatch`);
  }
}

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

function assertRigExact(actual: RigLike, expected: RigLike, label: string) {
  assert.equal(actual.pattern, expected.pattern, `${label}: pattern`);
  assert.equal(actual.silhouette, expected.silhouette, `${label}: silhouette`);
  assert.equal(actual.release, expected.release, `${label}: release`);
  assert.equal(actual.uniforms.landingZ.value, expected.uniforms.landingZ.value, `${label}: landingZ`);
  assert.deepEqual(actual.wash.toArray(), expected.wash.toArray(), `${label}: wash`);
  assert.deepEqual(actual.tint.toArray(), expected.tint.toArray(), `${label}: tint`);
  assert.deepEqual(actual.uniforms.laneInner.value.toArray(), expected.uniforms.laneInner.value.toArray(), `${label}: laneInner`);
  assert.deepEqual(actual.uniforms.laneCenter.value.toArray(), expected.uniforms.laneCenter.value.toArray(), `${label}: laneCenter`);
  assert.deepEqual(actual.uniforms.laneOuter.value.toArray(), expected.uniforms.laneOuter.value.toArray(), `${label}: laneOuter`);
  for (const side of SIDES) {
    for (const lane of LANES) {
      actual.landing(side, lane, tmpA);
      expected.landing(side, lane, tmpB);
      assert.equal(tmpA.x, tmpB.x, `${label}: landing(${side},${lane}).x`);
      assert.equal(tmpA.y, tmpB.y, `${label}: landing(${side},${lane}).y`);
      assert.equal(tmpA.z, tmpB.z, `${label}: landing(${side},${lane}).z`);
    }
  }
}

// 1. Exhaustive parity across all shots, lights, wide_pull blend transitions, accents, energy, closeup, blackout, and NaN.
{
  const shots: Direction["shot"][] = [
    "dolly_in", "wide_pull", "side_orbit", "low_hero", "high_stage", "portrait", "closeup_pan",
  ];
  const lights: Direction["light"][] = ["silk", "pearl", "gold", "rouge", "dusk"];
  const progresses = [0, 0.1, 0.18, 0.22, 0.28, 0.35, 0.38, 0.5, 0.7, 0.76, 0.84, 0.88, 0.95, 1, Number.NaN];
  const scratch = createLightingScratch();

  for (const pattern of ["fan", "cross", "converge", "wave"] as const) {
    for (const hot of [false, true]) {
      for (const releaseOpen of [0, 0.35, 1]) {
        for (const beat of [0, 1.25, 17.5, 33.75]) {
          const actual = samplePatternLanes(pattern, beat, hot, releaseOpen);
          const expected = refSamplePatternLanes(pattern, beat, hot, releaseOpen);
          assert.deepEqual(actual, expected, `samplePatternLanes ${pattern} beat=${beat}`);
        }
      }
    }
  }

  let cases = 0;
  for (let si = 0; si < shots.length; si++) {
    const shot = shots[si];
    for (const light of lights) {
      for (const progress of progresses) {
        for (const drop of [false, true]) {
          for (const blackout of [false, true]) {
            const cue: Direction = {
              beat: (si * 8) + (drop ? 32 : 0),
              shot,
              light,
              blackout,
              energy: cases % 3 === 0 ? undefined : (cases % 3 === 1 ? 0.25 : 1.15),
              lowAccent: (cases % 4) * 0.3,
              highAccent: ((cases + 1) % 4) * 0.28,
              index: si,
              progress,
            };
            const beat = cases % 19 === 0 ? Number.NaN : 32 + (Number.isFinite(progress) ? progress * 8 : 0.3);
            const release = (cases % 5) * 0.25;
            assert.equal(selectLightingPattern(drop, cue), refSelectPattern(drop, cue));
            const expected = refEvaluateVeilLighting(beat, drop, cue, release);
            const pureActual = evaluateVeilLighting(beat, drop, cue, release);
            const scratchActual = evaluateVeilLightingInto(beat, drop, cue, release, scratch);
            assert.equal(scratchActual, scratch.target, "evaluateVeilLightingInto must reuse scratch.target");
            assertTargetExact(pureActual, expected, `pure shot=${shot} light=${light} p=${progress}`);
            assertTargetExact(scratchActual, expected, `scratch shot=${shot} light=${light} p=${progress}`);
            cases++;
          }
        }
      }
    }
  }
  assert.ok(cases > 1500, `expected broad parity matrix, ran ${cases}`);
}

// 2. Pure function isolation: consecutive calls never alias or mutate prior results.
{
  const cueA: Direction = {
    beat: 32, shot: "wide_pull", light: "gold", energy: 0.9, lowAccent: 0.8, highAccent: 0.75, index: 4, progress: 0.28,
  };
  const cueB: Direction = {
    beat: 48, shot: "dolly_in", light: "rouge", energy: 0.4, lowAccent: 0.1, highAccent: 0.2, index: 6, progress: 0.65,
  };
  const lanesA = samplePatternLanes("fan", 32.5, true, 0.4);
  const lanesASnap = structuredClone(lanesA);
  const lanesB = samplePatternLanes("cross", 48.25, true, 0);
  assert.notEqual(lanesA, lanesB);
  for (let i = 0; i < 6; i++) assert.notEqual(lanesA[i], lanesB[i]);
  assert.deepEqual(lanesA, lanesASnap, "samplePatternLanes must not mutate earlier results");

  const targetA = evaluateVeilLighting(32.5, true, cueA, 0.45);
  const targetASnap = structuredClone(targetA);
  const targetB = evaluateVeilLighting(48.25, true, cueB, 0.1);
  assert.notEqual(targetA, targetB);
  assert.notEqual(targetA.lanes, targetB.lanes);
  assert.deepEqual(targetA, targetASnap, "evaluateVeilLighting must not mutate earlier results");

  // Two separate LightingScratch buffers interleaved stay isolated.
  const scratch1 = createLightingScratch();
  const scratch2 = createLightingScratch();
  const r1 = evaluateVeilLightingInto(32.5, true, cueA, 0.45, scratch1);
  const r1Snap = structuredClone(r1);
  const r2 = evaluateVeilLightingInto(48.25, true, cueB, 0.1, scratch2);
  assert.notEqual(r1, r2);
  assert.deepEqual(r1, r1Snap, "distinct LightingScratch instances must stay isolated");
}

// 3. Full 30/60/120 Hz rig parity across neon 60-bar + accents + wide_pull blends + closeup + reduced motion.
{
  for (const fps of [30, 60, 120]) {
    const actual = createVeilConcert();
    const expected = createReferenceConcert();
    const totalSteps = Math.round(240 * fps / 2);

    for (let i = 0; i < totalSteps; i++) {
      const beat = i * 2 / fps;
      const drop = sectionAtBar(TRACKS.neon, Math.floor(beat / 4)).id === "drop";
      const base = directionAt("neon", beat, 60)!;
      const cue: Direction = (i % 5 === 0)
        ? { ...base, lowAccent: 0.72, highAccent: 0.64, energy: 0.88 }
        : base;
      actual.update(1 / fps, beat, drop, cue);
      expected.update(1 / fps, beat, drop, cue);
      if (i % Math.max(1, Math.round(fps / 6)) === 0 || base.shot === "wide_pull" || i === totalSteps - 1) {
        assertRigExact(actual, expected, `neon@${fps}Hz step=${i} shot=${base.shot}`);
      }
    }

    // Reduced motion reset and idle stability.
    for (let r = 0; r < 3; r++) {
      actual.update(1 / fps, 240 + r / fps, false, undefined);
      expected.update(1 / fps, 240 + r / fps, false, undefined);
      assertRigExact(actual, expected, `reduced@${fps}Hz#${r}`);
    }
    assert.equal(actual.wash.length(), 0);
    assert.equal(actual.silhouette, 0);
    assert.equal(actual.release, 0);
    assert.equal(actual.pattern, "fan");
  }
}

// 4. Interleaved rigs: 3 rigs stepped together match 3 standalone rigs bit-for-bit.
{
  const soloA = createVeilConcert();
  const soloB = createVeilConcert();
  const soloC = createVeilConcert();
  const interA = createVeilConcert();
  const interB = createVeilConcert();
  const interC = createVeilConcert();

  const totalTicks = 480;
  for (let t = 0; t < totalTicks; t++) {
    // Rig A: 60Hz neon with blended wide_pull & accents.
    const beatA = 24 + t * 2 / 60;
    const dropA = beatA >= 32 && beatA < 60;
    const baseA = directionAt("neon", beatA, 60)!;
    const cueA: Direction = { ...baseA, lowAccent: 0.65, highAccent: 0.8, energy: 0.95 };
    soloA.update(1 / 60, beatA, dropA, cueA);
    interA.update(1 / 60, beatA, dropA, cueA);

    // Rig B: 120Hz synthetic blackout -> wide_pull blend -> portrait closeup -> dusk cycle.
    const beatB = t * 2 / 120;
    const barB = Math.floor(beatB / 4) % 4;
    const progB = (beatB % 4) / 4;
    const cueB: Direction =
      barB === 0 ? { beat: 0, shot: "dolly_in", light: "rouge", blackout: true, energy: 0.7, index: 0, progress: progB }
        : barB === 1 ? { beat: 4, shot: "wide_pull", light: "gold", energy: 0.95, lowAccent: 0.9, highAccent: 0.85, index: 1, progress: progB }
          : barB === 2 ? { beat: 8, shot: "portrait", light: "pearl", energy: 0.6, lowAccent: 0.9, highAccent: 0.9, index: 2, progress: progB }
            : { beat: 12, shot: "side_orbit", light: "dusk", energy: 0.4, index: 3, progress: progB };
    const dropB = barB === 1 || barB === 2;
    soloB.update(1 / 120, beatB, dropB, cueB);
    interB.update(1 / 120, beatB, dropB, cueB);

    // Rig C: 30Hz wide_pull with mid-stream reduced-motion resets and NaN guard.
    const beatC = 32 + t * 2 / 30;
    const cueC: Direction | undefined =
      (t >= 120 && t < 150) ? undefined
        : t === 240 ? { beat: 32, shot: "wide_pull", light: "silk", index: 0, progress: Number.NaN }
          : { beat: 32, shot: "wide_pull", light: "rouge", highAccent: 0.5, index: 0, progress: (t % 60) / 60 };
    const dtC = t === 240 ? Number.NaN : 1 / 30;
    soloC.update(dtC, t === 240 ? Number.NaN : beatC, true, cueC);
    interC.update(dtC, t === 240 ? Number.NaN : beatC, true, cueC);

    if (t % 15 === 0 || t === totalTicks - 1) {
      assertRigExact(interA, soloA, `interleaved A tick=${t}`);
      assertRigExact(interB, soloB, `interleaved B tick=${t}`);
      assertRigExact(interC, soloC, `interleaved C tick=${t}`);
    }
  }
}

// 5. Allocation reduction guard: scratch-backed rig.update allocates far less than pure wide_pull evaluation.
{
  type ProfileNode = { selfSize?: number; children?: ProfileNode[] };
  function sumBytes(node: ProfileNode): number {
    let total = node.selfSize ?? 0;
    if (node.children) for (const c of node.children) total += sumBytes(c);
    return total;
  }
  function sampleBytes(fn: () => void): number {
    const session = new Session();
    session.connect();
    let bytes = 0;
    session.post("HeapProfiler.enable");
    session.post("HeapProfiler.startSampling", {
      samplingInterval: 2048,
      includeObjectsCollectedByMinorGC: true,
      includeObjectsCollectedByMajorGC: true,
    });
    fn();
    session.post("HeapProfiler.stopSampling", (err, res) => {
      if (!err && res?.profile?.head) bytes = sumBytes(res.profile.head as unknown as ProfileNode);
    });
    session.disconnect();
    return bytes;
  }

  const blendCues: Direction[] = Array.from({ length: 128 }, (_, i) => ({
    beat: 32,
    shot: "wide_pull",
    light: "gold",
    energy: 0.85,
    lowAccent: 0.7,
    highAccent: 0.65,
    index: 4,
    progress: 0.20 + (i / 128) * 0.16,
  }));
  const rig = createVeilConcert();
  const refRig = createReferenceConcert();
  const warmup = 10000;
  const iters = 60000;
  for (let i = 0; i < warmup; i++) {
    const cue = blendCues[i & 127];
    rig.update(1 / 60, 32 + (i & 127) * 0.02, true, cue);
    refRig.update(1 / 60, 32 + (i & 127) * 0.02, true, cue);
  }
  const optimizedBytes = sampleBytes(() => {
    for (let i = 0; i < iters; i++) {
      rig.update(1 / 60, 32 + (i & 127) * 0.02, true, blendCues[i & 127]);
    }
  });
  const referenceBytes = sampleBytes(() => {
    for (let i = 0; i < iters; i++) {
      refRig.update(1 / 60, 32 + (i & 127) * 0.02, true, blendCues[i & 127]);
    }
  });
  const optPerOp = optimizedBytes / iters;
  const refPerOp = referenceBytes / iters;
  assert.ok(
    optPerOp < refPerOp * 0.25,
    `expected >=75% allocation reduction on blended wide_pull (opt=${optPerOp.toFixed(1)} B/op, ref=${refPerOp.toFixed(1)} B/op)`,
  );
  console.log(
    `VEIL lighting loop: parity (shots/accents/30-60-120Hz/interleaved/reduced), pure isolation, and wide_pull alloc ${refPerOp.toFixed(1)} -> ${optPerOp.toFixed(1)} B/op passed`,
  );
}
