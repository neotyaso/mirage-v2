// Run from studio with node --import tsx scripts/testVeilStage.ts
import { concertGLSL, createVeilConcert } from "../src/dance/veilConcert";
import { LANES, SIDES, type LightingPattern } from "../src/dance/lightingPatterns";
import { veilSpotTargets } from "../src/dance/stageScene";
import { sectionAtBar, TRACKS } from "../src/dance/show";
import { DanceAudio } from "../src/dance/audio";
import { directionAt, scores } from "../src/dance/direction";
import assert from "node:assert/strict";
import * as THREE from "three";
import { addCurtains } from "../src/dance/veilCurtains";
import { createVeilResolution } from "../src/dance/veilResolution";
import { createVeilLight } from "../src/dance/veilLight";
import { createVeilFocus } from "../src/dance/veilFocus";
import { createStageCamera, updateStageCamera } from "../src/dance/camera";

const stage = new THREE.Group();
stage.position.y = .14;
const motion = {
  clothAtlas: { value: null }, clothPeak: { value: new THREE.Vector3() }, clothBlend: { value: 0 },
};
const curtains = addCurtains(stage, {
  time: { value: 0 }, lift: { value: 0 }, glow: { value: 1 }, organza: { value: new THREE.Texture() },
}, motion);
const baked = stage.children.filter(panel => panel instanceof THREE.Mesh && panel.material.defines.WIND_BAKE);
assert.equal(baked.length, 8);
assert.equal(new Set(baked.map(panel => panel.name)).size, 8);
assert.equal(stage.children.length, 15 + 6 + 1);
stage.updateMatrixWorld(true);
for (const panel of stage.children) {
  assert.ok(panel instanceof THREE.Mesh);
  const geo: THREE.BufferGeometry = panel.geometry;
  for (const [name, attr] of Object.entries(geo.attributes)) {
    assert.ok(attr.array.every(Number.isFinite), panel.name + " / " + name);
    assert.equal(attr.count, geo.attributes.position.count);
  }
  assert.ok(geo.index?.array.every(i => i < geo.attributes.position.count), panel.name);
  assert.equal(panel.material.depthWrite, false);
  if (baked.includes(panel)) {
    assert.equal(panel.material.uniforms.clothAtlas, motion.clothAtlas);
    assert.ok(panel.material.uniforms.biasWind.value.w > 0);
  }
}

const camera = new THREE.PerspectiveCamera(36, 16 / 9, .1, 80);
const state = createStageCamera();
const frame = {
  dt: 0, mode: "dance" as const, fixed: false, reduceMotion: false, isVeil: true,
  baseRadius: 4.2, introEase: 1, pulse: 0, targetX: 0, targetY: 0, targetZ: 0,
};
updateStageCamera(camera, state, frame);
camera.updateMatrixWorld(true);
const ray = new THREE.Raycaster();
function layersAt(x: number, y: number) {
  ray.setFromCamera(new THREE.Vector2(x, y), camera);
  return new Set(ray.intersectObjects(stage.children).map(hit => hit.object)).size;
}

// Check the rest geometry, before GPU wind. The head has a clear patch
// of backlight and the sides have several independently coloured folds.
assert.equal(layersAt(0, .42), 0);
assert.ok(layersAt(-.65, .25) >= 3);
assert.ok(layersAt(.7, .35) >= 3);
for (let i = 0; i < 385; i++) {
  updateStageCamera(camera, state, { ...frame, dt: 1 / 60 });
  camera.updateMatrixWorld(true);
  const feet = new THREE.Vector3(0, stage.position.y, 0).project(camera);
  const head = new THREE.Vector3(0, stage.position.y + 1.72, 0).project(camera);
  assert.ok(feet.y > -.95 && head.y < .95, "Opening shot crops the standing figure");
}
updateStageCamera(camera, state, { ...frame, dt: .1, reduceMotion: true });
assert.equal(state.shot, "front");

for (const aspect of [390 / 844, 9 / 16, 3 / 4]) {
  const state = createStageCamera();
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
  const shots = new Set();
  for (let i = 0; i < 39 * 30; i++) {
    updateStageCamera(camera, state, { ...frame, dt: 1 / 30, baseRadius: 6.6 });
    camera.updateMatrixWorld(true);
    shots.add(state.shot);
    const head = new THREE.Vector3(0, .14 + 1.72, 0).project(camera);
    if (state.shot === "closeup_pan") {
      assert.ok(head.y < .97, "Portrait close-up crops the face");
      continue;
    }
    const feet = new THREE.Vector3(0, .14, 0).project(camera);
    assert.ok(feet.y > -.95 && head.y < .95, state.shot);
    const hand = new THREE.Vector3(.78, 1.37, 0).project(camera);
    assert.ok(Math.abs(hand.x) < 1, "Portrait crops the outstretched arm " + state.shot);
  }
  assert.equal(shots.size, 6);
}

// A single slow frame must not resize the renderer, nor should a stable
// device pay a quality penalty for having a large viewport.
const canvas: number[] = [], post: number[] = [];
const budget = createVeilResolution({ setPixelRatio: n => canvas.push(n) }, { setPixelRatio: n => post.push(n) });
budget.resize(1440, 900, 2);
for (let i = 0; i < 480; i++) budget.sample(i === 110 ? .25 : 1 / 60);
assert.deepEqual(canvas, [2]);
for (let i = 0; i < 100; i++) budget.sample(1 / 34);
assert.equal(canvas[1], 1920 / 1440);
budget.resize(390, 844, 3);
assert.equal(canvas.at(-1), 2);

// One slow camera cut should not soften the whole performance. If the
// load persists, recover once after six stable seconds and avoid hunting.
const run = (seconds: number, fps: number) => {
  for (let i = 0; i < seconds * fps; i++) budget.sample(1 / fps);
};
budget.resize(1671, 941, 1);
run(2.3, 38);
assert.equal(canvas.at(-1), 1);
run(4, 60);
assert.equal(canvas.at(-1), 1);
run(5, 38);
assert.ok(canvas.at(-1)! < 1);
run(9, 60);
assert.equal(canvas.at(-1), 1);
run(5, 38);
run(10, 60);
assert.ok(canvas.at(-1)! < 1);
budget.resize(1671, 941, 1);
run(2.3, 20);
assert.ok(canvas.at(-1)! < 1);
// A browser capped at 30 Hz stays sharp. An uneven 16.7 / 50 ms pattern
// also averages 30 fps but should trigger load shedding.
budget.resize(1440, 900, 2);
const initialCount = canvas.length;
for (let i = 0; i < 360; i++) budget.sample(1 / 30 + (i % 2 ? .0002 : -.0002));
assert.equal(canvas.length, initialCount);
for (let i = 0; i < 70; i++) budget.sample(i % 2 ? .05 : 1 / 60);
assert.equal(canvas.at(-1), 1920 / 1440);
run(8, 30);
assert.equal(canvas.at(-1), 1920 / 1440);
assert.deepEqual(canvas, post);

// The reflection still needs the physical drapes. The defocused plate and
// the boot shadows must stay out of its render layer.
const light = createVeilLight(stage);
const focus = createVeilFocus(stage, curtains.rear, light.texture);
assert.ok(curtains.rear.every(mesh => mesh.layers.isEnabled(2) && !mesh.layers.isEnabled(0)));
assert.ok(stage.children.at(-1)?.layers.isEnabled(1));
let released = 0;
const silk = stage.getObjectByName("Right sail") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
for (const key of ["silkSurface", "silkFibre"]) {
  const map: THREE.DataTexture = silk.material.uniforms[key].value;
  assert.equal(map.wrapS, THREE.RepeatWrapping);
  assert.ok(map.generateMipmaps);
  map.addEventListener("dispose", () => released++);
}
focus.dispose();
light.dispose();
curtains.dispose();
assert.equal(released, 2);
console.log("VEIL staging, lighting layers, camera framing and resolution passed");

assert.equal(directionAt("neon", 8, 60)?.shot, "portrait");
assert.equal(directionAt("neon", 240, 60)?.beat, 0);
for (const [i, cut] of scores.neon!.entries()) {
  assert.equal(directionAt("neon", cut.beat, 60)?.index, i);
  assert.equal(directionAt("neon", cut.beat, 60)?.progress, 0);
  assert.ok(cut.beat < 240);
  if (i) assert.ok(cut.beat > scores.neon![i-1].beat);
}
for (const aspect of [16/9, 390/844, 1]) {
  const lens = new THREE.PerspectiveCamera(36, aspect, .1, 80);
  const view = createStageCamera();
  const head = new THREE.Vector3(.23, 1.45, .17);
  const shot = { ...frame, dt: 1/60, head, direction: directionAt("neon", 15, 60) };
  updateStageCamera(lens, view, shot);
  lens.updateMatrixWorld(true);
  assert.equal(view.shot, "portrait");
  for (const x of [-.103, .103]) for (const y of [-.043, .208]) {
    const ndc = new THREE.Vector3(x, y, .055).add(head).project(lens);
    assert.ok(Math.abs(ndc.x) < 1 && Math.abs(ndc.y) < 1);
  }
  updateStageCamera(lens, view, { ...shot, direction: undefined });
  assert.equal(view.shot, "dolly_in");
  updateStageCamera(lens, view, shot);
  updateStageCamera(lens, view, { ...shot, fixed: true });
  assert.equal(view.shot, "front");
  assert.equal(lens.fov, 36);
  updateStageCamera(lens, view, { ...shot, reduceMotion: true });
  assert.equal(view.shot, "front");
}

// Change tempo mid-shot without rewinding the concert to bar zero.
const transport = new DanceAudio();
Object.assign(transport, {
  ctx: { currentTime: 26.125 }, source: { playbackRate: { setTargetAtTime() {} } }, _playing: true,
});
const before = transport.getPhase();
transport.setBpm(90);
assert.deepEqual(transport.getPhase(), before);
console.log("VEIL cut boundaries, tempo, portrait framing and camera overrides passed");

for (const fps of [30, 60, 120]) {
  const rig = createVeilConcert();
  function play(first: number, end: number, drop: boolean) {
    for (let i = 0; i < (end - first) * fps / 2; i++) {
      const beat = first + i * 2 / fps;
      rig.update(1/fps, beat, drop, directionAt("neon", beat, 60));
      assert.ok(rig.wash.toArray().every(Number.isFinite));
    }
  }
  play(24, 32, false);
  assert.ok(rig.wash.w > .8);
  assert.ok(rig.wash.z < .01);
  play(32, 33, true);
  assert.ok(rig.wash.z > 1 && rig.wash.x > 1);
  assert.ok(rig.uniforms.landingZ.value < 0);
  play(33, 36, true);
  assert.ok(rig.uniforms.landingZ.value > 0);
  assert.ok(rig.wash.x < 0);
  play(60, 62, true);
  assert.ok(rig.wash.z < .01);
  rig.update(1/fps, 62, false);
  assert.equal(rig.wash.length(), 0);
}
console.log("VEIL dimmer, moving spots, close shots and reset passed at 30/60/120 Hz");

// Compatibility with unchanged veilFocus and veilLacquer shaders and uniforms.
for (const token of [
  "uniform float landingZ;",
  "uniform vec4 wash;",
  "uniform vec3 gel;",
  "uniform vec4 laneInner;",
  "uniform vec4 laneCenter;",
  "uniform vec4 laneOuter;",
  "vec3 lamp(float side, float lane)",
  "vec3 landing(float side, float lane)",
  "float profile(float r2, float lane)",
]) {
  assert.ok(concertGLSL.includes(token), "concertGLSL missing " + token);
}

function glslLanding(rig: ReturnType<typeof createVeilConcert>, side: -1 | 1, lane: -1 | 0 | 1) {
  const { wash, landingZ, laneInner, laneCenter, laneOuter } = rig.uniforms;
  const pair = lane < -.5 ? laneInner.value : lane > .5 ? laneOuter.value : laneCenter.value;
  const dx = side < 0 ? pair.x : pair.z;
  const dz = side < 0 ? pair.y : pair.w;
  return new THREE.Vector3(
    side * (wash.value.x + lane * wash.value.y) + dx,
    .14,
    landingZ.value - lane * .52 + dz,
  );
}

function assertSixLanesValid(rig: ReturnType<typeof createVeilConcert>, label: string) {
  for (const side of SIDES) {
    const pts = LANES.map(lane => {
      const p = rig.landing(side, lane);
      const shaderPt = glslLanding(rig, side, lane);
      assert.ok(p.distanceTo(shaderPt) < 1e-6, `${label}: TS/GLSL mismatch (${side},${lane})`);
      assert.ok(p.toArray().every(Number.isFinite), `${label}: non-finite (${side},${lane})`);
      assert.equal(p.y, .14);
      assert.ok(Math.abs(p.x) <= 4.65 && p.z >= -2.4 && p.z <= 2.2, `${label}: out of deck (${side},${lane})`);
      return p;
    });
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        assert.ok(pts[i].distanceTo(pts[j]) > .3, `${label}: lanes ${i}/${j} collapsed on side ${side}`);
      }
    }
  }
  const liveTargets = veilSpotTargets(rig, 1, .14);
  assert.ok(liveTargets.right.distanceTo(rig.landing(1, 0)) < 1e-6, `${label}: right spot misaligned`);
  assert.ok(liveTargets.left.distanceTo(rig.landing(-1, 0)) < 1e-6, `${label}: left spot misaligned`);
  const restTargets = veilSpotTargets(rig, 0, .14);
  assert.equal(restTargets.right.distanceTo(new THREE.Vector3(0, 1, 0)), 0);
  assert.equal(restTargets.left.distanceTo(new THREE.Vector3(0, 1, 0)), 0);
}

type Checkpoint = { pattern: LightingPattern; values: number[] };
function captureRig(rig: ReturnType<typeof createVeilConcert>): Checkpoint {
  const values = [
    ...rig.wash.toArray(),
    rig.uniforms.landingZ.value,
    rig.silhouette,
    rig.release,
  ];
  for (const side of SIDES) {
    for (const lane of LANES) {
      const p = rig.landing(side, lane);
      values.push(p.x, p.z);
    }
  }
  return { pattern: rig.pattern, values };
}

function runSequence(fps: number, rig = createVeilConcert()) {
  const checkpoints = new Map<number, Checkpoint>();
  const patterns = new Set<LightingPattern>();
  let silhouetteRises = 0;
  let silhouetteFalls = 0;
  let prevSil = 0;
  let peakRelease = 0;
  let maxWaveAsymX = 0;
  let maxWaveAsymZ = 0;

  function stepRange(first: number, end: number, drop: boolean, onStep?: (beat: number) => void) {
    const steps = Math.round((end - first) * fps / 2);
    for (let i = 0; i < steps; i++) {
      const beat = first + i * 2 / fps;
      rig.update(1 / fps, beat, drop, directionAt("neon", beat, 60));
      patterns.add(rig.pattern);
      onStep?.(beat);
    }
  }

  stepRange(24, 32, false, beat => {
    if (beat < 28) assert.equal(rig.silhouette, 0, `silhouette started too early at beat ${beat}`);
    if (prevSil < .5 && rig.silhouette >= .5) silhouetteRises++;
    if (prevSil >= .5 && rig.silhouette < .5) silhouetteFalls++;
    prevSil = rig.silhouette;
  });
  assert.ok(rig.silhouette > .85, `expected rim silhouette peak at beat 32 (${fps} Hz)`);
  assert.ok(rig.wash.w > .8 && rig.wash.z < .01);
  assertSixLanesValid(rig, `blackout@${fps}`);
  checkpoints.set(32, captureRig(rig));

  stepRange(32, 33, true, () => {
    if (prevSil < .5 && rig.silhouette >= .5) silhouetteRises++;
    if (prevSil >= .5 && rig.silhouette < .5) silhouetteFalls++;
    prevSil = rig.silhouette;
    peakRelease = Math.max(peakRelease, rig.release);
  });
  assert.equal(rig.pattern, "fan");
  assert.ok(peakRelease > .4, `expected drop release surge (${fps} Hz)`);
  assert.ok(rig.silhouette < .05, `expected silhouette released by beat 33 (${fps} Hz)`);
  assert.ok(rig.landing(1, 1).x > rig.landing(1, 0).x && rig.landing(1, 0).x > rig.landing(1, -1).x);
  assertSixLanesValid(rig, `fan@${fps}`);
  checkpoints.set(33, captureRig(rig));

  stepRange(33, 36, true);
  assert.equal(rig.pattern, "cross");
  assert.ok(rig.landing(1, 0).x < 0 && rig.landing(-1, 0).x > 0 && rig.landing(1, 0).z > 0);
  assert.ok(rig.release < .15 && rig.silhouette < .01);
  assertSixLanesValid(rig, `cross@${fps}`);
  checkpoints.set(36, captureRig(rig));

  stepRange(36, 44, true);
  assert.equal(rig.pattern, "converge");
  assert.ok(Math.abs(rig.landing(1, 0).x) < .7);
  assertSixLanesValid(rig, `converge@${fps}`);
  checkpoints.set(44, captureRig(rig));

  stepRange(44, 54, true, beat => {
    if (beat >= 49) {
      const r = rig.landing(1, 0), l = rig.landing(-1, 0);
      maxWaveAsymX = Math.max(maxWaveAsymX, Math.abs(r.x + l.x));
      maxWaveAsymZ = Math.max(maxWaveAsymZ, Math.abs(r.z - l.z));
    }
  });
  assert.equal(rig.pattern, "wave");
  assert.ok(maxWaveAsymX > .3 && maxWaveAsymZ > .2, `wave must be asymmetric (${fps} Hz)`);
  assertSixLanesValid(rig, `wave@${fps}`);
  checkpoints.set(54, captureRig(rig));

  stepRange(54, 62, true);
  assert.ok(rig.wash.z < .01 && rig.release < .01);
  checkpoints.set(62, captureRig(rig));

  assert.equal(silhouetteRises, 1, `expected exactly one rim silhouette rise (${fps} Hz)`);
  assert.equal(silhouetteFalls, 1, `expected exactly one rim silhouette release (${fps} Hz)`);
  for (const required of ["fan", "cross", "converge", "wave"] as const) {
    assert.ok(patterns.has(required), `missing pattern ${required} (${fps} Hz)`);
  }
  return { rig, checkpoints };
}

const runs = new Map<number, ReturnType<typeof runSequence>>();
for (const fps of [30, 60, 120]) {
  const first = runSequence(fps);
  runs.set(fps, first);
  // Reset restores every uniform and internal envelope, and replay is bit-exact.
  first.rig.update(1 / fps, 62, false);
  assert.equal(first.rig.wash.length(), 0);
  assert.equal(first.rig.uniforms.landingZ.value, -1.18);
  assert.equal(first.rig.uniforms.laneInner.value.length(), 0);
  assert.equal(first.rig.uniforms.laneCenter.value.length(), 0);
  assert.equal(first.rig.uniforms.laneOuter.value.length(), 0);
  assert.equal(first.rig.silhouette, 0);
  assert.equal(first.rig.release, 0);
  assert.equal(first.rig.pattern, "fan");
  const replay = runSequence(fps, first.rig);
  for (const [beat, expected] of first.checkpoints) {
    const actual = replay.checkpoints.get(beat)!;
    assert.equal(actual.pattern, expected.pattern);
    assert.deepEqual(actual.values, expected.values, `non-deterministic after reset at beat ${beat} (${fps} Hz)`);
  }
}

// Verify 30 / 60 / 120 Hz convergence across all transition checkpoints.
for (const [fpsA, fpsB, tol] of [[30, 120, .09], [60, 120, .045]] as const) {
  const a = runs.get(fpsA)!.checkpoints;
  const b = runs.get(fpsB)!.checkpoints;
  for (const [beat, ca] of a) {
    const cb = b.get(beat)!;
    assert.equal(ca.pattern, cb.pattern, `pattern mismatch ${fpsA}/${fpsB} Hz at beat ${beat}`);
    for (let i = 0; i < ca.values.length; i++) {
      assert.ok(
        Math.abs(ca.values[i] - cb.values[i]) < tol,
        `rate drift ${fpsA}/${fpsB} Hz at beat ${beat} idx ${i}: ${ca.values[i]} vs ${cb.values[i]}`,
      );
    }
  }
}

// Full 60-bar pass: verify dusk/closeup protection and no-strobe smoothness.
{
  const rig = createVeilConcert();
  const fps = 60;
  let prevZ = 0;
  let prevDz = 0;
  let strobeReversals = 0;
  const totalSteps = 240 * fps / 2;
  for (let i = 0; i < totalSteps; i++) {
    const beat = i * 2 / fps;
    const section = sectionAtBar(TRACKS.neon, Math.floor(beat / 4));
    const cue = directionAt("neon", beat, 60)!;
    rig.update(1 / fps, beat, section.id === "drop", cue);
    const dz = rig.wash.z - prevZ;
    assert.ok(Math.abs(dz) * fps < 18, `abrupt brightness jump at beat ${beat}`);
    if (Math.abs(dz) > .015 && Math.abs(prevDz) > .015 && Math.sign(dz) !== Math.sign(prevDz)) {
      strobeReversals++;
    }
    prevDz = dz;
    prevZ = rig.wash.z;
    if (cue.light === "dusk") {
      assert.ok(rig.silhouette < .01, `dusk must not trigger rim silhouette at beat ${beat}`);
    }
    if ((cue.shot === "portrait" || cue.shot === "closeup_pan") && beat - cue.beat > 1.5) {
      assert.ok(rig.wash.z < .02 && rig.release < .02, `closeup not protected at beat ${beat}`);
    }
  }
  assert.equal(strobeReversals, 0, "unexpected rapid brightness reversal (strobe)");
}

// Verify 4-beat auto-direction style blackout -> drop release and NaN/dt safety.
{
  const rig = createVeilConcert();
  const fps = 60;
  let peakRelease = 0;
  for (let i = 0; i < 4 * fps / 2; i++) {
    const beat = i * 2 / fps;
    rig.update(1 / fps, beat, false, {
      beat: 0, shot: "dolly_in", light: "rouge", blackout: true, energy: .75, index: 0, progress: beat / 4,
    });
    if (beat < 2.5) assert.equal(rig.silhouette, 0);
  }
  assert.ok(rig.silhouette > .8 && rig.wash.w > .75 && rig.wash.z < .02);
  for (let i = 0; i < 4 * fps / 2; i++) {
    const beat = 4 + i * 2 / fps;
    rig.update(1 / fps, beat, true, {
      beat: 4, shot: "wide_pull", light: "gold", energy: .9, index: 1, progress: (beat - 4) / 4,
    });
    peakRelease = Math.max(peakRelease, rig.release);
  }
  assert.ok(peakRelease > .35 && rig.silhouette < .01 && rig.wash.z > .65);
  rig.update(Number.NaN, Number.NaN, true, {
    beat: 8, shot: "low_hero", light: "gold", index: 2, progress: Number.NaN,
  });
  assert.ok(rig.wash.toArray().every(Number.isFinite));
  assertSixLanesValid(rig, "nan-guard");
}
console.log("VEIL 6-lane patterns, spot alignment, rim silhouette release, closeup/no-strobe and 30/60/120 Hz determinism passed");
