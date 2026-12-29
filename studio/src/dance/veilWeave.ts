import * as THREE from "three";

// Varying lengths of slightly crimped yarn. Each strand contributes height
// on both sides of the nearest texel, wrapping across tile boundaries.
function filaments(size: number) {
  const height = new Float32Array(size * size);
  let seed = 743;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 3800; i++) {
    const x = Math.floor(random() * size), y = random() * size;
    const length = 4 + Math.floor(27 * random() ** 2);
    const twist = (random() - .5) * 1.46, phase = random() * 6.28;
    const weight = .28 + .72 * random();
    for (let k = 0; k <= length; k++) {
      const t = k / length;
      const h = y + k * twist + .64 * Math.sin(.48 * k + phase) + .46 * random() + size;
      const alpha = Math.sin(Math.PI * t) * weight;
      const row = Math.floor(h), f = h - row;
      height[(row % size) * size + (x + k) % size] += alpha * (1 - f);
      height[((row + 1) % size) * size + (x + k) % size] += alpha * f;
    }
  }
  return height;
}

// Two seamless linear-data tiles. X follows the warp. The over/under
// crossings change both the local slope and the dominant fibre direction.
export function createVeilWeave() {
  const size = 256;
  const surface = new Uint8Array(size * size * 4); // normal XY, roughness, thickness
  const fibre = new Uint8Array(size * size * 4);   // dye RGB, warp share of the specular direction
  const threads = filaments(size);
  const tau = 2 * Math.PI;
  const byte = (x: number) => Math.round(255 * THREE.MathUtils.clamp(x, 0, 1));
  let random = 73;
  for (let y = 0; y < size; y++) {
    const v = tau * y / size;
    for (let x = 0; x < size; x++) {
      const u = tau * x / size;
      const i = 4 * (y * size + x);
      random = (Math.imul(1664525, random) + 1013904223) >>> 0;
      const fuzz = random / 4294967296 - .5;
      const crimp = Math.sin(3 * u + 7 * v) * .44 + Math.sin(9 * u - 4 * v) * .19;
      const a = 37 * v + crimp + .25 * Math.sin(11 * v);
      const b = 31 * u - .83 * crimp + .41 * Math.cos(13 * u);
      const warp = Math.cos(a), weft = Math.cos(b);
      const over = .5 + .46 * warp * weft;
      const knot = Math.sin(19 * v + crimp) * Math.cos(3 * u + v);
      const nap = .22 * warp * warp + .12 * weft * weft + .19 * knot + .54 * fuzz;
      surface[i] = byte(.5 + .25 * Math.sin(2 * b) * (1 - over) + .21 * fuzz);
      surface[i + 1] = byte(.5 + .34 * Math.sin(2 * a) * over + .23 * fuzz + .1 * knot);
      surface[i + 2] = byte(.45 - .13 * over + .21 * nap);
      const strand = threads[y * size + x];
      surface[i + 3] = byte(.27 + .54 * nap + .07 * warp * weft + .52 * strand);
      fibre[i] = byte(.77 + .26 * nap);
      fibre[i + 1] = byte(.036 + .023 * nap + .014 * fuzz);
      fibre[i + 2] = byte(.012 + .012 * nap);
      fibre[i + 3] = byte(.54 + .45 * over - .2 * weft * weft);
    }
  }
  function tile(data: Uint8Array) {
    const tex = new THREE.DataTexture(data, size, size);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  }
  const silkSurface = tile(surface);
  const silkFibre = tile(fibre);
  return {
    uniforms: { silkSurface: { value: silkSurface }, silkFibre: { value: silkFibre } },
    dispose() {
      silkSurface.dispose();
      silkFibre.dispose();
    },
  };
}
