import * as THREE from "three";

// Three vertically stacked poses; half-floats support linear filtering on WebGL2.
export async function loadVeilPoses(signal: AbortSignal) {
  const response = await fetch("/textures/veil/poses.bin", { signal });
  if (!response.ok) throw Error("VEIL poses: " + response.status);
  const values = new Float32Array(await response.arrayBuffer());
  if (values.length !== 97 * 21 * 3 * 4 || !values.every(Number.isFinite)) {
    throw Error("Malformed VEIL poses");
  }
  const tex = new THREE.DataTexture(
    Uint16Array.from(values, v => THREE.DataUtils.toHalfFloat(v)),
    97, 63, THREE.RGBAFormat, THREE.HalfFloatType,
  );
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// Quadratic interpolation through the three simulated frames. Residual
// flutter is pinned to both ends; the deck is the local y=0 plane.
export const veilSurface = `
vec4 veilPoint(sampler2D poses, vec2 uv, vec3 drive) {
  vec2 tc = (uv*vec2(96.,20.)+.5)/vec2(97.,63.);
  vec3 rest = textureLod(poses,tc,0.).xyz;
  vec3 mid = textureLod(poses,tc+vec2(0.,1./3.),0.).xyz;
  vec3 openPose = textureLod(poses,tc+vec2(0.,2./3.),0.).xyz;
  vec3 middle = 2.*mid-.5*(rest+openPose);
  float w = clamp(drive.y/.68,0.,1.);
  vec3 p = mix(mix(rest,middle,w),mix(middle,openPose,w),w);
  float phase = drive.x*.94-uv.x*7.;
  float wave = sin(phase+uv.y*3.);
  float fold = sin(uv.y*11.+uv.x*4.+.85*wave);
  p.yz += sin(3.141593*uv.x)*vec2(.14*wave+.045*fold,.23*wave+.06*fold);
  float train = max(.23-p.y,0.);
  p.x -= .38*train;
  p.y += train*train/(train+.23);
  return vec4(p,fold);
}
`;

export const veilMeshVertex = `
  uniform sampler2D poses;
  uniform float time, lift, glow;
  varying vec2 st;
  varying vec3 world;
  varying float fold, height;
  ${veilSurface}
  void main(){
    st = uv;
    vec4 samplePoint = veilPoint(poses,uv,vec3(time,lift,glow));
    fold = samplePoint.w;
    height = samplePoint.y;
    world = (modelMatrix * vec4(samplePoint.xyz,1.)).xyz;
    gl_Position = projectionMatrix * viewMatrix * vec4(world,1.);
  }
`;
