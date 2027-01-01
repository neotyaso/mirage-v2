// Node 22+/24 ESM test for opt-in horizontal foot-planting (no external fixtures).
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

try {
  const {
    createFootPlantController,
    DEFAULT_FOOT_PLANT_CONFIG,
    isFootPlantEnabled,
  } = await import("../src/dance/footPlant.ts");
  const { createVeilContact } = await import("../src/dance/veilContact.ts");

  // 1. Query flag opt-in checks
  assert.equal(isFootPlantEnabled(""), false);
  assert.equal(isFootPlantEnabled("?bg=veil"), false);
  assert.equal(isFootPlantEnabled("?footPlant=0"), false);
  assert.equal(isFootPlantEnabled("?footPlant=true"), false);
  assert.equal(isFootPlantEnabled("?footPlant=1"), true);
  assert.equal(isFootPlantEnabled("?bg=veil&footPlant=1"), true);

  const FPS_LIST = [24, 30, 60, 120];
  const makeAnchors = (lx, ly, lz, rx, ry, rz, yawL = 0, yawR = 0, heelLiftL = 0, toeLiftL = 0) => {
    const half = 0.09;
    const dxL = Math.sin(yawL) * half;
    const dzL = Math.cos(yawL) * half;
    const dxR = Math.sin(yawR) * half;
    const dzR = Math.cos(yawR) * half;
    return [
      { x: lx - dxL, y: ly + heelLiftL, z: lz - dzL },
      { x: lx + dxL, y: ly + toeLiftL, z: lz + dzL },
      { x: rx - dxR, y: ry, z: rz - dzR },
      { x: rx + dxR, y: ry, z: rz + dzR },
    ];
  };

  const summary = [];

  for (const fps of FPS_LIST) {
    const dt = 1 / fps;

    // 2a. Planted-boot drift reduction (slow drift + jitter)
    {
      const ctrl = createFootPlantController();
      const totalSec = 0.6;
      const steps = Math.round(totalSec * fps);
      let rawMinX = Infinity, rawMaxX = -Infinity;
      let corrMinX = Infinity, corrMaxX = -Infinity;
      let maxOffsetSeen = 0;
      let maxSlewSeen = 0;
      let prevOx = 0, prevOz = 0;

      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const driftX = 0.042 * (t / totalSec) + 0.008 * Math.sin(2 * Math.PI * 3 * t);
        const driftZ = -0.025 * (t / totalSec);
        const anchors = makeAnchors(0.12 + driftX, 0, driftZ, -0.12 + driftX, 0.14, driftZ);
        const off = ctrl.update(anchors, driftX, driftZ, 0, dt);
        const mag = Math.hypot(off.x, off.z);
        assert.ok(Number.isFinite(off.x) && Number.isFinite(off.z));
        maxOffsetSeen = Math.max(maxOffsetSeen, mag);
        if (i > 0) {
          maxSlewSeen = Math.max(maxSlewSeen, Math.hypot(off.x - prevOx, off.z - prevOz) / dt);
        }
        prevOx = off.x;
        prevOz = off.z;
        if (t >= 0.08) {
          rawMinX = Math.min(rawMinX, anchors[0].x);
          rawMaxX = Math.max(rawMaxX, anchors[0].x);
          corrMinX = Math.min(corrMinX, anchors[0].x + off.x);
          corrMaxX = Math.max(corrMaxX, anchors[0].x + off.x);
        }
      }
      const rawSpan = rawMaxX - rawMinX;
      const corrSpan = corrMaxX - corrMinX;
      assert.ok(
        corrSpan < rawSpan * 0.4,
        `fps=${fps}: expected >60% drift reduction, got ${(corrSpan * 1000).toFixed(2)}mm vs ${(rawSpan * 1000).toFixed(2)}mm`,
      );
      assert.ok(maxOffsetSeen <= DEFAULT_FOOT_PLANT_CONFIG.maxOffset + 1e-9);
      assert.ok(maxSlewSeen <= DEFAULT_FOOT_PLANT_CONFIG.maxCorrectionSpeed + 1e-6);
      summary.push({ fps, rawMm: (rawSpan * 1000).toFixed(1), corrMm: (corrSpan * 1000).toFixed(1) });
    }

    // 2b. Max correction strict bound under extreme slow drift
    {
      const ctrl = createFootPlantController();
      const steps = Math.round(2.5 * fps);
      let peak = 0;
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const driftX = 0.1 * t;
        const driftZ = -0.06 * t;
        const anchors = makeAnchors(0.12 + driftX, 0, driftZ, -0.12 + driftX, 0.15, driftZ);
        const off = ctrl.update(anchors, driftX, driftZ, 0, dt);
        const mag = Math.hypot(off.x, off.z);
        assert.ok(mag <= DEFAULT_FOOT_PLANT_CONFIG.maxOffset + 1e-9, `fps=${fps}: exceeded maxOffset (${mag})`);
        peak = Math.max(peak, mag);
      }
      assert.ok(peak > DEFAULT_FOOT_PLANT_CONFIG.maxOffset * 0.5, `fps=${fps}: expected active stabilization`);
    }

    // 2c. Smooth release on foot lift and on jump lift
    for (const mode of ["lift", "jump"]) {
      const ctrl = createFootPlantController();
      const plantSteps = Math.round(0.45 * fps);
      let lastX = 0;
      for (let i = 0; i <= plantSteps; i++) {
        const t = i * dt;
        lastX = 0.036 * (t / 0.45);
        const anchors = makeAnchors(0.12 + lastX, 0, 0, -0.12 + lastX, 0.14, 0);
        ctrl.update(anchors, lastX, 0, 0, dt);
      }
      const beforeRelease = Math.hypot(ctrl.getState().offsetX, ctrl.getState().offsetZ);
      assert.ok(beforeRelease > 0.015, `fps=${fps} (${mode}): expected offset before release`);

      const releaseSteps = Math.round(0.75 * fps);
      let prevOx = ctrl.getState().offsetX;
      let prevOz = ctrl.getState().offsetZ;
      for (let i = 1; i <= releaseSteps; i++) {
        const y = mode === "lift" ? 0.12 : 0.0;
        const lift = mode === "jump" ? 0.09 : 0.0;
        const anchors = makeAnchors(0.12 + lastX, y, 0, -0.12 + lastX, 0.14, 0);
        const off = ctrl.update(anchors, lastX, 0, lift, dt);
        const slew = Math.hypot(off.x - prevOx, off.z - prevOz) / dt;
        assert.ok(slew <= DEFAULT_FOOT_PLANT_CONFIG.maxCorrectionSpeed + 1e-6);
        prevOx = off.x;
        prevOz = off.z;
      }
      const afterRelease = Math.hypot(ctrl.getState().offsetX, ctrl.getState().offsetZ);
      assert.ok(
        afterRelease < 0.002,
        `fps=${fps} (${mode}): expected smooth release to <2mm, got ${(afterRelease * 1000).toFixed(2)}mm`,
      );
    }

    // 2d. Heel-to-toe roll preservation (no pop on handoff, toe stays stabilized)
    {
      const ctrl = createFootPlantController();
      const totalSteps = Math.round(0.75 * fps);
      let prevOx = 0, prevOz = 0;
      let toeMinZ = Infinity, toeMaxZ = -Infinity;
      let rawToeMinZ = Infinity, rawToeMaxZ = -Infinity;
      for (let i = 0; i <= totalSteps; i++) {
        const t = i * dt;
        const driftZ = 0.038 * (t / 0.75);
        const heelLift = t < 0.45 ? 0 : Math.min(0.075, (t - 0.45) * 0.25);
        const toeLift = t < 0.2 ? Math.max(0, 0.045 * (1 - t / 0.2)) : 0;
        const anchors = makeAnchors(0.12, 0, driftZ, -0.12, 0.15, driftZ, 0, 0, heelLift, toeLift);
        const off = ctrl.update(anchors, 0, driftZ, 0, dt);
        if (i > 0) {
          const slew = Math.hypot(off.x - prevOx, off.z - prevOz) / dt;
          assert.ok(slew <= DEFAULT_FOOT_PLANT_CONFIG.maxCorrectionSpeed + 1e-6);
        }
        prevOx = off.x;
        prevOz = off.z;
        if (t >= 0.45) {
          rawToeMinZ = Math.min(rawToeMinZ, anchors[1].z);
          rawToeMaxZ = Math.max(rawToeMaxZ, anchors[1].z);
          toeMinZ = Math.min(toeMinZ, anchors[1].z + off.z);
          toeMaxZ = Math.max(toeMaxZ, anchors[1].z + off.z);
        }
      }
      assert.ok(
        toeMaxZ - toeMinZ < (rawToeMaxZ - rawToeMinZ) * 0.55,
        `fps=${fps}: toe should stay stable during heel lift`,
      );
    }

    // 2e. Intentional glide/slide preservation
    {
      const ctrl = createFootPlantController();
      const steps = Math.round(1.0 * fps);
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const x = 0.65 * t;
        const anchors = makeAnchors(0.12 + x, 0, 0, -0.12 + x, 0, 0);
        ctrl.update(anchors, x, 0, 0, dt);
      }
      const mag = Math.hypot(ctrl.getState().offsetX, ctrl.getState().offsetZ);
      assert.ok(mag < 0.012, `fps=${fps}: intentional glide should not stick, offset=${(mag * 1000).toFixed(2)}mm`);
    }

    // 2f. Multi-step intentional travel: bounded & zero cumulative offset after travel
    {
      const ctrl = createFootPlantController();
      const stepDur = 0.4;
      const numSteps = 10;
      const totalWalkSteps = Math.round(stepDur * numSteps * fps);
      let maxMag = 0;
      let rootX = 0;
      for (let i = 0; i <= totalWalkSteps; i++) {
        const t = i * dt;
        const stepIndex = Math.floor(t / stepDur);
        const phase = (t % stepDur) / stepDur;
        const leftStance = stepIndex % 2 === 0;
        rootX = 0.72 * t;
        const slip = -0.108 * (phase * stepDur);
        const stanceCenter = stepIndex * 0.72 * stepDur;
        const swingCenter = stanceCenter + (phase - 0.5) * 0.62;
        const swingY = Math.sin(Math.PI * phase) * 0.14;
        const lx = leftStance ? stanceCenter + slip : swingCenter;
        const ly = leftStance ? 0 : swingY;
        const rx = leftStance ? swingCenter : stanceCenter + slip;
        const ry = leftStance ? swingY : 0;
        const anchors = makeAnchors(lx, ly, 0.12, rx, ry, -0.12);
        const off = ctrl.update(anchors, rootX, 0, 0, dt);
        maxMag = Math.max(maxMag, Math.hypot(off.x, off.z));
      }
      assert.ok(maxMag <= DEFAULT_FOOT_PLANT_CONFIG.maxOffset + 1e-9);
      const releaseSteps = Math.round(0.8 * fps);
      for (let i = 1; i <= releaseSteps; i++) {
        const anchors = makeAnchors(rootX, 0.1, 0.12, rootX, 0.1, -0.12);
        ctrl.update(anchors, rootX, 0, 0.05, dt);
      }
      const residual = Math.hypot(ctrl.getState().offsetX, ctrl.getState().offsetZ);
      assert.ok(residual < 0.001, `fps=${fps}: expected zero cumulative offset, got ${(residual * 1000).toFixed(2)}mm`);
    }

    // 2g. Turn / flat-foot spin preservation
    {
      const ctrl = createFootPlantController();
      const steps = Math.round(0.65 * fps);
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const yaw = 3.5 * t;
        const anchors = makeAnchors(0.12, 0, 0, -0.12, 0.14, 0, yaw, 0);
        ctrl.update(anchors, 0, 0, 0, dt);
      }
      const mag = Math.hypot(ctrl.getState().offsetX, ctrl.getState().offsetZ);
      assert.ok(mag < 0.008, `fps=${fps}: spin should release cleanly, got ${(mag * 1000).toFixed(2)}mm`);
    }

    // 2h. Discontinuity resets (time gap, root teleport, anchor teleport, NaN)
    for (const kind of ["timeGap", "rootTeleport", "anchorTeleport", "nan"]) {
      const ctrl = createFootPlantController();
      const plantSteps = Math.round(0.35 * fps);
      let lastX = 0;
      for (let i = 0; i <= plantSteps; i++) {
        lastX = 0.03 * (i / plantSteps);
        ctrl.update(makeAnchors(0.12 + lastX, 0, 0, -0.12 + lastX, 0.14, 0), lastX, 0, 0, dt);
      }
      assert.ok(Math.hypot(ctrl.getState().offsetX, ctrl.getState().offsetZ) > 0.01);

      let out;
      if (kind === "timeGap") {
        out = ctrl.update(makeAnchors(0.12 + lastX, 0, 0, -0.12 + lastX, 0.14, 0), lastX, 0, 0, 0.35);
      } else if (kind === "rootTeleport") {
        out = ctrl.update(makeAnchors(0.45 + lastX, 0, 0, 0.21 + lastX, 0.14, 0), lastX + 0.33, 0, 0, dt);
      } else if (kind === "anchorTeleport") {
        out = ctrl.update(makeAnchors(0.45 + lastX, 0, 0, -0.12 + lastX, 0.14, 0), lastX, 0, 0, dt);
      } else {
        out = ctrl.update(makeAnchors(Number.NaN, 0, 0, -0.12, 0.14, 0), lastX, 0, 0, dt);
      }
      assert.equal(out.x, 0, `fps=${fps} (${kind}): expected X reset to 0`);
      assert.equal(out.z, 0, `fps=${fps} (${kind}): expected Z reset to 0`);
    }
  }

  // 3. End-to-end createVeilContact integration: disabled parity + opt-in ?footPlant=1 + shadows + vertical invariance + mode/inactive reset
  function createSyntheticRig() {
    const model = new THREE.Group();
    const hips = new THREE.Bone();
    hips.name = "mixamorigHips";
    hips.position.set(0, 0.95, 0);
    const leftFoot = new THREE.Bone();
    leftFoot.name = "mixamorigLeftFoot";
    leftFoot.position.set(0.12, -0.95, 0);
    const rightFoot = new THREE.Bone();
    rightFoot.name = "mixamorigRightFoot";
    rightFoot.position.set(-0.12, -0.95, 0);
    hips.add(leftFoot, rightFoot);
    model.add(hips);

    const verts = [
      // Left heel (bone 1)
      0.12, 0.0, -0.08, 0.13, 0.002, -0.07,
      // Left toe (bone 1)
      0.12, 0.0, 0.08, 0.13, 0.002, 0.09,
      // Right heel (bone 2)
      -0.12, 0.0, -0.08, -0.13, 0.002, -0.07,
      // Right toe (bone 2)
      -0.12, 0.0, 0.08, -0.13, 0.002, 0.09,
    ];
    const skinIndices = [
      1, 0, 0, 0, 1, 0, 0, 0,
      1, 0, 0, 0, 1, 0, 0, 0,
      2, 0, 0, 0, 2, 0, 0, 0,
      2, 0, 0, 0, 2, 0, 0, 0,
    ];
    const skinWeights = [
      1, 0, 0, 0, 1, 0, 0, 0,
      1, 0, 0, 0, 1, 0, 0, 0,
      1, 0, 0, 0, 1, 0, 0, 0,
      1, 0, 0, 0, 1, 0, 0, 0,
    ];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndices, 4));
    geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeights, 4));
    const body = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
    body.name = "Mirage_Body";
    const skeleton = new THREE.Skeleton([hips, leftFoot, rightFoot]);
    body.bind(skeleton);
    model.add(body);

    const scene = new THREE.Scene();
    const root = new THREE.Group();
    const deck = 0.14;
    root.position.set(0, deck, 0);
    root.add(model);
    scene.add(root);
    return { scene, root, model, body, hips, leftFoot, rightFoot, deck };
  }

  const origLocationDesc = Object.getOwnPropertyDescriptor(globalThis, "location");
  const origPerfNow = performance.now.bind(performance);

  function setSearch(search) {
    Object.defineProperty(globalThis, "location", {
      value: search === undefined ? undefined : { search },
      configurable: true,
      writable: true,
    });
  }

  try {
    for (const fps of [30, 60]) {
      const dt = 1 / fps;
      let fakeNow = 1000;
      performance.now = () => fakeNow;

      // Disabled parity (no ?footPlant=1)
      setSearch("?bg=veil");
      const rigOff = createSyntheticRig();
      const alignOff = createVeilContact(rigOff.model, rigOff.root, rigOff.deck, rigOff.scene);
      assert.ok(alignOff);

      // Opt-in enabled (?footPlant=1)
      setSearch("?bg=veil&footPlant=1");
      const rigOn = createSyntheticRig();
      const alignOn = createVeilContact(rigOn.model, rigOn.root, rigOn.deck, rigOn.scene);
      assert.ok(alignOn);
      await new Promise((r) => setTimeout(r, 10));

      const shadowOff = rigOff.scene.getObjectByName("Boot contact");
      const shadowOn = rigOn.scene.getObjectByName("Boot contact");
      assert.ok(shadowOff && shadowOn);

      const frames = Math.round(0.55 * fps);
      const offBootX = [];
      const onBootX = [];

      for (let i = 0; i <= frames; i++) {
        const t = i * dt;
        fakeNow = 1000 + t * 1000;
        const rawX = 0.04 * (t / 0.55);
        const rawY = 0.03 * Math.sin(t * 5);
        const rawZ = -0.02 * (t / 0.55);

        for (const rig of [rigOff, rigOn]) {
          rig.root.position.set(rawX, rig.deck + rawY, rawZ);
          rig.leftFoot.position.set(0.12, -0.95, 0);
          rig.rightFoot.position.set(-0.12, -0.80, 0);
        }

        alignOff(true, 0);
        alignOn(true, 0);

        // Disabled parity: X and Z are bit-for-bit identical to raw inputs
        assert.equal(rigOff.root.position.x, rawX);
        assert.equal(rigOff.root.position.z, rawZ);

        // Vertical invariance: Y grounding is bit-for-bit identical whether footPlant is on or off
        assert.equal(rigOn.root.position.y, rigOff.root.position.y);

        // Shadow position and anchors stay synced with corrected root
        assert.equal(shadowOn.position.x, rigOn.root.position.x);
        assert.equal(shadowOn.position.z, rigOn.root.position.z);
        const anchorsOff = shadowOff.material.uniforms.anchors.value;
        const anchorsOn = shadowOn.material.uniforms.anchors.value;
        const dx = rigOn.root.position.x - rigOff.root.position.x;
        const dz = rigOn.root.position.z - rigOff.root.position.z;
        for (let a = 0; a < 4; a++) {
          assert.ok(Math.abs(anchorsOn[a].x - (anchorsOff[a].x + dx)) < 1e-9);
          assert.ok(Math.abs(anchorsOn[a].z - (anchorsOff[a].z + dz)) < 1e-9);
          assert.ok(Math.abs(anchorsOn[a].y - anchorsOff[a].y) < 1e-9);
        }

        if (t >= 0.08) {
          offBootX.push(anchorsOff[0].x);
          onBootX.push(anchorsOn[0].x);
        }
      }

      const span = (arr) => Math.max(...arr) - Math.min(...arr);
      assert.ok(span(onBootX) < span(offBootX) * 0.45, `veilContact fps=${fps}: expected planted drift reduction`);

      // Mode change to non-learned (learnedLift = undefined) must immediately reset and leave X/Z untouched
      fakeNow += dt * 1000;
      rigOn.root.position.set(0.15, rigOn.deck, -0.05);
      alignOn(true, undefined);
      assert.equal(rigOn.root.position.x, 0.15);
      assert.equal(rigOn.root.position.z, -0.05);

      // Next learned frame after mode-change reset must start cleanly at 0 offset
      fakeNow += dt * 1000;
      rigOn.root.position.set(0.15, rigOn.deck, -0.05);
      alignOn(true, 0);
      assert.equal(rigOn.root.position.x, 0.15);
      assert.equal(rigOn.root.position.z, -0.05);

      // Build offset again, then inactive reset
      for (let i = 1; i <= Math.round(0.3 * fps); i++) {
        fakeNow += dt * 1000;
        const rx = 0.15 + 0.025 * (i / Math.round(0.3 * fps));
        rigOn.root.position.set(rx, rigOn.deck, -0.05);
        alignOn(true, 0);
      }
      assert.ok(Math.abs(rigOn.root.position.x - 0.175) > 0.005);

      fakeNow += dt * 1000;
      rigOn.root.position.set(0.2, rigOn.deck, 0.1);
      alignOn(false);
      assert.equal(shadowOn.visible, false);
      assert.equal(rigOn.root.position.x, 0.2);
      assert.equal(rigOn.root.position.z, 0.1);

      // Re-entering learned mode after inactive must start cleanly at 0 offset
      fakeNow += dt * 1000;
      rigOn.root.position.set(0.2, rigOn.deck, 0.1);
      alignOn(true, 0);
      assert.equal(rigOn.root.position.x, 0.2);
      assert.equal(rigOn.root.position.z, 0.1);
    }
  } finally {
    performance.now = origPerfNow;
    if (origLocationDesc) Object.defineProperty(globalThis, "location", origLocationDesc);
    else delete globalThis.location;
  }

  console.log(
    "FootPlant synthetic tests passed across 24/30/60/120 Hz:",
    summary.map((s) => `${s.fps}Hz ${s.rawMm}->${s.corrMm}mm`).join(", "),
  );
} finally {
  hook.deregister();
}
