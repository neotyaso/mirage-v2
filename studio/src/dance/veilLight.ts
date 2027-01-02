import * as THREE from "three";

// Directional projection from the elevated amber source behind the gauze.
// Store four depth slices, so the front drops don't darken the ones behind.
export const lightProjection = `
  const vec4 depths = vec4(-10., -8., -6., -4.);
  vec2 lightUV(vec3 world, vec4 cue) {
    // Shared projection for both density writers and shadow receivers.
    float sweep = cue.w * (1.-cue.x) * sin(cue.z*1.64);
    vec2 slope = vec2(-.43,.39) + sweep * vec2(.22,.07);
    vec2 projected = world.xy + slope * (world.z + 4.);
    return (projected - vec2(0., 1.3)) / vec2(15., 8.) + .5;
  }
`;

const densityFragment = `
  ${lightProjection}
  uniform float density;
  varying vec3 world;
  varying vec2 st;
  varying float pleat, train, compression;
  void main() {
    vec4 layers = max(vec4(0.), 1. - abs(world.z - depths) * .5);
    float edge = smoothstep(0., .022, min(st.x, 1. - st.x));
    float opticalDepth = .23 * density * edge * (1. - train) * (1. + .33 * compression - .16 * pleat);
    gl_FragColor = layers * opticalDepth;
  }
`;

export const throughSilk = `
  ${lightProjection}
  uniform sampler2D curtainLight;
  float occlusion(vec3 world, vec4 cue) {
    vec2 uv = lightUV(world,cue);
    vec2 border = smoothstep(vec2(0.), vec2(.09), min(uv, 1. - uv));
    vec4 behind = smoothstep(vec4(.75), vec4(2.35), world.z - depths);
    vec4 mass = textureLod(curtainLight, uv, 2.15);
    return (border.x * border.y) * dot(mass, behind);
  }
`;

export function createVeilLight(stage: THREE.Group) {
  const target = new THREE.WebGLRenderTarget(384, 208, {
    depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
  });
  const occluders = new THREE.Scene();
  occluders.position.copy(stage.position);
  const camera = new THREE.OrthographicCamera();
  const materials: THREE.ShaderMaterial[] = [];
  for (const panel of stage.children) {
    if (!(panel instanceof THREE.Mesh) || !panel.material.uniforms?.density) continue;
    const silk = panel.material as THREE.ShaderMaterial;
    silk.uniforms.curtainLight = { value: target.texture };
    if (panel.rotation.y) continue; // Wings are outside the main light.
    const material = new THREE.ShaderMaterial({
      vertexShader: silk.vertexShader, fragmentShader: densityFragment,
      defines: { ...silk.defines, DENSITY_PASS: true }, uniforms: silk.uniforms,
      depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      transparent: true, blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    materials.push(material);
    const caster = new THREE.Mesh(panel.geometry, material);
    caster.frustumCulled = false;
    occluders.add(caster);
  }
  const color = new THREE.Color();
  return {
    texture: target.texture,
    draw(renderer: THREE.WebGLRenderer) {
      const previous = renderer.getRenderTarget();
      renderer.getClearColor(color);
      const alpha = renderer.getClearAlpha();
      try {
        renderer.setRenderTarget(target);
        renderer.setClearColor(0, 0);
        renderer.render(occluders, camera);
      } finally {
        renderer.setClearColor(color, alpha);
        renderer.setRenderTarget(previous);
      }
    },
    dispose() {
      materials.forEach(m => m.dispose());
      target.dispose();
    },
  };
}
