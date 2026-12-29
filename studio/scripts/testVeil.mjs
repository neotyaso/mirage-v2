import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Vector3 } from "three";

const data = new Float32Array(readFileSync(new URL("../public/textures/veil/poses.bin", import.meta.url)).buffer);
assert.equal(data.byteLength, 97 * 21 * 3 * 4 * 4);
assert.ok(data.every(Number.isFinite));
const width = 97, size = width * 21;
const frame = k => Array.from({length:size}, (_,i) => new Vector3().fromArray(data,4*(k*size+i)));
const rest = frame(0), middle = frame(1), open = frame(2);
let maxStrain = 0;
for (let k = 0; k <= 32; k++) {
  const w = k / 32;
  const points = rest.map((v,i) => v.clone().multiplyScalar((1-w)*(1-2*w))
    .addScaledVector(middle[i],4*w*(1-w)).addScaledVector(open[i],w*(2*w-1)));
  for (let i = 0; i < size; i++) {
    if (i % width === width-1) assert.ok(points[i].distanceTo(rest[i]) < 1e-6);
    if (i % width === 0) assert.ok(Math.abs(points[i].x - rest[i].x - .96*w) < 1e-6);
    for (const j of [i+1,i+width]) {
      if (j >= size || (j === i+1 && j % width === 0)) continue;
      const ratio = points[i].distanceTo(points[j])/rest[i].distanceTo(rest[j]);
      assert.ok(ratio > .25 && ratio < 1.25, `rail ${k} edge ${i} -> ${j} ratio ${ratio}`);
      maxStrain = Math.max(maxStrain,ratio-1);
    }
  }
}
console.log("VEIL 33 poses, max edge stretch", (maxStrain*100).toFixed(1)+"%");
