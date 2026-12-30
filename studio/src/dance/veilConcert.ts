import * as THREE from "three";
import type { Direction } from "./direction";

const smoothstep = THREE.MathUtils.smoothstep;
const gels = {
  silk: new THREE.Color(0xff9162), pearl: new THREE.Color(0xffe9d3),
  gold: new THREE.Color(0xffc877), rouge: new THREE.Color(0xff5746), dusk: new THREE.Color(0x928cff),
};

// The first pair follows the real spotlights. Two narrow pairs share the
// haze and lacquer shaders without adding more lights to every GLB material.
export function createVeilConcert() {
  const wash = new THREE.Vector4(); // horizontal aim, fan width, brightness, backdrop dimmer
  const tint = new THREE.Color(0xffc877);
  const landingZ = { value: -1.18 };
  const uniforms = { landingZ, wash: { value: wash }, gel: { value: tint } };
  return {
    uniforms, wash, tint,
    update(dt: number, beat: number, drop: boolean, cue?: Direction) {
      if (!cue) {
        landingZ.value = -1.18;
        wash.set(0, 0, 0, 0);
        tint.copy(gels.silk);
        return;
      }
      const k = 1 - Math.exp(-dt * 9);
      const breath = smoothstep(cue.progress, .68, .98);
      const open = smoothstep(cue.progress, 0, .24);
      const close = cue.shot === "portrait" || cue.shot === "closeup_pan";
      const anticipation = cue.blackout;
      const hot = drop && !close;
      const phase = Math.cos(beat * Math.PI / 4);
      const lift = .5 - .5 * Math.cos(beat * Math.PI / 2);
      const aim = .76 + .94 * phase + (1 - open) * .75;
      const fan = hot ? .85 + .48 * lift : .42;
      const strength = hot ? .96 + .24 * phase + .21 * (1 - lift) : close ? 0 : .14;
      const dim = anticipation ? .15 + .76 * breath : cue.light === "dusk" ? .72
        : close ? .55 : hot ? .46 : 0;
      wash.x += (aim - wash.x) * k;
      landingZ.value = -1.18 + 2.55 * (1 - smoothstep(Math.abs(wash.x), .12, 1.2));
      wash.y += (fan - wash.y) * k;
      wash.z += (strength - wash.z) * k;
      wash.w += (dim - wash.w) * k;
      tint.lerp(gels[cue.light], k);
    },
  };
}

export const concertGLSL = `
  uniform float landingZ;
  uniform vec4 wash;
  uniform vec3 gel;
  vec3 lamp(float side, float lane) {
    return vec3(side * (3.6 + lane * .17), 4.55, -4.15);
  }
  vec3 landing(float side, float lane) {
    return vec3(side * (wash.x + lane * wash.y), .14, landingZ - lane * .52);
  }
  float profile(float r2, float lane) {
    float core = exp(-r2);
    return (core + .15 * exp(-.17 * r2)) * (1. - .34 * abs(lane));
  }
`;
