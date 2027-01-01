import * as THREE from "three";
import type { FootPlantController } from "./footPlant";

function footPlantEnabled(): boolean {
  const search = typeof globalThis.location?.search === "string" ? globalThis.location.search : "";
  return search ? new URLSearchParams(search).get("footPlant") === "1" : false;
}

// A change in camera scale can shift the entire hip track. Only preserve
// a brief rise with lower samples on BOTH sides, within the same clip.
export function jumpLift(track: { times: ArrayLike<number>; y: number[] }, index: number, time: number, height: number, scale: number) {
  const { times, y } = track;
  let a = index, b = index + 1;
  while (a > 0 && times[a] > time - .38) a--;
  while (b < y.length - 1 && times[b] < time + .38) b++;
  const rise = (height - Math.max(y[a], y[b])) * scale;
  return Math.max(0, rise - .06) * THREE.MathUtils.smoothstep(rise, .06, .13)
    * (1 - THREE.MathUtils.smoothstep(rise, .21, .32));
}

// A soft footprint between each heel and toe. Interpolate the height so
// a lifted heel loses its contact shadow before the planted toe does.
function soleShadow(anchors: THREE.Vector3[], deck: number) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.ShaderMaterial({
    uniforms: { anchors: { value: anchors } },
    transparent: true, depthWrite: false,
    vertexShader: `
      varying vec2 ground;
      void main() {
        vec4 p = modelMatrix * vec4(position, 1.);
        ground = p.xz;
        gl_Position = projectionMatrix * viewMatrix * p;
      }
    `,
    fragmentShader: `
      uniform vec3 anchors[4];
      varying vec2 ground;
      float footprint(vec3 heel, vec3 toe) {
        vec2 dir = toe.xz - heel.xz;
        float t = clamp(dot(ground - heel.xz, dir) / max(.0001, dot(dir, dir)), 0., 1.);
        vec3 p = mix(heel, toe, t);
        float h = max(0., p.y);
        float radius = mix(.041, .062, t) + h * .41;
        vec2 d = (ground - p.xz) / radius;
        float r = dot(d, d);
        return .79 * exp(-r - 21. * h) + .18 * exp(-.18 * r - 8. * h);
      }
      void main() {
        float left = footprint(anchors[0], anchors[1]);
        float right = footprint(anchors[2], anchors[3]);
        gl_FragColor = vec4(.004,.0007,.001, left + right - left * right);
      }
    `,
  }));
  mesh.name = "Boot contact";
  mesh.layers.set(1);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = deck + .0025;
  mesh.visible = false;
  return mesh;
}

// Use a small set of boot vertices from the MIRAGE bind pose, not the ankle
// joint. Its distance to the deck changes as the heel lifts.
export function createVeilContact(model: THREE.Object3D, root: THREE.Group, deck: number, scene?: THREE.Scene) {
  const body = model.getObjectByName("Mirage_Body");
  const hips = model.getObjectByProperty("name", "mixamorigHips") ?? model.getObjectByName("mixamorig:Hips");
  if (!(body instanceof THREE.SkinnedMesh) || !hips) return null;

  root.updateMatrixWorld(true);
  const point = new THREE.Vector3();
  const restHips = hips.getWorldPosition(point).y;
  const vertices = body.geometry.attributes.position;
  const sole = new Map<string, number>();
  for (let i = 0; i < vertices.count; i++) {
    point.fromBufferAttribute(vertices, i);
    if (point.y > .055) continue;
    const cell = Math.floor(point.x * 72) + ":" + Math.floor(point.z * 72);
    const previous = sole.get(cell);
    if (previous === undefined || vertices.getY(previous) > point.y) sole.set(cell, i);
  }
  const samples = Array.from({ length: 4 }, () => [] as number[]);
  for (const i of sole.values()) {
    const foot = vertices.getX(i) > 0 ? 0 : 2;
    samples[foot + (vertices.getZ(i) > -.02 ? 1 : 0)].push(i);
  }
  if (samples.some(set => !set.length)) return null;
  const anchors = samples.map(() => new THREE.Vector3());
  const shadow = scene ? soleShadow(anchors, deck) : null;
  if (shadow) scene?.add(shadow);
  const parentScale = hips.parent?.getWorldScale(new THREE.Vector3()).y ?? 1;
  let footPlant: FootPlantController | null = null;
  let lastPlantMs = -1;
  if (footPlantEnabled()) {
    void import("./footPlant")
      .then((mod) => {
        footPlant = mod.createFootPlantController();
      })
      .catch(() => {});
  }

  return (active = true, learnedLift?: number) => {
    if (shadow) shadow.visible = active;
    if (!active) {
      if (footPlant) {
        footPlant.reset();
        lastPlantMs = -1;
      }
      return;
    }
    root.updateMatrixWorld(true);
    const hipsY = hips.getWorldPosition(point).y;
    let gap = Infinity;
    for (let i = 0; i < samples.length; i++) {
      const centre = anchors[i].set(0, Infinity, 0);
      for (const index of samples[i]) {
        body.getVertexPosition(index, point).applyMatrix4(body.matrixWorld);
        centre.y = Math.min(centre.y, point.y - deck);
        centre.x += point.x;
        centre.z += point.z;
      }
      centre.x /= samples[i].length;
      centre.z /= samples[i].length;
      gap = Math.min(gap, centre.y);
    }
    // Mixamo clips express hip height in metres. MIRAGE's armature has a
    // centimetre parent transform, so the small world delta isn't a jump.
    const extension = hipsY - deck - gap;
    const metricClip = parentScale < .02 && hips.position.y > 0 && hips.position.y < 2;
    const airborne = Math.max(0, metricClip ? hips.position.y - extension : hipsY - restHips);
    const correction = learnedLift === undefined
      ? THREE.MathUtils.clamp(gap - airborne, -.08, .48)
      : gap - learnedLift;
    root.position.y -= correction;
    for (const p of anchors) p.y -= correction;
    if (footPlant) {
      if (learnedLift === undefined || !Number.isFinite(learnedLift)) {
        footPlant.reset();
        lastPlantMs = -1;
      } else {
        const nowMs = performance.now();
        const dt = lastPlantMs < 0 ? 0 : (nowMs - lastPlantMs) / 1000;
        lastPlantMs = nowMs;
        const offset = footPlant.update(anchors, root.position.x, root.position.z, learnedLift, dt);
        if (offset.x !== 0 || offset.z !== 0) {
          root.position.x += offset.x;
          root.position.z += offset.z;
          for (const p of anchors) {
            p.x += offset.x;
            p.z += offset.z;
          }
        }
      }
    }
    if (shadow) {
      shadow.position.x = root.position.x;
      shadow.position.z = root.position.z;
    }
  };
}
