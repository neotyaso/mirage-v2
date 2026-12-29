// Run with node studio/scripts/bakeVeil.mjs. Units are metres in deck space.
import { writeFileSync } from "node:fs";
import { Vector3 } from "three";

const W = 97, H = 21;
const rest = [], links = [], mobility = [];
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const u = x / (W - 1), v = y / (H - 1), t = 1 - u;
    const hem = -.7*t**3 + 7.2*t*t*u + 1.5*t*u*u + 5.5*u**3;
    const fold = Math.sin(11*v + 4*u) + .26*Math.sin(25*v - 7*u);
    const i = rest.length;
    rest.push(new Vector3(.72 + 9.28*u - .65*v, hem + 1.12*v*(.86+.24*Math.cos(5*u+7)), -3+.14*fold));
    mobility.push(x === 0 || x === W - 1 ? 0 : 1);
    function bind(j, stiffness) {
      links.push([i, j, rest[i].distanceTo(rest[j]), stiffness]);
    }
    if (x) bind(i-1, 1);
    if (y) bind(i-W, 1);
    if (x && y) bind(i-W-1, .66);
    if (y && x < W-1) bind(i-W+1, .66);
    if (x > 1) bind(i-2, .32);
    if (y > 1) bind(i-2*W, .32);
  }
}

function simulate() {
  const p = rest.map(v => v.clone()), prev = rest.map(v => v.clone());
  const delta = new Vector3();
  const frames = [rest];
  for (let step = 1; step <= 90; step++) {
    const phase = step / 90;
    for (let i = 0; i < p.length; i++) {
      const a = p[i], anchor = rest[i], u = (i % W)/(W-1);
      if (!mobility[i]) {
        // Slide the inner corner along the stage rail.
        a.x = anchor.x + (1-u)*.96*phase;
        continue;
      }
      delta.subVectors(a, prev[i]).multiplyScalar(.965);
      prev[i].copy(a);
      a.add(delta);
      const gust = Math.sin(phase*Math.PI - u*2.8 + .55*anchor.y);
      a.y += (.00048 + .00067*gust - .00036);
      a.z += .00142*gust;
      a.lerp(anchor, .00095);
    }
    // Distance constraints on warp, weft, diagonals and second neighbours.
    for (let k = 0; k < 36; k++) {
      for (const [i,j,length,stiffness] of links) {
        const w = mobility[i]+mobility[j];
        if (!w) continue;
        delta.subVectors(p[j],p[i]);
        delta.multiplyScalar(stiffness*(1-length/Math.max(1e-8,delta.length()))/w);
        p[i].addScaledVector(delta,mobility[i]);
        p[j].addScaledVector(delta,-mobility[j]);
      }
    }
    if (step === 45 || step === 90) frames.push(p.map(v=>v.clone()));
  }
  return frames;
}

const frames = simulate();
const positions = [];
for (const frame of frames) {
  for (const point of frame) positions.push(...point, 1);
  const stretch = links.map(([i,j,len]) => frame[i].distanceTo(frame[j])/len);
  console.log("max stretch", Math.max(...stretch).toFixed(3));
}
if (frames.length !== 3 || !positions.every(Number.isFinite)) throw Error("Invalid VEIL bake");
writeFileSync(new URL("../public/textures/veil/poses.bin", import.meta.url), new Float32Array(positions));
