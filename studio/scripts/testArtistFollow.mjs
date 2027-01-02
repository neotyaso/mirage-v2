// Node 22+/24 ESM synthetic tests for opt-in ?artistFollow=1 gaze & fabric follow-through.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import * as THREE from "three";

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith(".ts") && specifier.startsWith("./") && !specifier.endsWith(".ts")) {
      specifier += ".ts";
    }
    const result = next(specifier, context);
    return specifier.endsWith(".ts") ? { ...result, format: "module-typescript" } : result;
  },
});

function createSyntheticRig() {
  const root = new THREE.Group();
  const hips = new THREE.Bone();
  hips.name = "mixamorigHips";
  hips.position.set(0, 0.95, 0);

  const spine2 = new THREE.Bone();
  spine2.name = "mixamorigSpine2";
  spine2.position.set(0, 0.35, 0);

  const neck = new THREE.Bone();
  neck.name = "mixamorigNeck";
  neck.position.set(0, 0.2, 0);

  const head = new THREE.Bone();
  head.name = "mixamorigHead";
  head.position.set(0, 0.12, 0);

  const leftHand = new THREE.Bone();
  leftHand.name = "mixamorigLeftHand";
  leftHand.position.set(0.45, 0.05, 0.05);

  const rightHand = new THREE.Bone();
  rightHand.name = "mixamorigRightHand";
  rightHand.position.set(-0.45, 0.05, 0.05);

  const leftIndex1 = new THREE.Bone();
  leftIndex1.name = "mixamorigLeftHandIndex1";
  leftIndex1.position.set(0.05, 0, 0);
  const leftIndex2 = new THREE.Bone();
  leftIndex2.name = "mixamorigLeftHandIndex2";
  leftIndex2.position.set(0.03, 0, 0);
  leftIndex1.add(leftIndex2);
  leftHand.add(leftIndex1);

  const rightRing1 = new THREE.Bone();
  rightRing1.name = "mixamorigRightHandRing1";
  rightRing1.position.set(-0.05, 0, 0);
  rightHand.add(rightRing1);

  neck.add(head);
  spine2.add(neck, leftHand, rightHand);
  hips.add(spine2);
  root.add(hips);
  root.updateMatrixWorld(true);

  return { root, hips, spine2, neck, head, leftHand, rightHand, fingers: [leftIndex1, leftIndex2, rightRing1] };
}

function setSearch(search) {
  Object.defineProperty(globalThis, "location", {
    value: { search },
    configurable: true,
    writable: true,
  });
}

let reducedMotionFlag = false;
function setReducedMotion(matches) {
  reducedMotionFlag = matches;
  Object.defineProperty(globalThis, "matchMedia", {
    value: () => ({ get matches() { return reducedMotionFlag; } }),
    configurable: true,
    writable: true,
  });
}

const origLocationDesc = Object.getOwnPropertyDescriptor(globalThis, "location");
const origMatchMediaDesc = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");

try {
  const {
    createArtistFollowController,
    DEFAULT_ARTIST_FOLLOW_CONFIG,
    isArtistFollowEnabled,
    isReducedMotionPreferred,
  } = await import("../src/dance/artistFollow.ts");
  const { createVeilArtist } = await import("../src/dance/veilArtist.ts");

  // 1. Opt-in query flag & prefers-reduced-motion checks
  assert.equal(isArtistFollowEnabled(""), false);
  assert.equal(isArtistFollowEnabled("?bg=veil"), false);
  assert.equal(isArtistFollowEnabled("?artistFollow=0"), false);
  assert.equal(isArtistFollowEnabled("?artistFollow=true"), false);
  assert.equal(isArtistFollowEnabled("?artistFollow=1"), true);
  assert.equal(isArtistFollowEnabled("?bg=veil&artistFollow=1"), true);

  setReducedMotion(false);
  assert.equal(isReducedMotionPreferred(), false);
  setReducedMotion(true);
  assert.equal(isReducedMotionPreferred(), true);
  setReducedMotion(false);

  // 2. Default OFF parity + opt-in ?artistFollow=1 + reduced motion + restore/camera/fingers invariance
  {
    const rigDefault = createSyntheticRig();
    const rigExplicitOff = createSyntheticRig();
    const rigOn = createSyntheticRig();
    const fabricDefault = Array.from({ length: 3 }, () => new THREE.Vector3());
    const fabricOff = Array.from({ length: 3 }, () => new THREE.Vector3());
    const fabricOn = Array.from({ length: 3 }, () => new THREE.Vector3());

    setSearch("?bg=veil");
    const artistDefault = createVeilArtist(rigDefault.root, fabricDefault);
    const artistOff = createVeilArtist(rigExplicitOff.root, fabricOff, { artistFollow: false });
    setSearch("?bg=veil&artistFollow=1");
    const artistOn = createVeilArtist(rigOn.root, fabricOn);
    assert.ok(artistDefault && artistOff && artistOn);

    const cam = new THREE.PerspectiveCamera();
    cam.position.set(0.75, 1.72, 1.6);
    cam.quaternion.setFromEuler(new THREE.Euler(-0.04, 0.3, 0));
    const camPosBefore = cam.position.clone();
    const camQuatBefore = cam.quaternion.clone();
    const wind = new THREE.Vector3(-0.06, 0.01, 0.02);

    const savedOn = [rigOn.spine2, rigOn.neck, rigOn.head, ...rigOn.fingers].map(b => b.quaternion.clone());

    let firstGazeRef = null;
    for (let i = 0; i < 40; i++) {
      const cue = { index: 1, beat: 8, shot: "portrait", light: "pearl", look: "lens", progress: i / 40, smile: 0.6 };
      const gDef = artistDefault.update(1 / 60, cam, i / 30, wind, cue);
      const gOff = artistOff.update(1 / 60, cam, i / 30, wind, cue);
      const gOn = artistOn.update(1 / 60, cam, i / 30, wind, cue);

      assert.deepEqual(gDef, gOff, "Default OFF must match explicit artistFollow:false bit-for-bit");
      for (let k = 0; k < 3; k++) assert.ok(fabricDefault[k].equals(fabricOff[k]));
      assert.ok(rigDefault.head.quaternion.equals(rigExplicitOff.head.quaternion));

      // Camera invariance
      assert.ok(cam.position.equals(camPosBefore));
      assert.ok(cam.quaternion.equals(camQuatBefore));

      // Fingers invariance (artistFollow ON must match baseline finger choreography)
      for (let f = 0; f < rigOn.fingers.length; f++) {
        assert.ok(
          rigOn.fingers[f].quaternion.equals(rigDefault.fingers[f].quaternion),
          `finger ${f} should match baseline`,
        );
      }

      // Zero per-frame gaze object allocation (reused object reference)
      assert.ok(gOn);
      if (firstGazeRef === null) firstGazeRef = gOn;
      else assert.equal(gOn, firstGazeRef, "gaze output object should be reused without per-frame allocation");

      artistDefault.restore();
      artistOff.restore();
      artistOn.restore();

      // Exact restore semantics
      const bonesOn = [rigOn.spine2, rigOn.neck, rigOn.head, ...rigOn.fingers];
      for (let b = 0; b < bonesOn.length; b++) {
        assert.ok(bonesOn[b].quaternion.equals(savedOn[b]), "restore() must restore original bone quaternions");
      }
    }

    // naturalHands: true must leave fingers untouched
    const cueNatural = { index: 2, beat: 16, shot: "portrait", light: "pearl", look: "lens", progress: 0.4, naturalHands: true };
    artistOn.update(1 / 60, cam, 1, wind, cueNatural);
    for (let f = 0; f < rigOn.fingers.length; f++) {
      assert.ok(rigOn.fingers[f].quaternion.equals(savedOn[3 + f]), "naturalHands must preserve finger pose");
    }
    artistOn.restore();

    // prefers-reduced-motion: reduce must disable & zero fabric/gaze
    setReducedMotion(true);
    const gReduced = artistOn.update(1 / 60, cam, 1.5, wind, cueNatural);
    assert.equal(gReduced, undefined);
    assert.ok(fabricOn.every(v => v.length() === 0));
    assert.ok(rigOn.head.quaternion.equals(savedOn[2]));
    setReducedMotion(false);
    setSearch("");
  }

  // 3. Natural gaze acquisition, restrained eye lead over neck, bounded velocities & tail release
  {
    const ctrl = createArtistFollowController();
    const dt = 1 / 60;
    const headPos = new THREE.Vector3(0, 1.62, 0);
    const camPos = new THREE.Vector3(0.75, 1.68, 1.6); // ~25 deg right
    const localDir = camPos.clone().sub(headPos).normalize();

    let prevYaw = 0, prevPitch = 0, prevEyeX = 0, prevEyeY = 0;
    let maxYawVel = 0, maxPitchVel = 0, maxEyeXVel = 0, maxEyeYVel = 0;
    let earlyEyeX = 0, earlyYaw = 0;
    let midEyeX = 0, midYaw = 0;
    let endYaw = 0;

    for (let i = 0; i <= 120; i++) {
      const t = i * dt;
      const cue = { index: 10, beat: 8, shot: "portrait", light: "pearl", look: "lens", progress: i / 120, smile: 0.5 };
      const res = ctrl.updateGaze(dt, i / 30, localDir, camPos, headPos, cue);
      assert.ok(res.gaze);
      assert.ok(Number.isFinite(res.yaw) && Number.isFinite(res.pitch));
      assert.ok(Math.abs(res.yaw) <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxNeckYaw + 1e-6);
      assert.ok(Math.abs(res.pitch) <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxNeckPitch + 1e-6);
      assert.ok(Math.abs(res.gaze.x) <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxEyeX + 1e-6);
      assert.ok(Math.abs(res.gaze.y) <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxEyeY + 1e-6);

      if (i > 0) {
        maxYawVel = Math.max(maxYawVel, Math.abs(res.yaw - prevYaw) / dt);
        maxPitchVel = Math.max(maxPitchVel, Math.abs(res.pitch - prevPitch) / dt);
        maxEyeXVel = Math.max(maxEyeXVel, Math.abs(res.gaze.x - prevEyeX) / dt);
        maxEyeYVel = Math.max(maxEyeYVel, Math.abs(res.gaze.y - prevEyeY) / dt);
      }
      prevYaw = res.yaw;
      prevPitch = res.pitch;
      prevEyeX = res.gaze.x;
      prevEyeY = res.gaze.y;

      if (Math.abs(t - 0.12) < dt * 0.6) {
        earlyEyeX = res.gaze.x;
        earlyYaw = res.yaw;
      }
      if (Math.abs(t - 1.2) < dt * 0.6) {
        midEyeX = res.gaze.x;
        midYaw = res.yaw;
      }
      if (i === 120) endYaw = res.yaw;
    }

    // Eyes acquire ahead of neck, then settle back as neck catches up.
    assert.ok(earlyEyeX > earlyYaw * 1.5 && earlyEyeX > 0.03, `expected eye lead early: eyeX=${earlyEyeX}, yaw=${earlyYaw}`);
    assert.ok(midYaw > earlyYaw * 2 && midYaw > midEyeX, `expected neck catch-up: midYaw=${midYaw}, midEyeX=${midEyeX}`);
    assert.ok(endYaw < midYaw * 0.85, `expected tail release at end of cut: endYaw=${endYaw}, midYaw=${midYaw}`);

    // Velocities strictly bounded
    assert.ok(maxYawVel <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxNeckYawSpeed + 0.05);
    assert.ok(maxPitchVel <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxNeckPitchSpeed + 0.05);
    assert.ok(maxEyeXVel <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxEyeSpeedX + 0.05);
    assert.ok(maxEyeYVel <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxEyeSpeedY + 0.05);

    // Gaze pause (dt === 0) must hold state with zero drift
    const pauseCue = { index: 10, beat: 8, shot: "portrait", light: "pearl", look: "lens", progress: 1, smile: 0.5 };
    const snapBeforePause = ctrl.updateGaze(0, 4, localDir, camPos, headPos, pauseCue);
    const snapYaw = snapBeforePause.yaw;
    const snapPitch = snapBeforePause.pitch;
    const snapEyeX = snapBeforePause.gaze.x;
    const snapEyeY = snapBeforePause.gaze.y;
    for (let p = 0; p < 10; p++) {
      const held = ctrl.updateGaze(0, 4, localDir, camPos, headPos, pauseCue);
      assert.equal(held.yaw, snapYaw);
      assert.equal(held.pitch, snapPitch);
      assert.equal(held.gaze.x, snapEyeX);
      assert.equal(held.gaze.y, snapEyeY);
    }

    // Smooth release when transitioning to a non-look cut
    for (let i = 0; i < 90; i++) {
      const res = ctrl.updateGaze(dt, 4 + i / 30, localDir, camPos, headPos, {
        index: 11, beat: 16, shot: "wide_pull", light: "gold", progress: i / 90,
      });
      assert.equal(res.gaze, undefined);
      assert.ok(Math.abs(res.yaw - prevYaw) / dt <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxNeckYawSpeed + 0.05);
      prevYaw = res.yaw;
    }
    assert.ok(Math.abs(prevYaw) < 0.01, `expected neck release to ~0, got ${prevYaw}`);
  }

  // 4. Rapid cuts + 360° turn back-facing fade (no +/-PI flip, zero drift when facing away)
  {
    const ctrl = createArtistFollowController();
    const dt = 1 / 60;
    const headPos = new THREE.Vector3(0, 1.62, 0);
    const camLeft = new THREE.Vector3(-0.9, 1.65, 1.4);
    const camRight = new THREE.Vector3(0.9, 1.65, 1.4);

    // Rapid alternating cuts every 0.25s
    let prevYaw = 0, prevEyeX = 0;
    for (let c = 0; c < 6; c++) {
      const camPos = c % 2 === 0 ? camLeft : camRight;
      const localDir = camPos.clone().sub(headPos).normalize();
      for (let f = 0; f < 15; f++) {
        const res = ctrl.updateGaze(dt, c + f / 30, localDir, camPos, headPos, {
          index: 20 + c, beat: c * 4, shot: "portrait", light: "pearl", look: "lens", progress: f / 15,
        });
        assert.ok(res.gaze && Object.values(res.gaze).every(Number.isFinite));
        if (c > 0 || f > 0) {
          assert.ok(Math.abs(res.yaw - prevYaw) / dt <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxNeckYawSpeed + 0.05);
          assert.ok(Math.abs(res.gaze.x - prevEyeX) / dt <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxEyeSpeedX + 0.05);
        }
        prevYaw = res.yaw;
        prevEyeX = res.gaze.x;
      }
    }

    // Continuous 360-degree turn (front -> side -> back -> other side -> front)
    const camFront = new THREE.Vector3(0, 1.62, 2.0);
    let maxBackYaw = 0, maxBackEye = 0;
    let prevTurnYaw = prevYaw;
    for (let i = 0; i <= 180; i++) {
      const theta = (i / 180) * Math.PI * 2; // 0 = front, PI = back-facing
      const localDir = new THREE.Vector3(Math.sin(theta), 0, Math.cos(theta));
      const res = ctrl.updateGaze(dt, i / 30, localDir, camFront, headPos, {
        index: 30, beat: 0, shot: "side_orbit", light: "silk", look: "lens", progress: 0.4,
      });
      assert.ok(res.gaze && Object.values(res.gaze).every(Number.isFinite));
      // No +/-PI reversal spike
      assert.ok(Math.abs(res.yaw - prevTurnYaw) / dt <= DEFAULT_ARTIST_FOLLOW_CONFIG.maxNeckYawSpeed + 0.05);
      prevTurnYaw = res.yaw;
      if (theta > Math.PI * 0.8 && theta < Math.PI * 1.2) {
        maxBackYaw = Math.max(maxBackYaw, Math.abs(res.yaw));
        maxBackEye = Math.max(maxBackEye, Math.abs(res.gaze.x));
      }
    }
    assert.ok(maxBackYaw < 0.08 && maxBackEye < 0.05, `back-facing should fade near 0: yaw=${maxBackYaw}, eye=${maxBackEye}`);

    // Sustained back-facing settles to 0 without drift
    const backDir = new THREE.Vector3(0.1, 0, -0.995).normalize();
    let finalBack = null;
    for (let i = 0; i < 120; i++) {
      finalBack = ctrl.updateGaze(dt, i / 30, backDir, camFront, headPos, {
        index: 31, beat: 0, shot: "side_orbit", light: "silk", look: "lens", progress: 0.4,
      });
    }
    assert.ok(Math.abs(finalBack.yaw) < 1e-4 && Math.abs(finalBack.gaze.x) < 1e-4 && finalBack.frontFade === 0);
  }

  // 5. Respect down, side, wink, resolve, farewell
  {
    const headPos = new THREE.Vector3(0, 1.62, 0);
    const camPos = new THREE.Vector3(0.2, 1.66, 1.5);
    const localDir = camPos.clone().sub(headPos).normalize();
    const dt = 1 / 60;

    // down (reveal)
    const ctrlDown = createArtistFollowController();
    let downStart = null, downEnd = null;
    for (let i = 0; i <= 60; i++) {
      const res = ctrlDown.updateGaze(dt, i / 30, localDir, camPos, headPos, {
        index: 1, beat: 8, acting: "reveal", shot: "portrait", light: "pearl", look: "down", smile: 0.56, progress: i / 60,
      });
      if (i === 4) downStart = { lower: res.gaze.lower, y: res.gaze.y, pitch: res.pitch };
      if (i === 59) downEnd = { smile: res.gaze.smile, pitch: res.pitch };
    }
    assert.ok(downStart.lower > 0.3 && downStart.y < -0.05 && downStart.pitch < 0, "down look must start lowered");
    assert.ok(downEnd.smile > 0.5 && downEnd.pitch > downStart.pitch, "down reveal should lift toward lens & smile");

    // side (wistful)
    const ctrlSide = createArtistFollowController();
    let sideStart = null, sideMid = null;
    for (let i = 0; i <= 60; i++) {
      const res = ctrlSide.updateGaze(dt, i / 30, localDir, camPos, headPos, {
        index: 2, beat: 24, acting: "wistful", shot: "portrait", light: "dusk", look: "side", smile: 0.38, progress: i / 60,
      });
      if (i === 4) sideStart = { x: res.gaze.x, yaw: res.yaw };
      if (i === 30) sideMid = { brow: res.gaze.brow };
    }
    assert.ok(sideStart.x < -0.05 && sideStart.yaw < 0, "side look must honor initial side glance");
    assert.ok(sideMid.brow < 0, "wistful acting must preserve negative brow");

    // wink
    const ctrlWink = createArtistFollowController();
    let winkPeak = null;
    for (let i = 0; i <= 100; i++) {
      const res = ctrlWink.updateGaze(dt, i / 25, localDir, camPos, headPos, {
        index: 3, beat: 60, acting: "wink", shot: "portrait", light: "pearl", look: "lens", smile: 0.68, progress: i / 100,
      });
      if (i === 50) winkPeak = { wink: res.gaze.wink, brow: res.gaze.brow, x: res.gaze.x };
    }
    assert.equal(winkPeak.wink, 1, "wink acting must reach wink=1 at midpoint");
    assert.ok(winkPeak.brow > 0, "wink acting must preserve raised brow");

    // resolve & farewell
    const ctrlRes = createArtistFollowController();
    let resEnd = null;
    for (let i = 0; i <= 100; i++) {
      resEnd = ctrlRes.updateGaze(dt, i / 25, localDir, camPos, headPos, {
        index: 4, beat: 152, acting: "resolve", shot: "portrait", light: "pearl", look: "down", smile: 0.43, progress: i / 100,
      });
    }
    assert.equal(resEnd.gaze.focus, 1);

    const ctrlFarewell = createArtistFollowController();
    let farEnd = null;
    for (let i = 0; i <= 100; i++) {
      farEnd = ctrlFarewell.updateGaze(dt, i / 25, localDir, camPos, headPos, {
        index: 5, beat: 224, acting: "farewell", shot: "portrait", light: "pearl", look: "side", smile: 0.62, progress: i / 100,
      });
    }
    assert.ok(farEnd.gaze.lower > 0.2);
  }

  // 6. Sleeve & hem follow-through: stability, teleport reset, pauses, no drift, zero allocations
  {
    const ctrl = createArtistFollowController();
    const out = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const outRefs = [...out];
    const hips = new THREE.Vector3(0, 0.95, 0);
    const lHand = new THREE.Vector3(0.45, 1.3, 0);
    const rHand = new THREE.Vector3(-0.45, 1.3, 0);
    const zeroWind = new THREE.Vector3();
    const dt = 1 / 60;

    // Smooth sway + arm sweep
    let maxMag = 0;
    for (let i = 0; i < 60; i++) {
      const t = i * dt;
      hips.set(0.25 * Math.sin(t * 4), 0.95 + 0.04 * Math.sin(t * 8), 0);
      lHand.set(0.45 + 0.22 * Math.sin(t * 6), 1.3 + 0.1 * Math.cos(t * 6), 0.15 * Math.sin(t * 5));
      rHand.set(-0.45 - 0.22 * Math.sin(t * 6), 1.3 - 0.1 * Math.cos(t * 6), -0.15 * Math.sin(t * 5));
      ctrl.updateFabric(dt, hips, lHand, rHand, zeroWind, true, out);
      for (let k = 0; k < 3; k++) {
        assert.equal(out[k], outRefs[k], "fabric Vector3 instances must be mutated in-place");
        const mag = out[k].length();
        assert.ok(Number.isFinite(mag) && mag <= 0.019 + 1e-6);
        maxMag = Math.max(maxMag, mag);
      }
    }
    assert.ok(maxMag > 0.004, `expected visible fabric follow-through, got maxMag=${maxMag}`);

    // Pause (dt === 0) must hold state with zero drift
    const beforePause = out.map(v => v.clone());
    for (let p = 0; p < 10; p++) {
      ctrl.updateFabric(0, hips, lHand, rHand, zeroWind, true, out);
    }
    for (let k = 0; k < 3; k++) {
      assert.ok(out[k].equals(beforePause[k]), "pause dt=0 must not drift fabric displacement");
    }

    // Teleport must immediately reset displacement and spring velocity to 0
    hips.x += 0.6;
    lHand.x += 0.6;
    rHand.x += 0.6;
    ctrl.updateFabric(dt, hips, lHand, rHand, zeroWind, true, out);
    assert.ok(out.every(v => v.length() === 0), "teleport must reset all fabric channels to zero");

    // Next stationary frame after teleport must remain 0 (no lingering impulse)
    ctrl.updateFabric(dt, hips, lHand, rHand, zeroWind, true, out);
    assert.ok(out.every(v => v.length() === 0), "post-teleport stationary frame must stay zero");

    // Re-excite then stop completely -> must decay cleanly to 0 with no drift
    for (let i = 0; i < 20; i++) {
      hips.x += 0.025;
      lHand.y += 0.03;
      rHand.z -= 0.03;
      ctrl.updateFabric(dt, hips, lHand, rHand, zeroWind, true, out);
    }
    assert.ok(out.every(v => v.length() > 0.003));
    for (let i = 0; i < 120; i++) {
      ctrl.updateFabric(dt, hips, lHand, rHand, zeroWind, true, out);
    }
    assert.ok(out.every(v => v.length() < 1e-5), `expected zero drift after rest, got ${out.map(v => v.length())}`);

    // Disabled or large dt (>0.12) resets cleanly
    hips.x += 0.03;
    ctrl.updateFabric(dt, hips, lHand, rHand, zeroWind, true, out);
    assert.ok(out[0].length() > 0);
    ctrl.updateFabric(0.25, hips, lHand, rHand, zeroWind, true, out);
    assert.ok(out.every(v => v.length() === 0));
  }

  // 7. 30 / 60 / 120Hz parity across combined lens cut, turn, arm sweep, and wind
  {
    const sampleRate = fps => {
      const ctrl = createArtistFollowController();
      const dt = 1 / fps;
      const totalSteps = Math.round(2.4 * fps);
      const out = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
      const headPos = new THREE.Vector3();
      const camPos = new THREE.Vector3();
      const localDir = new THREE.Vector3();
      const hips = new THREE.Vector3();
      const lHand = new THREE.Vector3();
      const rHand = new THREE.Vector3();
      const wind = new THREE.Vector3(-0.05, 0.01, 0.02);
      const snapshots = new Map();

      for (let i = 1; i <= totalSteps; i++) {
        const t = i * dt;
        // Cut at t = 1.2s
        const cutIdx = t < 1.2 ? 0 : 1;
        const progress = cutIdx === 0 ? t / 1.2 : (t - 1.2) / 1.2;
        if (cutIdx === 0) camPos.set(0.65, 1.68, 1.6);
        else camPos.set(-0.55, 1.60, 1.5);

        // Mild torso turn + sway + arm circle
        const bodyYaw = 0.55 * Math.sin(t * 2.1);
        hips.set(0.18 * Math.sin(t * 2.4), 0.95 + 0.03 * Math.sin(t * 4.8), 0.08 * Math.cos(t * 2.4));
        lHand.set(
          hips.x + 0.45 * Math.cos(bodyYaw) + 0.12 * Math.sin(t * 3.2),
          1.32 + 0.12 * Math.sin(t * 3.2),
          hips.z - 0.45 * Math.sin(bodyYaw),
        );
        rHand.set(
          hips.x - 0.45 * Math.cos(bodyYaw) - 0.12 * Math.sin(t * 3.2),
          1.32 - 0.12 * Math.sin(t * 3.2),
          hips.z + 0.45 * Math.sin(bodyYaw),
        );
        headPos.set(hips.x, hips.y + 0.67, hips.z);

        // Transform world direction into rotated head frame
        const dx = camPos.x - headPos.x;
        const dy = camPos.y - headPos.y;
        const dz = camPos.z - headPos.z;
        const len = Math.hypot(dx, dy, dz);
        const cos = Math.cos(-bodyYaw);
        const sin = Math.sin(-bodyYaw);
        localDir.set((dx * cos + dz * sin) / len, dy / len, (-dx * sin + dz * cos) / len);

        const cue = {
          index: cutIdx,
          beat: t * 2,
          shot: "portrait",
          light: "pearl",
          look: "lens",
          smile: 0.5,
          progress,
        };
        ctrl.updateFabric(dt, hips, lHand, rHand, wind, true, out);
        const res = ctrl.updateGaze(dt, t * 2, localDir, camPos, headPos, cue);

        // Record synchronized 0.2s checkpoints (exact integer multiples at 30, 60, 120Hz)
        const tick10 = Math.round(t * 10);
        if (Math.abs(t - tick10 / 10) < 1e-6 && tick10 % 2 === 0) {
          snapshots.set(tick10, {
            yaw: res.yaw,
            pitch: res.pitch,
            eyeX: res.gaze.x,
            eyeY: res.gaze.y,
            hem: out[0].clone(),
            lSleeve: out[1].clone(),
            rSleeve: out[2].clone(),
          });
        }
      }
      return snapshots;
    };

    const s30 = sampleRate(30);
    const s60 = sampleRate(60);
    const s120 = sampleRate(120);

    let maxAngleDiff = 0;
    let maxFabricDiff = 0;
    for (const [k, ref] of s120) {
      for (const other of [s30.get(k), s60.get(k)]) {
        assert.ok(other, `missing checkpoint ${k}`);
        maxAngleDiff = Math.max(
          maxAngleDiff,
          Math.abs(other.yaw - ref.yaw),
          Math.abs(other.pitch - ref.pitch),
          Math.abs(other.eyeX - ref.eyeX),
          Math.abs(other.eyeY - ref.eyeY),
        );
        maxFabricDiff = Math.max(
          maxFabricDiff,
          other.hem.distanceTo(ref.hem),
          other.lSleeve.distanceTo(ref.lSleeve),
          other.rSleeve.distanceTo(ref.rSleeve),
        );
      }
    }
    assert.ok(maxAngleDiff < 0.035, `30/60/120Hz gaze angle parity too wide: ${maxAngleDiff.toFixed(4)} rad`);
    assert.ok(maxFabricDiff < 0.0018, `30/60/120Hz fabric parity too wide: ${(maxFabricDiff * 1000).toFixed(3)} mm`);
    console.log(
      `artistFollow OK: 30/60/120Hz maxAngleDiff=${maxAngleDiff.toFixed(4)} rad, maxFabricDiff=${(maxFabricDiff * 1000).toFixed(3)} mm`,
    );
  }
} finally {
  hook.deregister();
  if (origLocationDesc) Object.defineProperty(globalThis, "location", origLocationDesc);
  else delete globalThis.location;
  if (origMatchMediaDesc) Object.defineProperty(globalThis, "matchMedia", origMatchMediaDesc);
  else delete globalThis.matchMedia;
}
