import * as THREE from "three";
import type { LoadSpark } from "./stageSplats";
import { veilSurface } from "./veilSurface";



// Orthogonalize the local deformation gradient. The two singular values
// stretch the footprint with the weave, including when the cloth shears.
const program = (columns: number, rows: number) => `
${veilSurface}
vec4 veilRotation(vec3 x,vec3 y,vec3 z) {
  vec4 q = sqrt(max(vec4(0.),vec4(
    1.+x.x-y.y-z.z, 1.-x.x+y.y-z.z, 1.-x.x-y.y+z.z, 1.+x.x+y.y+z.z)));
  q.xyz *= mix(vec3(-1.),vec3(1.),step(vec3(0.),vec3(y.z-z.y,z.x-x.z,x.y-y.x)));
  return normalize(q);
}
Gsplat veilSplat(Gsplat s, sampler2D poses, sampler2D silk, vec3 drive) {
  if (!isGsplatActive(s.flags)) return s;
  vec2 stepUV = 1./vec2(${columns}.,${rows}.);
  vec2 uv = (vec2(s.index % ${columns}, s.index / ${columns})+.5)*stepUV;
  vec4 p = veilPoint(poses,uv,drive);
  // Inward differences at the last row/column prevent sampling another pose.
  vec2 dir = mix(vec2(1.),vec2(-1.),step(1.-stepUV,uv));
  vec3 du = (veilPoint(poses,uv+vec2(dir.x*stepUV.x,0.),drive).xyz-p.xyz)*dir.x;
  vec3 dv = (veilPoint(poses,uv+vec2(0.,dir.y*stepUV.y),drive).xyz-p.xyz)*dir.y;
  float angle = .5*atan(2.*dot(du,dv),dot(du,du)-dot(dv,dv)+1e-10);
  vec3 major = du*cos(angle)+dv*sin(angle);
  vec3 minor = dv*cos(angle)-du*sin(angle);
  vec3 normal = cross(major,minor);
  if (dot(normal,normal)<1e-15) { s.rgba.a=0.; return s; }
  vec3 x = normalize(major), z = normalize(normal);
  s.center = p.xyz;
  s.quaternion = veilRotation(x,cross(z,x),z);
  s.scales = clamp(vec3(length(major)*.69,length(minor)*.69,.001),vec3(.001),vec3(.055));
  float seed = 18.48;
  vec2 weave = uv*vec2(2.4,.82)+vec2(seed*.37,seed*.13);
  float fibre = textureLod(silk,weave,${columns === 1024 ? "0." : "1."}).r;
  float fine = textureLod(silk,weave*vec2(3.3,2.1)+seed,${columns === 1024 ? "1." : "2."}).r;
  float transmission = clamp((fibre-.65)*1.8+(fine-.65)*.44,-.65,.52);
  float grazing = 1.-abs(z.z);
  float thick = clamp(.784+.19*grazing-.17*p.w-.34*transmission,.12,1.);
  float light = exp2(1.3*transmission+.82*p.w)*drive.z;
  vec3 color = mix(vec3(1.78,.034,.006),vec3(.25,.0018,.003),thick);
  color *= light*(.66+.34*exp(-.085*p.x*p.x));
  float selvedge = 1.-smoothstep(.0,.018,min(uv.y,1.-uv.y));
  color += vec3(.55,.064,.012)*(grazing*grazing*grazing + .38*selvedge)*light;
  color *= .48+.52*smoothstep(0.,.65,p.y);
  float fringe = smoothstep(.025,.18,p.y+.018*transmission);
  // Spark decodes splat RGB into the composer's linear render target.
  vec3 encoded = mix(12.92*color, 1.055*pow(color,vec3(1./2.4))-.055,
                     step(vec3(.0031308),color));
  s.rgba = vec4(encoded,fringe*(1.-exp(-.72*thick*thick)));
  return s;
}
`;

export async function createVeilSplats(loadSpark: LoadSpark, poses: THREE.Texture, silk: THREE.Texture, dense: boolean) {
  const columns = dense ? 1024 : 512;
  const rows = dense ? 144 : 72;
  const count = columns * rows;
  const { dyno, SplatMesh } = await loadSpark();
  const drive = dyno.dynoVec3(new THREE.Vector3(0, 0, 1));
  const poseMap = dyno.dynoSampler2D(poses);
  const silkMap = dyno.dynoSampler2D(silk);
  const modifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    return dyno.dyno({
      inTypes: { source: dyno.Gsplat, poses: "sampler2D", silk: "sampler2D", drive: "vec3" },
      outTypes: { gsplat: dyno.Gsplat },
      inputs: { source: gsplat, poses: poseMap, silk: silkMap, drive },
      globals: () => [program(columns, rows)],
      statements: ({ inputs: i, outputs: o }) => [
        `${o.gsplat} = veilSplat(${i.source}, ${i.poses}, ${i.silk}, ${i.drive});`,
      ],
    }).outputs;
  });
  const mesh = new SplatMesh({
    maxSplats: count, objectModifier: modifier, raycastable: false, editable: false,
    constructSplats(data) {
      const origin = new THREE.Vector3(), size = new THREE.Vector3(.01,.01,.001);
      const identity = new THREE.Quaternion(), white = new THREE.Color(0xffffff);
      for (let i = 0; i < count; i++) data.pushSplat(origin, size, identity, 1, white);
    },
  });
  mesh.name = "VEIL / organza GS";
  mesh.frustumCulled = false;
  try {
    await mesh.initialized;
    if (mesh.numSplats !== count) throw Error("Unexpected VEIL splat count");
  } catch (error) {
    mesh.dispose();
    throw error;
  }
  return {
    mesh,
    update(time: number, lift: number, glow: number) {
      if (drive.value.x === time && drive.value.y === lift && drive.value.z === glow) return;
      drive.value.set(time, lift, glow);
      mesh.updateVersion();
    },
  };
}
