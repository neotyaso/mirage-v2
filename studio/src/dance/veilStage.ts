import * as THREE from "three";
import { Reflector } from "three/addons/objects/Reflector.js";
import type { SectionId } from "./show";
import type { LoadSpark } from "./stageSplats";
import { loadVeilPoses, veilMeshVertex } from "./veilSurface";
import { createVeilSplats } from "./veilSplats";
import { addCurtains } from "./veilCurtains";
import { createVeilMotion } from "./veilMotion";
import { readVeilPreview } from "./veilPreview";
import { createVeilLight } from "./veilLight";
import { createVeilFocus } from "./veilFocus";
import { curtainBackdrop } from "./veilSilk";
import { brushedLacquer, createApron, deckShadow } from "./veilLacquer";

// Each cut describes a swept strip of organza. The hem follows a cubic in
// elevation, with independent pleats across the width and along the bias.
type Cut = [left: number, right: number, heights: number[], width: number, depth: number, dye: number];
const cuts: Cut[] = [
  [-17, 4, [-2, 1, 1, 10], 5, 10, .44],
  [-6, 17, [-5, 3, 1, 12], 5, 9, .55],
  [-13, 1.6, [-1, 4.2, -1.5, 8], 2.9, 8, .75],
  [-3, 14, [-3.8, 4, -.5, 9], 2.4, 7, .74],
  [-11, .6, [0, 1, 1.4, 7], 1.8, 6, .94],
  [-1, 12, [-2.4, 4.8, .2, 6], 1.48, 5, .86],
  [-9, -.6, [-.6, 2.9, -1.2, 6], 1.45, 4, .76],
  [.72, 10, [-.7, 2.4, .5, 5.5], 1.12, 3, .98],
  [-8, -2.1, [-.5, 1, .9, 6], 1.1, 2, .89],
  [1.7, 9, [-.3, .65, 3.8, 4.1], .38, 2.6, .66],
  [-7, -.82, [.48, 1.9, -.7, 4.9], .54, 3.4, .62],
];

const grain = `
  float hash(vec2 p) {
    vec3 q = fract(p.xyx * vec3(.1031,.1030,.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x+q.y)*q.z);
  }
`;

const silkVertex = `
  uniform float time, lift, seed;
  varying vec2 st;
  varying vec3 world;
  varying float fold, height;
  void main() {
    st = uv;
    vec3 p = position;
    float u = uv.x, v = uv.y;
    float wave = time*.74 + seed + u*5.;
    float bias = v + .19*sin(wave) + .28*u + .06*sin(11.*u+seed);
    fold = sin(11.*bias+seed) + .32*sin(24.*bias + 4.*u) + .12*sin(48.*bias);
    float hem = 1.-smoothstep(-.2,.85,p.y);
    p.y += hem*(.046*sin(21.*bias + time*.4) + .021*sin(36.*bias));
    p.z += hem*.12*sin(17.*bias);
    p.z += .30*fold + .45*sin(wave + 2.*v);
    p.y += (.16*fold + .23*sin(wave+v*3.))*smoothstep(0.,.9,p.y);
    p.x += (lift + .14*sin(wave*1.3))*sign(seed)*sin(3.14159*u);
    // Ease into a train on the deck instead of cutting a rigid plane through it.
    float train = max(.23-p.y,0.);
    p.x -= .38*train;
    p.y += train*train/(train+.23);
    height = p.y;
    world = (modelMatrix * vec4(p,1.)).xyz;
    gl_Position = projectionMatrix * viewMatrix * vec4(world,1.);
  }
`;

const silkFragment = `
  uniform float dye, glow, seed;
  uniform sampler2D organza;
  varying vec2 st;
  varying vec3 world;
  varying float fold, height;
  ${grain}
  void main() {
    vec3 n = normalize(cross(dFdx(world),dFdy(world)));
    float grazing = 1.-abs(dot(n,normalize(cameraPosition-world)));
    float edge = min(st.y,1.-st.y);
    float seam = 1.-smoothstep(.001,.003+fwidth(st.y),edge);
    // Treat the red channel as linear density data, not a screen-space color.
    vec2 weave = st * vec2(2.4, .82) + vec2(seed*.37, seed*.13);
    float fibre = texture2D(organza, weave).r;
    float fine = texture2D(organza, weave*vec2(3.3,2.1)+seed).r;
    float transmission = clamp((fibre-.65)*1.8+(fine-.65)*.44,-.65,.52);
    float through = exp(-.085*world.x*world.x);
    float thick = clamp(dye*.8 + .25*grazing - .17*fold - .34*transmission,.12,1.);
    float light = exp2(1.3*transmission+.82*fold)*glow;
    vec3 ruby = vec3(.25,.0018,.003);
    vec3 scarlet = vec3(1.78,.034,.006);
    vec3 color = mix(scarlet,ruby,thick)*light*(.66+.34*through);
    color += vec3(.55,.064,.012)*(pow(grazing,3.) + seam*.38)*light;
    color *= .48+.52*smoothstep(.0,.65,height);
    float alpha = 1.-exp(-2.55*thick*thick);
    float fringe = smoothstep(.025,.18,height+.018*transmission);
    gl_FragColor = vec4(color, fringe*clamp(alpha+.14*seam,.14,.96));
  }
`;

function lacquer(useCurtains: boolean) {
  const floor = new Reflector(new THREE.PlaneGeometry(60, 60), {
    textureWidth: 768, textureHeight: 432, multisample: 0, clipBias: .001,
    shader: {
      uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
      vertexShader: `
        uniform mat4 textureMatrix;
        varying vec4 projected;
        varying vec2 surface;
        void main(){
          surface = position.xy;
          projected = textureMatrix*vec4(position,1.);
          gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.);
        }`,
      fragmentShader: useCurtains ? brushedLacquer : `
        uniform sampler2D tDiffuse;
        varying vec4 projected;
        varying vec2 surface;
        ${grain}
        void main(){
          vec2 uv = projected.xy/projected.w;
          float scratch = hash(floor(surface*vec2(3.,530.)))-.5;
          float blur = smoothstep(.0, 1.6, length(surface));
          uv.y += scratch * mix(.001, .009, blur);
          vec3 reflected = vec3(0.);
          for(int i=-4;i<=4;i++){
            float k = float(i);
            vec2 spread = mix(vec2(.0005,.0007), vec2(.003,.009), blur);
            reflected += (5.-abs(k))*texture2D(tDiffuse,uv+k*spread).rgb;
          }
          float falloff = smoothstep(-3.4,-.35,surface.y);
          float polish = (.39-.17*blur+scratch*.043)*falloff;
          vec3 lacquer = vec3(.012,.0015,.002)+reflected*polish/25.;
          gl_FragColor = vec4(mix(lacquer,vec3(.18,.006,.003),smoothstep(9.,25.,length(surface))),1.);
        }`,
    },
  });
  floor.rotation.x = -Math.PI / 2;
  return floor;
}

export function createVeilStage(scene: THREE.Scene, deck: number, camera: THREE.PerspectiveCamera,
  loadSpark: LoadSpark, renderer: THREE.WebGLRenderer) {
  const comparison = readVeilPreview(location.search);
  let markFabric: ((loaded: boolean) => void) | undefined;
  const fabricReady = new Promise<boolean>(resolve => { markFabric = resolve; });
  const organza = new THREE.TextureLoader().load("/textures/veil/organza.webp",
    () => markFabric?.(true), undefined, () => markFabric?.(false));
  organza.wrapS = organza.wrapT = THREE.MirroredRepeatWrapping;
  organza.anisotropy = 4;
  const stage = new THREE.Group();
  stage.name = "VEIL";
  stage.position.y = deck;
  scene.add(stage);
  const time = { value: 0 }, lift = { value: 0 }, glow = { value: 1 };
  const params = new URLSearchParams(location.search);
  const mode = comparison?.cloth ?? params.get("cloth");
  const useCurtains = mode === null || mode === "curtain";
  const uniforms = { time, lift, glow, organza: { value: organza } };
  const backdrop = new THREE.Mesh(new THREE.SphereGeometry(32, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, uniforms,
    vertexShader: `varying vec3 ray;
      void main(){ ray=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: useCurtains ? curtainBackdrop : `varying vec3 ray; uniform float glow;
      void main(){
        vec3 d=normalize(ray);
        float light=exp(-23.*d.x*d.x-7.*pow(abs(d.y-.18),2.));
        vec3 sky=mix(vec3(.41,.011,.004),vec3(2.2,.42,.095),light)*min(glow,1.12);
        gl_FragColor=vec4(mix(vec3(.18,.006,.003),sky,smoothstep(.0,.12,d.y)),1.);
      }`,
  }));
  stage.add(backdrop);
  const gaussian = mode === "gs" || mode === "dense";
  const rawPose = params.get("pose");
  const pose = rawPose === null ? NaN : Number(rawPose);
  const preview = (mode === "mesh" || gaussian) && pose >= 0 && pose <= 1;
  const abort = new AbortController();
  const motion = useCurtains ? createVeilMotion(abort.signal) : undefined;
  const cue = motion ? { glow, wind: new THREE.Vector3() } : undefined;
  let weave: ReturnType<typeof addCurtains> | undefined;
  let light: ReturnType<typeof createVeilLight> | undefined;
  let focus: ReturnType<typeof createVeilFocus> | undefined;
  let poses: THREE.DataTexture | undefined;
  let panel: Awaited<ReturnType<typeof createVeilSplats>> | undefined;
  let panelReady: Promise<void> | undefined;
  async function animatePanel(mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>) {
    const map = await loadVeilPoses(abort.signal);
    if (abort.signal.aborted) return map.dispose();
    poses = map;
    mesh.material.uniforms.poses = { value: map };
    mesh.material.vertexShader = veilMeshVertex;
    mesh.material.needsUpdate = true;
    mesh.frustumCulled = false;
    if (!gaussian) return;
    const result = await createVeilSplats(loadSpark, map, organza, mode === "dense");
    if (abort.signal.aborted) return result.mesh.dispose();
    panel = result;
    stage.add(panel.mesh);
    // Only the reflection camera sees the matching mesh proxy.
    mesh.layers.set(2);
  }
  function drape([left, right, [a, b, c, d], width, depth, dye]: Cut, index: number, side = 0) {
    const geo = new THREE.PlaneGeometry(1, 1, depth < 5 ? 160 : 96, depth < 5 ? 96 : 48);
    const { position, uv } = geo.attributes;
    for (let i = 0; i < position.count; i++) {
      const u = uv.getX(i), v = uv.getY(i), t = 1 - u;
      const hem = a * t * t * t + 3 * b * t * t * u + 3 * c * t * u * u + d * u * u * u;
      position.setXYZ(i, left + (right - left) * u - .65 * v, hem + width * v * (.86 + .24 * Math.cos(u * 5 + index)), -depth);
    }
    const mat = new THREE.ShaderMaterial({
      uniforms: { time, lift, glow, organza: { value: organza }, dye: { value: dye }, seed: { value: (index + 1) * 2.31 * (index % 2 ? 1 : -1) } },
      vertexShader: silkVertex, fragmentShader: silkFragment,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.y = side * Math.PI / 2;
    mesh.renderOrder = -10 - depth;
    stage.add(mesh);
    if (!side && index === 7 && (gaussian || mode === "mesh")) {
      panelReady = animatePanel(mesh).catch(error => {
        if (!abort.signal.aborted) console.warn("VEIL: retaining mesh panel", error);
      });
    }
  }
  if (useCurtains) {
    weave = addCurtains(stage, uniforms, motion?.uniforms);
    const apron = createApron();
    stage.add(apron, deckShadow());
    light = createVeilLight(stage);
    focus = createVeilFocus(stage, [backdrop, apron, ...weave.rear], light.texture);
  } else {
    cuts.forEach((cut, i) => drape(cut, i));
    for (const side of [-1, 1]) {
      drape([-16, 14, [-3, 2, -2, 6], 8, 13, .65], 0, side);
      drape([-13, 10, [-2, 2, 0, 7], 3, 10, .81], 1, side);
      drape([-12, 8, [-1, 1, 0, 5], 2, 8, .91], 2, side);
    }
  }
  const floor = lacquer(useCurtains);
  if (useCurtains && floor.material instanceof THREE.ShaderMaterial) floor.material.uniforms.glow = glow;
  floor.getReflectionCamera(camera).layers.set(0);
  floor.getReflectionCamera(camera).layers.enable(2);
  stage.add(floor);
  let frozenLight = false;
  return {
    cue,
    clothReady: Promise.all([fabricReady, motion?.ready, panelReady]).then(([fabric]) =>
      fabric && (!motion || !!motion.uniforms.clothAtlas.value) &&
      (mode !== "mesh" || !!poses) && (!gaussian || !!panel)),
    update(dt: number, section: SectionId | null, pulse: number, reduced: boolean) {
      if (comparison) {
        time.value = comparison.seconds;
        lift.value = .68 * comparison.pose;
        motion?.update(0, true);
        light?.draw(renderer);
        focus?.draw(renderer, camera);
        panel?.update(time.value, lift.value, glow.value);
        return;
      }
      if (preview) {
        lift.value = .68 * pose;
        panel?.update(0, lift.value, 1);
        return;
      }
      if (!reduced) time.value += dt;
      motion?.update(dt, reduced);
      const drop = !reduced && section === "drop";
      lift.value = reduced ? 0 : THREE.MathUtils.damp(lift.value, drop ? .68 : 0, 2, dt);
      glow.value = reduced ? 1 : THREE.MathUtils.damp(glow.value, (drop ? 1.34 : 1) + pulse * .16, 6, dt);
      if (cue && motion) {
        const gust = motion.gust(time.value);
        const force = reduced ? 0 : .018 + .039 * gust + .016 * lift.value;
        cue.wind.set(-force, force * (.16 + .21 * gust), -.16 * force);
      }
      // Reuse the density texture only once the swatch has loaded and is
      // stationary. The background plate still follows the live camera.
      if (!reduced || !frozenLight) light?.draw(renderer);
      frozenLight = reduced && motion?.uniforms.clothBlend.value === 1;
      focus?.draw(renderer, camera);
      panel?.update(time.value, lift.value, glow.value);
    },
    dispose() {
      abort.abort();
      light?.dispose();
      focus?.dispose();
      motion?.dispose();
      weave?.dispose();
      panel?.mesh.removeFromParent();
      panel?.mesh.dispose();
      poses?.dispose();
      organza.dispose();
      floor.getRenderTarget().dispose();
    },
  };
}
