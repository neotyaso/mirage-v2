import type { Direction } from "./direction";
import { createVeilStage } from "./veilStage";
import type { createVeilConcert } from "./veilConcert";
import type { VeilPortrait } from "./veilPortrait";
import { createStageSplats } from "./stageSplats";
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { FXAAPass } from "three/addons/postprocessing/FXAAPass.js";
import { createVoidStage } from "./voidStage";
import type { TrackSection } from "./show";
import { createConcertLights } from "./concertLights";
import { createStageDisposer, createStageEnvironment } from "./stageResources";

const looks = {
  silk:  { rim: 0xff8645, edge: 0xff6437, exposure: 1, key: 1, sweep: .25 },
  pearl: { rim: 0xffc492, edge: 0xff8255, exposure: .66, key: 1.52, sweep: 0 },
  gold:  { rim: 0xffb349, edge: 0xff9c37, exposure: 1.14, key: 1.12, sweep: 1 },
  dusk:  { rim: 0x9879fe, edge: 0xd25292, exposure: .38, key: 1.18, sweep: .18 },
  rouge: { rim: 0xff3924, edge: 0xff472b, exposure: .79, key: .96, sweep: .75 },
};

export function veilSpotTargets(
  rig: Pick<ReturnType<typeof createVeilConcert>, "landing">,
  live: number,
  deck: number,
  rightOut = new THREE.Vector3(),
  leftOut = new THREE.Vector3(),
) {
  const right = rig.landing(1, 0, rightOut);
  const left = rig.landing(-1, 0, leftOut);
  const y = 1 + (deck - 1) * live;
  right.set(right.x * live, y, right.z * live);
  left.set(left.x * live, y, left.z * live);
  return { right, left };
}

export function createStageScene(host: HTMLDivElement, deck: number) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  scene.fog = new THREE.FogExp2(0x12151a, 0.046);

  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(renderer.domElement);

  const environment = createStageEnvironment(renderer, { sigma: 0.04 });
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.18;

  const splats = createStageSplats(scene, renderer);
  const isVeil = new URLSearchParams(location.search).get("bg") === "veil";
  const stage = isVeil ? createVeilStage(scene, deck, camera, splats.loadSpark, renderer) : createVoidStage(scene, deck);
  if ("shell" in stage) void splats.loadRoom(stage.shell);
  if (isVeil) {
    scene.fog = null;
    // Keep the head sorted for the main camera during the floor reflection pass.
    camera.layers.enable(1);
  }

  // ライト
  const hemiLight = new THREE.HemisphereLight(0x9fc6ff, 0x05060a, 0.4);
  scene.add(hemiLight);
  // 顔と肌を青白くせず血色よく見せるための柔らかい暖色ポートレートフィル
  const faceFill = new THREE.DirectionalLight(0xfff1e2, 0.75);
  faceFill.position.set(0.3, 2.2, 3.0);
  scene.add(faceFill);
  // 黒髪・黒衣装の輪郭を暗いステージ背景からくっきり浮かび上がらせるリムライト
  const rimLight = new THREE.DirectionalLight(0xcfe2ff, 1.35);
  rimLight.position.set(-1.5, 3.0, -3.2);
  scene.add(rimLight);
  const key = new THREE.DirectionalLight(0xdfe8ff, 1.0);
  key.position.set(2.5, 5.5, 3.5);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 14;
  key.shadow.camera.left = -4;
  key.shadow.camera.right = 4;
  key.shadow.camera.top = 5;
  key.shadow.camera.bottom = -1;
  scene.add(key);

  const spotA = new THREE.SpotLight(0xe3edff, 55, 20, 0.6, 0.9, 2);
  spotA.position.set(3.2, 5.4, 1.6);
  spotA.target.position.set(0, 1, 0);
  scene.add(spotA, spotA.target);

  const spotB = new THREE.SpotLight(0xffe4c8, 40, 20, 0.55, 1, 2);
  spotB.position.set(-3.2, 4.6, -1.2);
  spotB.target.position.set(0, 1, 0);
  scene.add(spotB, spotB.target);

  // 黒いステージで人物の顔と服が沈まないためのフロント光。
  const front = new THREE.DirectionalLight(0xffffff, 1.15);
  front.position.set(0.6, 2.8, 4.5);
  front.target.position.set(0, 1.15, 0);
  scene.add(front, front.target);

  const concert = isVeil ? null : createConcertLights(scene, deck);
  const cue = "cue" in stage ? stage.cue : undefined;
  let portrait: VeilPortrait | undefined;
  let edgeLight: THREE.DirectionalLight | null = null;
  if (isVeil) {
    rimLight.color.setHex(0xff8645);
    rimLight.intensity = 4.8;
    rimLight.position.set(-3, 1.9, -2);
    scene.environmentIntensity = .32;
    const edge = new THREE.DirectionalLight(0xff6437, 3.1);
    edge.position.set(4, 1, -2.5);
    edgeLight = edge;
    scene.add(edge);
    if (cue) portrait = { camera, key, rim: rimLight, edge, wind: cue.wind, trailing: new THREE.Vector3() };
    spotB.color.setHex(0xff4926);
    spotA.color.setHex(0xffdbc9);
    key.color.setHex(0xffece0);
  }
  // 接地影
  const shadowCanvas = document.createElement("canvas");
  shadowCanvas.width = 128;
  shadowCanvas.height = 128;
  const sg = shadowCanvas.getContext("2d")!;
  const grad = sg.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, "rgba(0,0,0,0.75)");
  grad.addColorStop(0.55, "rgba(0,0,0,0.28)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  sg.fillStyle = grad;
  sg.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(3, 3),
    new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(shadowCanvas),
      transparent: true,
      depthWrite: false,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = deck + 0.006;
  scene.add(contactShadow);

  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.5, 1.02);
  if (isVeil) bloom.strength = 0.025;
  composer.addPass(bloom);
  const output = new OutputPass();
  composer.addPass(output);
  const fxaa = portrait ? new FXAAPass() : null;
  if (fxaa) composer.addPass(fxaa);

  const ownedObjects: THREE.Object3D[] = [hemiLight, faceFill, rimLight, key, spotA, spotB, front, contactShadow];
  if (edgeLight) ownedObjects.push(edgeLight);
  const disposeScene = createStageDisposer({
    scene,
    renderer,
    stage: "dispose" in stage ? stage : null,
    splats,
    environment,
    composer,
    renderPass,
    bloom,
    output,
    fxaa,
    ownedObjects,
  });

  const crimson = new THREE.Color(0xff0623);
  const violetRim = new THREE.Color(0x9b80fc);
  const violetEdge = new THREE.Color(0x737fff);
  const gel = new THREE.Color(), gelPos = new THREE.Vector3();
  return { isVeil, portrait, scene, camera, renderer, composer, loadSpark: splats.loadSpark, contactShadow, disposeScene,
    updateLights(dt: number, section: TrackSection | null, beat: number, pulse: number, reduced: boolean, direction?: Direction) {
      const look = looks[reduced ? "silk" : (direction?.light ?? "silk")];
      stage.update(dt, section?.id ?? null, pulse, reduced, look.exposure, beat, direction);
      spotA.intensity = 44 + (reduced ? 0 : pulse * 15);
      spotB.intensity = 32 + (reduced ? 0 : pulse * 12);
      if (portrait && cue) {
        const light = cue.glow.value - 1;
        const k = reduced ? 1 : 1 - Math.exp(-7 * dt);
        const show = cue.rig.live;
        const dark = show.state.x;
        const fill = 1 - .995 * dark;
        const concertPalette = dark > 0 || show.state.y > 0 || show.state.w > 0;
        const bridge = concertPalette && direction?.live?.phase === "bridge";
        portrait.concertPalette = concertPalette;
        portrait.trailing.lerp(cue.wind, k);
        const targetRim = bridge ? gel.copy(violetRim) : gel.setHex(look.rim);
        rimLight.color.lerp(targetRim.lerp(crimson, dark), k);
        const targetEdge = bridge ? gel.copy(violetEdge) : gel.setHex(look.edge);
        portrait.edge.color.lerp(targetEdge.lerp(crimson, dark), k);
        const { wash, tint } = cue.rig;
        const close = direction?.shot === "portrait" || direction?.shot === "closeup_pan";
        const sil = reduced ? 0 : cue.rig.silhouette;
        const release = reduced ? 0 : cue.rig.release;
        const blackout = Math.max(sil, THREE.MathUtils.smoothstep(wash.w, .76, .91));
        const sweep = reduced ? 0 : Math.sin(beat * Math.PI / 8) * look.sweep;
        const live = THREE.MathUtils.smoothstep(wash.z, .16, .65);
        const liftFront = 1 - (close ? .74 : .88) * blackout;
        const liftFace = 1 - (close ? .56 : .84) * blackout;
        const liftKey = 1 - (close ? .76 : .88) * blackout;
        front.intensity = 1.15 * liftFront * (1 - .56 * live);
        faceFill.intensity = .75 * liftFace;
        bloom.strength = .025 + .085 * live + .022 * release + .02 * sil;
        key.position.x = THREE.MathUtils.lerp(key.position.x, direction && !reduced ? 2.5 + 2.1 * sweep : 2.5, k);
        rimLight.position.x = -3 + wash.z * 1.3 * sweep - .55 * sil;
        portrait.edge.position.x = 4 + wash.z * 1.5 * sweep + .45 * sil;
        spotA.position.set(3.2, 5.4, 1.6).lerp(gelPos.set(3.6, 4.55, -4.15), live);
        spotB.position.set(-3.2, 4.6, -1.2).lerp(gelPos.set(-3.6, 4.55, -4.15), live);
        veilSpotTargets(cue.rig, live, deck, spotA.target.position, spotB.target.position);
        spotA.color.setHex(0xffdbc9).lerp(tint, live);
        spotB.color.setHex(0xff4926).lerp(tint, live);
        spotA.angle = .6 - .43 * live;
        spotB.angle = .55 - .38 * live;
        spotA.intensity = spotA.intensity * liftFront + (340 + 45 * release) * live * wash.z;
        spotB.intensity = spotB.intensity * liftFront + (340 + 45 * release) * live * wash.z;
        const targetKey = (1.04 * look.key + .35 * light + .12 * release + .19 * show.voice) * liftKey;
        key.intensity = THREE.MathUtils.lerp(key.intensity, targetKey * fill, k);
        rimLight.intensity = 4.8 + 3.8 * light + 4 * live + 4.4 * sil + 1.6 * blackout * (1 - sil) + 1.2 * release;
        portrait.edge.intensity = 3.1 + 3.3 * light + 3 * live + 2.8 * sil + .9 * release;
        hemiLight.intensity = .4 * fill;
        scene.environmentIntensity = .32 * fill;
        front.intensity *= fill;
        faceFill.intensity = (faceFill.intensity + .46 * show.voice) * fill;
        spotA.intensity *= fill;
        spotB.intensity *= fill;

        rimLight.intensity += 2.2 * show.state.y;
        portrait.edge.intensity += 1.6 * show.state.y;
        // Preserve the rim during blackout. Keep reflections off the front
        // of the shoulders when the stage is already bright.
        const rimGain = concertPalette ? THREE.MathUtils.lerp(bridge ? .89 : .79, 1, dark) : 1;
        rimLight.intensity *= rimGain;
        portrait.edge.intensity *= rimGain;
        const tail = direction?.live?.phase === "outro" ? 1 - THREE.MathUtils.smoothstep(dark, .72, 1) : 1;
        rimLight.intensity *= tail;
        portrait.edge.intensity *= tail;
        portrait.dark = dark;
        bloom.strength += .065 * show.state.w + .035 * show.state.y;
      }
      concert?.(dt, section, beat, pulse, reduced);
    },
  };
}
