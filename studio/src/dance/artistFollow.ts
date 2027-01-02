import type * as THREE from "three";
import type { Direction } from "./direction";

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface MutableVec3Like {
  x: number;
  y: number;
  z: number;
  set(x: number, y: number, z: number): unknown;
}

export interface VeilGazeOutput {
  x: number;
  y: number;
  lower: number;
  smile: number;
  wink: number;
  lock: number;
  brow: number;
  focus: number;
  part: number;
}

export interface FabricChannelConfig {
  readonly omega: number;
  readonly zeta: number;
  readonly velTau: number;
  readonly inertiaGain: number;
  readonly windGain: number;
  readonly maxTarget: number;
  readonly maxDisplacement: number;
  readonly teleportDistance: number;
  readonly teleportMinDistance: number;
  readonly teleportSpeed: number;
}

export interface ArtistFollowConfig {
  readonly maxDt: number;
  readonly subStepHz: number;
  readonly frontFadeLow: number;
  readonly frontFadeHigh: number;
  readonly frontFadeInTau: number;
  readonly frontFadeOutTau: number;
  readonly safeFrontZ: number;
  readonly eyeAcquireStart: number;
  readonly eyeAcquireEnd: number;
  readonly neckAcquireStart: number;
  readonly neckAcquireEnd: number;
  readonly cutReleaseStart: number;
  readonly cutReleaseStrength: number;
  readonly cutCamJumpDist: number;
  readonly cutCamJumpSpeed: number;
  readonly cutDirJumpAngle: number;
  readonly eyeOmega: number;
  readonly eyeZeta: number;
  readonly maxEyeSpeedX: number;
  readonly maxEyeSpeedY: number;
  readonly maxEyeX: number;
  readonly maxEyeY: number;
  readonly neckOmega: number;
  readonly neckZeta: number;
  readonly releaseOmega: number;
  readonly releaseZeta: number;
  readonly maxNeckYawSpeed: number;
  readonly maxNeckPitchSpeed: number;
  readonly maxNeckYaw: number;
  readonly maxNeckPitch: number;
  readonly tiltOmega: number;
  readonly tiltZeta: number;
  readonly maxTiltSpeed: number;
  readonly shoulderOmega: number;
  readonly shoulderZeta: number;
  readonly maxShoulderSpeed: number;
  readonly hem: FabricChannelConfig;
  readonly sleeve: FabricChannelConfig;
}

export interface GazePoseResult {
  yaw: number;
  pitch: number;
  tilt: number;
  shoulder: number;
  frontFade: number;
  eyeAcquire: number;
  neckAcquire: number;
  gaze: VeilGazeOutput | undefined;
}

export interface ArtistFollowController {
  updateFabric(
    dt: number,
    hipsPos: Vec3Like | undefined,
    leftHandPos: Vec3Like | undefined,
    rightHandPos: Vec3Like | undefined,
    wind: Vec3Like,
    enabled: boolean,
    out: readonly (THREE.Vector3 | MutableVec3Like | undefined)[],
  ): void;
  updateGaze(
    dt: number,
    beat: number,
    localDir: Vec3Like,
    cameraPos: Vec3Like,
    headPos: Vec3Like,
    cue?: Direction,
  ): GazePoseResult;
  resetGaze(): void;
  resetFabric(out?: readonly (THREE.Vector3 | MutableVec3Like | undefined)[]): void;
  reset(out?: readonly (THREE.Vector3 | MutableVec3Like | undefined)[]): void;
}

export const DEFAULT_ARTIST_FOLLOW_CONFIG: ArtistFollowConfig = {
  maxDt: 0.12,
  subStepHz: 120,
  frontFadeLow: 0.14,
  frontFadeHigh: 0.72,
  frontFadeInTau: 0.15,
  frontFadeOutTau: 0.08,
  safeFrontZ: 0.18,
  eyeAcquireStart: 0.015,
  eyeAcquireEnd: 0.16,
  neckAcquireStart: 0.085,
  neckAcquireEnd: 0.36,
  cutReleaseStart: 0.76,
  cutReleaseStrength: 0.45,
  cutCamJumpDist: 0.65,
  cutCamJumpSpeed: 12.0,
  cutDirJumpAngle: 0.55,
  eyeOmega: 15.5,
  eyeZeta: 1.0,
  maxEyeSpeedX: 2.8,
  maxEyeSpeedY: 2.1,
  maxEyeX: 0.26,
  maxEyeY: 0.2,
  neckOmega: 7.4,
  neckZeta: 1.02,
  releaseOmega: 6.2,
  releaseZeta: 1.05,
  maxNeckYawSpeed: 1.75,
  maxNeckPitchSpeed: 1.25,
  maxNeckYaw: 0.48,
  maxNeckPitch: 0.31,
  tiltOmega: 6.2,
  tiltZeta: 1.05,
  maxTiltSpeed: 0.9,
  shoulderOmega: 4.6,
  shoulderZeta: 1.08,
  maxShoulderSpeed: 0.55,
  hem: {
    omega: 15.5,
    zeta: 0.86,
    velTau: 0.032,
    inertiaGain: -0.0095,
    windGain: 0.15,
    maxTarget: 0.016,
    maxDisplacement: 0.019,
    teleportDistance: 0.28,
    teleportMinDistance: 0.07,
    teleportSpeed: 9.0,
  },
  sleeve: {
    omega: 18.5,
    zeta: 0.9,
    velTau: 0.026,
    inertiaGain: -0.0085,
    windGain: 0.15,
    maxTarget: 0.016,
    maxDisplacement: 0.019,
    teleportDistance: 0.3,
    teleportMinDistance: 0.08,
    teleportSpeed: 12.0,
  },
};

export function isArtistFollowEnabled(search?: string): boolean {
  const query = search ?? (typeof globalThis.location?.search === "string" ? globalThis.location.search : "");
  return query ? new URLSearchParams(query).get("artistFollow") === "1" : false;
}

export function createReducedMotionChecker(): () => boolean {
  const query = typeof globalThis.matchMedia === "function"
    ? globalThis.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
  return () => Boolean(query?.matches);
}

export function isReducedMotionPreferred(): boolean {
  return typeof globalThis.matchMedia === "function"
    && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function clamp(x: number, min: number, max: number): number {
  return x < min ? min : x > max ? max : x;
}

function smoothstep(x: number, edge0: number, edge1: number): number {
  if (x <= edge0) return 0;
  if (x >= edge1) return 1;
  const t = (x - edge0) / (edge1 - edge0);
  return t * t * (3 - 2 * t);
}

function expAlpha(dt: number, tau: number): number {
  return tau <= 0 ? 1 : 1 - Math.exp(-dt / tau);
}

function isFiniteVec3(v: Vec3Like | undefined): v is Vec3Like {
  return Boolean(v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
}

interface Spring1DState {
  value: number;
  velocity: number;
}

// Exact analytical damped spring update with bounded velocity and range.
// Operates in-place without allocations and remains unconditionally stable.
function stepSpring1D(
  state: Spring1DState,
  target: number,
  h: number,
  omega: number,
  zeta: number,
  maxSpeed: number,
  minVal: number,
  maxVal: number,
): void {
  const d0 = state.value - target;
  const v0 = clamp(state.velocity, -maxSpeed, maxSpeed);
  let nextD: number;
  let nextV: number;

  if (Math.abs(zeta - 1) < 1e-4) {
    const e = Math.exp(-omega * h);
    const k = v0 + omega * d0;
    nextD = e * (d0 + k * h);
    nextV = e * (v0 - omega * k * h);
  } else if (zeta < 1) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-zeta * omega * h);
    const c = Math.cos(wd * h);
    const s = Math.sin(wd * h);
    const b = (v0 + zeta * omega * d0) / wd;
    nextD = e * (d0 * c + b * s);
    nextV = e * ((b * wd - d0 * zeta * omega) * c - (d0 * wd + b * zeta * omega) * s);
  } else {
    const g = omega * Math.sqrt(zeta * zeta - 1);
    const r1 = -zeta * omega + g;
    const r2 = -zeta * omega - g;
    const c1 = (v0 - r2 * d0) / (2 * g);
    const c2 = d0 - c1;
    const e1 = Math.exp(r1 * h);
    const e2 = Math.exp(r2 * h);
    nextD = c1 * e1 + c2 * e2;
    nextV = c1 * r1 * e1 + c2 * r2 * e2;
  }

  let nextVal = target + nextD;
  const maxStep = maxSpeed * h;
  const delta = nextVal - state.value;
  if (delta > maxStep) {
    nextVal = state.value + maxStep;
    nextV = Math.min(nextV, maxSpeed);
  } else if (delta < -maxStep) {
    nextVal = state.value - maxStep;
    nextV = Math.max(nextV, -maxSpeed);
  }

  nextV = clamp(nextV, -maxSpeed, maxSpeed);

  if (nextVal > maxVal) {
    nextVal = maxVal;
    if (nextV > 0) nextV = 0;
  } else if (nextVal < minVal) {
    nextVal = minVal;
    if (nextV < 0) nextV = 0;
  }

  if (Math.abs(nextVal) < 1e-7 && Math.abs(nextV) < 1e-6 && Math.abs(target) < 1e-7) {
    nextVal = 0;
    nextV = 0;
  }

  state.value = nextVal;
  state.velocity = nextV;
}

interface FabricChannelState {
  ready: boolean;
  prevX: number;
  prevY: number;
  prevZ: number;
  velX: number;
  velY: number;
  velZ: number;
  dispX: number;
  dispY: number;
  dispZ: number;
  springVx: number;
  springVy: number;
  springVz: number;
}

function createFabricChannelState(): FabricChannelState {
  return {
    ready: false,
    prevX: 0,
    prevY: 0,
    prevZ: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    dispX: 0,
    dispY: 0,
    dispZ: 0,
    springVx: 0,
    springVy: 0,
    springVz: 0,
  };
}

function resetFabricChannel(ch: FabricChannelState, out?: THREE.Vector3 | MutableVec3Like): void {
  ch.ready = false;
  ch.prevX = 0;
  ch.prevY = 0;
  ch.prevZ = 0;
  ch.velX = 0;
  ch.velY = 0;
  ch.velZ = 0;
  ch.dispX = 0;
  ch.dispY = 0;
  ch.dispZ = 0;
  ch.springVx = 0;
  ch.springVy = 0;
  ch.springVz = 0;
  if (out) out.set(0, 0, 0);
}

function stepFabricChannel(
  ch: FabricChannelState,
  cfg: FabricChannelConfig,
  maxDt: number,
  subStepHz: number,
  dt: number,
  pos: Vec3Like | undefined,
  wind: Vec3Like,
  enabled: boolean,
  out?: THREE.Vector3 | MutableVec3Like,
): void {
  if (!enabled || !isFiniteVec3(pos) || !isFiniteVec3(wind) || !Number.isFinite(dt) || dt < 0 || dt > maxDt) {
    resetFabricChannel(ch, out);
    return;
  }

  if (dt === 0) {
    if (!ch.ready) {
      ch.prevX = pos.x;
      ch.prevY = pos.y;
      ch.prevZ = pos.z;
      ch.ready = true;
    }
    if (out) out.set(ch.dispX, ch.dispY, ch.dispZ);
    return;
  }

  let rawVx = 0;
  let rawVy = 0;
  let rawVz = 0;

  if (!ch.ready) {
    ch.prevX = pos.x;
    ch.prevY = pos.y;
    ch.prevZ = pos.z;
    ch.ready = true;
  } else {
    const dx = pos.x - ch.prevX;
    const dy = pos.y - ch.prevY;
    const dz = pos.z - ch.prevZ;
    ch.prevX = pos.x;
    ch.prevY = pos.y;
    ch.prevZ = pos.z;

    const dist = Math.hypot(dx, dy, dz);
    const speed = dist / dt;
    if (
      dist > cfg.teleportDistance
      || (dist > cfg.teleportMinDistance && speed > cfg.teleportSpeed)
    ) {
      ch.velX = 0;
      ch.velY = 0;
      ch.velZ = 0;
      ch.dispX = 0;
      ch.dispY = 0;
      ch.dispZ = 0;
      ch.springVx = 0;
      ch.springVy = 0;
      ch.springVz = 0;
      if (out) out.set(0, 0, 0);
      return;
    }
    rawVx = dx / dt;
    rawVy = dy / dt;
    rawVz = dz / dt;
  }

  const steps = Math.max(1, Math.ceil(dt * subStepHz - 1e-6));
  const h = dt / steps;
  const velAlpha = expAlpha(h, cfg.velTau);

  // Precompute exact analytical underdamped/critical spring coefficients once per frame.
  const omega = cfg.omega;
  const zeta = cfg.zeta;
  const critical = Math.abs(zeta - 1) < 1e-4;
  const under = zeta < 1 && !critical;
  const wd = under ? omega * Math.sqrt(1 - zeta * zeta) : 0;
  const decay = Math.exp(-zeta * omega * h);
  const cosH = under ? Math.cos(wd * h) : 0;
  const sinH = under ? Math.sin(wd * h) : 0;
  const overG = !under && !critical ? omega * Math.sqrt(zeta * zeta - 1) : 0;
  const r1 = -zeta * omega + overG;
  const r2 = -zeta * omega - overG;
  const e1 = !under && !critical ? Math.exp(r1 * h) : 0;
  const e2 = !under && !critical ? Math.exp(r2 * h) : 0;

  const windTx = wind.x * cfg.windGain;
  const windTy = wind.y * cfg.windGain;
  const windTz = wind.z * cfg.windGain;

  for (let i = 0; i < steps; i++) {
    ch.velX += (rawVx - ch.velX) * velAlpha;
    ch.velY += (rawVy - ch.velY) * velAlpha;
    ch.velZ += (rawVz - ch.velZ) * velAlpha;

    let tx = ch.velX * cfg.inertiaGain + windTx;
    let ty = ch.velY * cfg.inertiaGain + windTy;
    let tz = ch.velZ * cfg.inertiaGain + windTz;
    const tMag = Math.hypot(tx, ty, tz);
    if (tMag > cfg.maxTarget) {
      const s = cfg.maxTarget / tMag;
      tx *= s;
      ty *= s;
      tz *= s;
    }

    const dx0 = ch.dispX - tx;
    const dy0 = ch.dispY - ty;
    const dz0 = ch.dispZ - tz;

    if (under) {
      const bx = (ch.springVx + zeta * omega * dx0) / wd;
      const by = (ch.springVy + zeta * omega * dy0) / wd;
      const bz = (ch.springVz + zeta * omega * dz0) / wd;
      ch.dispX = tx + decay * (dx0 * cosH + bx * sinH);
      ch.dispY = ty + decay * (dy0 * cosH + by * sinH);
      ch.dispZ = tz + decay * (dz0 * cosH + bz * sinH);
      ch.springVx = decay * ((bx * wd - dx0 * zeta * omega) * cosH - (dx0 * wd + bx * zeta * omega) * sinH);
      ch.springVy = decay * ((by * wd - dy0 * zeta * omega) * cosH - (dy0 * wd + by * zeta * omega) * sinH);
      ch.springVz = decay * ((bz * wd - dz0 * zeta * omega) * cosH - (dz0 * wd + bz * zeta * omega) * sinH);
    } else if (critical) {
      const kx = ch.springVx + omega * dx0;
      const ky = ch.springVy + omega * dy0;
      const kz = ch.springVz + omega * dz0;
      ch.dispX = tx + decay * (dx0 + kx * h);
      ch.dispY = ty + decay * (dy0 + ky * h);
      ch.dispZ = tz + decay * (dz0 + kz * h);
      ch.springVx = decay * (ch.springVx - omega * kx * h);
      ch.springVy = decay * (ch.springVy - omega * ky * h);
      ch.springVz = decay * (ch.springVz - omega * kz * h);
    } else {
      const c1x = (ch.springVx - r2 * dx0) / (2 * overG);
      const c2x = dx0 - c1x;
      const c1y = (ch.springVy - r2 * dy0) / (2 * overG);
      const c2y = dy0 - c1y;
      const c1z = (ch.springVz - r2 * dz0) / (2 * overG);
      const c2z = dz0 - c1z;
      ch.dispX = tx + c1x * e1 + c2x * e2;
      ch.dispY = ty + c1y * e1 + c2y * e2;
      ch.dispZ = tz + c1z * e1 + c2z * e2;
      ch.springVx = c1x * r1 * e1 + c2x * r2 * e2;
      ch.springVy = c1y * r1 * e1 + c2y * r2 * e2;
      ch.springVz = c1z * r1 * e1 + c2z * r2 * e2;
    }

    const dMag = Math.hypot(ch.dispX, ch.dispY, ch.dispZ);
    if (dMag > cfg.maxDisplacement) {
      const nx = ch.dispX / dMag;
      const ny = ch.dispY / dMag;
      const nz = ch.dispZ / dMag;
      ch.dispX = nx * cfg.maxDisplacement;
      ch.dispY = ny * cfg.maxDisplacement;
      ch.dispZ = nz * cfg.maxDisplacement;
      const vr = ch.springVx * nx + ch.springVy * ny + ch.springVz * nz;
      if (vr > 0) {
        ch.springVx -= nx * vr;
        ch.springVy -= ny * vr;
        ch.springVz -= nz * vr;
      }
    }
  }

  if (
    Math.hypot(ch.dispX, ch.dispY, ch.dispZ) < 1e-7
    && Math.hypot(ch.springVx, ch.springVy, ch.springVz) < 1e-6
    && Math.hypot(ch.velX, ch.velY, ch.velZ) < 1e-5
    && Math.hypot(windTx, windTy, windTz) < 1e-7
  ) {
    ch.dispX = 0;
    ch.dispY = 0;
    ch.dispZ = 0;
    ch.springVx = 0;
    ch.springVy = 0;
    ch.springVz = 0;
  }

  if (out) out.set(ch.dispX, ch.dispY, ch.dispZ);
}

export function createArtistFollowController(
  overrides?: Partial<Omit<ArtistFollowConfig, "hem" | "sleeve">> & {
    hem?: Partial<FabricChannelConfig>;
    sleeve?: Partial<FabricChannelConfig>;
  },
): ArtistFollowController {
  const cfg: ArtistFollowConfig = {
    ...DEFAULT_ARTIST_FOLLOW_CONFIG,
    ...overrides,
    hem: { ...DEFAULT_ARTIST_FOLLOW_CONFIG.hem, ...overrides?.hem },
    sleeve: { ...DEFAULT_ARTIST_FOLLOW_CONFIG.sleeve, ...overrides?.sleeve },
  };

  const hemChannel = createFabricChannelState();
  const leftSleeveChannel = createFabricChannelState();
  const rightSleeveChannel = createFabricChannelState();

  const yawSpring: Spring1DState = { value: 0, velocity: 0 };
  const pitchSpring: Spring1DState = { value: 0, velocity: 0 };
  const tiltSpring: Spring1DState = { value: 0, velocity: 0 };
  const shoulderSpring: Spring1DState = { value: 0, velocity: 0 };
  const eyeXSpring: Spring1DState = { value: 0, velocity: 0 };
  const eyeYSpring: Spring1DState = { value: 0, velocity: 0 };

  let initialized = false;
  let frontFade = 0;
  let cutAge = 0;
  let prevCueIndex: number | undefined;
  let prevLook: Direction["look"] | undefined;
  let prevActing: Direction["acting"] | undefined;
  let prevProgress = 0;
  let prevCamX = 0;
  let prevCamY = 0;
  let prevCamZ = 0;
  let prevDirX = 0;
  let prevDirY = 0;
  let prevDirZ = 1;

  const gazeOut: VeilGazeOutput = {
    x: 0,
    y: 0,
    lower: 0,
    smile: 0,
    wink: 0,
    lock: 0,
    brow: 0,
    focus: 0,
    part: 0,
  };

  const poseOut: GazePoseResult = {
    yaw: 0,
    pitch: 0,
    tilt: 0,
    shoulder: 0,
    frontFade: 0,
    eyeAcquire: 0,
    neckAcquire: 0,
    gaze: undefined,
  };

  function resetGaze(): void {
    initialized = false;
    frontFade = 0;
    cutAge = 0;
    prevCueIndex = undefined;
    prevLook = undefined;
    prevActing = undefined;
    prevProgress = 0;
    prevCamX = 0;
    prevCamY = 0;
    prevCamZ = 0;
    prevDirX = 0;
    prevDirY = 0;
    prevDirZ = 1;
    yawSpring.value = 0;
    yawSpring.velocity = 0;
    pitchSpring.value = 0;
    pitchSpring.velocity = 0;
    tiltSpring.value = 0;
    tiltSpring.velocity = 0;
    shoulderSpring.value = 0;
    shoulderSpring.velocity = 0;
    eyeXSpring.value = 0;
    eyeXSpring.velocity = 0;
    eyeYSpring.value = 0;
    eyeYSpring.velocity = 0;
    poseOut.yaw = 0;
    poseOut.pitch = 0;
    poseOut.tilt = 0;
    poseOut.shoulder = 0;
    poseOut.frontFade = 0;
    poseOut.eyeAcquire = 0;
    poseOut.neckAcquire = 0;
    poseOut.gaze = undefined;
  }

  function resetFabric(out?: readonly (THREE.Vector3 | MutableVec3Like | undefined)[]): void {
    resetFabricChannel(hemChannel, out?.[0]);
    resetFabricChannel(leftSleeveChannel, out?.[1]);
    resetFabricChannel(rightSleeveChannel, out?.[2]);
  }

  function reset(out?: readonly (THREE.Vector3 | MutableVec3Like | undefined)[]): void {
    resetGaze();
    resetFabric(out);
  }

  function updateFabric(
    dt: number,
    hipsPos: Vec3Like | undefined,
    leftHandPos: Vec3Like | undefined,
    rightHandPos: Vec3Like | undefined,
    wind: Vec3Like,
    enabled: boolean,
    out: readonly (THREE.Vector3 | MutableVec3Like | undefined)[],
  ): void {
    stepFabricChannel(hemChannel, cfg.hem, cfg.maxDt, cfg.subStepHz, dt, hipsPos, wind, enabled, out[0]);
    stepFabricChannel(leftSleeveChannel, cfg.sleeve, cfg.maxDt, cfg.subStepHz, dt, leftHandPos, wind, enabled, out[1]);
    stepFabricChannel(rightSleeveChannel, cfg.sleeve, cfg.maxDt, cfg.subStepHz, dt, rightHandPos, wind, enabled, out[2]);
  }

  function updateGaze(
    dt: number,
    beat: number,
    localDir: Vec3Like,
    cameraPos: Vec3Like,
    headPos: Vec3Like,
    cue?: Direction,
  ): GazePoseResult {
    if (
      !cue
      || !Number.isFinite(dt)
      || dt < 0
      || dt > cfg.maxDt
      || !isFiniteVec3(localDir)
      || !isFiniteVec3(cameraPos)
      || !isFiniteVec3(headPos)
    ) {
      resetGaze();
      return poseOut;
    }

    const u = Number.isFinite(cue.progress) ? clamp(cue.progress, 0, 1) : 0;
    const safeBeat = Number.isFinite(beat) ? beat : 0;
    const reveal = cue.acting === "reveal";
    const wink = cue.acting === "wink";
    const wistful = cue.acting === "wistful";
    const resolve = cue.acting === "resolve";
    const farewell = cue.acting === "farewell";

    const envelope = smoothstep(u, 0.06, 0.43) * (1 - smoothstep(u, 0.81, 1));
    const farewellRelease = farewell ? smoothstep(u, 0.72, 0.99) : 0;
    const hit = cue.poseAt === undefined ? 0 : 1 - smoothstep(Math.abs(u - cue.poseAt), 0.06, 0.24);
    const poseGate = cue.poseAt === undefined ? 1 : 0.42 + 0.58 * hit;

    // World camera direction relative to head (used for cut jump detection).
    let dirX = cameraPos.x - headPos.x;
    let dirY = cameraPos.y - headPos.y;
    let dirZ = cameraPos.z - headPos.z;
    const dirLen = Math.hypot(dirX, dirY, dirZ);
    if (dirLen > 1e-6) {
      dirX /= dirLen;
      dirY /= dirLen;
      dirZ /= dirLen;
    } else {
      dirX = 0;
      dirY = 0;
      dirZ = 1;
    }

    const rawFront = cue.look ? smoothstep(localDir.z, cfg.frontFadeLow, cfg.frontFadeHigh) : 0;

    if (dt === 0) {
      if (!initialized) {
        initialized = true;
        frontFade = rawFront;
        prevCueIndex = cue.index;
        prevLook = cue.look;
        prevActing = cue.acting;
        prevProgress = u;
        prevCamX = cameraPos.x;
        prevCamY = cameraPos.y;
        prevCamZ = cameraPos.z;
        prevDirX = dirX;
        prevDirY = dirY;
        prevDirZ = dirZ;
      }
      poseOut.yaw = yawSpring.value;
      poseOut.pitch = pitchSpring.value;
      poseOut.tilt = tiltSpring.value;
      poseOut.shoulder = shoulderSpring.value;
      poseOut.frontFade = frontFade;
      poseOut.eyeAcquire = smoothstep(cutAge, cfg.eyeAcquireStart, cfg.eyeAcquireEnd);
      poseOut.neckAcquire = smoothstep(cutAge, cfg.neckAcquireStart, cfg.neckAcquireEnd);
      poseOut.gaze = cue.look ? gazeOut : undefined;
      return poseOut;
    }

    let isCut = false;
    if (!initialized) {
      initialized = true;
      isCut = true;
      // Start frontFade at 0 on initial lens cut so acquisition builds smoothly.
      frontFade = cue.look === "lens" ? 0 : rawFront;
    } else {
      const camJump = Math.hypot(
        cameraPos.x - prevCamX,
        cameraPos.y - prevCamY,
        cameraPos.z - prevCamZ,
      );
      const dot = clamp(dirX * prevDirX + dirY * prevDirY + dirZ * prevDirZ, -1, 1);
      const dirAngle = Math.acos(dot);
      const indexChanged = cue.index !== undefined && prevCueIndex !== undefined && cue.index !== prevCueIndex;
      const modeChanged = cue.look !== prevLook || cue.acting !== prevActing;
      const progressRewound = u < prevProgress - 0.2;
      const cameraCut = (camJump > cfg.cutCamJumpDist && camJump / dt > cfg.cutCamJumpSpeed)
        || dirAngle > cfg.cutDirJumpAngle;
      isCut = indexChanged || modeChanged || progressRewound || cameraCut;
    }

    prevCueIndex = cue.index;
    prevLook = cue.look;
    prevActing = cue.acting;
    prevProgress = u;
    prevCamX = cameraPos.x;
    prevCamY = cameraPos.y;
    prevCamZ = cameraPos.z;
    prevDirX = dirX;
    prevDirY = dirY;
    prevDirZ = dirZ;

    if (isCut) {
      cutAge = 0;
    }

    // Smoothly attenuate lens tracking near cut tail (except when a pose hit sits at the tail).
    const tailRelease = cue.look && (cue.poseAt === undefined || cue.poseAt < 0.78)
      ? smoothstep(u, cfg.cutReleaseStart, 1)
      : 0;
    const releaseFactor = (1 - cfg.cutReleaseStrength * tailRelease) * (1 - 0.35 * farewellRelease);

    const away = 1 - smoothstep(u, 0.08, wistful ? 0.58 : 0.42);
    const eyesAway = 1 - smoothstep(u, 0.07, wistful ? 0.39 : 0.26);
    const sideOffset = cue.look === "side" ? -0.27 * away : 0;
    const downOffset = (cue.look === "down" ? -0.22 * away : 0) - 0.18 * farewellRelease;
    const glanceOffset = cue.look === "side" ? -0.4 * eyesAway : 0;
    const loweredOffset = (cue.look === "down" ? -0.34 * eyesAway : 0) - 0.27 * farewellRelease;
    const angle = wistful ? 0.117 : wink ? 0.094 : resolve ? -0.039 : -0.083;
    const winkWeight = wink ? smoothstep(u, 0.42, 0.49) * (1 - smoothstep(u, 0.52, 0.64)) : 0;
    const winkCalm = 1 - 0.65 * winkWeight;
    const microSaccade = 0.011 * winkCalm * Math.sin(safeBeat * 3.1);

    // Clamp Z >= safeFrontZ before atan2 so rear-facing turns never flip +/-PI.
    const safeYaw = Math.atan2(localDir.x, Math.max(localDir.z, cfg.safeFrontZ));
    const safePitch = Math.asin(clamp(localDir.y, -1, 1));

    const steps = Math.max(1, Math.ceil(dt * cfg.subStepHz - 1e-6));
    const h = dt / steps;
    const neckOmega = cue.look ? cfg.neckOmega : cfg.releaseOmega;
    const neckZeta = cue.look ? cfg.neckZeta : cfg.releaseZeta;

    let eyeAcquire = 0;
    let neckAcquire = 0;

    for (let i = 0; i < steps; i++) {
      cutAge += h;

      const fadeTau = rawFront >= frontFade ? cfg.frontFadeInTau : cfg.frontFadeOutTau;
      frontFade += (rawFront - frontFade) * expAlpha(h, fadeTau);
      if (frontFade < 1e-6 && rawFront === 0) frontFade = 0;

      eyeAcquire = cue.look ? smoothstep(cutAge, cfg.eyeAcquireStart, cfg.eyeAcquireEnd) : 0;
      neckAcquire = cue.look ? smoothstep(cutAge, cfg.neckAcquireStart, cfg.neckAcquireEnd) : 0;

      const engage = cue.look ? frontFade * poseGate : 0;
      const headGate = engage * releaseFactor;

      const targetYaw = headGate * clamp(0.79 * safeYaw * neckAcquire + sideOffset, -cfg.maxNeckYaw, cfg.maxNeckYaw);
      const targetPitch = headGate * clamp(0.79 * safePitch * neckAcquire + downOffset, -cfg.maxNeckPitch, cfg.maxNeckPitch);
      const targetTilt = engage * angle * envelope * neckAcquire;

      stepSpring1D(
        yawSpring,
        targetYaw,
        h,
        neckOmega,
        neckZeta,
        cfg.maxNeckYawSpeed,
        -cfg.maxNeckYaw,
        cfg.maxNeckYaw,
      );
      stepSpring1D(
        pitchSpring,
        targetPitch,
        h,
        neckOmega,
        neckZeta,
        cfg.maxNeckPitchSpeed,
        -cfg.maxNeckPitch,
        cfg.maxNeckPitch,
      );
      stepSpring1D(
        tiltSpring,
        targetTilt,
        h,
        cfg.tiltOmega,
        cfg.tiltZeta,
        cfg.maxTiltSpeed,
        -0.25,
        0.25,
      );
      stepSpring1D(
        shoulderSpring,
        -0.34 * tiltSpring.value,
        h,
        cfg.shoulderOmega,
        cfg.shoulderZeta,
        cfg.maxShoulderSpeed,
        -0.15,
        0.15,
      );

      // Restrained eye lead over neck: eyes acquire first and settle back as neck catches up.
      const targetEyeX = headGate
        * clamp((safeYaw - yawSpring.value) * eyeAcquire + glanceOffset + microSaccade * eyeAcquire, -cfg.maxEyeX, cfg.maxEyeX);
      const targetEyeY = headGate
        * clamp((safePitch - pitchSpring.value) * eyeAcquire + loweredOffset, -cfg.maxEyeY, cfg.maxEyeY);

      stepSpring1D(
        eyeXSpring,
        targetEyeX,
        h,
        cfg.eyeOmega,
        cfg.eyeZeta,
        cfg.maxEyeSpeedX,
        -cfg.maxEyeX,
        cfg.maxEyeX,
      );
      stepSpring1D(
        eyeYSpring,
        targetEyeY,
        h,
        cfg.eyeOmega,
        cfg.eyeZeta,
        cfg.maxEyeSpeedY,
        -cfg.maxEyeY,
        cfg.maxEyeY,
      );
    }

    poseOut.yaw = yawSpring.value;
    poseOut.pitch = pitchSpring.value;
    poseOut.tilt = tiltSpring.value;
    poseOut.shoulder = shoulderSpring.value;
    poseOut.frontFade = frontFade;
    poseOut.eyeAcquire = eyeAcquire;
    poseOut.neckAcquire = neckAcquire;

    if (!cue.look) {
      poseOut.gaze = undefined;
      return poseOut;
    }

    const baseLock = Math.max(hit, smoothstep(u, 0.35, 0.6) * (1 - smoothstep(u, 0.75, 0.96)));
    const blink = (1 - hit) * smoothstep(u, 0.09, 0.108) * (1 - smoothstep(u, 0.108, 0.15));
    const smile = smoothstep(u, wink ? 0.12 : 0.31, wink ? 0.5 : 0.65)
      * (cue.smile ?? 0) * (1 - 0.48 * farewellRelease) * (resolve ? 1 - smoothstep(u, 0.66, 0.9) : 1);

    gazeOut.x = eyeXSpring.value;
    gazeOut.y = eyeYSpring.value;
    gazeOut.lower = Math.max(-downOffset * 1.6, reveal || resolve ? 0.51 * blink : 0);
    gazeOut.smile = smile;
    gazeOut.wink = winkWeight;
    gazeOut.lock = baseLock * frontFade;
    gazeOut.brow = wistful ? -0.48 * envelope : (wink ? 0.59 : 0.26) * envelope;
    gazeOut.focus = resolve ? smoothstep(u, 0.48, 0.84) : 0;
    gazeOut.part = (reveal || wistful ? 0.12 : 0.045) * Math.sin(Math.PI * u);

    poseOut.gaze = gazeOut;
    return poseOut;
  }

  return {
    updateFabric,
    updateGaze,
    resetGaze,
    resetFabric,
    reset,
  };
}
