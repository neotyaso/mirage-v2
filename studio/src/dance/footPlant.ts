export interface FootAnchorLike {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface FootPlantOffset {
  readonly x: number;
  readonly z: number;
}

export interface FootPlantConfig {
  readonly maxOffset: number;
  readonly kneeRatio: number;
  readonly contactHeightFull: number;
  readonly contactHeightRelease: number;
  readonly liftFull: number;
  readonly liftRelease: number;
  readonly speedFull: number;
  readonly speedRelease: number;
  readonly yawRateFull: number;
  readonly yawRateRelease: number;
  readonly minFootLength: number;
  readonly velTau: number;
  readonly rootVelTau: number;
  readonly yawTau: number;
  readonly engageTau: number;
  readonly releaseTau: number;
  readonly lockEngageThreshold: number;
  readonly lockReleaseThreshold: number;
  readonly centerTau: number;
  readonly travelCenterTau: number;
  readonly travelSpeedLow: number;
  readonly travelSpeedHigh: number;
  readonly trackTau: number;
  readonly decayTau: number;
  readonly maxCorrectionSpeed: number;
  readonly maxDt: number;
  readonly maxRootJump: number;
  readonly maxRootJumpSpeed: number;
  readonly maxAnchorJump: number;
  readonly maxAnchorJumpSpeed: number;
}

export interface FootPlantState {
  readonly offsetX: number;
  readonly offsetZ: number;
  readonly weights: readonly number[];
  readonly locked: readonly boolean[];
  readonly initialized: boolean;
}

export interface FootPlantController {
  update(
    anchors: readonly FootAnchorLike[],
    rootX: number,
    rootZ: number,
    learnedLift: number,
    dt: number,
  ): FootPlantOffset;
  reset(): void;
  getState(): FootPlantState;
}

export const DEFAULT_FOOT_PLANT_CONFIG: FootPlantConfig = {
  maxOffset: 0.06,
  kneeRatio: 0.55,
  contactHeightFull: 0.012,
  contactHeightRelease: 0.032,
  liftFull: 0.003,
  liftRelease: 0.018,
  speedFull: 0.16,
  speedRelease: 0.36,
  yawRateFull: 1.3,
  yawRateRelease: 2.8,
  minFootLength: 0.03,
  velTau: 0.045,
  rootVelTau: 0.06,
  yawTau: 0.04,
  engageTau: 0.04,
  releaseTau: 0.028,
  lockEngageThreshold: 0.25,
  lockReleaseThreshold: 0.08,
  centerTau: 2.2,
  travelCenterTau: 0.26,
  travelSpeedLow: 0.32,
  travelSpeedHigh: 0.72,
  trackTau: 0.042,
  decayTau: 0.13,
  maxCorrectionSpeed: 0.48,
  maxDt: 0.2,
  maxRootJump: 0.18,
  maxRootJumpSpeed: 4.5,
  maxAnchorJump: 0.24,
  maxAnchorJumpSpeed: 6.5,
};

function smoothstep(x: number, edge0: number, edge1: number): number {
  if (x <= edge0) return 0;
  if (x >= edge1) return 1;
  const t = (x - edge0) / (edge1 - edge0);
  return t * t * (3 - 2 * t);
}

function wrapAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function expAlpha(dt: number, tau: number): number {
  return tau <= 0 ? 1 : 1 - Math.exp(-dt / tau);
}

function isValidAnchor(a: FootAnchorLike | undefined): boolean {
  return Boolean(a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z));
}

export function isFootPlantEnabled(search?: string): boolean {
  const query = search ?? (typeof globalThis.location?.search === "string" ? globalThis.location.search : "");
  return query ? new URLSearchParams(query).get("footPlant") === "1" : false;
}

export function createFootPlantController(overrides?: Partial<FootPlantConfig>): FootPlantController {
  const cfg: FootPlantConfig = { ...DEFAULT_FOOT_PLANT_CONFIG, ...overrides };
  const knee = cfg.maxOffset * cfg.kneeRatio;
  const span = Math.max(1e-6, cfg.maxOffset - knee);

  const prevAnchorX = new Float64Array(4);
  const prevAnchorZ = new Float64Array(4);
  const velX = new Float64Array(4);
  const velZ = new Float64Array(4);
  const weights = new Float64Array(4);
  const lockX = new Float64Array(4);
  const lockZ = new Float64Array(4);
  const locked = [false, false, false, false];
  const prevYaw = new Float64Array(2);
  const yawRate = new Float64Array(2);
  const hasYaw = [false, false];

  let initialized = false;
  let prevRootX = 0;
  let prevRootZ = 0;
  let rootVelX = 0;
  let rootVelZ = 0;
  let offsetX = 0;
  let offsetZ = 0;
  const out = { x: 0, z: 0 };

  function reset(): void {
    initialized = false;
    prevRootX = 0;
    prevRootZ = 0;
    rootVelX = 0;
    rootVelZ = 0;
    offsetX = 0;
    offsetZ = 0;
    out.x = 0;
    out.z = 0;
    prevAnchorX.fill(0);
    prevAnchorZ.fill(0);
    velX.fill(0);
    velZ.fill(0);
    weights.fill(0);
    lockX.fill(0);
    lockZ.fill(0);
    yawRate.fill(0);
    prevYaw.fill(0);
    for (let i = 0; i < 4; i++) locked[i] = false;
    hasYaw[0] = false;
    hasYaw[1] = false;
  }

  function captureBaseline(anchors: readonly FootAnchorLike[], rootX: number, rootZ: number): void {
    initialized = true;
    prevRootX = rootX;
    prevRootZ = rootZ;
    for (let i = 0; i < 4; i++) {
      prevAnchorX[i] = anchors[i].x;
      prevAnchorZ[i] = anchors[i].z;
    }
    for (let foot = 0; foot < 2; foot++) {
      const heel = anchors[foot * 2];
      const toe = anchors[foot * 2 + 1];
      const dx = toe.x - heel.x;
      const dz = toe.z - heel.z;
      if (Math.hypot(dx, dz) > cfg.minFootLength) {
        prevYaw[foot] = Math.atan2(dx, dz);
        hasYaw[foot] = true;
      } else {
        hasYaw[foot] = false;
      }
    }
  }

  function update(
    anchors: readonly FootAnchorLike[],
    rootX: number,
    rootZ: number,
    learnedLift: number,
    dt: number,
  ): FootPlantOffset {
    if (
      anchors.length !== 4 ||
      !Number.isFinite(rootX) ||
      !Number.isFinite(rootZ) ||
      !Number.isFinite(learnedLift) ||
      !isValidAnchor(anchors[0]) ||
      !isValidAnchor(anchors[1]) ||
      !isValidAnchor(anchors[2]) ||
      !isValidAnchor(anchors[3])
    ) {
      reset();
      return out;
    }

    if (!Number.isFinite(dt) || dt < 0 || dt > cfg.maxDt) {
      reset();
      captureBaseline(anchors, rootX, rootZ);
      return out;
    }

    if (!initialized) {
      captureBaseline(anchors, rootX, rootZ);
      return out;
    }

    if (dt < 1e-4) {
      return out;
    }

    const rootStep = Math.hypot(rootX - prevRootX, rootZ - prevRootZ);
    let maxAnchorStep = 0;
    for (let i = 0; i < 4; i++) {
      const s = Math.hypot(anchors[i].x - prevAnchorX[i], anchors[i].z - prevAnchorZ[i]);
      if (s > maxAnchorStep) maxAnchorStep = s;
    }
    if (
      rootStep > cfg.maxRootJump ||
      (rootStep > 0.05 && rootStep / dt > cfg.maxRootJumpSpeed) ||
      maxAnchorStep > cfg.maxAnchorJump ||
      (maxAnchorStep > 0.08 && maxAnchorStep / dt > cfg.maxAnchorJumpSpeed)
    ) {
      reset();
      captureBaseline(anchors, rootX, rootZ);
      return out;
    }

    const rootAlpha = expAlpha(dt, cfg.rootVelTau);
    rootVelX += ((rootX - prevRootX) / dt - rootVelX) * rootAlpha;
    rootVelZ += ((rootZ - prevRootZ) / dt - rootVelZ) * rootAlpha;
    const rootSpeed = Math.hypot(rootVelX, rootVelZ);
    prevRootX = rootX;
    prevRootZ = rootZ;

    const velAlpha = expAlpha(dt, cfg.velTau);
    const yawAlpha = expAlpha(dt, cfg.yawTau);
    for (let foot = 0; foot < 2; foot++) {
      const heel = anchors[foot * 2];
      const toe = anchors[foot * 2 + 1];
      const dx = toe.x - heel.x;
      const dz = toe.z - heel.z;
      if (Math.hypot(dx, dz) > cfg.minFootLength) {
        const yaw = Math.atan2(dx, dz);
        if (hasYaw[foot]) {
          const instRate = wrapAngle(yaw - prevYaw[foot]) / dt;
          yawRate[foot] += (instRate - yawRate[foot]) * yawAlpha;
        } else {
          yawRate[foot] = 0;
          hasYaw[foot] = true;
        }
        prevYaw[foot] = yaw;
      } else {
        yawRate[foot] *= 1 - yawAlpha;
        hasYaw[foot] = false;
      }
    }

    const airW = 1 - smoothstep(Math.max(0, learnedLift), cfg.liftFull, cfg.liftRelease);
    const travelFactor = smoothstep(rootSpeed, cfg.travelSpeedLow, cfg.travelSpeedHigh);
    const centerTauEff = cfg.centerTau + (cfg.travelCenterTau - cfg.centerTau) * travelFactor;
    const centerAlpha = expAlpha(dt, centerTauEff);

    let sumW = 0;
    let sumX = 0;
    let sumZ = 0;

    for (let i = 0; i < 4; i++) {
      const a = anchors[i];
      velX[i] += ((a.x - prevAnchorX[i]) / dt - velX[i]) * velAlpha;
      velZ[i] += ((a.z - prevAnchorZ[i]) / dt - velZ[i]) * velAlpha;
      prevAnchorX[i] = a.x;
      prevAnchorZ[i] = a.z;

      const speed = Math.hypot(velX[i], velZ[i]);
      const hW = 1 - smoothstep(Math.max(0, a.y), cfg.contactHeightFull, cfg.contactHeightRelease);
      const sW = 1 - smoothstep(speed, cfg.speedFull, cfg.speedRelease);
      const turnW = 1 - smoothstep(Math.abs(yawRate[i >> 1]), cfg.yawRateFull, cfg.yawRateRelease);
      const rawConf = hW * airW * sW * turnW;

      const wTau = rawConf > weights[i] ? cfg.engageTau : cfg.releaseTau;
      weights[i] += (rawConf - weights[i]) * expAlpha(dt, wTau);
      if (weights[i] < 1e-4) weights[i] = 0;

      if (!locked[i] && weights[i] >= cfg.lockEngageThreshold) {
        locked[i] = true;
        lockX[i] = a.x + offsetX;
        lockZ[i] = a.z + offsetZ;
      } else if (locked[i] && weights[i] < cfg.lockReleaseThreshold) {
        locked[i] = false;
      } else if (locked[i]) {
        lockX[i] += (a.x - lockX[i]) * centerAlpha;
        lockZ[i] += (a.z - lockZ[i]) * centerAlpha;
      }

      if (locked[i] && weights[i] > 0) {
        sumW += weights[i];
        sumX += weights[i] * (lockX[i] - a.x);
        sumZ += weights[i] * (lockZ[i] - a.z);
      }
    }

    const authority = Math.min(1, sumW);
    let desiredX = sumW > 1e-6 ? (sumX / sumW) * authority : 0;
    let desiredZ = sumW > 1e-6 ? (sumZ / sumW) * authority : 0;

    const desiredLen = Math.hypot(desiredX, desiredZ);
    if (desiredLen > knee) {
      const satLen = knee + span * Math.tanh((desiredLen - knee) / span);
      const scale = satLen / desiredLen;
      desiredX *= scale;
      desiredZ *= scale;
    }

    const tauOut = cfg.decayTau + (cfg.trackTau - cfg.decayTau) * authority;
    const beta = expAlpha(dt, tauOut);
    let stepX = (desiredX - offsetX) * beta;
    let stepZ = (desiredZ - offsetZ) * beta;

    const maxStep = cfg.maxCorrectionSpeed * dt;
    const stepLen = Math.hypot(stepX, stepZ);
    if (stepLen > maxStep && stepLen > 1e-9) {
      const scale = maxStep / stepLen;
      stepX *= scale;
      stepZ *= scale;
    }

    offsetX += stepX;
    offsetZ += stepZ;

    const outLen = Math.hypot(offsetX, offsetZ);
    if (outLen > cfg.maxOffset) {
      const scale = cfg.maxOffset / outLen;
      offsetX *= scale;
      offsetZ *= scale;
    } else if (authority === 0 && outLen < 1e-5) {
      offsetX = 0;
      offsetZ = 0;
    }

    out.x = offsetX;
    out.z = offsetZ;
    return out;
  }

  return {
    update,
    reset,
    getState: () => ({
      offsetX,
      offsetZ,
      weights: [weights[0], weights[1], weights[2], weights[3]],
      locked: [locked[0], locked[1], locked[2], locked[3]],
      initialized,
    }),
  };
}
