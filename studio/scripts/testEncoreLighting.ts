// Run from studio with: node --import tsx scripts/testEncoreLighting.ts
import assert from "node:assert/strict";
import { Session } from "node:inspector";
import * as THREE from "three";
import { directionAt, type Direction } from "../src/dance/direction";
import {
  createEncoreScratch,
  ENCORE_HIGHLIGHT_LIMITS,
  evaluateEncoreLighting,
  evaluateEncoreLightingInto,
  isEncoreLightingEnabled,
  linearLuminance,
} from "../src/dance/encoreLighting";
import { LANES, SIDES, type Lane, type Side } from "../src/dance/lightingPatterns";
import { sectionAtBar, TRACKS } from "../src/dance/show";
import { veilSpotTargets } from "../src/dance/stageScene";
import { concertGLSL, createVeilConcert } from "../src/dance/veilConcert";
import { createVeilFocus } from "../src/dance/veilFocus";

type Rig = ReturnType<typeof createVeilConcert>;

function glslLanding(rig: Rig, side: Side, lane: Lane): THREE.Vector3 {
  const { wash, landingZ, laneInner, laneCenter, laneOuter } = rig.uniforms;
  const pair = lane < -0.5 ? laneInner.value : lane > 0.5 ? laneOuter.value : laneCenter.value;
  const dx = side < 0 ? pair.x : pair.z;
  const dz = side < 0 ? pair.y : pair.w;
  return new THREE.Vector3(
    side * (wash.value.x + lane * wash.value.y) + dx,
    0.14,
    landingZ.value - lane * 0.52 + dz,
  );
}

function assertAlignmentAndBounds(rig: Rig, label: string): void {
  for (const side of SIDES) {
    const pts = LANES.map(lane => {
      const p = rig.landing(side, lane);
      const shaderPt = glslLanding(rig, side, lane);
      assert.ok(p.distanceTo(shaderPt) < 1e-6, `${label}: TS/GLSL mismatch (${side},${lane})`);
      assert.ok(p.toArray().every(Number.isFinite), `${label}: non-finite (${side},${lane})`);
      assert.equal(p.y, 0.14);
      assert.ok(Math.abs(p.x) <= 4.65 && p.z >= -2.4 && p.z <= 2.2, `${label}: out of deck (${side},${lane})`);
      return p;
    });
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        assert.ok(pts[i].distanceTo(pts[j]) > 0.3, `${label}: lanes ${i}/${j} collapsed on side ${side}`);
      }
    }
  }
  const liveTargets = veilSpotTargets(rig, 1, 0.14);
  assert.ok(liveTargets.right.distanceTo(rig.landing(1, 0)) < 1e-6, `${label}: right spot misaligned`);
  assert.ok(liveTargets.left.distanceTo(rig.landing(-1, 0)) < 1e-6, `${label}: left spot misaligned`);
}

function captureSnapshot(rig: Rig): number[] {
  const out = [
    ...rig.wash.toArray(),
    rig.uniforms.landingZ.value,
    rig.tint.r,
    rig.tint.g,
    rig.tint.b,
    rig.silhouette,
    rig.release,
  ];
  for (const side of SIDES) {
    for (const lane of LANES) {
      const p = rig.landing(side, lane);
      out.push(p.x, p.z);
    }
  }
  return out;
}

// 1. Opt-in query flag defaults OFF and respects prefers-reduced-motion.
{
  assert.equal(isEncoreLightingEnabled(""), false);
  assert.equal(isEncoreLightingEnabled("?bg=veil"), false);
  assert.equal(isEncoreLightingEnabled("?bg=veil&encore=0"), false);
  assert.equal(isEncoreLightingEnabled("?bg=veil&encore=true"), false);
  assert.equal(isEncoreLightingEnabled("?encore=1"), true);
  assert.equal(isEncoreLightingEnabled("?bg=veil&encore=1"), true);
  assert.equal(isEncoreLightingEnabled("?bg=veil&encore=1", true), false);

  const origLocation = globalThis.location;
  const origMatchMedia = globalThis.matchMedia;
  let reduced = false;
  try {
    Object.defineProperty(globalThis, "location", {
      value: { search: "?bg=veil&encore=1" },
      configurable: true,
    });
    Object.defineProperty(globalThis, "matchMedia", {
      value: () => ({ matches: reduced }),
      configurable: true,
    });
    assert.equal(isEncoreLightingEnabled(), true);
    reduced = true;
    assert.equal(isEncoreLightingEnabled(), false);

    // Live reduced-motion transition disables encore cleanly on an active rig.
    reduced = false;
    const liveRig = createVeilConcert();
    const offRig = createVeilConcert({ encore: false });
    const cue = directionAt("neon", 34, 60)!;
    liveRig.update(1 / 60, 34, true, cue);
    offRig.update(1 / 60, 34, true, cue);
    assert.notDeepEqual(captureSnapshot(liveRig), captureSnapshot(offRig), "opt-in ?encore=1 must diverge from off-mode");

    reduced = true;
    liveRig.update(1 / 60, 34.1, false, undefined);
    assert.equal(liveRig.wash.length(), 0);
    assert.equal(liveRig.silhouette, 0);
    assert.equal(liveRig.release, 0);
  } finally {
    if (origLocation === undefined) delete (globalThis as Record<string, unknown>).location;
    else Object.defineProperty(globalThis, "location", { value: origLocation, configurable: true });
    if (origMatchMedia === undefined) delete (globalThis as Record<string, unknown>).matchMedia;
    else Object.defineProperty(globalThis, "matchMedia", { value: origMatchMedia, configurable: true });
  }
}

// 2. Off-mode parity: default createVeilConcert() matches explicit encore:false bit-for-bit across 30/60/120 Hz.
{
  for (const fps of [30, 60, 120]) {
    const defaultRig = createVeilConcert();
    const offRig = createVeilConcert({ encore: false });
    const steps = Math.round(240 * fps / 2);
    for (let i = 0; i < steps; i++) {
      const beat = i * 2 / fps;
      const drop = sectionAtBar(TRACKS.neon, Math.floor(beat / 4)).id === "drop";
      const cue = directionAt("neon", beat, 60)!;
      defaultRig.update(1 / fps, beat, drop, cue);
      offRig.update(1 / fps, beat, drop, cue);
      if (i % Math.max(1, Math.round(fps / 4)) === 0 || i === steps - 1) {
        assert.equal(defaultRig.pattern, offRig.pattern);
        assert.deepEqual(captureSnapshot(defaultRig), captureSnapshot(offRig), `off-mode parity drift @${fps}Hz step=${i}`);
      }
    }
    defaultRig.update(1 / fps, 240, false, undefined);
    offRig.update(1 / fps, 240, false, undefined);
    assert.deepEqual(captureSnapshot(defaultRig), captureSnapshot(offRig), `off-mode reset parity @${fps}Hz`);
  }
}

// 3. Zero additional passes or uniforms when wiring encore rig into veilFocus.
{
  const stage = new THREE.Group();
  const rear = [new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial())];
  stage.add(rear[0]);
  const light = new THREE.Texture();
  const encoreRig = createVeilConcert({ encore: true });
  const focus = createVeilFocus(stage, rear, light, encoreRig);
  assert.equal(stage.children.length, 2, "encore must add zero extra scene meshes or passes");
  const screen = stage.children[1] as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  const standard = createVeilConcert({ encore: false });
  assert.deepEqual(
    Object.keys(screen.material.uniforms).sort(),
    [...Object.keys(standard.uniforms), "backgroundPlate", "curtainLight", "rays", "spread"].sort(),
  );
  assert.ok(screen.material.fragmentShader.includes(concertGLSL));
  focus.dispose();
  light.dispose();
  rear[0].geometry.dispose();
  (rear[0].material as THREE.Material).dispose();
}

// 4. Musical phrasing, color transitions, highlight safety, 30/60/120 Hz trajectories, no jumps/flashes, and reset.
type PassReport = {
  rig: Rig;
  checkpoints: Map<number, { pattern: string; values: number[] }>;
  maxPosVel: number;
  maxBrightRate: number;
  maxColorRate: number;
  maxHighlightLuma: number;
  maxStrength: number;
  strobeReversals: number;
};

function runEncorePass(fps: number, rig = createVeilConcert({ encore: true })): PassReport {
  const checkpoints = new Map<number, { pattern: string; values: number[] }>();
  const checkpointSteps = new Map<number, number>(
    [20, 32, 34, 44, 54, 62, 78, 102, 136, 150, 160, 162, 166, 172, 180, 188, 196, 206, 220, 228]
      .map(b => [Math.round(b * fps / 2) - 1, b]),
  );
  const prevLanes = Array.from({ length: 6 }, () => new THREE.Vector3());
  const curPt = new THREE.Vector3();
  let hasPrev = false;
  let prevZ = 0;
  let prevDz = 0;
  let prevR = 0;
  let prevG = 0;
  let prevB = 0;

  let maxPosVel = 0;
  let maxBrightRate = 0;
  let maxColorRate = 0;
  let maxHighlightLuma = 0;
  let maxStrength = 0;
  let strobeReversals = 0;

  // Musical phrasing metrics.
  let buildOuterStartX = 0;
  let buildOuterEndX = 0;
  let downbeatOpenStartX = 0;
  let downbeatOpenPeakX = 0;
  let secondWaveRightLeadMax = -Infinity;
  let secondWaveLeftLeadMax = -Infinity;
  let secondConvergeEndOuterX = 0;
  let goldDropMaxG = 0;
  let goldDropMaxB = 0;
  let rougeDropMaxG = 0;
  const cutSignatures = new Map<number, number[]>();

  const totalSteps = Math.round(240 * fps / 2);
  for (let i = 0; i < totalSteps; i++) {
    const beat = i * 2 / fps;
    const bar = Math.floor(beat / 4);
    const drop = sectionAtBar(TRACKS.neon, bar).id === "drop";
    const base = directionAt("neon", beat, 60)!;
    const cue: Direction = (bar % 2 === 0)
      ? { ...base, lowAccent: 0.75, highAccent: 0.65, energy: 0.92 }
      : base;

    rig.update(1 / fps, beat, drop, cue);

    // Bounds, lane separation, and TS/GLSL/spot alignment at regular cadence & cut starts.
    if (i % Math.max(1, Math.round(fps / 4)) === 0 || Math.abs(beat - cue.beat) < 2 / fps) {
      assertAlignmentAndBounds(rig, `encore@${fps}Hz beat=${beat.toFixed(2)}`);
    }

    // Smoothness checks: velocity, brightness rate, strobe reversals, color slew rate.
    if (hasPrev) {
      let idx = 0;
      for (const side of SIDES) {
        for (const lane of LANES) {
          rig.landing(side, lane, curPt);
          const vel = curPt.distanceTo(prevLanes[idx]) * fps;
          maxPosVel = Math.max(maxPosVel, vel);
          prevLanes[idx].copy(curPt);
          idx++;
        }
      }
      const dz = rig.wash.z - prevZ;
      maxBrightRate = Math.max(maxBrightRate, Math.abs(dz) * fps);
      if (Math.abs(dz) > 0.015 && Math.abs(prevDz) > 0.015 && Math.sign(dz) !== Math.sign(prevDz)) {
        strobeReversals++;
      }
      prevDz = dz;
      const dColor = Math.hypot(rig.tint.r - prevR, rig.tint.g - prevG, rig.tint.b - prevB) * fps;
      maxColorRate = Math.max(maxColorRate, dColor);
    } else {
      let idx = 0;
      for (const side of SIDES) {
        for (const lane of LANES) {
          rig.landing(side, lane, prevLanes[idx]);
          idx++;
        }
      }
      hasPrev = true;
    }
    prevZ = rig.wash.z;
    prevR = rig.tint.r;
    prevG = rig.tint.g;
    prevB = rig.tint.b;

    // Highlight safety and channel bounds.
    const luma = linearLuminance(rig.tint);
    const effLuma = luma * rig.wash.z;
    maxStrength = Math.max(maxStrength, rig.wash.z);
    maxHighlightLuma = Math.max(maxHighlightLuma, effLuma);
    assert.ok(rig.tint.r <= 1.001 && rig.tint.g <= 1.001 && rig.tint.b <= 1.001, `tint channel overflow at beat=${beat}`);

    // Close-up restraint and dusk preservation.
    const close = cue.shot === "portrait" || cue.shot === "closeup_pan";
    if (close && !cue.blackout && beat - cue.beat > 1.5) {
      assert.ok(rig.wash.z < 0.02 && rig.release < 0.02, `closeup not restrained at beat=${beat} (${fps}Hz)`);
      assert.ok(rig.wash.w < 0.75, `non-blackout closeup dim must stay below blackout trigger at beat=${beat}`);
    }
    if (cue.light === "dusk" && beat - cue.beat > 2.0) {
      assert.ok(rig.silhouette < 0.01, `dusk must not trigger silhouette at beat=${beat}`);
      assert.ok(rig.tint.b > rig.tint.r, `dusk must remain cool at beat=${beat}`);
    }

    // Blackout preservation at both pre-drop blackouts (beat 24..32 and beat 152..160).
    if (cue.blackout && beat - cue.beat > 7.6) {
      assert.ok(rig.silhouette > 0.75, `blackout silhouette missing near beat=${beat}`);
      assert.ok(rig.wash.w > 0.78 && rig.wash.z < 0.01, `blackout dimmer/darkness broken at beat=${beat}`);
    }

    // Measure build outside-in (beats 130 -> 151) and downbeat open (beats 32 -> 34.8).
    if (Math.abs(beat - 130) < 1 / fps) buildOuterStartX = rig.landing(1, 1).x;
    if (Math.abs(beat - 151) < 1 / fps) buildOuterEndX = rig.landing(1, 1).x;
    if (Math.abs(beat - 32.0) < 1 / fps) downbeatOpenStartX = rig.landing(1, 1).x;
    if (beat >= 32.5 && beat <= 35.0) downbeatOpenPeakX = Math.max(downbeatOpenPeakX, rig.landing(1, 1).x);

    // Measure 2nd drop alternating L/R wave (beats 168..184) and controlled convergence (beat 223).
    if (beat >= 169 && beat <= 183) {
      const rMid = rig.landing(1, 0);
      const lMid = rig.landing(-1, 0);
      secondWaveRightLeadMax = Math.max(secondWaveRightLeadMax, rMid.z - lMid.z);
      secondWaveLeftLeadMax = Math.max(secondWaveLeftLeadMax, lMid.z - rMid.z);
    }
    if (Math.abs(beat - 222.5) < 1 / fps) secondConvergeEndOuterX = rig.landing(1, 1).x;

    // Measure gold/rouge -> pearl warmth lift during drops.
    if (drop && !close && cue.light === "gold") {
      goldDropMaxG = Math.max(goldDropMaxG, rig.tint.g);
      goldDropMaxB = Math.max(goldDropMaxB, rig.tint.b);
    }
    if (drop && !close && cue.light === "rouge") {
      rougeDropMaxG = Math.max(rougeDropMaxG, rig.tint.g);
    }

    // Record mid-cut spatial signature to verify non-repetitive cuts.
    if (Math.abs(cue.progress - 0.5) < 0.03 && !cutSignatures.has(cue.index)) {
      const sig: number[] = [];
      for (const side of SIDES) {
        for (const lane of LANES) {
          const p = rig.landing(side, lane);
          sig.push(p.x, p.z);
        }
      }
      cutSignatures.set(cue.index, sig);
    }

    const cpBeat = checkpointSteps.get(i);
    if (cpBeat !== undefined) {
      checkpoints.set(cpBeat, { pattern: rig.pattern, values: captureSnapshot(rig) });
    }
  }

  // Assert musical phrasing goals.
  assert.ok(
    buildOuterStartX > buildOuterEndX + 0.8,
    `expected outside-in build narrowing (${fps}Hz): start=${buildOuterStartX.toFixed(2)}, end=${buildOuterEndX.toFixed(2)}`,
  );
  assert.ok(
    downbeatOpenPeakX > downbeatOpenStartX + 1.4,
    `expected decisive downbeat open (${fps}Hz): start=${downbeatOpenStartX.toFixed(2)}, peak=${downbeatOpenPeakX.toFixed(2)}`,
  );
  assert.ok(
    secondWaveRightLeadMax > 0.35 && secondWaveLeftLeadMax > 0.35,
    `expected 2nd drop alternating L/R wave (${fps}Hz): rightLead=${secondWaveRightLeadMax.toFixed(2)}, leftLead=${secondWaveLeftLeadMax.toFixed(2)}`,
  );
  assert.ok(
    secondConvergeEndOuterX < 1.65 && secondConvergeEndOuterX > 0.65,
    `expected 2nd drop controlled convergence (${fps}Hz): outerX=${secondConvergeEndOuterX.toFixed(2)}`,
  );

  // Assert non-repetitive recurring cuts (compare same-shot cuts across the song).
  const recurringPairs: [number, number, string][] = [
    [6, 9, "dolly_in (1st drop)"],
    [6, 21, "dolly_in (1st vs 2nd drop)"],
    [8, 19, "side_orbit (1st vs 2nd drop)"],
    [4, 18, "wide_pull (1st vs 2nd drop)"],
    [5, 23, "low_hero (1st vs 2nd drop)"],
  ];
  for (const [idxA, idxB, label] of recurringPairs) {
    const a = cutSignatures.get(idxA);
    const b = cutSignatures.get(idxB);
    assert.ok(a && b, `missing cut signature for ${label}`);
    let diff = 0;
    for (let k = 0; k < a.length; k++) diff += Math.abs(a[k] - b[k]);
    assert.ok(diff > 0.8, `expected distinct trajectories across ${label} (diff=${diff.toFixed(2)})`);
  }

  // Assert subtle warm gold/rouge -> pearl color lift within safe highlight limits.
  const baseGold = new THREE.Color(0xffc877);
  const baseRouge = new THREE.Color(0xff5746);
  assert.ok(
    goldDropMaxG > baseGold.g + 0.03 && goldDropMaxB > baseGold.b + 0.05,
    `expected gold->pearl transition lift (${fps}Hz): g=${goldDropMaxG.toFixed(3)}, b=${goldDropMaxB.toFixed(3)}`,
  );
  assert.ok(
    rougeDropMaxG > baseRouge.g + 0.04,
    `expected rouge->gold/pearl warmth transition (${fps}Hz): g=${rougeDropMaxG.toFixed(3)}`,
  );
  assert.ok(maxStrength <= ENCORE_HIGHLIGHT_LIMITS.maxStrength + 1e-3, `strength exceeded cap: ${maxStrength}`);
  assert.ok(
    maxHighlightLuma <= ENCORE_HIGHLIGHT_LIMITS.maxEffectiveLuma + 0.06,
    `highlight luminance exceeded safe limit: ${maxHighlightLuma}`,
  );

  // Assert no sudden jumps or flashes.
  assert.equal(strobeReversals, 0, `unexpected strobe brightness reversal (${fps}Hz)`);
  assert.ok(maxBrightRate < 14, `abrupt brightness jump (${fps}Hz): ${maxBrightRate.toFixed(2)}/s`);
  assert.ok(maxPosVel < 16, `abrupt lane jump (${fps}Hz): ${maxPosVel.toFixed(2)} m/s`);
  assert.ok(maxColorRate < 4.5, `abrupt color flash (${fps}Hz): ${maxColorRate.toFixed(2)}/s`);

  return { rig, checkpoints, maxPosVel, maxBrightRate, maxColorRate, maxHighlightLuma, maxStrength, strobeReversals };
}

const runs = new Map<number, PassReport>();
for (const fps of [30, 60, 120]) {
  const first = runEncorePass(fps);
  runs.set(fps, first);

  // Reset restores every uniform and phrase state cleanly; replay is bit-identical.
  first.rig.update(1 / fps, 240, false, undefined);
  assert.equal(first.rig.wash.length(), 0);
  assert.equal(first.rig.uniforms.landingZ.value, -1.18);
  assert.equal(first.rig.uniforms.laneInner.value.length(), 0);
  assert.equal(first.rig.uniforms.laneCenter.value.length(), 0);
  assert.equal(first.rig.uniforms.laneOuter.value.length(), 0);
  assert.equal(first.rig.silhouette, 0);
  assert.equal(first.rig.release, 0);
  assert.equal(first.rig.pattern, "fan");

  const replay = runEncorePass(fps, first.rig);
  first.rig.update(1 / fps, 240, false, undefined);
  const replay2 = runEncorePass(fps, first.rig);
  for (const [beat, expected] of first.checkpoints) {
    const actual = replay.checkpoints.get(beat)!;
    const actual2 = replay2.checkpoints.get(beat)!;
    assert.equal(actual.pattern, expected.pattern, `replay pattern mismatch beat=${beat} @${fps}Hz`);
    assert.equal(actual2.pattern, actual.pattern, `second replay pattern mismatch beat=${beat} @${fps}Hz`);
    assert.deepEqual(actual2.values, actual.values, `non-deterministic replay after reset beat=${beat} @${fps}Hz`);
    for (let i = 0; i < expected.values.length; i++) {
      const tol = i >= 5 && i <= 7 ? 1e-9 : 0;
      assert.ok(
        Math.abs(actual.values[i] - expected.values[i]) <= tol,
        `initial vs reset replay mismatch beat=${beat} idx=${i} @${fps}Hz`,
      );
    }
  }
}

// 5. Rate-independence convergence across 30 / 60 / 120 Hz.
for (const [fpsA, fpsB, tol] of [[30, 120, 0.14], [60, 120, 0.07]] as const) {
  const a = runs.get(fpsA)!.checkpoints;
  const b = runs.get(fpsB)!.checkpoints;
  for (const [beat, ca] of a) {
    const cb = b.get(beat)!;
    assert.equal(ca.pattern, cb.pattern, `pattern drift ${fpsA}/${fpsB}Hz at beat=${beat}`);
    for (let i = 0; i < ca.values.length; i++) {
      assert.ok(
        Math.abs(ca.values[i] - cb.values[i]) < tol,
        `trajectory drift ${fpsA}/${fpsB}Hz at beat=${beat} idx=${i}: ${ca.values[i]} vs ${cb.values[i]}`,
      );
    }
  }
}

// 6. Scratch buffer reuse & pure evaluator isolation + NaN safety.
{
  const scratch = createEncoreScratch();
  const cueA = directionAt("neon", 33, 60)!;
  const cueB = directionAt("neon", 172, 60)!;
  const r1 = evaluateEncoreLightingInto(33, true, cueA, 0.5, scratch);
  const r2 = evaluateEncoreLightingInto(172, true, cueB, 0.2, scratch);
  assert.equal(r1, scratch.result);
  assert.equal(r2, scratch.result);
  assert.equal(r1.target, scratch.lighting.target);
  assert.equal(r2.target, scratch.lighting.target);

  const pureA = evaluateEncoreLighting(33, true, cueA, 0.5, { dropEpisode: 1, dropStartBeat: 32 });
  const pureASnap = structuredClone(pureA);
  const pureB = evaluateEncoreLighting(172, true, cueB, 0.2, { dropEpisode: 2, dropStartBeat: 160 });
  assert.notEqual(pureA.target.lanes, pureB.target.lanes);
  assert.deepEqual(pureA, pureASnap, "pure evaluateEncoreLighting must not alias results");

  // NaN input guard.
  const nanRig = createVeilConcert({ encore: true });
  nanRig.update(Number.NaN, Number.NaN, true, {
    beat: 32, shot: "wide_pull", light: "gold", index: 4, progress: Number.NaN,
  });
  assert.ok(nanRig.wash.toArray().every(Number.isFinite));
  assertAlignmentAndBounds(nanRig, "encore-nan-guard");
}

// 7. Allocation guard: scratch-backed encore rig.update keeps heap allocations minimal.
{
  type ProfileNode = { selfSize?: number; children?: ProfileNode[] };
  function sumBytes(node: ProfileNode): number {
    let total = node.selfSize ?? 0;
    if (node.children) for (const c of node.children) total += sumBytes(c);
    return total;
  }
  const rig = createVeilConcert({ encore: true });
  const cues: Direction[] = Array.from({ length: 128 }, (_, i) => directionAt("neon", 160 + (i / 128) * 60, 60)!);
  for (let i = 0; i < 8000; i++) rig.update(1 / 60, 160 + (i & 127) * 0.45, true, cues[i & 127]);

  const session = new Session();
  session.connect();
  let bytes = 0;
  session.post("HeapProfiler.enable");
  session.post("HeapProfiler.startSampling", {
    samplingInterval: 2048,
    includeObjectsCollectedByMinorGC: true,
    includeObjectsCollectedByMajorGC: true,
  });
  const iters = 40000;
  for (let i = 0; i < iters; i++) {
    rig.update(1 / 60, 160 + (i & 127) * 0.45, true, cues[i & 127]);
  }
  session.post("HeapProfiler.stopSampling", (err, res) => {
    if (!err && res?.profile?.head) bytes = sumBytes(res.profile.head as unknown as ProfileNode);
  });
  session.disconnect();
  const bytesPerOp = bytes / iters;
  assert.ok(bytesPerOp < 640, `encore rig.update allocated too much per frame (${bytesPerOp.toFixed(1)} B/op)`);

  const r60 = runs.get(60)!;
  console.log(
    `VEIL encore lighting: opt-in/reduced-motion, off-mode parity, outside-in build->open, 2nd-drop alt wave & converge, gold/rouge->pearl highlight cap (maxLuma=${r60.maxHighlightLuma.toFixed(3)}, maxVel=${r60.maxPosVel.toFixed(2)} m/s), 30/60/120Hz convergence, and scratch alloc ${bytesPerOp.toFixed(1)} B/op passed`,
  );
}
