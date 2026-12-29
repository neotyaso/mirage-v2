import { createVeilStage } from "./veilStage";
import type { VeilPortrait } from "./veilPortrait";
import { createStageSplats } from "./stageSplats";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { FXAAPass } from "three/addons/postprocessing/FXAAPass.js";
import { createVoidStage } from "./voidStage";
import type { TrackSection } from "./show";
import { createConcertLights } from "./concertLights";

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

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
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
  scene.add(new THREE.HemisphereLight(0x9fc6ff, 0x05060a, 0.4));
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
  if (isVeil) {
    rimLight.color.setHex(0xff8645);
    rimLight.intensity = 4.8;
    rimLight.position.set(-3, 1.9, -2);
    scene.environmentIntensity = .32;
    const edge = new THREE.DirectionalLight(0xff6437, 3.1);
    edge.position.set(4, 1, -2.5);
    scene.add(edge);
    if (cue) portrait = { camera, key, rim: rimLight, edge, wind: cue.wind };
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
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.5, 1.02);
  if (isVeil) bloom.strength = 0.025;
  composer.addPass(bloom);
  const output = new OutputPass();
  composer.addPass(output);
  const fxaa = portrait ? new FXAAPass() : null;
  if (fxaa) composer.addPass(fxaa);


  function disposeScene() {
    if ("dispose" in stage) stage.dispose();
    splats.dispose();
    bloom.dispose();
    fxaa?.dispose();
    output.dispose();
    key.shadow.dispose();
    scene.environment?.dispose();
    composer.dispose();
    pmrem.dispose();
    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points || obj instanceof THREE.Line) {
        obj.geometry?.dispose();
        const material = obj.material;
        const list = Array.isArray(material) ? material : [material];
        const mapKeys = ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap"] as const;
        for (const m of list) {
          const textures = m as unknown as Record<string, THREE.Texture | undefined>;
          for (const key of mapKeys) textures[key]?.dispose();
          m.dispose();
        }
      }
    });
    renderer.dispose();
    renderer.domElement.remove();
  }

  return { isVeil, portrait, scene, camera, renderer, composer, loadSpark: splats.loadSpark, contactShadow, disposeScene,
    clothReady: "clothReady" in stage ? stage.clothReady : null,
    updateLights(dt: number, section: TrackSection | null, beat: number, pulse: number, reduced: boolean) {
      stage.update(dt, section?.id ?? null, pulse, reduced);
      if (portrait && cue) {
        const light = cue.glow.value - 1;
        key.intensity = 1.04 + .35 * light;
        rimLight.intensity = 4.8 + 3.8 * light;
        portrait.edge.intensity = 3.1 + 3.3 * light;
      }
      concert?.(dt, section, beat, pulse, reduced);
      spotA.intensity = 44 + (reduced ? 0 : pulse * 15);
      spotB.intensity = 32 + (reduced ? 0 : pulse * 12);
    },
  };
}
