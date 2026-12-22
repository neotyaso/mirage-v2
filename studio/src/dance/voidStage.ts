import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { SectionId } from "./show";

// A 3.6 m square repeat. Four rows of 1.8 × 0.9 m formwork, with recessed ties.
function castConcrete() {
  const size = 1024;
  const grey = new Float32Array(size * size);
  let seed = 431;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  function grain(nx: number, ny: number, amplitude: number) {
    const grid = Float32Array.from({ length: nx * ny }, () => (random() - 0.5) * amplitude);
    for (let y = 0; y < size; y++) {
      const v = y * ny / size;
      const a = Math.floor(v) * nx, b = (a + nx) % grid.length;
      const fy = v % 1;
      for (let x = 0; x < size; x++) {
        const u = x * nx / size;
        const i = Math.floor(u), j = (i + 1) % nx, fx = u % 1;
        grey[y * size + x] +=
          (grid[a+i] * (1-fx) + grid[a+j] * fx) * (1-fy) +
          (grid[b+i] * (1-fx) + grid[b+j] * fx) * fy;
      }
    }
  }
  grain(5, 5, 35);
  grain(21, 21, 23);
  grain(128, 12, 18);
  grain(256, 256, 24);
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < grey.length; i++) {
    const x = i % 512, y = Math.floor(i / size) % 256;
    let value = 154 + grey[i] + (random() - 0.5) * 30;
    if (random() < 0.012) value -= 65;
    if (x < 2 || y < 2) value *= 0.46;
    else if (x === 2 || y === 2) value += 21;
    const dy = y % 128 - 64;
    const r = Math.hypot(x % 128 - 64, dy);
    if (r < 6) value *= r < 4.7 ? 0.3 : dy > 0 ? 0.63 : 1.18;
    pixels.fill(value, i * 4, i * 4 + 3);
    pixels[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(new Uint8Array(pixels.buffer), size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

const lightX = 2.15;
const lightZ = -3.65;
const lightHeight = 4.5;

export function createVoidStage(scene: THREE.Scene, deck: number) {
  const room = new THREE.Group();
  room.name = "VOID";
  room.position.y = deck;
  scene.add(room);
  const concrete = castConcrete();
  const pieces: THREE.BufferGeometry[] = [];
  function slab(x: number, y: number, z: number, w: number, h: number, d: number) {
    const geo = new THREE.BoxGeometry(w, h, d, Math.ceil(w), Math.ceil(h), Math.ceil(d));
    const { position, normal, uv } = geo.attributes;
    const shade = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
    for (let i = 0; i < position.count; i++) {
      const px = x + position.getX(i), py = y + position.getY(i), pz = z + position.getZ(i);
      // Use metre-scale UVs on all three axes, including narrow column returns.
      uv.setXY(i, (normal.getX(i) ? pz : px) / 3.6, (normal.getY(i) ? pz : py) / 3.6);
      const occlusion = 0.38 + 0.62 * THREE.MathUtils.smoothstep(py, 0, 1.4);
      const depth = THREE.MathUtils.clamp((pz + 18) / 14, 0.13, 1);
      const shadeValue = occlusion * depth * (0.55 + 0.45 * Math.sin(Math.PI * py / 7.2));
      shade.setXYZ(i, shadeValue, shadeValue, shadeValue);
    }
    geo.setAttribute("color", shade);
    pieces.push(geo.translate(x, y, z));
  }

  // The central opening continues into a darker second bay.
  slab(0, 3.6, -16, 20, 7.2, 0.4);
  slab(0, 7.4, -2, 20, 0.4, 28);
  for (const side of [-1, 1]) {
    slab(side * 10, 3.6, -2, 0.4, 7.2, 28);
    slab(side * 6.5, 3.6, -9.6, 7, 7.2, 0.5);
    for (const z of [-4.5, -8.1, -11.7]) slab(side * 3.6, 3.6, z, 0.9, 7.2, 0.9);
    for (const z of [4.5, 0, -4.5]) slab(side * 8.1, 3.6, z, 0.9, 7.2, 1.8);
  }
  for (const z of [2.7, -0.9, -4.5, -8.1, -11.7]) slab(0, 6.75, z, 20, 0.9, 0.9);
  slab(0, 5.4, -9.6, 6, 3.6, 0.5);
  const shell = new THREE.Mesh(mergeGeometries(pieces), new THREE.MeshStandardMaterial({
    map: concrete, vertexColors: true, color: 0xaca9a4, roughness: 0.91,
  }));
  shell.name = "Formwork";
  room.add(shell);
  pieces.forEach(piece => piece.dispose());

  const brightness = { value: 1 };
  const white = new THREE.Color(0xfff6e9);
  const panel = new THREE.MeshBasicMaterial({ color: white });
  const strip = new THREE.MeshBasicMaterial({ color: 0xadc3d9 });
  for (const side of [-1, 1]) {
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.19, lightHeight, 0.08), panel);
    led.position.set(side * lightX, lightHeight / 2, lightZ);
    room.add(led);
    const wash = new THREE.PointLight(0xffedd4, 8, 5, 2);
    wash.position.set(side * 2.95, 2.2, -3.4);
    room.add(wash);
    for (const z of [-7.7, -11.3]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(0.065, 3.5, 0.09), strip);
      line.position.set(side * 3.15, 1.75, z);
      room.add(line);
    }
  }

  // Intersect the view ray with the virtual LED plane below the floor.
  // Only the two luminous strips are mirrored; no second render of the 3DGS head.
  const floorMaterial = new THREE.MeshStandardMaterial({
    color: 0x17191e, roughness: 0.39, metalness: 0.55,
  });
  floorMaterial.onBeforeCompile = shader => {
    shader.uniforms.voidPower = brightness;
    shader.uniforms.voidPanel = { value: new THREE.Vector4(lightX, lightZ, lightHeight, deck) };
    shader.vertexShader = "varying vec3 voidWorld;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\nvoidWorld = (modelMatrix * vec4(position,1.)).xyz;");
    shader.fragmentShader = `
      varying vec3 voidWorld;
      uniform float voidPower;
      uniform vec4 voidPanel;
    ` + shader.fragmentShader.replace("#include <emissivemap_fragment>", `
      vec3 ray = voidWorld - cameraPosition;
      if (ray.z < -0.001 && voidWorld.z > voidPanel.y) {
        vec3 hit = voidWorld + ray * ((voidPanel.y - voidWorld.z) / ray.z);
        float height = voidPanel.w - hit.y;
        float scatter = 0.055 + 0.075 * height;
        float dx = abs(abs(hit.x) - voidPanel.x);
        float glint = exp(-dx * dx / (scatter * scatter));
        float tail = 1.0 - smoothstep(0.0, voidPanel.z + 0.65, height);
        totalEmissiveRadiance += vec3(1.,0.89,0.76) * voidPower * tail *
          (glint * 0.38 + exp(-dx * 2.8) * 0.066);
      }
    `);
  };
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(21, 30), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = -2;
  floor.receiveShadow = true;
  room.add(floor);

  const levels: Record<SectionId, number> = { intro: 0.55, build: 0.9, drop: 1.45, break: 0.38, outro: 0.5 };
  return (dt: number, section: SectionId | null, pulse: number, reduced: boolean) => {
    const target = reduced || !section ? 0.78 : levels[section] + pulse * 0.25;
    brightness.value = THREE.MathUtils.damp(brightness.value, target, 6, dt);
    panel.color.copy(white).multiplyScalar(2.8 * brightness.value);
    strip.color.setHex(0xadc3d9).multiplyScalar(1.6 * brightness.value);
  };
}
