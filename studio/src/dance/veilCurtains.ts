import * as THREE from "three";
import type { createVeilMotion } from "./veilMotion";
import { createVeilWeave } from "./veilWeave";
import { curtainFragment, curtainVertex, threadFragment, threadVertex, type VeilUniforms } from "./veilSilk";

// Joined cubic Béziers, from the suspension to the loose end.
// The drawing is in percent of the 16:9 front elevation, with Y down.
type Cubic = [number, number, number, number, number, number];
type Edge = [number, number, ...Cubic, ...([] | Cubic | [...Cubic, ...Cubic])];

type Curtain = {
  name: string;
  depth: number;
  density: number;
  sheen: number;
  rake?: [number, number, number]; // Centre of the warm strip light in world space.
  wind?: [angle: number, delay: number, gain: number];
  left: Edge;
  right: Edge;
};

const curtains: Curtain[] = [
  // Broad backlit drops. Leave a narrow window of light behind the head.
  { name: "Amber left", depth: 10, density: .34, sheen: .12,
    left: [-35,-35, -36,20, -41,58, -46,94],
    right: [45,-35, 43,25, 38,60, 29,94] },
  { name: "Amber right", depth: 9.2, density: .36, sheen: .24,
    left: [62,-38, 59,4, 58,49, 43,94],
    right: [137,-38, 145,15, 131,69, 120,94] },
  { name: "Left drop", depth: 8.4, density: .49, sheen: .16,
    left: [-17,-28, -11,32, -23,64, -42,96],
    right: [43,-28, 43,27, 23,65, -9,85] },
  { name: "Right drop", depth: 7.6, density: .67, sheen: .22,
    left: [72,-28, 71,34, 59,47, 42,82],
    right: [109,-28, 102,30, 100,48, 94,85] },
  // Long diagonals of unequal width. The two sides follow different paths
  // so the fabric can gather, fan out, and turn back on itself.
  { name: "Bias", depth: 6.8, density: .5, sheen: .44, wind: [1.12, 2.9, .77],
    left: [73,-24, 74,27, 62,20, 46,38, 30,60, 21,51, 3,82],
    right: [97,-24, 87,19, 65,43, 49,56, 33,72, 14,77, -2,81] },
  { name: "Trailing pleat", depth: 6.2, density: .47, sheen: .59, wind: [1.24, 3.71, .71],
    left: [79,-24, 74,17, 64,28, 44,47, 34,57, 23,50, 8,76],
    right: [89,-25, 79,15, 66,33, 46,51, 36,65, 26,69, 16,78] },
  { name: "Garnet", depth: 5.6, density: .9, sheen: .07, wind: [1.28, 1.57, .74],
    left: [86,-28, 83,18, 78,32, 58,56, 43,75, 26,69, 2,65, -10,63, -14,84, -18,103],
    right: [117,-28, 116,14, 102,41, 83,60, 64,76, 32,69, 2,74, -9,76, -12,85, -17,106] },
  { name: "Left gather", depth: 5, density: .76, sheen: .26, wind: [.5, 4.1, .97],
    left: [25,-20, 12,19, 16,39, 3,51, -6,59, -12,47, -20,49, -30,51, -45,59, -48,99],
    right: [40,-20, 34,2, 34,26, 24,42, 16,58, 2,56, -13,60, -25,63, -34,76, -40,102] },
  { name: "Left return", depth: 4.5, density: .63, sheen: .1,
    left: [43,-24, 30,4, 26,32, 14,47, 7,56, 3,54, -8,58, -28,65, -32,80, -35,100],
    right: [50,-24, 42,11, 31,39, 22,48, 17,53, 4,49, -7,66, -12,74, -18,80, -20,100] },
  { name: "Right fold", depth: 4.1, density: 1, sheen: .09,
    left: [94,-29, 83,5, 84,38, 54,80],
    right: [113,-29, 98,19, 89,52, 70,79] },
  { name: "Upper left", depth: 3.65, density: .81, sheen: .14,
    left: [58,-19, 39,2, 11,-2, -2,12, -10,21, -19,22, -24,38, -28,54, -20,84, -27,103],
    right: [67,-19, 60,10, 48,15, 33,19, 6,26, 4,43, -10,62, -16,71, -15,90, -19,102] },
  { name: "Turnover", depth: 3.2, density: .78, sheen: 1.45, rake: [3.25, 2.84, -3.2], wind: [1.26, .87, .62],
    left: [137,-32, 98,-25, 85,26, 68,34, 54,39, 45,59, 22,91],
    right: [142,-20, 107,15, 85,30, 68,32, 51,37, 53,33, 12,93] },
  { name: "Left sweep", depth: 2.85, density: .94, sheen: .16, wind: [1.08, 4.74, .92],
    left: [72,-14, 56,10, 42,13, 23,21, 3,30, -11,51, -22,97],
    right: [77,-14, 56,9, 47,20, 23,36, 7,48, -7,50, -12,103] },
  { name: "Folded hem", depth: 2.55, density: .91, sheen: .13, wind: [.93, 5.27, .84],
    left: [51,-14, 40,22, 37,37, 29,46, 18,54, 8,47, -6,63, -14,72, -20,84, -20,103],
    right: [56,-14, 48,7, 44,31, 33,45, 21,59, 9,57, -4,81, -8,88, -12,95, -17,105] },
  { name: "Right sail", depth: 2.25, density: .91, sheen: 1.26, rake: [2.05, 1.22, -2.25], wind: [1.57, 0, 1],
    left: [151,-42, 96,30, 91,41, 74,48, 63,54, 65,63, 53,74],
    right: [151,91, 96,79, 84,56, 73,56, 64,56, 70,69, 59,76] },
];

function edgePoint(edge: Edge, t: number) {
  const segments = (edge.length - 2) / 6;
  const segment = Math.min(segments - 1, Math.floor(t * segments));
  const offset = 6 * segment;
  const b = t * segments - segment;
  const a = 1 - b;
  function axis(i: number) {
    return edge[i] * a ** 3 + 3 * edge[i + 2] * a * a * b
      + 3 * edge[i + 4] * a * b * b + edge[i + 6] * b ** 3;
  }
  return { x: axis(offset), y: axis(offset + 1) };
}

// Front elevation of the set, measured from the deck. Coordinates become
// ordinary world positions, independent of the live camera and the mirror.
function worldPoint(x: number, y: number, z: number) {
  const span = 4.494 - z;
  const height = 2 * Math.tan(Math.PI / 10) * span;
  // Extra headroom for the wider, more distant portrait camera.
  const extension = 3.2 * THREE.MathUtils.smoothstep(-y, 0, 22);
  return [(x * .01 - .5) * height * 16 / 9, .8 + .04 * span + (.5 - y * .01) * height + extension, z] as const;
}

function loft({ left, right, depth }: Curtain, seed: number) {
  const near = depth < 6;
  const cols = near ? 56 : 32, rows = near ? 128 : 80;
  const geo = new THREE.PlaneGeometry(1, 1, cols, rows);
  const { position, uv } = geo.attributes;
  const fullness = new THREE.BufferAttribute(new Float32Array(position.count), 1);
  geo.setAttribute("fullness", fullness);
  for (let j = 0; j <= rows; j++) {
    const t = j / rows;
    const a = edgePoint(left, t);
    const b = edgePoint(right, t);
    // Measure width across the grain. A pinched fold cannot accommodate
    // the same pleat depth as the open portion of the curtain.
    const next = t + (t < 1 ? 1 : -1) / rows;
    const aa = edgePoint(left, next);
    const bb = edgePoint(right, next);
    const dx = (aa.x + bb.x - a.x - b.x) * 16 / 9;
    const dy = aa.y + bb.y - a.y - b.y;
    const width = Math.abs(dx * (b.y - a.y) - dy * (b.x - a.x) * 16 / 9) / Math.max(.001, Math.hypot(dx, dy));
    const amount = THREE.MathUtils.smoothstep(width, 0, 24);
    for (let i = 0; i <= cols; i++) {
      const u = i / cols;
      const x = THREE.MathUtils.lerp(a.x, b.x, u);
      const y = THREE.MathUtils.lerp(a.y, b.y, u);
      const z = -depth + .34 * Math.sin(6 * t + seed) + (u - .5) * (.05 + .5 * amount) * Math.cos(4 * t + seed);
      const index = j * (cols + 1) + i;
      position.setXYZ(index, ...worldPoint(x, y, z));
      uv.setXY(index, u, t);
      fullness.setX(index, amount);
    }
  }
  return geo;
}

// The stray threads are narrow ribbons. Give each a real width and depth
// so that they move with the shot and fade behind the lip of the deck.
function looseThreads(uniforms: VeilUniforms) {
  const paths: Edge[] = [
    [99,-21, 96,18, 96,54, 80,69],
    [101,-16, 98,21, 99,57, 87,78],
    [110,-12, 99,36, 105,70, 86,78],
    [14,28, 7,51, 8,71, 4,79],
    [21,23, 7,54, 9,65, 5,75],
  ];
  const points: number[] = [], uv: number[] = [], indices: number[] = [], strands: number[] = [];
  const rows = 96;
  for (const [id, path] of paths.entries()) {
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      const a = edgePoint(path, t);
      const b = edgePoint(path, t + .001);
      const angle = Math.atan2(b.y - a.y, (b.x - a.x) * 16 / 9);
      const index = strands.length;
      for (const side of [-1, 1]) {
        const x = a.x - side * Math.sin(angle) * .078;
        const y = a.y + side * Math.cos(angle) * .139;
        points.push(...worldPoint(x, y, -1.23 - .07 * id));
        uv.push(.5 + .5 * side, t);
        strands.push(id);
      }
      if (j < rows) indices.push(index, index+1, index+2, index+2, index+1, index+3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("strand", new THREE.Float32BufferAttribute(strands, 1));
  geo.setIndex(indices);
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms, vertexShader: threadVertex, fragmentShader: threadFragment,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
  }));
  mesh.name = "Loose threads";
  mesh.renderOrder = -11;
  return mesh;
}

export function addCurtains(
  stage: THREE.Group, uniforms: VeilUniforms, motion?: ReturnType<typeof createVeilMotion>["uniforms"],
) {
  const weave = createVeilWeave();
  const rear: THREE.Mesh[] = [];
  function hang(cut: Curtain, side = 0) {
    const { density, depth, sheen, rake } = cut;
    const seed = depth * 5.31 + side * 2;
    const bake = !side && cut.wind && motion;
    const [angle, delay, gain] = cut.wind ?? [0, 0, 0];
    const mat = new THREE.ShaderMaterial({
      defines: { WIND_BAKE: !!bake, RAKE_LIGHT: !!rake },
      uniforms: { ...uniforms, ...(bake || {}), ...weave.uniforms,
        density: { value: density }, sheen: { value: sheen }, seed: { value: seed },
        biasWind: { value: new THREE.Vector4(Math.cos(angle), Math.sin(angle), delay, gain) },
        rake: { value: new THREE.Vector3(...(rake ?? [])) } },
      vertexShader: curtainVertex, fragmentShader: curtainFragment,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      blending: rake ? THREE.NormalBlending : THREE.CustomBlending,
      // out = bounce * (1 - transmission) + background * transmission
      blendSrc: THREE.ConstantColorFactor, blendDst: THREE.OneMinusSrcColorFactor,
      blendColor: new THREE.Color(.043, .011, .0026),
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    const mesh = new THREE.Mesh(loft(cut, seed), mat);
    mesh.name = cut.name;
    mesh.rotation.y = side * Math.PI / 2;
    if (side) mesh.position.z = 5.5;
    mesh.renderOrder = -10 - depth;
    if (depth >= 4) rear.push(mesh);
    stage.add(mesh);
  }
  for (const curtain of curtains) hang(curtain);
  stage.add(looseThreads(uniforms));
  // Return drapes keep the wings dressed when the camera leaves centre.
  for (const side of [-1, 1]) {
    hang({ ...curtains[0], depth: 10.5, density: .68 }, side);
    hang({ ...curtains[1], depth: 9.7, density: .73 }, side);
    hang({ ...curtains[4], depth: 8.6, density: .82 }, side);
  }
  return { rear, dispose: weave.dispose };
}
