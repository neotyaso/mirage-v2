import * as THREE from "three";

export type VeilPortrait = {
  dark?: number;
  concertPalette?: boolean;
  camera: THREE.Camera;
  key: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  edge: THREE.DirectionalLight;
  wind: THREE.Vector3;
  trailing: THREE.Vector3;
};

// The PLY contains appearance, not measured surface normals or albedo.
// Orient the short axis of each flattened Gaussian consistently, using
// the head envelope to suppress flicker on hair and round splats.
const program = `
Gsplat veilPortrait(Gsplat s, vec3 key, vec3 rim, vec3 side, vec3 eye, vec3 power, vec3 wind, vec3 trailing, vec3 gaze, vec3 rimTint, vec4 edgeTint) {
  if (!isGsplatActive(s.flags)) return s;
  // Small iris-region warp for this PLY only. Keep lids and sclera anchored.
  vec2 iris = (vec2(abs(s.center.x), s.center.y) - vec2(.031, .123)) / vec2(.009, .006);
  float pupil = (1. - smoothstep(.48, 1.3, length(iris))) *
    (1. - smoothstep(.25, .57, s.rgba.r)) * smoothstep(.065, .078, s.center.z);
  s.center.xy += gaze.xy * .009 * pupil;
  // The expression file protects a hard box around the face. Use a smooth,
  // spatial falloff for the additional fan so that the inner bob follows.
  vec2 radial = s.center.xz + vec2(0., .015);
  float lower = 1. - smoothstep(.015, .07, s.center.y);
  float cheek = smoothstep(.056 - .016 * lower, .077 - .016 * lower, abs(s.center.x));
  cheek *= 1. - smoothstep(.033, .068, s.center.z);
  float nape = 1. - smoothstep(-.06, -.026, s.center.z);
  float region = max(cheek, nape) * smoothstep(.043, .068, length(radial));
  float dark = 1. - smoothstep(.2, .49, s.rgba.r);
  float tip = pow(clamp((.184 - s.center.y) / .188, 0., 1.), 1.49);
  float away = dot(radial, wind.xz) / max(.00001, length(radial) * length(wind.xz));
  float outward = smoothstep(-.45, .67, away);
  float fringe = smoothstep(.073, .089, s.center.z) * smoothstep(.144, .162, s.center.y);
  wind = mix(wind, trailing, nape);
  float free = max(region * tip * (.25 + .75 * outward), .043 * fringe) * dark;
  // Follow the same locks each frame, even as the performer turns.
  float strand = 1. + .16 * sin(310. * radial.y + 26. * radial.x)
                    + .09 * sin(553. * radial.y);
  s.center += wind * free * strand;
  // Tilt the long axes with the bend, keeping strands continuous in profile.
  vec4 bend = normalize(vec4(-wind.z * 3.3 * free, 0., wind.x * 3.3 * free, 1.));
  vec4 spin = s.quaternion;
  s.quaternion = vec4(bend.w * spin.xyz + spin.w * bend.xyz + cross(bend.xyz, spin.xyz),
                      bend.w * spin.w - dot(bend.xyz, spin.xyz));
  s.rgba.a *= mix(1., smoothstep(-.019, .002, s.center.y), dark * smoothstep(.042, .058, abs(s.center.x)));
  vec3 p = s.center - vec3(0., .112, .003);
  vec3 rounded = normalize(p * vec3(1., .58, .94));
  vec3 scale = s.scales;
  vec3 axis = scale.x < min(scale.y, scale.z) ? vec3(1.,0.,0.)
            : scale.y < scale.z ? vec3(0.,1.,0.) : vec3(0.,0.,1.);
  vec4 q = s.quaternion;
  axis += 2. * cross(q.xyz, cross(q.xyz, axis) + q.w * axis);
  if (dot(axis, rounded) < 0.) axis = -axis;
  float shortest = min(scale.x, min(scale.y, scale.z));
  float longest = max(scale.x, max(scale.y, scale.z));
  float confidence = 1. - smoothstep(.15, .72, shortest / max(.00001, longest));
  vec3 n = normalize(mix(rounded, axis, .18 * confidence));
  float edge = pow(1. - min(1., abs(dot(n, eye))), 2.);
  float soft = smoothstep(-.46, .96, dot(n, key));
  float amber = smoothstep(.06, .95, dot(n, rim));
  float red = smoothstep(.03, .97, dot(n, side));
  float hair = 1. - smoothstep(.12, .55, s.rgba.r);
  float crown = smoothstep(.085, .21, s.center.y);
  float collar = smoothstep(-.005, .05, s.center.y);
  vec3 base = s.rgba.rgb * vec3(1.055, .927, .852) * (.87 + .15 * soft * power.x);
  // Reduce the baked frontal fill in the pause before the downbeat.
  float lit = smoothstep(.14, 1., power.x);
  base *= mix(.35, 1., lit) * (.87 + .17 * soft);
  if (edgeTint.a > .5) {
    vec3 bounce = .27 * rimTint * amber * power.y + .20 * edgeTint.rgb * red * power.z;
    base += bounce * (.08 + .92 * edge) * (.14 + .86 * hair);
  } else {
    vec3 bounce = vec3(.34, .155, .082) * amber * power.y + vec3(.26, .078, .044) * red * power.z;
    base += bounce * rimTint * (.19 + .81 * edge) * (.56 + .44 * hair);
  }
  base += hair * crown * vec3(.044, .029, .026) * soft * power.x;
  // Cylindrical highlight along the bob. Keep it off lashes and dark brows.
  float locks = hair * max(region, crown * smoothstep(.135, .193, s.center.y));
  vec3 tangent = normalize(vec3(-p.x * 6., 1., -p.z * 6.));
  vec3 halfLight = normalize(key + eye);
  float fibre = dot(tangent, halfLight) - .18 + .057 * sin(280. * radial.x + 63. * radial.y);
  float gloss = exp(-38. * fibre * fibre) * soft * locks;
  base += vec3(.108, .082, .068) * gloss * power.x;
  vec3 lockTint = edgeTint.a > .5 ? vec3(.135) : vec3(.19, .107, .058);
  vec3 tipTint = edgeTint.a > .5 ? .105 * rimTint : vec3(.16, .047, .021);
  base += lockTint * locks * edge * amber * power.y * rimTint;
  float coolEdge = edgeTint.a * smoothstep(.14,.38,rimTint.b-rimTint.r);
  base += coolEdge * locks * sqrt(edge) * (.32*amber*rimTint*power.y + .21*red*edgeTint.rgb*power.z);
  base += tipTint * hair * free * amber * power.y;
  vec3 outline = vec3(.92,.005,.015) * min(1.,power.y) * edge * (amber + red) * (.46+.54*hair);
  base = mix(base, .009*base + outline, gaze.z);
  s.rgba.rgb = base * mix(.78, 1., collar);
  return s;
}
`;

export function createPortraitLight(dyno: typeof import("@sparkjsdev/spark").dyno, rig: VeilPortrait) {
  const key = dyno.dynoVec3(new THREE.Vector3());
  const rim = dyno.dynoVec3(new THREE.Vector3());
  const side = dyno.dynoVec3(new THREE.Vector3());
  const eye = dyno.dynoVec3(new THREE.Vector3());
  const power = dyno.dynoVec3(new THREE.Vector3(1, 1, 1));
  const wind = dyno.dynoVec3(new THREE.Vector3());
  const trailing = dyno.dynoVec3(new THREE.Vector3());
  const gaze = dyno.dynoVec3(new THREE.Vector3());
  const rimTint = dyno.dynoVec3(new THREE.Vector3(1, 1, 1));
  const edgeTint = dyno.dynoVec4(new THREE.Vector4());
  const modifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    return dyno.dyno({
      inTypes: { source: dyno.Gsplat, key: "vec3", rim: "vec3", side: "vec3", eye: "vec3", power: "vec3", wind: "vec3", trailing: "vec3", gaze: "vec3", rimTint: "vec3", edgeTint: "vec4" },
      outTypes: { gsplat: dyno.Gsplat },
      inputs: { source: gsplat, key, rim, side, eye, power, wind, trailing, gaze, rimTint, edgeTint },
      globals: () => [program],
      statements: ({ inputs: i, outputs: o }) => [
        `${o.gsplat} = veilPortrait(${i.source}, ${i.key}, ${i.rim}, ${i.side}, ${i.eye}, ${i.power}, ${i.wind}, ${i.trailing}, ${i.gaze}, ${i.rimTint}, ${i.edgeTint});`,
      ],
    }).outputs;
  });
  const inverse = new THREE.Quaternion();
  const rgb = new THREE.Color();
  function direction(out: THREE.Vector3, light: THREE.DirectionalLight) {
    out.subVectors(light.position, light.target.position).normalize().applyQuaternion(inverse);
  }
  return {
    modifier,
    update(head: THREE.Object3D, tipWind: THREE.Vector3, look?: { x: number; y: number }) {
      inverse.copy(head.quaternion).invert();
      direction(key.value, rig.key);
      direction(rim.value, rig.rim);
      direction(side.value, rig.edge);
      eye.value.subVectors(rig.camera.position, head.position).normalize().applyQuaternion(inverse);
      power.value.set(rig.key.intensity, rig.rim.intensity / 4.8, rig.edge.intensity / 3.1);
      wind.value.copy(tipWind);
      trailing.value.copy(rig.trailing).applyQuaternion(inverse);
      gaze.value.set(look?.x ?? 0, look?.y ?? 0, rig.dark ?? 0);
      const c = rig.rim.color;
      if (rig.concertPalette) {
        // The splat program edits the PLY's baked RGB before Spark's conversion.
        rgb.copy(c).convertLinearToSRGB();
        rimTint.value.set(rgb.r, rgb.g, rgb.b);
        rgb.copy(rig.edge.color).convertLinearToSRGB();
        edgeTint.value.set(rgb.r, rgb.g, rgb.b, 1);
      } else {
        rimTint.value.set(c.r, .44 + 2.37*c.g, .62 + 6.3*c.b);
        edgeTint.value.w = 0;
      }
    },
  };
}
