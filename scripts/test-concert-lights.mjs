import assert from "node:assert/strict";
import { createRequire } from "node:module";

const fromStudio = createRequire(new URL("../studio/package.json", import.meta.url));
fromStudio("tsx/cjs");
const THREE = fromStudio("three");
const { createConcertLights } = fromStudio("./src/dance/concertLights.ts");
const { TRACKS, sectionAtBar } = fromStudio("./src/dance/show.ts");

const scene = new THREE.Scene();
const update = createConcertLights(scene, 0.14);
const beams = scene.children[0].children.filter(mesh => mesh.material.isShaderMaterial);
assert.equal(beams.length, 8);

function sample(bar, reduced = false) {
  const section = sectionAtBar(TRACKS.neon, bar);
  for (let frame = 0; frame < 60; frame++) {
    update(1 / 60, section, bar * 4 + frame / 30, 0.4, reduced);
  }
  for (const beam of beams) {
    assert.ok(Number.isFinite(beam.material.uniforms.power.value));
    assert.ok(Math.abs(beam.quaternion.length() - 1) < 1e-6);
  }
  return beams.filter(beam => beam.visible).length;
}

assert.equal(sample(0), 2);
assert.equal(sample(8), 8);
const fan = beams[0].quaternion.clone();
assert.equal(sample(16), 8);
assert.ok(fan.angleTo(beams[0].quaternion) > 0.1);
assert.equal(sample(24), 0);
assert.equal(sample(32), 8);
assert.equal(sample(40, true), 0);
assert.equal(sample(48), 8);
for (let i = 0; i < 60; i++) update(1 / 60, null, 0, 0, false);
assert.ok(beams.every(beam => !beam.visible));
console.log("PASS concert lights");
