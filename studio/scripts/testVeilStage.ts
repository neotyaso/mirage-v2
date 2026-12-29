// Run from studio with node --import tsx scripts/testVeilStage.ts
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
