import { createLiveRig, liveUniforms } from "./liveRig";
import * as THREE from "three";
import type { Direction } from "./direction";
import {
  createLightingScratch,
  defaultLanePoints,
  evaluateVeilLightingInto,
  laneIndex,
  type Lane,
  type LanePoint,
  type LightingPattern,
  type Side,
} from "./lightingPatterns";
import {
  createEncoreScratch,
  evaluateEncoreLightingInto,
  isEncoreLightingEnabled,
  readReducedMotionQuery,
  resetEncoreState,
} from "./encoreLighting";

const smoothstep = THREE.MathUtils.smoothstep;
const clamp = THREE.MathUtils.clamp;
const gels = {
  silk: new THREE.Color(0xff9162), pearl: new THREE.Color(0xffe9d3),
  gold: new THREE.Color(0xffc877), rouge: new THREE.Color(0xff5746), dusk: new THREE.Color(0x928cff),
};

export type VeilConcertOptions = {
  encore?: boolean;
};

// The first pair follows the real spotlights. Two narrow pairs share the
// haze and lacquer shaders without adding more lights to every GLB material.
export function createVeilConcert(options?: VeilConcertOptions) {
  const wash = new THREE.Vector4(0, 0, 0, 0); // horizontal aim, fan width, brightness, backdrop dimmer
  const tint = new THREE.Color(0xffc877);
  const landingZ = { value: -1.18 };
  const laneInner = new THREE.Vector4(0, 0, 0, 0); // (leftDx, leftDz, rightDx, rightDz) for lane -1
  const laneCenter = new THREE.Vector4(0, 0, 0, 0); // (leftDx, leftDz, rightDx, rightDz) for lane 0
  const laneOuter = new THREE.Vector4(0, 0, 0, 0); // (leftDx, leftDz, rightDx, rightDz) for lane +1
  const live = createLiveRig();
  const uniforms = {
    ...live.uniforms,
    landingZ,
    wash: { value: wash },
    gel: { value: tint },
    laneInner: { value: laneInner },
    laneCenter: { value: laneCenter },
    laneOuter: { value: laneOuter },
  };
  const rest = defaultLanePoints();
  const lanes = defaultLanePoints();
  const lightingScratch = createLightingScratch();
  const encoreOptIn = options?.encore ?? isEncoreLightingEnabled();
  const encoreScratch = encoreOptIn ? createEncoreScratch() : null;
  const encoreColor = encoreOptIn ? new THREE.Color(0xffc877) : null;
  const reducedMotionQuery = encoreOptIn && options?.encore === undefined ? readReducedMotionQuery() : null;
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
    uniforms, wash, tint, live,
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
      live.update(dt, beat, cue?.live);
      if (!cue) {
        landingZ.value = -1.18;
        wash.set(0, 0, 0, 0);
        laneInner.set(0, 0, 0, 0);
        laneCenter.set(0, 0, 0, 0);
        laneOuter.set(0, 0, 0, 0);
        tint.copy(gels.silk);
        for (let i = 0; i < lanes.length; i++) {
          lanes[i].x = rest[i].x;
          lanes[i].z = rest[i].z;
        }
        if (encoreScratch) {
          resetEncoreState(encoreScratch.state);
          for (let i = 0; i < 6; i++) {
            encoreScratch.smoothTargetLanes[i].x = rest[i].x;
            encoreScratch.smoothTargetLanes[i].z = rest[i].z;
          }
        }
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
      const progress = clamp(Number.isFinite(cue.progress) ? cue.progress : 0, 0, 1);

      const silhouetteTarget = anticipation ? smoothstep(progress, .68, .94) : 0;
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

      const encoreActive = encoreScratch !== null && !(reducedMotionQuery?.matches);
      if (encoreActive && encoreColor) {
        const res = evaluateEncoreLightingInto(beat, drop, cue, release, encoreScratch);
        const kTarget = 1 - Math.exp(-safeDt * 10);
        const kLane = 1 - Math.exp(-safeDt * 8);
        const kColor = 1 - Math.exp(-safeDt * 3.6);
        const smoothTarget = encoreScratch.smoothTargetLanes;
        for (let i = 0; i < 6; i++) {
          smoothTarget[i].x += (res.target.lanes[i].x - smoothTarget[i].x) * kTarget;
          smoothTarget[i].z += (res.target.lanes[i].z - smoothTarget[i].z) * kTarget;
          lanes[i].x += (smoothTarget[i].x - lanes[i].x) * kLane;
          lanes[i].z += (smoothTarget[i].z - lanes[i].z) * kLane;
        }

        const lIn = lanes[laneIndex(-1, -1)], lMid = lanes[laneIndex(-1, 0)], lOut = lanes[laneIndex(-1, 1)];
        const rIn = lanes[laneIndex(1, -1)], rMid = lanes[laneIndex(1, 0)], rOut = lanes[laneIndex(1, 1)];
        wash.x = .5 * (rMid.x - lMid.x);
        wash.y = .25 * ((rOut.x - rIn.x) - (lOut.x - lIn.x));
        landingZ.value = .5 * (lMid.z + rMid.z);
        packDelta(laneInner, -1, lIn, rIn);
        packDelta(laneCenter, 0, lMid, rMid);
        packDelta(laneOuter, 1, lOut, rOut);

        wash.z += (res.target.strength - wash.z) * k;
        wash.w += (res.target.dim - wash.w) * k;
        encoreColor.setRGB(res.color.r, res.color.g, res.color.b);
        tint.lerp(encoreColor, kColor);
        pattern = res.target.pattern;
        return;
      }

      if (encoreScratch) {
        resetEncoreState(encoreScratch.state);
        for (let i = 0; i < 6; i++) {
          encoreScratch.smoothTargetLanes[i].x = lanes[i].x;
          encoreScratch.smoothTargetLanes[i].z = lanes[i].z;
        }
      }

      const target = evaluateVeilLightingInto(beat, drop, cue, release, lightingScratch);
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
      tint.lerp(gels[cue.light], k);
      pattern = target.pattern;
    },
  };
}

export const concertGLSL = `
  ${liveUniforms}
  uniform float landingZ;
  uniform vec4 wash;
  uniform vec3 gel;
  uniform vec4 laneInner;
  uniform vec4 laneCenter;
  uniform vec4 laneOuter;
  vec3 lamp(float side, float lane) {
    return vec3(side * (3.6 + lane * .17), 4.55, -4.15);
  }
  vec3 landing(float side, float lane) {
    vec4 pair = lane < -.5 ? laneInner : (lane > .5 ? laneOuter : laneCenter);
    vec2 delta = side < 0. ? pair.xy : pair.zw;
    return vec3(side * (wash.x + lane * wash.y) + delta.x, .14, landingZ - lane * .52 + delta.y);
  }
  float profile(float r2, float lane) {
    float core = exp(-r2);
    return (core + .15 * exp(-.17 * r2)) * (1. - .34 * abs(lane));
  }
`;
