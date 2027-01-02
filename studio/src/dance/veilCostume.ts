import * as THREE from "three";

const smooth = (from: number, to: number, x: number) => THREE.MathUtils.smoothstep(x, from, to);

// Keep the two loops on the back of the bolero close to its silhouette.
// Restrict the fit to protruding points. The lining must stay separate.
function fitBack({ position }: THREE.BufferGeometry["attributes"]) {
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    if (y < 1.12 || y > 1.245) continue;
    const back = smooth(.012, .056, -z) * smooth(.078, .114, Math.abs(x));
    const fit = .88 * back * smooth(1.12, 1.16, y) * (1 - smooth(1.202, 1.245, y));
    if (!fit) continue;
    const radius = Math.hypot(x / .154, (z - .03) / .113);
    if (radius < 1) continue;
    const scale = THREE.MathUtils.lerp(1, 1 / radius, fit);
    position.setXYZ(i, x * scale, y, .03 + (z - .03) * scale);
  }
  position.needsUpdate = true;
}

// MIRAGE's reconstructed skin has abrupt changes across the belt and even
// opposite-arm influences on the shoulders. Use the original T-pose in
// metres to fit the fabric, retaining the leg weights below the waist.
function fitVeilCostume(body: THREE.SkinnedMesh) {
  const bone = (name: string) => body.skeleton.bones.findIndex(
    b => b.name.replace(":", "") === "mixamorig" + name);
  const chain = ["Hips", "Spine", "Spine1", "Spine2", "Neck"].map(bone);
  const limbs = (side: string) => ({
    leg: bone(side + "UpLeg"),
    shoulder: bone(side + "Shoulder"), arm: bone(side + "Arm"),
    forearm: bone(side + "ForeArm"), hand: bone(side + "Hand"),
  });
  const left = limbs("Left"), right = limbs("Right");
  if ([...chain, ...Object.values(left), ...Object.values(right)].includes(-1)) return;
  fitBack(body.geometry.attributes);
  const { position, skinIndex, skinWeight } = body.geometry.attributes;
  const weights = new Map<number, number>();
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i);
    if (y < .709) continue;
    const influence = smooth(.81, 1.045, y);
    const width = Math.abs(x);
    if (width > .548) {
      const tuck = .28 * smooth(.548, .572, width);
      position.setY(i, THREE.MathUtils.lerp(y, 1.312, tuck));
      position.setZ(i, THREE.MathUtils.lerp(position.getZ(i), -.009, tuck));
    }
    const side = x > 0 ? left : right;
    const arm = smooth(.111, .212, width) * smooth(1.19, 1.245, y);
    const shoulder = (1 - arm) * smooth(.026, .129, width) * smooth(1.18, 1.334, y);
    const elbow = smooth(.318, .447, width);
    const wrist = smooth(.539, .663, width);
    const neck = smooth(1.343, 1.424, y) * (1 - smooth(.035, .081, width));
    const torso = influence * (1 - arm - shoulder);
    const segment = y < 1.085 ? 0 : y < 1.16 ? 1 : 2;
    const t = segment === 0 ? smooth(.991, 1.085, y)
      : segment === 1 ? smooth(1.085, 1.16, y) : smooth(1.16, 1.245, y);
    weights.clear();
    weights.set(chain[segment], torso * (1 - t));
    weights.set(chain[segment + 1], torso * t * (1 - neck));
    weights.set(chain[4], torso * neck);
    weights.set(side.shoulder, shoulder);
    weights.set(side.arm, arm * (1 - elbow));
    weights.set(side.forearm, arm * elbow * (1 - wrist));
    weights.set(side.hand, arm * wrist);
    for (let k = 0; influence < 1 && k < 4; k++) {
      const index = skinIndex.getComponent(i, k);
      const original = skinWeight.getComponent(i, k);
      weights.set(index, (weights.get(index) ?? 0) + (1 - influence) * original);
    }
    // Spread the pull of the legs across the front and back of the skirt.
    // The tights underneath should still move independently.
    if (y < .92 && width < .114) {
      const outer = smooth(.06, .076, Math.abs(position.getZ(i)));
      const hem = smooth(.709, .737, y) * (1 - smooth(.839, .92, y))
        * (1 - smooth(.074, .114, width)) * Math.max(outer, smooth(.777, .818, y));
      const legs = (weights.get(left.leg) ?? 0) + (weights.get(right.leg) ?? 0);
      const share = THREE.MathUtils.lerp(weights.get(left.leg) ?? 0, legs * smooth(-.076, .076, x), hem);
      weights.set(left.leg, share);
      weights.set(right.leg, legs - share);
    }
    const top = Array.from(weights).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = top.reduce((total, pair) => total + pair[1], 0);
    for (let k = 0; k < 4; k++) {
      skinIndex.setComponent(i, k, top[k]?.[0] ?? 0);
      skinWeight.setComponent(i, k, (top[k]?.[1] ?? 0) / sum);
    }
  }
  skinIndex.needsUpdate = skinWeight.needsUpdate = true;
}

// The reconstructed sleeves stop at |x| = .58 m. The separate, narrower
// gloves start inside them. Roll a cuff over both edges so wrist flexion
// doesn't expose a jagged cut. Both cuffs share one skinned draw call.
function fitCuffs(body: THREE.SkinnedMesh) {
  // Distance from centre, vertical radius, depth radius, centre Z, hand weight (mm / %).
  const profile = [
    [546, 24, 27, -10, 1], [549, 31, 35, -10, 2], [552, 31, 35, -10, 3],
    [554, 30, 34, -10, 4], [572, 30, 35, -10, 17], [581, 29, 35, -9, 25],
    [585, 27, 34, -7, 30], [595, 22, 30, -5, 43], [598, 23, 31, -5, 49],
    [601, 22, 30, -5, 55], [604, 15, 21, -4, 62],
  ];
  const positions: number[] = [], indices: number[] = [], bones: number[] = [], weights: number[] = [];
  const steps = 32;
  for (const side of [-1, 1]) {
    const name = side > 0 ? "Left" : "Right";
    const joint = (part: string) => body.skeleton.bones.findIndex(b => b.name.endsWith(name + part));
    const forearm = joint("ForeArm"), hand = joint("Hand");
    if (forearm < 0 || hand < 0) return;
    for (const [row, [x, ry, rz, z, blend]] of profile.entries()) {
      const start = positions.length / 3;
      for (let j = 0; j < steps; j++) {
        const angle = side * j * Math.PI * 2 / steps;
        positions.push(side * x / 1000, 1.312 + ry * Math.cos(angle) / 1000, (z + rz * Math.sin(angle)) / 1000);
        bones.push(forearm, hand, 0, 0);
        weights.push(1 - blend / 100, blend / 100, 0, 0);
        if (row === 0) continue;
        const a = start + j, b = start + (j + 1) % steps;
        indices.push(a - steps, b - steps, a, b - steps, b, a);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(bones, 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const leather = new THREE.MeshStandardMaterial({ color: 0x201a1c, roughness: .46, side: THREE.DoubleSide });
  const cuffs = new THREE.SkinnedMesh(geometry, leather);
  cuffs.name = "VEIL cuffs";
  cuffs.bind(body.skeleton, body.bindMatrix);
  cuffs.frustumCulled = false;
  body.add(cuffs);
}

// The GLB uses one material for the dress, sleeves and boots. Work in
// pre-skinning coordinates so the ribs follow the costume through turns.
function stageFabric(source: THREE.MeshStandardMaterial, fabric: THREE.Vector3[]) {
  const cloth = new THREE.MeshPhysicalMaterial({
    name: source.name, side: THREE.DoubleSide,
    map: source.map, normalMap: source.normalMap, normalScale: source.normalScale,
    metalnessMap: source.metalnessMap, roughnessMap: source.roughnessMap,
    aoMap: source.aoMap, metalness: source.metalness, roughness: source.roughness,
    sheen: .34, sheenRoughness: .56, sheenColor: new THREE.Color(.30, .17, .16),
  });
  cloth.onBeforeCompile = shader => {
    const bind = "varying vec3 garment;\n";
    shader.uniforms.veilSway = { value: fabric };
    shader.vertexShader = "uniform vec3 veilSway[3];\n" + bind + shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      garment = position;
    `).replace("#include <skinning_vertex>", `
      #include <skinning_vertex>
      float span = abs(garment.x);
      float hem = smoothstep(.706, .75, garment.y) * (1. - smoothstep(.76, .89, garment.y))
        * smoothstep(.054, .088, length(garment.xz));
      float sleeve = smoothstep(.26, .49, span) * (1. - smoothstep(.49, .584, span));
      vec3 drift = hem * veilSway[0] + sleeve * .46 * (garment.x > 0. ? veilSway[1] : veilSway[2]);
      transformed += transpose(mat3(modelMatrix)) * drift;
    `);
    shader.fragmentShader = bind + shader.fragmentShader
      .replace("#include <metalnessmap_fragment>", `
        #include <metalnessmap_fragment>
        float width = abs(garment.x);
        float sleeve = smoothstep(.231, .256, width);
        float thigh = smoothstep(.59, .63, garment.y) * (1. - smoothstep(.71, .77, garment.y));
        float sheer = max(sleeve, thigh);
        float boot = (1. - smoothstep(.59, .64, garment.y)) * (1. - sleeve);
        float shoulder = smoothstep(1.175, 1.28, garment.y) * smoothstep(.055, .14, width) * (1. - sleeve);
        float belt = (1. - smoothstep(.05, .063, abs(garment.y - 1.059))) * (1. - sleeve);
        float leather = max(boot, max(shoulder, belt));
        float knit = (1. - leather) * (1. - sheer);
        float bodice = smoothstep(.90, 1.02, garment.y) * (1. - smoothstep(1.22, 1.29, garment.y));
        float skirt = smoothstep(.70, .76, garment.y) * (1. - smoothstep(.96, 1.04, garment.y));
        float pLine = width - mix(.056, .084, smoothstep(.74, 1.20, garment.y));
        float pAA = max(.0006, 1.2 * fwidth(pLine));
        float satinPanel = (1. - smoothstep(-pAA, pAA, pLine)) * (bodice + .7 * skirt) * knit;
        float edgeSeam = (1. - smoothstep(.0006, .0024 + pAA, abs(pLine))) * (bodice + .8 * skirt) * knit;
        float hemSeam = (1. - smoothstep(.0008, .0026 + max(.0005, fwidth(garment.y)), abs(garment.y - .728))) * knit;
        float seamLine = max(edgeSeam, hemSeam);
        float wU = 148. * atan(garment.x, garment.z - .035);
        float wV = 210. * garment.y;
        float warp = cos(wU) * (1. - smoothstep(1.1, 3.2, fwidth(wU)));
        float crossThread = wV + .6 * wU;
        float weft = cos(crossThread) * (1. - smoothstep(1.1, 3.2, fwidth(crossThread)));
        float weave = (.65 * warp + .35 * weft) * knit;
        float mU = 240. * garment.x;
        float mV = 240. * garment.y;
        float mesh = (.5 * cos(mU) * (1. - smoothstep(1.0, 2.8, fwidth(mU)))
                    + .5 * cos(mV) * (1. - smoothstep(1.0, 2.8, fwidth(mV)))) * sleeve;
        vec3 dye = diffuseColor.rgb;
        dye = dye * vec3(.93, .85, .87) + vec3(.004, .0022, .0028);
        dye += sleeve * vec3(.022, .009, .0075) + thigh * vec3(.025, .0082, .0056);
        dye *= 1. + .045 * mesh;
        dye = mix(dye, dye * .82 + vec3(.003, .0025, .003), .65 * satinPanel);
        // Oxblood piping stays in garment space and fades at subpixel widths.
        float trim = seamLine * (1. - smoothstep(.003, .012, pAA));
        dye = mix(dye, vec3(.082,.006,.012), .72 * trim);
        float seam = smoothstep(.078, .119, width) * smoothstep(.94, 1.05, garment.y)
                   * (1. - smoothstep(1.22, 1.29, garment.y));
        dye = mix(dye, vec3(.011, .008, .009), .85 * seam);
        dye = mix(dye, dye * .86 + vec3(.003, .003, .0038), .55 * boot);
        dye = mix(dye, dye * .90 + vec3(.005, .0024, .0028), .45 * shoulder);
        // The two narrow straps and their buckles stay on the skinned waist.
        float strap = abs(abs(garment.y - 1.059) - .030);
        vec2 frame = vec2(abs(garment.x - .006), strap) - vec2(.011, .014);
        float rim = length(max(frame, 0.)) + min(max(frame.x, frame.y), 0.);
        float aa = max(.0003, .68 * fwidth(rim));
        float pin = max(abs(garment.x + .001) - .008, strap - .0014);
        float buckle = (1. - smoothstep(-aa, aa, min(abs(rim) - .002, pin))) * step(.065, garment.z);
        float band = 1. - smoothstep(.008, .012, strap);
        float piping = 1. - smoothstep(.0004, .0018 + aa, abs(strap - .01));
        dye = mix(dye, vec3(.012, .009, .009) * (.64 + .52 * band + .81 * piping), .99 * belt);
        diffuseColor.rgb = mix(dye * (1. + .065 * weave), vec3(.32, .225, .14), buckle);
        metalnessFactor = mix(metalnessFactor * .32, .74, buckle);
        float finish = mix(.73, .44, satinPanel);
        finish = mix(finish, .62, sleeve);
        finish = mix(finish, .48, shoulder);
        finish = mix(finish, .34, boot);
        finish = mix(finish, .52, belt);
        finish += -.032 * weave - .083 * band + .10 * seam + .11 * seamLine;
        roughnessFactor = mix(mix(roughnessFactor, finish, .82), .37, buckle);
      `)
      .replace("#include <lights_physical_fragment>", `
        #include <lights_physical_fragment>
        float ndv = clamp(dot(normal, normalize(vViewPosition)), 0., 1.);
        float graze = pow(1. - ndv, 2.4);
        vec3 knitSheen = mix(vec3(.24, .13, .13), vec3(.22, .21, .24), satinPanel) * (.68 + .32 * weave + .28 * graze);
        vec3 sleeveSheen = vec3(.28, .20, .21) * (.45 + .55 * graze);
        vec3 leatherSheen = mix(vec3(.12, .08, .09), vec3(.14, .14, .16), boot);
        material.sheenColor = mix(mix(knitSheen, sleeveSheen, sleeve), leatherSheen, leather) * (1. - buckle);
        material.sheenRoughness = clamp(mix(mix(.58, .36, satinPanel), .46, sleeve) + .12 * leather, .25, .85);
      `);
  };
  return cloth;
}

export function dressForVeil(model: THREE.Object3D, fabric = Array.from({ length: 3 }, () => new THREE.Vector3())) {
  const body = model.getObjectByName("Mirage_Body");
  if (!(body instanceof THREE.SkinnedMesh)) return;
  fitVeilCostume(body);
  fitCuffs(body);
  if (body.material instanceof THREE.MeshStandardMaterial) {
    const original = body.material;
    body.material = stageFabric(original, fabric);
    original.dispose();
  }
  model.traverse(mesh => {
    if (!(mesh instanceof THREE.Mesh) || !(mesh.material instanceof THREE.MeshStandardMaterial)) return;
    const m = mesh.material;
    if (m.name === "Mirage_HandSkin_Mat") m.color.setRGB(.30, .128, .086);
    if (m.name === "Mirage_Glove_Mat") m.roughness = .49;
  });
}
