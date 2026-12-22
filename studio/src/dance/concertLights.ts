import * as THREE from "three";
import type { TrackSection } from "./show";

const UP = new THREE.Vector3(0, 1, 0);
const HEIGHT = 6.1;
const ice = new THREE.Color(0xb1dfff);
const pearl = new THREE.Color(0xffefdc);
const violet = new THREE.Color(0xb59aff);

// A soft cone in the haze, rendered without a second camera or a shadow map per fixture.
function beamMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { tint: { value: new THREE.Color() }, power: { value: 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      varying float density;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.);
        float facing = max(0., dot(normalize(normalMatrix * normal), normalize(-p.xyz)));
        density = pow(facing, 2.4) * (1. - smoothstep(.03, 1., uv.y)) / (1. + 4. * uv.y);
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: `
      uniform vec3 tint;
      uniform float power;
      varying float density;
      void main() {
        gl_FragColor = vec4(tint * power * density, 1.);
      }
    `,
  });
}

export function createConcertLights(scene: THREE.Scene, deck: number) {
  const rig = new THREE.Group();
  rig.name = "VOID / moving heads";
  rig.position.y = deck;
  scene.add(rig);
  const cone = new THREE.CylinderGeometry(0.44, 0.055, 1, 32, 24, true).translate(0, 0.5, 0);
  const aperture = new THREE.SphereGeometry(0.067, 12, 8);
  const fixtures = Array.from({ length: 8 }, (_, index) => {
    const side = index < 4 ? -1 : 1;
    const lane = index % 4;
    const beam = new THREE.Mesh(cone, beamMaterial());
    const lamp = new THREE.Mesh(aperture, new THREE.MeshBasicMaterial());
    beam.position.set(side * (0.94 + lane * 0.53), 0.09, -2.85 - lane * 0.16);
    lamp.position.copy(beam.position);
    rig.add(beam, lamp);
    return { beam, lamp, side, lane };
  });
  const targetRotation = new THREE.Quaternion();
  const aim = new THREE.Vector3();
  const tint = new THREE.Color();
  return (dt: number, section: TrackSection | null, beat: number, pulse: number, reduced: boolean) => {
    const id = section?.id;
    const active = section !== null && !reduced;
    const drop = id === "drop";
    const localBeat = active ? beat - section.startBar * 4 : 0;
    const build = id === "build" ? THREE.MathUtils.smoothstep(localBeat, 0, 32) : 0;
    const sweep = Math.sin(localBeat * Math.PI / 4);
    const accent = active ? pulse * 0.35 : 0;
    // A blue-white fan for the first drop, violet crossovers for the second half.
    const cross = drop && section?.style === "cool";
    for (const { beam, lamp, side, lane } of fixtures) {
      const spread = lane / 3;
      let x = side * (1.6 + spread * 1.9);
      let power = 0;
      tint.copy(pearl);
      if (active && drop) {
        x = side * ((cross ? -4.8 : -1.5) + spread * 6.3 + 1.45 * sweep);
        power = 0.72 + accent + 0.28 * Math.cos((localBeat - lane) * Math.PI / 2);
        tint.lerp(cross ? violet : ice, 0.32 + spread * 0.68);
      } else if (active && id === "build") {
        x = side * (1 - build) * (2 + spread * 3.3);
        power = 0.18 + 0.56 * build + accent * build;
        tint.lerp(ice, build);
      } else if (active && id !== "break" && lane === 1) {
        x += side * sweep * 0.42;
        power = id === "outro" ? 0.25 * (1 - THREE.MathUtils.smoothstep(localBeat, 0, 16)) : 0.28;
      }

      // Keep the beams behind the performer, even during the crossovers.
      aim.set(x - beam.position.x, HEIGHT, 0.35 + spread * 0.65);
      beam.scale.y = aim.length();
      beam.quaternion.slerp(
        targetRotation.setFromUnitVectors(UP, aim.normalize()), 1 - Math.exp(-dt * 8));
      const uniforms = beam.material.uniforms;
      uniforms.power.value = THREE.MathUtils.damp(uniforms.power.value, power, 9, dt);
      uniforms.tint.value.lerp(tint, 1 - Math.exp(-dt * 5));
      lamp.material.color.copy(uniforms.tint.value).multiplyScalar(4 * uniforms.power.value);
      beam.visible = lamp.visible = uniforms.power.value > 0.005;
    }
  };
}
