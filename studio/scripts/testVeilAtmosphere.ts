// Run from studio with: node --import tsx scripts/testVeilAtmosphere.ts
import assert from "node:assert/strict";
import * as THREE from "three";
import { directionAt } from "../src/dance/direction";
import { concertGLSL, createVeilConcert } from "../src/dance/veilConcert";
import { createVeilFocus } from "../src/dance/veilFocus";
import {
  ATMOSPHERE_PARAMS,
  atmosphereGLSL,
  evaluateShaftAtmosphere,
  evaluateVeilAtmosphere,
  shaftLampPosition,
  shaftLandingPosition,
  type ConcertRigSnapshot,
  type Vec3Tuple,
} from "../src/dance/veilAtmosphere";

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z);
  assert.ok(len > 1e-9, "Cannot normalize zero vector");
  return [x / len, y / len, z / len];
}

function rayToward(cam: Vec3Tuple, target: Vec3Tuple): [number, number, number] {
  return normalize3(target[0] - cam[0], target[1] - cam[1], target[2] - cam[2]);
}

function pointOnShaft(side: number, lane: number, rig: ConcertRigSnapshot, frac: number): [number, number, number] {
  const src = shaftLampPosition(side, lane);
  const dst = shaftLandingPosition(side, lane, rig.wash[0], rig.wash[1], rig.landingZ);
  return [
    src[0] + (dst[0] - src[0]) * frac,
    src[1] + (dst[1] - src[1]) * frac,
    src[2] + (dst[2] - src[2]) * frac,
  ];
}

// 1. Existing-pass architecture, concertGLSL interface preservation, and zero extra targets/passes.
{
  const stage = new THREE.Group();
  const rear = [new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial())];
  stage.add(rear[0]);
  const light = new THREE.Texture();
  const rig = createVeilConcert();
  const focus = createVeilFocus(stage, rear, light, rig);

  assert.equal(stage.children.length, 2, "createVeilFocus must add only the single existing screen mesh");
  assert.ok(rear[0].layers.isEnabled(2) && !rear[0].layers.isEnabled(0), "rear mesh stays on layer 2");

  const screen = stage.children[1] as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  assert.ok(screen instanceof THREE.Mesh);
  assert.ok(screen.layers.isEnabled(1) && !screen.layers.isEnabled(0), "screen stays on layer 1");
  assert.equal(screen.renderOrder, -200);
  assert.equal(screen.material.depthWrite, false);
  assert.equal(screen.material.transparent, true);

  // Both banks share the rig uniforms.
  const u = screen.material.uniforms;
  assert.equal(u.wash, rig.uniforms.wash);
  assert.equal(u.gel, rig.uniforms.gel);
  assert.equal(u.landingZ, rig.uniforms.landingZ);
  for (const key of ["laneInner", "laneCenter", "laneOuter", "liveState", "rearBeams", "accent"] as const) {
    assert.equal(u[key], rig.uniforms[key]);
  }
  assert.equal(u.rearBeams.value.length, 6);
  assert.equal(u.curtainLight.value, light);
  assert.ok(u.backgroundPlate.value instanceof THREE.Texture);
  assert.ok(u.rays.value instanceof THREE.Matrix4);
  assert.ok(u.spread.value instanceof THREE.Vector2);
  assert.deepEqual(
    Object.keys(u).sort(),
    ["accent", "backgroundPlate", "curtainLight", "gel", "landingZ", "laneCenter", "laneInner", "laneOuter", "liveState", "rays", "rearBeams", "spread", "wash"],
    "no unexpected extra uniforms added to veilFocus",
  );

  // concertGLSL and atmosphereGLSL intact in the fragment shader, static (no time/hash flicker).
  const frag = screen.material.fragmentShader;
  assert.ok(frag.includes(concertGLSL), "concertGLSL must be preserved verbatim");
  assert.ok(frag.includes(atmosphereGLSL), "atmosphereGLSL must be injected");
  for (const token of ["lamp(", "landing(", "profile(", "wash", "gel", "landingZ", "veilShaftAtmosphere(", "veilAtmosphere("]) {
    assert.ok(frag.includes(token), `fragment shader missing ${token}`);
  }
  assert.ok(!/\buniform\s+float\s+time\b/.test(frag), "shaft atmosphere must not depend on time uniform");
  assert.ok(!/\bhash\s*\(/.test(frag), "shaft atmosphere must not introduce noise flicker");
  // Guard against GLSL reserved keywords accidentally used as identifiers.
  assert.ok(!/\b(common|partition|active|filter|input|output)\b/.test(atmosphereGLSL), "GLSL reserved keyword detected");

  focus.dispose();
  light.dispose();
  rear[0].geometry.dispose();
  (rear[0].material as THREE.Material).dispose();
}

const dropRig: ConcertRigSnapshot = {
  wash: [0.76, 0.85, 1.15, 0.46],
  landingZ: -0.35,
  gel: [1.0, 0.57, 0.18], // linear gold
};
const frontCam: Vec3Tuple = [0, 1.5, 4.8];

// 2. Axial falloff, finite beam endpoints, radial haze profile, and dark-black preservation.
{
  const upper = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, 0.22)), 1, 0, dropRig);
  const mid = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, 0.52)), 1, 0, dropRig);
  const lower = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, 0.86)), 1, 0, dropRig);
  const pastFloor = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, 1.15)), 1, 0, dropRig);
  const behindLamp = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, -0.2)), 1, 0, dropRig);

  assert.ok(upper.core > mid.core && mid.core > lower.core && lower.core > 0,
    `expected monotonic axial core falloff: upper=${upper.core}, mid=${mid.core}, lower=${lower.core}`);
  assert.ok(upper.haze > 0 && mid.haze > 0 && lower.haze > 0, "expected positive soft haze along shaft");
  assert.ok(mid.haze > lower.haze, `expected lower haze near floor than mid-air: mid=${mid.haze}, lower=${lower.haze}`);
  assert.equal(pastFloor.core, 0, "shaft core must terminate cleanly past the floor");
  assert.equal(pastFloor.haze, 0, "shaft haze must terminate cleanly past the floor");
  assert.equal(behindLamp.core, 0, "shaft core must be zero behind the lamp truss");
  assert.equal(behindLamp.haze, 0, "shaft haze must be zero behind the lamp truss");

  // Off-axis radial check at mid-shaft: soft haze extends smoothly past the tight core,
  // yet decays strictly to zero in the dark backdrop (no milky blacks).
  const pMid = pointOnShaft(1, 0, dropRig, 0.5);
  const onAxis = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, pMid), 1, 0, dropRig);
  const nearEdge = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, [pMid[0] + 0.34, pMid[1], pMid[2]]), 1, 0, dropRig);
  const farDark = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, [0, 3.8, -6.5]), dropRig);
  const sideDark = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, [-6.5, 1.2, -3.0]), dropRig);

  assert.ok(onAxis.core > nearEdge.core * 4, "core profile stays crisp off-axis");
  assert.ok(nearEdge.haze > nearEdge.core * 2,
    `expected soft haze to carry the outer aureole cleanly: haze=${nearEdge.haze}, core=${nearEdge.core}`);
  for (const sample of [farDark, sideDark]) {
    const peak = Math.max(...sample.rgb);
    assert.ok(peak < 1e-3, `dark background must remain free of milky black lift (got ${peak})`);
  }
}

// 3. Forward-scattering phase, obliqueness stability, lane hierarchy, and left-right symmetry.
{
  const pMid = pointOnShaft(1, 0, dropRig, 0.45);
  // Camera facing into the beam (forward scatter) vs viewing from behind/side (back/side scatter).
  const forwardCam: Vec3Tuple = [0.4, 0.6, 4.5];
  const backCam: Vec3Tuple = [6.2, 4.4, -6.2];
  const fwd = evaluateShaftAtmosphere(forwardCam, rayToward(forwardCam, pMid), 1, 0, dropRig);
  const back = evaluateShaftAtmosphere(backCam, rayToward(backCam, pMid), 1, 0, dropRig);

  assert.ok(fwd.cosScatter > 0.5 && back.cosScatter < 0,
    `expected opposite scatter regimes: fwd=${fwd.cosScatter}, back=${back.cosScatter}`);
  assert.ok(fwd.haze > back.haze * 1.4,
    `forward-scattered soft haze should exceed back-scattered haze: fwd=${fwd.haze}, back=${back.haze}`);

  // Near-parallel grazing ray must remain strictly finite and bounded (no sin2 singularity).
  const src = shaftLampPosition(1, 0);
  const dst = shaftLandingPosition(1, 0, dropRig.wash[0], dropRig.wash[1], dropRig.landingZ);
  const parallelRay = normalize3(src[0] - dst[0], src[1] - dst[1], src[2] - dst[2]);
  const grazing = evaluateVeilAtmosphere([dst[0], dst[1] + 0.5, dst[2] + 0.8], parallelRay, dropRig);
  assert.ok(grazing.rgb.every(Number.isFinite), "near-parallel ray must stay finite");
  assert.ok(Math.max(...grazing.rgb) < 4.5, `near-parallel ray must stay bounded (got ${Math.max(...grazing.rgb)})`);

  // Lane hierarchy (main lane 0 stronger than narrow side lanes ±1) and L/R symmetry.
  const mainLane = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, 0.48)), 1, 0, dropRig);
  const outerLane = evaluateShaftAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 1, dropRig, 0.48)), 1, 1, dropRig);
  assert.ok(mainLane.core > outerLane.core && mainLane.haze > outerLane.haze, "main lane 0 should lead outer lanes");

  const leftSample = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, [-2.1, 2.4, -2.2]), dropRig);
  const rightSample = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, [2.1, 2.4, -2.2]), dropRig);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(leftSample.rgb[c] - rightSample.rgb[c]) < 1e-9, "symmetric rays must match across L/R");
  }
}

// 4. Face-corridor washout prevention during peak shaft crossover behind MIRAGE's head.
{
  const crossRig: ConcertRigSnapshot = {
    wash: [-0.18, 1.33, 1.38, 0.46],
    landingZ: 1.37,
    gel: [1.0, 0.82, 0.65], // bright pearl
  };
  const faceRay = rayToward(frontCam, [0, ATMOSPHERE_PARAMS.faceCenterY, 0]);
  const shoulderRay = rayToward(frontCam, [0.95, ATMOSPHERE_PARAMS.faceCenterY, 0]);
  const atFace = evaluateVeilAtmosphere(frontCam, faceRay, crossRig);
  const atShoulder = evaluateVeilAtmosphere(frontCam, shoulderRay, crossRig);

  assert.ok(atFace.faceZone > 0.9, `expected strong face corridor factor on head ray (got ${atFace.faceZone})`);
  assert.ok(atShoulder.faceZone < 0.02, `expected negligible face suppression outside shoulders (got ${atShoulder.faceZone})`);
  assert.ok(atFace.hazeEnergy < 0.45,
    `crossing haze behind face must stay restrained below washout (got ${atFace.hazeEnergy})`);
  assert.ok(atFace.coreEnergy < 2.2,
    `crossing core behind face must roll off cleanly without bloom blow-out (got ${atFace.coreEnergy})`);
}

// 5. Gel chroma purity (no white pedestal in dim haze) & blackout restraint.
{
  const gels: Record<string, Vec3Tuple> = {
    silk: [1.0, 0.28, 0.12],
    pearl: [1.0, 0.82, 0.65],
    gold: [1.0, 0.57, 0.18],
    rouge: [1.0, 0.10, 0.06],
    dusk: [0.29, 0.26, 1.0],
  };
  const pEdge = pointOnShaft(1, 0, dropRig, 0.5);
  const dimRay = rayToward(frontCam, [pEdge[0] + 0.36, pEdge[1], pEdge[2]]);
  for (const [name, gel] of Object.entries(gels)) {
    const res = evaluateVeilAtmosphere(frontCam, dimRay, { ...dropRig, wash: [0.76, 0.85, 0.35, 0.46], gel });
    assert.ok(res.coreEnergy < 0.18, `${name}: expected dim off-axis test point`);
    const maxGel = Math.max(...gel);
    const minGel = Math.min(...gel);
    const maxRgb = Math.max(...res.rgb);
    const minRgb = Math.min(...res.rgb);
    // Chroma ratio must be at least as saturated as the raw gel (no milky white lift).
    assert.ok(minRgb / Math.max(1e-9, maxRgb) <= minGel / maxGel + 1e-6,
      `${name}: dim haze must not desaturate toward milky grey`);
  }

  const normalDim = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, pEdge), { ...dropRig, wash: [0.76, 0.85, 0.45, 0.46] });
  const blackoutDim = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, pEdge), { ...dropRig, wash: [0.76, 0.85, 0.45, 0.91] });
  assert.ok(blackoutDim.hazeEnergy < normalDim.hazeEnergy * 0.78,
    `blackout must tighten soft haze (normal=${normalDim.hazeEnergy}, blackout=${blackoutDim.hazeEnergy})`);
}

// 6. Reduced motion stays strictly static/off and neon score sweep stays finite across 30/60/120 Hz.
{
  const rig = createVeilConcert();
  // Reduced motion calls rig.update(..., undefined)
  rig.update(1 / 60, 32, false, undefined);
  assert.equal(rig.wash.z, 0);
  const reducedSnap: ConcertRigSnapshot = {
    wash: [rig.wash.x, rig.wash.y, rig.wash.z, rig.wash.w],
    landingZ: rig.uniforms.landingZ.value,
    gel: [rig.tint.r, rig.tint.g, rig.tint.b],
  };
  const reducedOut = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, 0.4)), reducedSnap);
  assert.deepEqual(reducedOut.rgb, [0, 0, 0], "reduced motion must produce strictly zero shaft output");

  // Determinism check (zero flicker on identical inputs).
  const a = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, 0.45)), dropRig);
  const b = evaluateVeilAtmosphere(frontCam, rayToward(frontCam, pointOnShaft(1, 0, dropRig, 0.45)), dropRig);
  assert.deepEqual(a, b, "analytic atmosphere evaluation must be bit-identical across frames");

  // Full concert sweep at 30/60/120 Hz across representative camera positions and rays.
  const testCameras: Vec3Tuple[] = [
    [0, 1.0, 4.5],     // dolly_in
    [0.8, 1.9, 5.4],   // wide_pull
    [3.2, 1.4, 2.4],   // side_orbit
    [-1.4, 0.85, 3.4], // low_hero
    [1.8, 2.7, 3.8],   // high_stage
  ];
  const sampleTargets: Vec3Tuple[] = [
    [0, 1.54, 0],
    [2.1, 2.4, -2.2],
    [-2.1, 2.4, -2.2],
    [0, 3.9, -6.5],
  ];
  for (const fps of [30, 60, 120]) {
    const sweepRig = createVeilConcert();
    for (let beat = 0; beat < 64; beat += 1) {
      for (let step = 0; step < Math.max(1, Math.round(fps / 4)); step++) {
        const subBeat = beat + step / Math.max(1, Math.round(fps / 4));
        const drop = subBeat >= 32 && subBeat < 60;
        sweepRig.update(1 / fps, subBeat, drop, directionAt("neon", subBeat, 60));
      }
      const snap: ConcertRigSnapshot = {
        wash: [sweepRig.wash.x, sweepRig.wash.y, sweepRig.wash.z, sweepRig.wash.w],
        landingZ: sweepRig.uniforms.landingZ.value,
        landing: (side, lane) => sweepRig.landing(side as -1 | 1, lane as -1 | 0 | 1).toArray(),
        gel: [sweepRig.tint.r, sweepRig.tint.g, sweepRig.tint.b],
      };
      const cam = testCameras[beat % testCameras.length];
      for (const target of sampleTargets) {
        const out = evaluateVeilAtmosphere(cam, rayToward(cam, target), snap);
        for (const v of out.rgb) {
          assert.ok(Number.isFinite(v) && v >= 0 && v < 6, `out-of-range rgb=${v} at beat=${beat} fps=${fps}`);
        }
      }
    }
  }
}

console.log("VEIL atmosphere: pass structure, axial falloff, soft haze, face guard, chroma and reduced motion passed");
