// pnpm --dir studio exec tsx scripts/bakeVoid.ts
// Bake the static architecture into standard 32-byte Gaussian splats in Three.js coordinates.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { voidLayout, type Slab } from "../src/dance/voidLayout";

const output = resolve(__dirname, "../public/models/void");
let data = Buffer.alloc(32 * 262_144);
let count = 0;
let seed = 109;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
const byte = (value: number) => Math.min(255, Math.max(0, Math.round(value)));

// Flatten the covariance perpendicular to the surface. All slab faces are axis aligned.
function emit(p: number[], scales: number[], light: number, warm: number, opacity = 250) {
  const offset = count++ * 32;
  if (offset === data.length) data = Buffer.concat([data, Buffer.alloc(data.length)]);
  for (let axis = 0; axis < 3; axis++) {
    data.writeFloatLE(p[axis], offset + 4 * axis);
    data.writeFloatLE(scales[axis], offset + 12 + 4 * axis);
  }
  data[offset + 24] = byte(0.89 * light + warm);
  data[offset + 25] = byte(0.97 * light + 0.79 * warm);
  data[offset + 26] = byte(1.09 * light + 0.55 * warm);
  data[offset + 27] = opacity;
  data.writeUInt32LE(0x808080ff, offset + 28); // w, x, y, z
}

function bakeFace(box: Slab, axis: number, side: number) {
  const [cx, cy, cz, w, h, d] = box;
  const center = [cx, cy, cz], size = [w, h, d];
  const u = axis === 0 ? 2 : 0;
  const v = axis === 1 ? 2 : 1;
  const p = [...center];
  p[axis] += side * size[axis] / 2;

  // Cull faces on the building exterior or outside the envelope of the stage cameras.
  if (axis === 1 && (side > 0 || cy < 3.6)) return;
  if (axis === 0 && cx * side > 0 && Math.abs(cx) >= 8) return;
  if (axis === 2 && side < 0 && p[2] < -2) return;
  if (axis === 2 && side > 0 && p[2] > 6) return;
  if (axis !== 1 && cy > 7.2) return;

  const pillar = h === 7.2 && w === 0.9;
  const detail = pillar && cz > -9;
  const step = detail ? 0.04 : pillar ? 0.074 : cy > 6 ? 0.18 : 0.125;
  const nx = Math.ceil(size[u] / step), ny = Math.ceil(size[v] / step);
  const dx = size[u] / nx, dy = size[v] / ny;
  const scale = [0.006, 0.006, 0.006];
  scale[u] = dx * 0.79;
  scale[v] = dy * 0.79;

  for (let i = 0; i < nx; i++) {
    const streak = (random() - 0.5) * 0.095;
    for (let j = 0; j < ny; j++) {
      p[u] = center[u] + (i + 0.5 + (random() - 0.5) * 0.19) * dx - size[u] / 2;
      p[v] = center[v] + (j + 0.5 + (random() - 0.5) * 0.19) * dy - size[v] / 2;
      const [x, y, z] = p;
      const a = p[u], b = p[v];
      const opening = Math.abs(x);
      // Indirect light falls off into the rear corridor and towards the foot of the walls.
      const depth = Math.max(0.23, Math.min(1, (z + 18) / 13));
      const foot = 1 - 0.63 * Math.exp(-y * 2.7);
      const band = (a + 0.42 * y + 0.8) / 5.4;
      const skylight = Math.exp(-26 * (band - Math.round(band)) ** 2);
      const light = axis === 1 ? 31 : axis === 0 ? 50 : 80;
      const ambient = (light + 23 * skylight) * depth * foot + 9;
      const wash = 104 * Math.exp(-1.3 * Math.abs(z + 4.05) - 1.8 * Math.abs(opening - 3.15)
        - 0.34 * (y - 2.25) ** 2);
      const stains = Math.sin(a * 7 + Math.sin(b * 4)) * 0.046 + Math.sin(21 * b + 13 * a) * 0.031;
      const grain = 1 + streak + stains + (random() - 0.5) * 0.32 - (random() < 0.018 ? 0.32 : 0);
      const edge = Math.min(i, nx - 1 - i, j, ny - 1 - j) === 0;
      const tone = grain * (edge ? 0.74 : 1);
      emit(p, scale, ambient * tone, wash * tone);

      // Short, dark surface splats on top of the concrete for formwork joints and tie holes.
      if (axis === 1 || cy > 6) continue;
      const seam = Math.abs(b - Math.round(b / 0.9) * 0.9) < dy * 0.5;
      const hole = detail && Math.abs(a / 0.45 - Math.floor(a / 0.45) - 0.5) < dx / 0.9 &&
        Math.abs(b / 0.45 - Math.floor(b / 0.45) - 0.5) < dy / 0.9;
      if (seam || hole) {
        const surface = [...p], radii = [...scale];
        surface[axis] += side * 0.012;
        radii[axis] = 0.002;
        if (seam) {
          surface[v] = Math.round(b / 0.9) * 0.9;
          radii[v] = 0.006;
        } else {
          radii[u] = radii[v] = 0.016;
        }
        emit(surface, radii, 9, 0, seam ? 168 : 240);
      }
    }
  }
}

for (const box of voidLayout()) {
  for (let axis = 0; axis < 3; axis++) {
    for (const side of [-1, 1]) bakeFace(box, axis, side);
  }
}
mkdirSync(output, { recursive: true });
writeFileSync(resolve(output, "concrete.splat"), data.subarray(0, count * 32));
console.log("VOID splats:", count);
