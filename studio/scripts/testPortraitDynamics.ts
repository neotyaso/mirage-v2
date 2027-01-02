// Run from studio with: node --import tsx scripts/testPortraitDynamics.ts
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  DEFAULT_EXPRESSION_DYNAMICS_CONFIG,
  DEFAULT_HAIR_DYNAMICS_CONFIG,
  createPortraitExpressionSmoother,
  createPortraitHairDynamics,
  isPortraitDynamicsEnabled,
} from "../src/dance/portraitDynamics";

const RATES = [24, 30, 60, 120] as const;

const MORPH_TARGETS = [
  "browFurrow",
  "browInnerUp",
  "browRaiseLeft",
  "browRaiseRight",
  "browSad",
  "eyeBlinkLeft",
  "eyeBlinkRight",
  "eyeWide",
  "jawOpen",
  "mouthFunnel",
  "mouthPucker",
  "smile",
] as const;

function smoothstep(x: number, e0: number, e1: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function makeRecord(): Record<string, number> {
  const rec: Record<string, number> = {};
  for (const name of MORPH_TARGETS) rec[name] = 0;
  return rec;
}

function legacySmoothStep(
  weights: Record<string, number>,
  state: Record<string, number>,
  dt: number,
): void {
  const safeDt = Math.min(0.1, dt);
  for (const name of MORPH_TARGETS) {
    const target = weights[name] ?? 0;
    const prev = state[name] ?? 0;
    const isFast = name.startsWith("eyeBlink") || name === "jawOpen" || name === "mouthPucker";
    const alpha = 1 - Math.exp(-safeDt * (isFast ? 27 : 8));
    const next = prev + (target - prev) * alpha;
    state[name] = Math.abs(next) < 0.002 ? 0 : next;
    weights[name] = state[name];
  }
}

// 1. Opt-in flag defaults OFF and respects ?portraitDynamics=1.
assert.equal(isPortraitDynamicsEnabled(""), false, "default search must be OFF");
assert.equal(isPortraitDynamicsEnabled("?bg=veil"), false, "VEIL without flag must be OFF");
assert.equal(isPortraitDynamicsEnabled("?bg=veil&portraitDynamics=0"), false, "explicit 0 must be OFF");
assert.equal(isPortraitDynamicsEnabled("?bg=veil&portraitDynamics=true"), false, "only =1 enables");
assert.equal(isPortraitDynamicsEnabled("?bg=veil&portraitDynamics=1"), true, "VEIL with =1 enables");
assert.equal(isPortraitDynamicsEnabled("?portraitDynamics=1"), true, "standalone =1 parses true");

// 2. Expression attack/release sweeps across 24 / 30 / 60 / 120 Hz.
interface ExprSweepMetrics {
  hz: number;
  browAttackMs: number;
  browReleaseMs: number;
  smileAttackMs: number;
  smileReleaseMs: number;
  browPeak: number;
  smilePeak: number;
}

const exprMetrics: ExprSweepMetrics[] = [];
for (const hz of RATES) {
  const dt = 1 / hz;
  const smoother = createPortraitExpressionSmoother(MORPH_TARGETS);
  const weights = makeRecord();

  const stepTarget = 0.8;
  const attackThreshold = stepTarget * 0.9;
  const releaseThreshold = stepTarget * 0.1;

  let browAttackMs = -1;
  let smileAttackMs = -1;
  let browPeak = 0;
  let smilePeak = 0;

  // Attack phase (1.5s)
  const attackSteps = Math.round(1.5 * hz);
  for (let i = 1; i <= attackSteps; i++) {
    for (const name of MORPH_TARGETS) weights[name] = 0;
    weights.browFurrow = stepTarget;
    weights.browInnerUp = stepTarget;
    weights.browRaiseLeft = stepTarget;
    weights.browRaiseRight = stepTarget;
    weights.browSad = stepTarget;
    weights.smile = stepTarget;
    smoother.stepRecord(weights, dt, false);

    assert.ok(weights.browFurrow >= 0 && weights.browFurrow <= stepTarget + 1e-6, "brow no overshoot");
    assert.ok(weights.smile >= 0 && weights.smile <= stepTarget + 1e-6, "smile no overshoot");
    // All brow targets share brow timing
    assert.ok(Math.abs(weights.browFurrow - weights.browInnerUp) < 1e-6);
    assert.ok(Math.abs(weights.browFurrow - weights.browRaiseRight) < 1e-6);
    assert.ok(Math.abs(weights.browFurrow - weights.browSad) < 1e-6);

    if (weights.browFurrow > browPeak) browPeak = weights.browFurrow;
    if (weights.smile > smilePeak) smilePeak = weights.smile;
    if (browAttackMs < 0 && weights.browFurrow >= attackThreshold) browAttackMs = i * dt * 1000;
    if (smileAttackMs < 0 && weights.smile >= attackThreshold) smileAttackMs = i * dt * 1000;
  }

  assert.ok(browAttackMs > 0 && smileAttackMs > 0, `attack settled at ${hz}Hz`);
  assert.ok(browPeak <= stepTarget + 1e-6 && browPeak >= stepTarget * 0.99, `brow peak at ${hz}Hz`);
  assert.ok(smilePeak <= stepTarget + 1e-6 && smilePeak >= stepTarget * 0.99, `smile peak at ${hz}Hz`);

  // Release phase (2.0s)
  let browReleaseMs = -1;
  let smileReleaseMs = -1;
  const releaseSteps = Math.round(2.0 * hz);
  for (let i = 1; i <= releaseSteps; i++) {
    for (const name of MORPH_TARGETS) weights[name] = 0;
    smoother.stepRecord(weights, dt, false);

    assert.ok(weights.browFurrow >= 0 && weights.browFurrow <= stepTarget + 1e-6);
    assert.ok(weights.smile >= 0 && weights.smile <= stepTarget + 1e-6);
    if (browReleaseMs < 0 && weights.browFurrow <= releaseThreshold) browReleaseMs = i * dt * 1000;
    if (smileReleaseMs < 0 && weights.smile <= releaseThreshold) smileReleaseMs = i * dt * 1000;
  }

  assert.ok(browReleaseMs > 0 && smileReleaseMs > 0, `release settled at ${hz}Hz`);
  assert.ok(browReleaseMs > browAttackMs * 1.8, `brow release slower than attack at ${hz}Hz`);
  assert.ok(smileReleaseMs > smileAttackMs * 1.8, `smile release slower than attack at ${hz}Hz`);
  assert.ok(smileAttackMs > browAttackMs * 1.2, `smile attack softer than brow attack at ${hz}Hz`);
  assert.equal(weights.browFurrow, 0, `brow snaps cleanly to 0 after release at ${hz}Hz`);
  assert.ok(weights.smile < 0.003, `smile settles near 0 after 2s release at ${hz}Hz`);

  // Verify no 120 Hz deadband starvation on small positive targets
  smoother.reset();
  for (let i = 0; i < hz; i++) {
    for (const name of MORPH_TARGETS) weights[name] = 0;
    weights.smile = 0.02;
    smoother.stepRecord(weights, dt, false);
  }
  assert.ok(weights.smile > 0.018, `small positive smile must not starve at ${hz}Hz (got ${weights.smile})`);

  exprMetrics.push({
    hz,
    browAttackMs,
    browReleaseMs,
    smileAttackMs,
    smileReleaseMs,
    browPeak,
    smilePeak,
  });
}

// Cross-FPS consistency for expression settling times (within 1 frame step at 24Hz ≈ 42ms)
for (const key of ["browAttackMs", "browReleaseMs", "smileAttackMs", "smileReleaseMs"] as const) {
  const vals = exprMetrics.map((m) => m[key]);
  const spread = Math.max(...vals) - Math.min(...vals);
  assert.ok(spread <= 45, `expression ${key} spread across 24-120Hz too high: ${spread.toFixed(1)}ms`);
}

// 3. Preserve timed wink, blink, jaw, audio lip sync, eyeWide across VEIL cue transitions & dt discontinuities.
for (const hz of RATES) {
  const dt = 1 / hz;
  const smoother = createPortraitExpressionSmoother(MORPH_TARGETS);
  const legacyState: Record<string, number> = {};
  const exactState: Record<string, number> = {};
  const wDyn = makeRecord();
  const wLeg = makeRecord();
  const wRef = makeRecord();

  let winkPeakDyn = 0;
  let winkPeakLeg = 0;
  let maxBlinkDiff = 0;
  let maxJawDiff = 0;
  let maxPuckerDiff = 0;
  let maxFunnelDiff = 0;
  let maxEyeWideDiff = 0;
  let maxExactPreservedDiff = 0;

  // 4.0s sweep: [0..1s] reveal/blink -> [1..3s] 2s VEIL wink cue -> [3..4s] audio lip sync + eyeWide
  const totalSteps = Math.round(4.0 * hz);
  for (let i = 0; i < totalSteps; i++) {
    const t = i * dt;
    for (const name of MORPH_TARGETS) {
      wDyn[name] = 0;
      wLeg[name] = 0;
      wRef[name] = 0;
    }

    if (t < 1.0) {
      // Blink pulse + reveal smile/brow
      const blink = t >= 0.2 && t <= 0.35 ? Math.sin(((t - 0.2) / 0.15) * Math.PI) * 0.55 : 0;
      wDyn.eyeBlinkLeft = wLeg.eyeBlinkLeft = wRef.eyeBlinkLeft = blink;
      wDyn.eyeBlinkRight = wLeg.eyeBlinkRight = wRef.eyeBlinkRight = blink;
      wDyn.smile = wLeg.smile = wRef.smile = 0.56;
      wDyn.browInnerUp = wLeg.browInnerUp = wRef.browInnerUp = 0.25;
      wDyn.jawOpen = wLeg.jawOpen = wRef.jawOpen = 0.12 * Math.sin(Math.PI * t);
    } else if (t < 3.0) {
      // Exact veilArtist wink cut timing (2.0s duration)
      const u = (t - 1.0) / 2.0;
      const winkW = smoothstep(u, 0.42, 0.49) * (1 - smoothstep(u, 0.52, 0.64));
      const env = smoothstep(u, 0.06, 0.43) * (1 - smoothstep(u, 0.81, 1.0));
      wDyn.eyeBlinkLeft = wLeg.eyeBlinkLeft = wRef.eyeBlinkLeft = winkW * 0.88;
      wDyn.eyeBlinkRight = wLeg.eyeBlinkRight = wRef.eyeBlinkRight = 0;
      wDyn.browRaiseRight = wLeg.browRaiseRight = wRef.browRaiseRight = 0.59 * env;
      wDyn.browRaiseLeft = wLeg.browRaiseLeft = wRef.browRaiseLeft = 0.24 * 0.59 * env;
      wDyn.smile = wLeg.smile = wRef.smile = smoothstep(u, 0.12, 0.5) * 0.68;
      wDyn.jawOpen = wLeg.jawOpen = wRef.jawOpen = 0.045 * Math.sin(Math.PI * u);
    } else {
      // Audio lip sync + surprised eyeWide
      const waveA = 0.5 + 0.5 * Math.sin(t * 11.4);
      wDyn.jawOpen = wLeg.jawOpen = wRef.jawOpen = 0.38 + 0.28 * waveA;
      wDyn.mouthPucker = wLeg.mouthPucker = wRef.mouthPucker = 0.18 * (1 - waveA);
      wDyn.mouthFunnel = wLeg.mouthFunnel = wRef.mouthFunnel = 0.14 * waveA;
      wDyn.eyeWide = wLeg.eyeWide = wRef.eyeWide = 0.65;
      wDyn.smile = wLeg.smile = wRef.smile = 0.08;
    }

    smoother.stepRecord(wDyn, dt, false);
    legacySmoothStep(wLeg, legacyState, dt);
    // Exact stall-free exponential reference for preserved channels
    for (const name of ["eyeBlinkLeft", "eyeBlinkRight", "eyeWide", "jawOpen", "mouthFunnel", "mouthPucker"] as const) {
      const target = wRef[name];
      const prev = exactState[name] ?? 0;
      const rate = name.startsWith("eyeBlink") || name === "jawOpen" || name === "mouthPucker" ? 27 : 8;
      let next = prev + (target - prev) * (1 - Math.exp(-Math.min(0.1, dt) * rate));
      if (target < 0.002 && next < 0.002) next = 0;
      exactState[name] = next;
      maxExactPreservedDiff = Math.max(maxExactPreservedDiff, Math.abs(wDyn[name] - next));
    }

    if (t >= 1.0 && t < 3.0) {
      if (wDyn.eyeBlinkLeft > winkPeakDyn) winkPeakDyn = wDyn.eyeBlinkLeft;
      if (wLeg.eyeBlinkLeft > winkPeakLeg) winkPeakLeg = wLeg.eyeBlinkLeft;
      assert.ok(wDyn.eyeBlinkRight < 0.005, `wink keeps right eye open at ${hz}Hz`);
    }

    maxBlinkDiff = Math.max(
      maxBlinkDiff,
      Math.abs(wDyn.eyeBlinkLeft - wLeg.eyeBlinkLeft),
      Math.abs(wDyn.eyeBlinkRight - wLeg.eyeBlinkRight),
    );
    maxJawDiff = Math.max(maxJawDiff, Math.abs(wDyn.jawOpen - wLeg.jawOpen));
    maxPuckerDiff = Math.max(maxPuckerDiff, Math.abs(wDyn.mouthPucker - wLeg.mouthPucker));
    maxFunnelDiff = Math.max(maxFunnelDiff, Math.abs(wDyn.mouthFunnel - wLeg.mouthFunnel));
    maxEyeWideDiff = Math.max(maxEyeWideDiff, Math.abs(wDyn.eyeWide - wLeg.eyeWide));
  }

  assert.ok(winkPeakDyn >= winkPeakLeg * 0.99 && winkPeakDyn > 0.72, `timed wink peak preserved at ${hz}Hz`);
  // Preserved channels match legacy closely (small <=0.005 delta only on 120Hz sub-0.01 ramp-in where legacy stalls)
  assert.ok(maxBlinkDiff <= 0.005, `blink diff ${maxBlinkDiff} at ${hz}Hz`);
  assert.ok(maxJawDiff <= 0.005, `jaw diff ${maxJawDiff} at ${hz}Hz`);
  assert.ok(maxPuckerDiff <= 0.005, `pucker diff ${maxPuckerDiff} at ${hz}Hz`);
  assert.ok(maxFunnelDiff <= 0.005, `funnel diff ${maxFunnelDiff} at ${hz}Hz`);
  assert.ok(maxEyeWideDiff <= 0.005, `eyeWide diff ${maxEyeWideDiff} at ${hz}Hz`);
  assert.ok(maxExactPreservedDiff < 1e-6, `exact preserved diff ${maxExactPreservedDiff} at ${hz}Hz`);

  // Expression dt discontinuities must remain finite and bounded in [0, 1]
  for (const badDt of [0, -0.05, Number.NaN, 5.0]) {
    wDyn.smile = 0.75;
    wDyn.browFurrow = Number.NaN;
    smoother.stepRecord(wDyn, badDt, false);
    for (const name of MORPH_TARGETS) {
      assert.ok(Number.isFinite(wDyn[name]) && wDyn[name] >= 0 && wDyn[name] <= 1);
    }
  }
}

// 4. Inertial hair sweeps at 24 / 30 / 60 / 120 Hz: translation, sharp turns, discontinuities, no pose drift, no double wind.
interface HairSweepMetrics {
  hz: number;
  swayPeakMm: number;
  swaySettleMs: number;
  turnPeakLagMm: number;
  turnPeakFlareMm: number;
  turnSettleMs: number;
  discPeakMm: number;
  discSettleMs: number;
  restDriftMm: number;
}

const hairMetrics: HairSweepMetrics[] = [];
const upAxis = new THREE.Vector3(0, 1, 0);

for (const hz of RATES) {
  const dt = 1 / hz;

  // 4a. Translation sway (1.5s) + clean stop (2.0s)
  {
    const hair = createPortraitHairDynamics();
    const pos = new THREE.Vector3(0, 1.5, 0);
    const quat = new THREE.Quaternion();
    const zeroWind = new THREE.Vector3(0, 0, 0);

    hair.step(pos, quat, dt, zeroWind, false);
    let swayPeak = 0;
    const swaySteps = Math.round(1.5 * hz);
    for (let i = 1; i <= swaySteps; i++) {
      const t = i * dt;
      // Smooth window into & out of sinusoidal sway
      const env = smoothstep(t, 0, 0.25) * (1 - smoothstep(t, 1.25, 1.5));
      pos.set(0.18 * env * Math.sin(t * Math.PI * 3.0), 1.5 + 0.04 * env * Math.cos(t * Math.PI * 2.0), 0);
      const res = hair.step(pos, quat, dt, zeroWind, false);
      const disp = res.hairDisp.length();
      assert.ok(Number.isFinite(disp) && disp <= DEFAULT_HAIR_DYNAMICS_CONFIG.maxHairDisp + 1e-6);
      assert.ok(res.spinFlare >= 0 && res.spinFlare <= DEFAULT_HAIR_DYNAMICS_CONFIG.maxSpinFlare + 1e-6);
      if (disp > swayPeak) swayPeak = disp;
    }

    // Hold exact rest pose and measure settling time (< 1mm and stays < 1mm)
    pos.set(0, 1.5, 0);
    const restSteps = Math.round(2.0 * hz);
    const restDisps: number[] = [];
    for (let i = 1; i <= restSteps; i++) {
      const res = hair.step(pos, quat, dt, zeroWind, false);
      restDisps.push(res.hairDisp.length());
    }
    let lastAbove = -1;
    for (let i = 0; i < restDisps.length; i++) {
      if (restDisps[i] > 0.001) lastAbove = i;
    }
    const swaySettleMs = (lastAbove + 1) * dt * 1000;
    const finalSwayDrift = hair.state.hairDisp.length();
    assert.ok(swayPeak > 0.004 && swayPeak <= DEFAULT_HAIR_DYNAMICS_CONFIG.maxHairDisp + 1e-6, `sway peak at ${hz}Hz`);
    assert.ok(swaySettleMs < 1100, `sway settling time ${swaySettleMs}ms at ${hz}Hz`);
    assert.ok(finalSwayDrift < 1e-5, `zero pose drift after sway at ${hz}Hz (got ${finalSwayDrift})`);

    // 4b. Sharp yaw turn (~160 deg over 0.35s, incl. quaternion sign flip q -> -q) + rest (2.0s)
    hair.reset();
    pos.set(0, 1.5, 0);
    quat.identity();
    hair.step(pos, quat, dt, zeroWind, false);
    let turnPeakLag = 0;
    let turnPeakFlare = 0;
    const turnDur = 0.35;
    const turnSteps = Math.round(turnDur * hz);
    for (let i = 1; i <= turnSteps; i++) {
      const u = i / turnSteps;
      const yaw = Math.PI * 0.88 * smoothstep(u, 0, 1);
      quat.setFromAxisAngle(upAxis, yaw);
      // Inject quaternion double-cover sign flip halfway through turn
      if (i >= Math.floor(turnSteps / 2)) {
        quat.set(-quat.x, -quat.y, -quat.z, -quat.w);
      }
      const res = hair.step(pos, quat, dt, zeroWind, false);
      assert.equal(res.didReset, false, `continuous sharp turn should not reset at ${hz}Hz`);
      assert.ok(Math.abs(res.spinLag) <= DEFAULT_HAIR_DYNAMICS_CONFIG.maxSpinLag + 1e-6);
      if (Math.abs(res.spinLag) > turnPeakLag) turnPeakLag = Math.abs(res.spinLag);
      if (res.spinFlare > turnPeakFlare) turnPeakFlare = res.spinFlare;
    }

    const turnRestLags: number[] = [];
    for (let i = 1; i <= restSteps; i++) {
      const res = hair.step(pos, quat, dt, zeroWind, false);
      turnRestLags.push(Math.abs(res.spinLag));
    }
    let lastLagAbove = -1;
    for (let i = 0; i < turnRestLags.length; i++) {
      if (turnRestLags[i] > 0.001) lastLagAbove = i;
    }
    const turnSettleMs = (lastLagAbove + 1) * dt * 1000;
    assert.ok(turnPeakLag > 0.01 && turnPeakLag <= DEFAULT_HAIR_DYNAMICS_CONFIG.maxSpinLag + 1e-6);
    assert.ok(turnSettleMs < 1100, `turn settling time ${turnSettleMs}ms at ${hz}Hz`);
    assert.ok(Math.abs(hair.state.spinLag) < 1e-5, `zero spinLag drift at ${hz}Hz`);
    assert.ok(hair.state.spinFlare < 1e-5, `zero spinFlare drift at ${hz}Hz`);

    // 4c. Long frame + teleport + 180 deg snap discontinuity sweep + rest
    hair.reset();
    pos.set(0, 1.5, 0);
    quat.identity();
    hair.step(pos, quat, dt, zeroWind, false);
    // Warm up with live motion
    for (let i = 1; i <= Math.round(0.4 * hz); i++) {
      const t = i * dt;
      pos.set(0.14 * Math.sin(t * 9), 1.5, 0);
      quat.setFromAxisAngle(upAxis, 0.5 * Math.sin(t * 7));
      hair.step(pos, quat, dt, zeroWind, false);
    }

    // Mild long frame (0.09s) — stable without blow-up
    pos.x += 0.04;
    const mildLong = hair.step(pos, quat, 0.09, zeroWind, false);
    assert.ok(mildLong.hairDisp.length() <= DEFAULT_HAIR_DYNAMICS_CONFIG.maxHairDisp + 1e-6);

    // Stall long frame (0.35s) -> triggers reset, must NOT spike above pre-stall displacement
    const preStallDisp = hair.state.hairDisp.length();
    pos.x += 0.25;
    const stallRes = hair.step(pos, quat, 0.35, zeroWind, false);
    assert.equal(stallRes.didReset, true, `0.35s stall must trigger tracking reset at ${hz}Hz`);
    assert.ok(stallRes.hairDisp.length() <= preStallDisp + 1e-6, `stall must not spike at ${hz}Hz`);

    // Position teleport (+1.2m) -> triggers reset, zero spike
    const preTeleDisp = hair.state.hairDisp.length();
    pos.x += 1.2;
    const teleRes = hair.step(pos, quat, dt, zeroWind, false);
    assert.equal(teleRes.didReset, true, `1.2m teleport must trigger reset at ${hz}Hz`);
    assert.ok(teleRes.hairDisp.length() <= preTeleDisp + 1e-6, `teleport must not spike at ${hz}Hz`);

    // 180-degree angular cut in 1 frame -> triggers reset, zero spike
    const preSnapLag = Math.abs(hair.state.spinLag);
    quat.setFromAxisAngle(upAxis, Math.PI);
    const snapRes = hair.step(pos, quat, dt, zeroWind, false);
    assert.equal(snapRes.didReset, true, `180 deg snap must trigger reset at ${hz}Hz`);
    assert.ok(Math.abs(snapRes.spinLag) <= preSnapLag + 1e-6, `180 deg snap must not spike at ${hz}Hz`);

    // Verify input headPos/headQuat were not mutated and settle cleanly to rest
    const posBeforeRest = pos.clone();
    const quatBeforeRest = quat.clone();
    let discPeak = Math.max(mildLong.hairDisp.length(), stallRes.hairDisp.length(), teleRes.hairDisp.length());
    const discRest: number[] = [];
    for (let i = 1; i <= restSteps; i++) {
      const res = hair.step(pos, quat, dt, zeroWind, false);
      const d = res.hairDisp.length();
      if (d > discPeak) discPeak = d;
      discRest.push(Math.max(d, Math.abs(res.spinLag)));
    }
    assert.ok(pos.equals(posBeforeRest) && quat.equals(quatBeforeRest), "head pose never mutated");
    let lastDiscAbove = -1;
    for (let i = 0; i < discRest.length; i++) {
      if (discRest[i] > 0.001) lastDiscAbove = i;
    }
    const discSettleMs = (lastDiscAbove + 1) * dt * 1000;
    const restDrift = Math.max(
      hair.state.hairDisp.length(),
      Math.abs(hair.state.spinLag),
      hair.state.spinFlare,
    );
    assert.ok(restDrift < 1e-5, `zero pose drift after discontinuities at ${hz}Hz (got ${restDrift})`);

    hairMetrics.push({
      hz,
      swayPeakMm: swayPeak * 1000,
      swaySettleMs,
      turnPeakLagMm: turnPeakLag * 1000,
      turnPeakFlareMm: turnPeakFlare * 1000,
      turnSettleMs,
      discPeakMm: discPeak * 1000,
      discSettleMs,
      restDriftMm: restDrift * 1000,
    });
  }
}

// Verify tight cross-FPS consistency across 24 / 30 / 60 / 120 Hz
const swayPeaks = hairMetrics.map((m) => m.swayPeakMm);
const swayRatio = Math.max(...swayPeaks) / Math.min(...swayPeaks);
assert.ok(swayRatio < 1.25, `sway peak spread across 24-120Hz too wide: ratio=${swayRatio.toFixed(3)}`);

const turnPeaks = hairMetrics.map((m) => m.turnPeakLagMm);
const turnRatio = Math.max(...turnPeaks) / Math.min(...turnPeaks);
assert.ok(turnRatio < 1.25, `turn lag peak spread across 24-120Hz too wide: ratio=${turnRatio.toFixed(3)}`);

// 5. No double wind & world-consistent tipWind across sharp 180-degree turns.
{
  const hair = createPortraitHairDynamics();
  const pos = new THREE.Vector3(0, 1.5, 0);
  const quat = new THREE.Quaternion();
  const stageWind = new THREE.Vector3(-0.08, 0.02, -0.01);
  const windMag = stageWind.length();

  for (let i = 0; i < 120; i++) {
    const res = hair.step(pos, quat, 1 / 60, stageWind, false);
    assert.equal(res.hairDisp.length(), 0, "stage wind must never leak into CPU hairDisp (no double wind)");
    assert.equal(res.spinLag, 0, "stationary head spinLag must stay 0 under stage wind");
    assert.equal(res.spinFlare, 0, "stationary head spinFlare must stay 0 under stage wind");
  }
  assert.ok(Math.abs(hair.state.tipWind.length() - windMag) < 1e-4, "tipWind matches room wind");

  // Sharp 180 deg turn under constant room wind: tipWind magnitude must remain bounded without whip overshoot
  let maxTipWind = 0;
  for (let i = 1; i <= 24; i++) {
    quat.setFromAxisAngle(upAxis, Math.PI * (i / 24));
    const res = hair.step(pos, quat, 1 / 60, stageWind, false);
    if (res.tipWind.length() > maxTipWind) maxTipWind = res.tipWind.length();
  }
  assert.ok(
    maxTipWind <= windMag * 1.02,
    `tipWind must not whip/overshoot during sharp turn (max=${maxTipWind.toFixed(4)}, wind=${windMag.toFixed(4)})`,
  );
  // After 180 deg yaw turn, room -X wind should appear as head-local +X wind
  assert.ok(hair.state.tipWind.x > 0.075, `room -X wind projects to local +X after 180 turn (${hair.state.tipWind.x})`);
}

// 6. prefers-reduced-motion suppresses inertial hair sway & stage wind without spike on resume.
{
  const hair = createPortraitHairDynamics();
  const pos = new THREE.Vector3(0, 1.5, 0);
  const quat = new THREE.Quaternion();
  const stageWind = new THREE.Vector3(-0.12, 0.03, -0.02);

  for (let i = 0; i < 30; i++) {
    pos.x = 0.2 * Math.sin(i * 0.2);
    quat.setFromAxisAngle(upAxis, 0.6 * Math.sin(i * 0.2));
    const res = hair.step(pos, quat, 1 / 60, stageWind, true);
    assert.equal(res.hairDisp.length(), 0);
    assert.equal(res.tipWind.length(), 0);
    assert.equal(res.spinLag, 0);
    assert.equal(res.spinFlare, 0);
  }
  // Resuming from reducedMotion at moved pose must not spike
  const resumed = hair.step(pos, quat, 1 / 60, stageWind, false);
  assert.ok(resumed.hairDisp.length() < 1e-4, "resume from reduced-motion has no spike");
  assert.ok(Math.abs(resumed.spinLag) < 1e-4, "resume from reduced-motion has no spin spike");
}

// 7. Allocation-free inner loop verification (stable object references across steps).
{
  const hair = createPortraitHairDynamics();
  const smoother = createPortraitExpressionSmoother(MORPH_TARGETS);
  const pos = new THREE.Vector3(0, 1.5, 0);
  const quat = new THREE.Quaternion();
  const wind = new THREE.Vector3(-0.04, 0.01, -0.01);
  const targets = new Float32Array(MORPH_TARGETS.length);
  targets[0] = 0.6;
  targets[MORPH_TARGETS.length - 1] = 0.7;

  const r0 = hair.step(pos, quat, 1 / 60, wind, false);
  const a0 = smoother.stepArray(targets, 1 / 60, false);
  for (let i = 0; i < 5000; i++) {
    pos.x = 0.08 * Math.sin(i * 0.05);
    const r = hair.step(pos, quat, 1 / 60, wind, false);
    const a = smoother.stepArray(targets, 1 / 60, false);
    assert.strictEqual(r, r0);
    assert.strictEqual(r.hairDisp, r0.hairDisp);
    assert.strictEqual(r.tipWind, r0.tipWind);
    assert.strictEqual(a, a0);
  }
}

console.log("=== Portrait Dynamics Synthetic Sweep Report (24 / 30 / 60 / 120 Hz) ===");
console.log(
  `Expression config: browAttackTau=${DEFAULT_EXPRESSION_DYNAMICS_CONFIG.browAttackTau}s, browReleaseTau=${DEFAULT_EXPRESSION_DYNAMICS_CONFIG.browReleaseTau}s, smileAttackTau=${DEFAULT_EXPRESSION_DYNAMICS_CONFIG.smileAttackTau}s, smileReleaseTau=${DEFAULT_EXPRESSION_DYNAMICS_CONFIG.smileReleaseTau}s`,
);
for (const m of exprMetrics) {
  console.log(
    `[Expr ${String(m.hz).padStart(3)}Hz] brow: peak=${m.browPeak.toFixed(3)} atk90=${m.browAttackMs.toFixed(1)}ms rel90=${m.browReleaseMs.toFixed(1)}ms | smile: peak=${m.smilePeak.toFixed(3)} atk90=${m.smileAttackMs.toFixed(1)}ms rel90=${m.smileReleaseMs.toFixed(1)}ms`,
  );
}
for (const m of hairMetrics) {
  console.log(
    `[Hair ${String(m.hz).padStart(3)}Hz] sway: peak=${m.swayPeakMm.toFixed(2)}mm settle=${m.swaySettleMs.toFixed(1)}ms | turn: lagPeak=${m.turnPeakLagMm.toFixed(2)}mm flarePeak=${m.turnPeakFlareMm.toFixed(2)}mm settle=${m.turnSettleMs.toFixed(1)}ms | disc: peak=${m.discPeakMm.toFixed(2)}mm settle=${m.discSettleMs.toFixed(1)}ms drift=${m.restDriftMm.toFixed(5)}mm`,
  );
}
console.log("testPortraitDynamics: PASS");
