import * as THREE from "three";

export interface ExpressionDynamicsConfig {
  readonly browAttackTau: number;
  readonly browReleaseTau: number;
  readonly smileAttackTau: number;
  readonly smileReleaseTau: number;
  readonly fastRate: number;
  readonly otherRate: number;
  readonly maxDt: number;
  readonly zeroSnapThreshold: number;
}

export const DEFAULT_EXPRESSION_DYNAMICS_CONFIG: ExpressionDynamicsConfig = {
  browAttackTau: 0.095,
  browReleaseTau: 0.22,
  smileAttackTau: 0.14,
  smileReleaseTau: 0.3,
  fastRate: 27,
  otherRate: 8,
  maxDt: 0.1,
  zeroSnapThreshold: 0.002,
};

export interface HairDynamicsConfig {
  readonly hairStiffness: number;
  readonly hairDamping: number;
  readonly maxHairDisp: number;
  readonly maxHairVel: number;
  readonly spinStiffness: number;
  readonly spinDamping: number;
  readonly maxTargetLag: number;
  readonly maxSpinLag: number;
  readonly maxSpinLagVel: number;
  readonly flareRate: number;
  readonly maxSpinFlare: number;
  readonly windStiffness: number;
  readonly windDamping: number;
  readonly maxWindDisp: number;
  readonly maxWindVel: number;
  readonly velTau: number;
  readonly yawTau: number;
  readonly maxAccel: number;
  readonly maxHeadSpeed: number;
  readonly maxPosJump: number;
  readonly maxAngleJump: number;
  readonly maxYawRate: number;
  readonly maxTrackDt: number;
  readonly maxResetDecayDt: number;
  readonly accelGain: number;
  readonly velDragGain: number;
  readonly yawLagGain: number;
  readonly yawFlareGain: number;
  readonly speedFlareGain: number;
  readonly restEpsilon: number;
}

export const DEFAULT_HAIR_DYNAMICS_CONFIG: HairDynamicsConfig = {
  hairStiffness: 74,
  hairDamping: 10.8,
  maxHairDisp: 0.032,
  maxHairVel: 0.45,
  spinStiffness: 68,
  spinDamping: 10.8,
  maxTargetLag: 0.028,
  maxSpinLag: 0.03,
  maxSpinLagVel: 0.45,
  flareRate: 8,
  maxSpinFlare: 0.015,
  windStiffness: 43,
  windDamping: 8.4,
  maxWindDisp: 0.24,
  maxWindVel: 2.5,
  velTau: 0.025,
  yawTau: 0.025,
  maxAccel: 24,
  maxHeadSpeed: 4.5,
  maxPosJump: 0.32,
  maxAngleJump: 1.4,
  maxYawRate: 10,
  maxTrackDt: 0.15,
  maxResetDecayDt: 1.0,
  accelGain: -0.005,
  velDragGain: -0.024,
  yawLagGain: -0.0052,
  yawFlareGain: 0.002,
  speedFlareGain: 0.0042,
  restEpsilon: 1e-6,
};

export interface PortraitExpressionSmoother {
  readonly targetNames: readonly string[];
  stepRecord: (weights: Record<string, number>, dt: number, reducedMotion?: boolean) => void;
  stepArray: (targets: Float32Array, dt: number, reducedMotion?: boolean) => Float32Array;
  reset: () => void;
}

export interface PortraitHairState {
  readonly hairDisp: THREE.Vector3;
  readonly tipWind: THREE.Vector3;
  spinLag: number;
  spinFlare: number;
  didReset: boolean;
}

export interface PortraitHairDynamics {
  step: (
    headPos: THREE.Vector3,
    headQuat: THREE.Quaternion,
    dt: number,
    stageWind?: THREE.Vector3,
    reducedMotion?: boolean,
  ) => PortraitHairState;
  reset: () => void;
  readonly state: PortraitHairState;
}

const KIND_OTHER = 0;
const KIND_FAST = 1;
const KIND_BROW = 2;
const KIND_SMILE = 3;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function isFiniteVec3(v: THREE.Vector3 | undefined): v is THREE.Vector3 {
  return Boolean(v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
}

function isFiniteQuat(q: THREE.Quaternion | undefined): q is THREE.Quaternion {
  if (!q) return false;
  if (!Number.isFinite(q.x) || !Number.isFinite(q.y) || !Number.isFinite(q.z) || !Number.isFinite(q.w)) {
    return false;
  }
  return q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w > 1e-12;
}

export function isPortraitDynamicsEnabled(search?: string): boolean {
  const query = search ?? (typeof globalThis.location?.search === "string" ? globalThis.location.search : "");
  return query ? new URLSearchParams(query).get("portraitDynamics") === "1" : false;
}

export function createReducedMotionMatcher(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia("(prefers-reduced-motion: reduce)");
}

function classifyMorphTarget(name: string): number {
  if (name.startsWith("eyeBlink") || name === "jawOpen" || name === "mouthPucker") {
    return KIND_FAST;
  }
  if (name.startsWith("brow")) {
    return KIND_BROW;
  }
  if (name === "smile" || name.startsWith("mouthSmile") || name.startsWith("cheekSquint")) {
    return KIND_SMILE;
  }
  return KIND_OTHER;
}

export function createPortraitExpressionSmoother(
  targetNames: readonly string[],
  overrides?: Partial<ExpressionDynamicsConfig>,
): PortraitExpressionSmoother {
  const cfg: ExpressionDynamicsConfig = { ...DEFAULT_EXPRESSION_DYNAMICS_CONFIG, ...overrides };
  const names = targetNames.slice();
  const count = names.length;
  const kinds = new Uint8Array(count);
  const values = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    kinds[i] = classifyMorphTarget(names[i]);
  }

  const updateOne = (
    i: number,
    rawTarget: number,
    safeDt: number,
    fastAlpha: number,
    otherAlpha: number,
    browAttackAlpha: number,
    browReleaseAlpha: number,
    smileAttackAlpha: number,
    smileReleaseAlpha: number,
  ): number => {
    const target = Number.isFinite(rawTarget) ? clamp01(rawTarget) : 0;
    const prev = values[i];
    const kind = kinds[i];
    let alpha: number;
    if (kind === KIND_FAST) {
      alpha = fastAlpha;
    } else if (kind === KIND_BROW) {
      alpha = target >= prev ? browAttackAlpha : browReleaseAlpha;
    } else if (kind === KIND_SMILE) {
      alpha = target >= prev ? smileAttackAlpha : smileReleaseAlpha;
    } else {
      alpha = otherAlpha;
    }
    if (safeDt <= 0) {
      return prev;
    }
    let next = prev + (target - prev) * alpha;
    if (target < cfg.zeroSnapThreshold && next < cfg.zeroSnapThreshold) {
      next = 0;
    } else if (next < 0) {
      next = 0;
    } else if (next > 1) {
      next = 1;
    }
    values[i] = next;
    return next;
  };

  const stepRecord = (weights: Record<string, number>, dt: number, reducedMotion = false): void => {
    const validDt = Number.isFinite(dt) && dt > 0;
    const safeDt = validDt ? (dt > cfg.maxDt ? cfg.maxDt : dt) : 0;
    const fastAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt * cfg.fastRate) : 0;
    const otherAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt * cfg.otherRate) : 0;
    // Under reduced motion keep transitions gentle and strictly non-overshooting.
    const motionScale = reducedMotion ? 1.25 : 1;
    const browAttackAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / (cfg.browAttackTau * motionScale)) : 0;
    const browReleaseAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / (cfg.browReleaseTau * motionScale)) : 0;
    const smileAttackAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / (cfg.smileAttackTau * motionScale)) : 0;
    const smileReleaseAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / (cfg.smileReleaseTau * motionScale)) : 0;

    for (let i = 0; i < count; i++) {
      const name = names[i];
      const raw = weights[name];
      weights[name] = updateOne(
        i,
        raw === undefined ? 0 : raw,
        safeDt,
        fastAlpha,
        otherAlpha,
        browAttackAlpha,
        browReleaseAlpha,
        smileAttackAlpha,
        smileReleaseAlpha,
      );
    }
  };

  const stepArray = (targets: Float32Array, dt: number, reducedMotion = false): Float32Array => {
    const validDt = Number.isFinite(dt) && dt > 0;
    const safeDt = validDt ? (dt > cfg.maxDt ? cfg.maxDt : dt) : 0;
    const fastAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt * cfg.fastRate) : 0;
    const otherAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt * cfg.otherRate) : 0;
    const motionScale = reducedMotion ? 1.25 : 1;
    const browAttackAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / (cfg.browAttackTau * motionScale)) : 0;
    const browReleaseAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / (cfg.browReleaseTau * motionScale)) : 0;
    const smileAttackAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / (cfg.smileAttackTau * motionScale)) : 0;
    const smileReleaseAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / (cfg.smileReleaseTau * motionScale)) : 0;

    const len = targets.length < count ? targets.length : count;
    for (let i = 0; i < len; i++) {
      updateOne(
        i,
        targets[i],
        safeDt,
        fastAlpha,
        otherAlpha,
        browAttackAlpha,
        browReleaseAlpha,
        smileAttackAlpha,
        smileReleaseAlpha,
      );
    }
    return values;
  };

  const reset = (): void => {
    values.fill(0);
  };

  return {
    targetNames: names,
    stepRecord,
    stepArray,
    reset,
  };
}

// Analytical damped harmonic oscillator update for 3D vectors (unconditionally stable, zero allocations).
// Solves: x'' + c * x' + k * (x - target) = 0 over step dt.
function stepSpringVec3(
  pos: THREE.Vector3,
  vel: THREE.Vector3,
  tx: number,
  ty: number,
  tz: number,
  k: number,
  c: number,
  dt: number,
): void {
  if (dt <= 0) return;
  const gamma = 0.5 * c;
  const disc = gamma * gamma - k;
  const ux0 = pos.x - tx;
  const uy0 = pos.y - ty;
  const uz0 = pos.z - tz;
  const vx0 = vel.x;
  const vy0 = vel.y;
  const vz0 = vel.z;

  if (disc < -1e-8) {
    const wd = Math.sqrt(-disc);
    const invWd = 1 / wd;
    const exp = Math.exp(-gamma * dt);
    const cos = Math.cos(wd * dt);
    const sin = Math.sin(wd * dt);

    const bx = (vx0 + gamma * ux0) * invWd;
    const by = (vy0 + gamma * uy0) * invWd;
    const bz = (vz0 + gamma * uz0) * invWd;

    pos.x = tx + exp * (ux0 * cos + bx * sin);
    pos.y = ty + exp * (uy0 * cos + by * sin);
    pos.z = tz + exp * (uz0 * cos + bz * sin);

    vel.x = exp * (vx0 * cos - (gamma * vx0 + k * ux0) * invWd * sin);
    vel.y = exp * (vy0 * cos - (gamma * vy0 + k * uy0) * invWd * sin);
    vel.z = exp * (vz0 * cos - (gamma * vz0 + k * uz0) * invWd * sin);
  } else if (disc <= 1e-8) {
    const exp = Math.exp(-gamma * dt);
    const ax = vx0 + gamma * ux0;
    const ay = vy0 + gamma * uy0;
    const az = vz0 + gamma * uz0;

    pos.x = tx + exp * (ux0 + ax * dt);
    pos.y = ty + exp * (uy0 + ay * dt);
    pos.z = tz + exp * (uz0 + az * dt);

    vel.x = exp * (vx0 - gamma * ax * dt);
    vel.y = exp * (vy0 - gamma * ay * dt);
    vel.z = exp * (vz0 - gamma * az * dt);
  } else {
    const r = Math.sqrt(disc);
    const inv2r = 0.5 / r;
    const l1 = -gamma + r;
    const l2 = -gamma - r;
    const e1 = Math.exp(l1 * dt);
    const e2 = Math.exp(l2 * dt);

    const c1x = (vx0 - l2 * ux0) * inv2r;
    const c2x = (l1 * ux0 - vx0) * inv2r;
    pos.x = tx + c1x * e1 + c2x * e2;
    vel.x = c1x * l1 * e1 + c2x * l2 * e2;

    const c1y = (vy0 - l2 * uy0) * inv2r;
    const c2y = (l1 * uy0 - vy0) * inv2r;
    pos.y = ty + c1y * e1 + c2y * e2;
    vel.y = c1y * l1 * e1 + c2y * l2 * e2;

    const c1z = (vz0 - l2 * uz0) * inv2r;
    const c2z = (l1 * uz0 - vz0) * inv2r;
    pos.z = tz + c1z * e1 + c2z * e2;
    vel.z = c1z * l1 * e1 + c2z * l2 * e2;
  }
}

// Analytical damped harmonic oscillator update for scalar [pos, vel] pair stored in Float64Array.
function stepSpringScalar(
  pair: Float64Array,
  target: number,
  k: number,
  c: number,
  dt: number,
): void {
  if (dt <= 0) return;
  const gamma = 0.5 * c;
  const disc = gamma * gamma - k;
  const u0 = pair[0] - target;
  const v0 = pair[1];

  if (disc < -1e-8) {
    const wd = Math.sqrt(-disc);
    const invWd = 1 / wd;
    const exp = Math.exp(-gamma * dt);
    const cos = Math.cos(wd * dt);
    const sin = Math.sin(wd * dt);
    pair[0] = target + exp * (u0 * cos + (v0 + gamma * u0) * invWd * sin);
    pair[1] = exp * (v0 * cos - (gamma * v0 + k * u0) * invWd * sin);
  } else if (disc <= 1e-8) {
    const exp = Math.exp(-gamma * dt);
    const a = v0 + gamma * u0;
    pair[0] = target + exp * (u0 + a * dt);
    pair[1] = exp * (v0 - gamma * a * dt);
  } else {
    const r = Math.sqrt(disc);
    const inv2r = 0.5 / r;
    const l1 = -gamma + r;
    const l2 = -gamma - r;
    const e1 = Math.exp(l1 * dt);
    const e2 = Math.exp(l2 * dt);
    const c1 = (v0 - l2 * u0) * inv2r;
    const c2 = (l1 * u0 - v0) * inv2r;
    pair[0] = target + c1 * e1 + c2 * e2;
    pair[1] = c1 * l1 * e1 + c2 * l2 * e2;
  }
}

function clampVec3WithVelProjection(
  pos: THREE.Vector3,
  vel: THREE.Vector3,
  maxPos: number,
  maxVel: number,
): void {
  const lenSq = pos.lengthSq();
  if (lenSq > maxPos * maxPos) {
    const len = Math.sqrt(lenSq);
    const inv = 1 / len;
    const nx = pos.x * inv;
    const ny = pos.y * inv;
    const nz = pos.z * inv;
    pos.x = nx * maxPos;
    pos.y = ny * maxPos;
    pos.z = nz * maxPos;
    const outward = vel.x * nx + vel.y * ny + vel.z * nz;
    if (outward > 0) {
      vel.x -= outward * nx;
      vel.y -= outward * ny;
      vel.z -= outward * nz;
    }
  }
  const vLenSq = vel.lengthSq();
  if (vLenSq > maxVel * maxVel) {
    const scale = maxVel / Math.sqrt(vLenSq);
    vel.multiplyScalar(scale);
  }
}

export function createPortraitHairDynamics(
  overrides?: Partial<HairDynamicsConfig>,
): PortraitHairDynamics {
  const cfg: HairDynamicsConfig = { ...DEFAULT_HAIR_DYNAMICS_CONFIG, ...overrides };

  let initialized = false;
  let filteredYawRate = 0;
  let filteredSpeed = 0;

  const prevPos = new THREE.Vector3();
  const prevQuat = new THREE.Quaternion();
  const filteredVel = new THREE.Vector3();

  const hairDisp = new THREE.Vector3();
  const hairVel = new THREE.Vector3();
  const spinPair = new Float64Array(2); // [spinLag, spinLagVel]
  let spinFlare = 0;

  // Stage wind is integrated in world space and projected to head-local space for veilPortrait.ts.
  // It is never added to CPU hairDisp (preventing double wind).
  const worldTipWind = new THREE.Vector3();
  const worldWindVel = new THREE.Vector3();
  const tipWind = new THREE.Vector3();

  // Pre-allocated scratch buffers (zero inner-loop allocations).
  const curQuat = new THREE.Quaternion();
  const invPrevQuat = new THREE.Quaternion();
  const invCurQuat = new THREE.Quaternion();
  const deltaQuat = new THREE.Quaternion();
  const invDeltaQuat = new THREE.Quaternion();
  const tmpDisp = new THREE.Vector3();
  const tmpRawVel = new THREE.Vector3();
  const tmpAccel = new THREE.Vector3();
  const tmpLocalForce = new THREE.Vector3();
  const tmpWindTarget = new THREE.Vector3();

  const state: PortraitHairState = {
    hairDisp,
    tipWind,
    spinLag: 0,
    spinFlare: 0,
    didReset: false,
  };

  const syncStateOut = (didReset: boolean): PortraitHairState => {
    state.spinLag = spinPair[0];
    state.spinFlare = spinFlare;
    state.didReset = didReset;
    return state;
  };

  const zeroDynamicState = (): void => {
    filteredVel.set(0, 0, 0);
    filteredYawRate = 0;
    filteredSpeed = 0;
    hairDisp.set(0, 0, 0);
    hairVel.set(0, 0, 0);
    spinPair[0] = 0;
    spinPair[1] = 0;
    spinFlare = 0;
    worldTipWind.set(0, 0, 0);
    worldWindVel.set(0, 0, 0);
    tipWind.set(0, 0, 0);
  };

  const reset = (): void => {
    initialized = false;
    zeroDynamicState();
    syncStateOut(true);
  };

  const updateStageWind = (
    stageWind: THREE.Vector3 | undefined,
    dt: number,
    snapIfInitial: boolean,
  ): void => {
    let wx = 0;
    let wy = 0;
    let wz = 0;
    if (isFiniteVec3(stageWind)) {
      tmpWindTarget.copy(stageWind);
      const wLenSq = tmpWindTarget.lengthSq();
      if (wLenSq > cfg.maxWindDisp * cfg.maxWindDisp) {
        tmpWindTarget.multiplyScalar(cfg.maxWindDisp / Math.sqrt(wLenSq));
      }
      wx = tmpWindTarget.x;
      wy = tmpWindTarget.y;
      wz = tmpWindTarget.z;
    }

    if (snapIfInitial) {
      worldTipWind.set(wx, wy, wz);
      worldWindVel.set(0, 0, 0);
    } else if (dt > 0) {
      stepSpringVec3(worldTipWind, worldWindVel, wx, wy, wz, cfg.windStiffness, cfg.windDamping, dt);
      clampVec3WithVelProjection(worldTipWind, worldWindVel, cfg.maxWindDisp, cfg.maxWindVel);
      if (
        wx === 0 &&
        wy === 0 &&
        wz === 0 &&
        worldTipWind.lengthSq() < cfg.restEpsilon * cfg.restEpsilon &&
        worldWindVel.lengthSq() < cfg.restEpsilon * cfg.restEpsilon
      ) {
        worldTipWind.set(0, 0, 0);
        worldWindVel.set(0, 0, 0);
      }
    }
    tipWind.copy(worldTipWind).applyQuaternion(invCurQuat);
  };

  const clampSpin = (): void => {
    if (spinPair[0] > cfg.maxSpinLag) {
      spinPair[0] = cfg.maxSpinLag;
      if (spinPair[1] > 0) spinPair[1] = 0;
    } else if (spinPair[0] < -cfg.maxSpinLag) {
      spinPair[0] = -cfg.maxSpinLag;
      if (spinPair[1] < 0) spinPair[1] = 0;
    }
    spinPair[1] = clamp(spinPair[1], -cfg.maxSpinLagVel, cfg.maxSpinLagVel);
  };

  const step = (
    headPos: THREE.Vector3,
    headQuat: THREE.Quaternion,
    dt: number,
    stageWind?: THREE.Vector3,
    reducedMotion = false,
  ): PortraitHairState => {
    if (!isFiniteVec3(headPos) || !isFiniteQuat(headQuat)) {
      reset();
      return state;
    }

    curQuat.copy(headQuat).normalize();
    invCurQuat.copy(curQuat).invert();

    if (reducedMotion) {
      prevPos.copy(headPos);
      prevQuat.copy(curQuat);
      initialized = true;
      zeroDynamicState();
      return syncStateOut(false);
    }

    if (!Number.isFinite(dt) || dt < 0) {
      prevPos.copy(headPos);
      prevQuat.copy(curQuat);
      filteredVel.set(0, 0, 0);
      filteredYawRate = 0;
      filteredSpeed = 0;
      hairVel.set(0, 0, 0);
      spinPair[1] = 0;
      worldWindVel.set(0, 0, 0);
      tipWind.copy(worldTipWind).applyQuaternion(invCurQuat);
      initialized = true;
      return syncStateOut(true);
    }

    if (!initialized) {
      prevPos.copy(headPos);
      prevQuat.copy(curQuat);
      initialized = true;
      zeroDynamicState();
      updateStageWind(stageWind, 0, true);
      return syncStateOut(true);
    }

    if (dt === 0) {
      tipWind.copy(worldTipWind).applyQuaternion(invCurQuat);
      return syncStateOut(false);
    }

    tmpDisp.subVectors(headPos, prevPos);
    const posDist = tmpDisp.length();
    const rawSpeed = posDist / dt;

    invPrevQuat.copy(prevQuat).invert();
    deltaQuat.copy(invPrevQuat).multiply(curQuat);
    if (deltaQuat.w < 0) {
      deltaQuat.x = -deltaQuat.x;
      deltaQuat.y = -deltaQuat.y;
      deltaQuat.z = -deltaQuat.z;
      deltaQuat.w = -deltaQuat.w;
    }
    const sinHalf = Math.hypot(deltaQuat.x, deltaQuat.y, deltaQuat.z);
    const rotAngle = 2 * Math.atan2(sinHalf, deltaQuat.w > 0 ? deltaQuat.w : 0);

    const isDiscontinuity =
      dt > cfg.maxTrackDt ||
      posDist > cfg.maxPosJump ||
      rawSpeed > cfg.maxHeadSpeed ||
      rotAngle > cfg.maxAngleJump;

    prevPos.copy(headPos);
    prevQuat.copy(curQuat);

    if (isDiscontinuity) {
      filteredVel.set(0, 0, 0);
      filteredYawRate = 0;
      filteredSpeed = 0;
      hairVel.set(0, 0, 0);
      spinPair[1] = 0;
      worldWindVel.set(0, 0, 0);

      const decayDt = dt > cfg.maxResetDecayDt ? cfg.maxResetDecayDt : dt;
      stepSpringVec3(hairDisp, hairVel, 0, 0, 0, cfg.hairStiffness, cfg.hairDamping, decayDt);
      clampVec3WithVelProjection(hairDisp, hairVel, cfg.maxHairDisp, cfg.maxHairVel);
      if (
        hairDisp.lengthSq() < cfg.restEpsilon * cfg.restEpsilon &&
        hairVel.lengthSq() < cfg.restEpsilon * cfg.restEpsilon
      ) {
        hairDisp.set(0, 0, 0);
        hairVel.set(0, 0, 0);
      }

      stepSpringScalar(spinPair, 0, cfg.spinStiffness, cfg.spinDamping, decayDt);
      clampSpin();
      if (Math.abs(spinPair[0]) < cfg.restEpsilon && Math.abs(spinPair[1]) < cfg.restEpsilon) {
        spinPair[0] = 0;
        spinPair[1] = 0;
      }

      spinFlare *= Math.exp(-cfg.flareRate * decayDt);
      if (spinFlare < cfg.restEpsilon) spinFlare = 0;

      updateStageWind(stageWind, decayDt, false);
      return syncStateOut(true);
    }

    // Normal frame: band-limited velocity & acceleration using true dt.
    const invDt = 1 / dt;
    tmpRawVel.copy(tmpDisp).multiplyScalar(invDt);

    const velAlpha = 1 - Math.exp(-dt / cfg.velTau);
    const prevFx = filteredVel.x;
    const prevFy = filteredVel.y;
    const prevFz = filteredVel.z;
    filteredVel.x = prevFx + (tmpRawVel.x - prevFx) * velAlpha;
    filteredVel.y = prevFy + (tmpRawVel.y - prevFy) * velAlpha;
    filteredVel.z = prevFz + (tmpRawVel.z - prevFz) * velAlpha;

    tmpAccel.set(
      (filteredVel.x - prevFx) * invDt,
      (filteredVel.y - prevFy) * invDt,
      (filteredVel.z - prevFz) * invDt,
    );
    const accLenSq = tmpAccel.lengthSq();
    if (accLenSq > cfg.maxAccel * cfg.maxAccel) {
      tmpAccel.multiplyScalar(cfg.maxAccel / Math.sqrt(accLenSq));
    }

    const fSpeed = filteredVel.length();
    filteredSpeed += (fSpeed - filteredSpeed) * velAlpha;

    const rawYawRate = sinHalf > 1e-6 ? (rotAngle * invDt) * (deltaQuat.y / sinHalf) : 0;
    const clampedRawYaw = clamp(rawYawRate, -cfg.maxYawRate * 1.4, cfg.maxYawRate * 1.4);
    const yawAlpha = 1 - Math.exp(-dt / cfg.yawTau);
    filteredYawRate = clamp(
      filteredYawRate + (clampedRawYaw - filteredYawRate) * yawAlpha,
      -cfg.maxYawRate,
      cfg.maxYawRate,
    );

    // Keep existing inertial hair displacement world-aligned across sharp turns.
    if (sinHalf > 1e-6) {
      invDeltaQuat.copy(deltaQuat).invert();
      hairDisp.applyQuaternion(invDeltaQuat);
      hairVel.applyQuaternion(invDeltaQuat);
    }

    // Pure head-inertial local force (no ambient sine wind, no stage wind duplication).
    tmpLocalForce
      .copy(tmpAccel)
      .multiplyScalar(cfg.accelGain)
      .addScaledVector(filteredVel, cfg.velDragGain)
      .applyQuaternion(invCurQuat);
    const forceLenSq = tmpLocalForce.lengthSq();
    if (forceLenSq > cfg.maxHairDisp * cfg.maxHairDisp) {
      tmpLocalForce.multiplyScalar(cfg.maxHairDisp / Math.sqrt(forceLenSq));
    }

    stepSpringVec3(
      hairDisp,
      hairVel,
      tmpLocalForce.x,
      tmpLocalForce.y,
      tmpLocalForce.z,
      cfg.hairStiffness,
      cfg.hairDamping,
      dt,
    );
    clampVec3WithVelProjection(hairDisp, hairVel, cfg.maxHairDisp, cfg.maxHairVel);
    if (
      forceLenSq < cfg.restEpsilon * cfg.restEpsilon &&
      hairDisp.lengthSq() < cfg.restEpsilon * cfg.restEpsilon &&
      hairVel.lengthSq() < cfg.restEpsilon * cfg.restEpsilon
    ) {
      hairDisp.set(0, 0, 0);
      hairVel.set(0, 0, 0);
    }

    const targetLag = clamp(filteredYawRate * cfg.yawLagGain, -cfg.maxTargetLag, cfg.maxTargetLag);
    stepSpringScalar(spinPair, targetLag, cfg.spinStiffness, cfg.spinDamping, dt);
    clampSpin();
    if (
      Math.abs(targetLag) < cfg.restEpsilon &&
      Math.abs(spinPair[0]) < cfg.restEpsilon &&
      Math.abs(spinPair[1]) < cfg.restEpsilon
    ) {
      spinPair[0] = 0;
      spinPair[1] = 0;
    }

    const targetFlare = Math.min(
      cfg.maxSpinFlare,
      Math.abs(filteredYawRate) * cfg.yawFlareGain + filteredSpeed * cfg.speedFlareGain,
    );
    spinFlare += (targetFlare - spinFlare) * (1 - Math.exp(-cfg.flareRate * dt));
    spinFlare = clamp(spinFlare, 0, cfg.maxSpinFlare);
    if (targetFlare < cfg.restEpsilon && spinFlare < cfg.restEpsilon) {
      spinFlare = 0;
    }

    updateStageWind(stageWind, dt, false);
    return syncStateOut(false);
  };

  return {
    step,
    reset,
    state,
  };
}
