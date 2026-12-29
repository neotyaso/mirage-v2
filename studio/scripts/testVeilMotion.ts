import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LinearFilter } from "three";
import { createVeilMotion, decodeVeilMotion } from "../src/dance/veilMotion";

const raw = readFileSync(join(__dirname, "../public/textures/veil/sail.vat"));
const file = Uint8Array.from(raw).buffer;
const { map, peak } = decodeVeilMotion(file);
const { width, height, data } = map.image;
assert.ok(data instanceof Uint8Array);
assert.deepEqual([width, height], [768, 960]);
assert.equal(map.magFilter, LinearFilter);
assert.equal(map.generateMipmaps, false);
assert.throws(() => decodeVeilMotion(file.slice(0, 12)), /atlas/);
for (const [offset, value] of [[0, 0], [4, 192], [12, 48], [20, NaN], [24, -1]]) {
  const corrupt = file.slice(0);
  new DataView(corrupt).setFloat32(offset, value, true);
  assert.throws(() => decodeVeilMotion(corrupt), /Invalid VEIL/);
}

// Inspect the swatch before the individual cuts rotate and attenuate it.
// Compare the last-to-first step to the full distribution of internal steps.
const scale = peak.toArray().map(n => n / 127);
const texel = (frame: number, x: number, y: number) =>
  4 * ((80 * Math.floor(frame / 16) + y) * width + 48 * (frame % 16) + x);
let maxStep = 0, compression = 0;
const steps: number[] = [];
for (let t = 0; t < 192; t++) {
  let sum = 0;
  for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 48; x++) {
      const curr = texel(t, x, y), prev = texel((t + 191) % 192, x, y);
      let squared = 0;
      for (let k = 0; k < 3; k++) {
        if (y === 0) assert.equal(data[curr + k], 128, "The rail must not move");
        squared += ((data[curr + k] - data[prev + k]) * scale[k]) ** 2;
      }
      compression += data[curr + 3];
      maxStep = Math.max(maxStep, Math.sqrt(squared));
      sum += squared;
    }
  }
  steps.push(Math.sqrt(sum / (48 * 80)));
}
const [seam, ...otherSteps] = steps;
assert.ok(Math.min(...steps) > .0001, "Unexpected frozen frame");
assert.ok(seam <= 1.1 * Math.max(...otherSteps));
assert.ok(maxStep < .05);
assert.ok(compression > 0 && compression < 255 * 48 * 80 * 192);
map.dispose();

async function loading() {
  const request = globalThis.fetch;
  const warn = console.warn;
  const warnings: unknown[][] = [];
  try {
    console.warn = (...args) => warnings.push(args);
    globalThis.fetch = async () => new Response(file);
    const motion = createVeilMotion(new AbortController().signal);
    assert.equal(motion.gust(1), 0);
    await motion.ready;
    assert.ok(motion.uniforms.clothAtlas.value);
    motion.update(.1, false);
    assert.ok(Math.abs(motion.uniforms.clothBlend.value - .15) < 1e-6);
    motion.update(0, true);
    assert.equal(motion.uniforms.clothBlend.value, 1);
    assert.equal(motion.gust(0), motion.gust(8));
    assert.equal(motion.gust(-.25), motion.gust(7.75));
    const wind = steps.map((_, i) => motion.gust(i / 24));
    assert.ok(Math.max(...wind) - Math.min(...wind) > .7);
    let freed = false;
    motion.uniforms.clothAtlas.value.addEventListener("dispose", () => { freed = true; });
    motion.dispose();
    assert.ok(freed);
    assert.equal(motion.gust(1), 0);

    const abort = new AbortController();
    const cancelled = createVeilMotion(abort.signal);
    abort.abort();
    cancelled.dispose();
    await cancelled.ready;
    assert.equal(cancelled.uniforms.clothAtlas.value, null);
    assert.equal(warnings.length, 0);
    for (const response of [new Response(null, { status: 404 }), new Response(file.slice(0, 10))]) {
      globalThis.fetch = async () => response;
      const fallback = createVeilMotion(new AbortController().signal);
      await fallback.ready;
      fallback.update(1, false);
      assert.equal(fallback.uniforms.clothBlend.value, 0);
      assert.equal(fallback.uniforms.clothAtlas.value, null);
      fallback.dispose();
    }
    assert.equal(warnings.length, 2);
  } finally {
    globalThis.fetch = request;
    console.warn = warn;
  }
}
void loading().then(() => {
  const mm = (n: number) => (n * 1000).toFixed(2);
  console.log("VEIL 192 frames, seam RMS", mm(seam), "mm, max internal RMS", mm(Math.max(...otherSteps)), "mm, loading and fallback passed");
});
