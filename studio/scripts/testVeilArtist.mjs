// Node 24. Load both GLTFLoader and our .ts modules as ESM so every
// instanceof check sees the same copy of Three.js, without a browser.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith(".ts") && /^\.\/[\w-]+$/.test(specifier)) {
      specifier += ".ts";
    }
    const result = next(specifier, context);
    return specifier.endsWith(".ts") ? { ...result, format: "module-typescript" } : result;
  },
});
const { loadMixamoRig } = await import("../src/dance/mixamo.ts");
const { createVeilContact, jumpLift } = await import("../src/dance/veilContact.ts");
const { dressForVeil } = await import("../src/dance/veilCostume.ts");
const { createVeilOpening, VEIL_POSE_HOLD } = await import("../src/dance/veilOpening.ts");
const { createVeilArtist } = await import("../src/dance/veilArtist.ts");
const { scores } = await import("../src/dance/direction.ts");
const { createMotionProbe } = await import("../src/dance/motionMap.ts");
hook.deregister();

const asset = path => readFile(new URL("../public" + path, import.meta.url));
async function loadArtist() {
  const loader = new GLTFLoader();
  loader.register(() => ({
    name: "Geometry only",
    loadMaterial: async () => new THREE.MeshStandardMaterial(),
  }));
  loader.loadAsync = async url => {
    const bytes = await asset(url);
    return loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
  };
  const request = globalThis.fetch;
  try {
    globalThis.fetch = async url => new Response(await asset(url));
    return await loadMixamoRig(loader);
  } finally {
    globalThis.fetch = request;
  }
}

const rig = await loadArtist();
const scene = new THREE.Scene(), root = new THREE.Group(), deck = .14;
scene.add(root);
root.position.y = deck;
root.add(rig.model);
const fabric = Array.from({ length: 3 }, () => new THREE.Vector3());
dressForVeil(rig.model, fabric);
const probe = createMotionProbe(rig.model);
assert.ok(probe);
const liveHead = rig.model.getObjectByName("mixamorigHead");
const beforeProbe = liveHead.quaternion.clone();
const sample = probe(rig.actions.get("House_Dancing")?.getClip() ?? rig.actions.get("Idle").getClip(), 7.5);
assert.equal(sample[0].time, 7.5);
assert.ok(sample.length > 2 && sample.every(f => Number.isFinite(f.speed) && Math.abs(f.facing) <= 1.001));
assert.ok(sample.some(f => f.speed > .001));
assert.ok(beforeProbe.equals(liveHead.quaternion));
const artist = createVeilArtist(rig.model, fabric);
assert.ok(artist);
const lens = new THREE.PerspectiveCamera();
lens.position.set(.2, 1.7, 1);
const tracked = ["Neck", "Head", "LeftHandRing2"].map(name => rig.model.getObjectByName("mixamorig"+name));
const original = tracked.map(b => b.quaternion.clone());
for (let i = 0; i < 60; i++) {
  const gaze = artist.update(1/60, lens, i/30, new THREE.Vector3(-.08,0,0),
    { look: "down", progress: i/60, smile: .56 });
  if (i === 0) assert.ok(gaze.lower > .3 && gaze.smile === 0);
  if (i === 59) {
    assert.equal(gaze.smile, .56);
    assert.ok(fabric.every(v => v.length() > .005 && v.length() <= .0191));
    tracked.forEach((b,j) => assert.ok(!b.quaternion.equals(original[j])));
  }
  artist.restore();
  tracked.forEach((b,j) => assert.ok(b.quaternion.equals(original[j])));
}
artist.update(1/60, lens, 0, new THREE.Vector3());
assert.ok(fabric.every(v => v.length() === 0));
const portraits = scores.neon.filter(c => c.acting);
assert.equal(portraits.length, 5);
for (const cut of portraits) {
  for (let i = 0; i <= 100; ++i) {
    const gaze = artist.update(1/60, lens, cut.beat + i/25, new THREE.Vector3(), { ...cut, progress: i/100 });
    assert.ok(Object.values(gaze).every(Number.isFinite));
    if (i === 50) assert.equal(gaze.wink, cut.acting === "wink" ? 1 : 0);
    if (i === 100 && cut.acting === "resolve") assert.equal(gaze.focus, 1);
    if (i === 100 && cut.acting === "farewell") assert.ok(gaze.lower > .2);
    if (i === 50 && cut.acting === "wistful") assert.ok(gaze.brow < 0);
    artist.restore();
  }
}
const body = rig.model.getObjectByName("Mirage_Body");
assert.ok(body instanceof THREE.SkinnedMesh);
assert.ok(body.material instanceof THREE.MeshPhysicalMaterial);
assert.equal(body.material.emissive.getHex(), 0);
assert.equal(body.material.emissiveMap, null);
assert.ok(body.material.sheen > 0);
const physical = THREE.ShaderLib.physical;
const shader = {
  uniforms: {},
  vertexShader: physical.vertexShader,
  fragmentShader: physical.fragmentShader,
};
body.material.onBeforeCompile(shader);
assert.equal(shader.uniforms.veilSway?.value, fabric);
assert.notEqual(shader.vertexShader, physical.vertexShader);
assert.notEqual(shader.fragmentShader, physical.fragmentShader);
assert.ok(shader.vertexShader.includes("uniform vec3 veilSway[3]") && shader.vertexShader.includes("varying vec3 garment"));
assert.ok(shader.vertexShader.includes("#include <begin_vertex>") && shader.vertexShader.includes("#include <skinning_vertex>"));
assert.ok(shader.fragmentShader.includes("varying vec3 garment") && shader.fragmentShader.includes("material.sheenColor"));
assert.ok(shader.fragmentShader.includes("#include <metalnessmap_fragment>") && shader.fragmentShader.includes("#include <lights_physical_fragment>"));
assert.equal(shader.fragmentShader.match(/totalEmissiveRadiance/g)?.length, physical.fragmentShader.match(/totalEmissiveRadiance/g)?.length);
const { position, skinIndex, skinWeight } = body.geometry.attributes;
assert.ok(position.array.every(Number.isFinite));
const boots = [];
for (let i = 0; i < position.count; i++) {
  if (position.getY(i) < .05) boots.push(i);
  let sum = 0;
  for (let k = 0; k < 4; k++) {
    const weight = skinWeight.getComponent(i, k);
    const bone = body.skeleton.bones[skinIndex.getComponent(i, k)];
    assert.ok(bone && weight >= 0 && weight <= 1);
    if (weight && position.getY(i) > 1.15) {
      const opposite = position.getX(i) > 0 ? "Right" : "Left";
      assert.ok(!bone.name.includes(opposite), "Sleeve attached to opposite arm");
    }
    sum += weight;
  }
  assert.ok(Math.abs(sum - 1) < .0001);
}
assert.ok(boots.length > 1000);
const align = createVeilContact(rig.model, root, deck, scene);
const shadow = scene.getObjectByName("Boot contact");
assert.ok(align && shadow);
assert.equal(shadow.visible, false);
assert.equal(shadow.layers.mask, 1 << 1);
const point = new THREE.Vector3();
const cuffs = body.getObjectByName("VEIL cuffs");
assert.ok(cuffs instanceof THREE.SkinnedMesh && cuffs.skeleton === body.skeleton);

// Keep both contact points of the supporting boot on the floor. The other
// boot should clear the stage until the transition into the first downbeat.
const idle = rig.actions.get("Idle").play();
const opening = createVeilOpening(rig);
assert.equal(opening(0), 1);
rig.mixer.update(VEIL_POSE_HOLD);
align();
root.updateMatrixWorld(true);
let heel = Infinity, toe = Infinity, raised = Infinity;
for (const i of boots) {
  body.getVertexPosition(i, point).applyMatrix4(body.matrixWorld);
  if (position.getX(i) < 0) raised = Math.min(raised, point.y - deck);
  else if (position.getZ(i) > -.02) toe = Math.min(toe, point.y - deck);
  else heel = Math.min(heel, point.y - deck);
}
assert.ok(Math.abs(heel) < .003 && Math.abs(toe) < .003);
assert.ok(raised > .10);
const wrist = side => rig.model.getObjectByName("mixamorig" + side + "Hand").getWorldPosition(new THREE.Vector3());
const left = wrist("Left"), right = wrist("Right");
assert.ok(left.x - right.x > 1);
assert.ok(right.y - left.y > .17);
const dancing = rig.actions.get("House_Dancing").reset().play();
idle.crossFadeTo(dancing, .28, false);
let weight = 1;
for (let frame = 1; frame <= 50; frame++) {
  const next = opening(VEIL_POSE_HOLD + frame / 60);
  rig.mixer.update(1 / 60);
  root.updateMatrixWorld(true);
  assert.ok(next <= weight && weight - next < .04);
  assert.ok(Math.abs(next + idle.getEffectiveWeight() + dancing.getEffectiveWeight() - 1) < 1e-5);
  left.copy(wrist("Left"));
  right.copy(wrist("Right"));
  for (let i = 0; i < cuffs.geometry.attributes.position.count; i += 13) {
    cuffs.getVertexPosition(i, point).applyMatrix4(cuffs.matrixWorld);
    const joint = cuffs.geometry.attributes.position.getX(i) < 0 ? right : left;
    assert.ok(point.distanceTo(joint) < .1);
  }
  weight = next;
}
assert.equal(opening(1.88), 0);
assert.equal(dancing.weight, 1);
assert.ok(dancing.time > .8);
console.log("VEIL opening sole clearance in mm (heel, toe, raised)", [heel, toe, raised].map(n => (n * 1000).toFixed(2)));

let count = 0, within = 0, before = 0, minGap = Infinity, maxGap = -Infinity;
const clips = ["Robot_Hip_Hop_Dance", "Twist_Dance", "Macarena_Dance", "House_Dancing"];
for (const name of clips) {
  const action = rig.actions.get(name);
  assert.ok(action, name);
  rig.mixer.stopAllAction();
  action.reset().play();
  for (let t = 0; t < action.getClip().duration; t += .05) {
    root.position.y = deck;
    rig.mixer.setTime(t);
    align(true);
    root.updateMatrixWorld(true);
    assert.ok(shadow.visible);
    assert.ok(shadow.material.uniforms.anchors.value.every(p => p.toArray().every(Number.isFinite)));
    // Independently inspect the full soles, including points between the
    // sparse heel and toe samples used at runtime.
    let gap = Infinity;
    for (const i of boots) {
      body.getVertexPosition(i, point).applyMatrix4(body.matrixWorld);
      gap = Math.min(gap, point.y - deck);
    }
    minGap = Math.min(minGap, gap);
    maxGap = Math.max(maxGap, gap);
    if (Math.abs(gap - (root.position.y - deck)) <= .005) before++;
    if (Math.abs(gap) <= .005) within++;
    count++;
  }
}
assert.ok(minGap > -.003);
assert.ok(maxGap > .015 && maxGap < .08, "Keep airborne steps");
assert.ok(within / count >= .98);
root.position.y = deck + .17;
align(false);
assert.equal(root.position.y, deck + .17);
assert.equal(shadow.visible, false);
console.log("VEIL", position.count, "skinned vertices,", boots.length, "sole vertices,", count,
  "poses, within 5mm before/after", before, within, "range in mm", (minGap * 1000).toFixed(2), (maxGap * 1000).toFixed(2));

const drift = { times: [0, .4, .8], y: [1, 1.4, 1.4] };
assert.equal(jumpLift(drift, 1, .4, 1.4, 1), 0);
const lift = jumpLift({ ...drift, y: [1, 1.16, 1] }, 1, .4, 1.16, 1);
assert.ok(Math.abs(lift - .1) < 1e-6);
for (const offset of [-.32, .45]) {
  for (const target of [0, lift]) {
    root.position.y = deck + offset;
    align(true, target);
    root.updateMatrixWorld(true);
    let gap = Infinity;
    for (const i of boots) {
      body.getVertexPosition(i, point).applyMatrix4(body.matrixWorld);
      gap = Math.min(gap, point.y - deck);
    }
    assert.ok(Math.abs(gap - target) < .005);
  }
}
