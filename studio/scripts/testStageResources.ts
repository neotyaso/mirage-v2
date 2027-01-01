// Run from studio with node --import tsx scripts/testStageResources.ts
import assert from "node:assert/strict";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import {
  createStageDisposer,
  createStageEnvironment,
  disposeBloomPass,
  disposeOwnedSceneResources,
  isSparkOwnedObject,
} from "../src/dance/stageResources";
import { createVoidStage } from "../src/dance/voidStage";
import { createConcertLights } from "../src/dance/concertLights";
import { addCurtains } from "../src/dance/veilCurtains";
import { createVeilLight } from "../src/dance/veilLight";
import { createVeilFocus } from "../src/dance/veilFocus";

type EventTargetLike = {
  addEventListener(type: "dispose", listener: () => void): void;
};

function trackDispose(target: EventTargetLike): () => number {
  let count = 0;
  target.addEventListener("dispose", () => {
    count++;
  });
  return () => count;
}

function makeFakeRenderer(log?: string[]) {
  let disposeCalls = 0;
  let removeCalls = 0;
  return {
    domElement: {
      remove() {
        removeCalls++;
        log?.push("domElement.remove");
      },
    },
    dispose() {
      disposeCalls++;
      log?.push("renderer.dispose");
    },
    counts: () => ({ disposeCalls, removeCalls }),
  };
}

// 1. RoomEnvironment + PMREMGenerator + WebGLRenderTarget lifecycle & failure safety
{
  let roomDisposeCalls = 0;
  let pmremDisposeCalls = 0;
  let receivedSigma: number | undefined;
  const roomGeometries = new Set<THREE.BufferGeometry>();
  const roomMaterials = new Set<THREE.Material>();
  const roomInstanced = new Set<THREE.InstancedMesh>();
  const geoCounts = new Map<THREE.BufferGeometry, () => number>();
  const matCounts = new Map<THREE.Material, () => number>();
  const instCounts = new Map<THREE.InstancedMesh, () => number>();

  const envHandle = createStageEnvironment({} as THREE.WebGLRenderer, {
    sigma: 0.04,
    createRoom() {
      const room = new RoomEnvironment();
      room.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          roomInstanced.add(obj);
          instCounts.set(obj, trackDispose(obj));
        }
        if (obj instanceof THREE.Mesh) {
          if (!roomGeometries.has(obj.geometry)) {
            roomGeometries.add(obj.geometry);
            geoCounts.set(obj.geometry, trackDispose(obj.geometry));
          }
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!roomMaterials.has(m)) {
              roomMaterials.add(m);
              matCounts.set(m, trackDispose(m));
            }
          }
        }
      });
      const origDispose = room.dispose.bind(room);
      room.dispose = () => {
        roomDisposeCalls++;
        origDispose();
      };
      return room;
    },
    createPmrem() {
      return {
        fromScene(_scene: THREE.Scene, sigma?: number) {
          receivedSigma = sigma;
          const rt = new THREE.WebGLRenderTarget(16, 16, { depthBuffer: true });
          rt.texture.isRenderTargetTexture = true;
          return rt;
        },
        dispose() {
          pmremDisposeCalls++;
        },
      };
    },
  });

  assert.equal(receivedSigma, 0.04);
  assert.equal(roomDisposeCalls, 1, "RoomEnvironment must be disposed right after baking");
  assert.equal(pmremDisposeCalls, 1, "PMREMGenerator must be disposed right after baking");
  assert.equal(roomGeometries.size, 1);
  assert.equal(roomMaterials.size, 8);
  assert.equal(roomInstanced.size, 1);
  for (const count of geoCounts.values()) assert.equal(count(), 1);
  for (const count of matCounts.values()) assert.equal(count(), 1);
  for (const count of instCounts.values()) assert.equal(count(), 1, "RoomEnvironment InstancedMesh must be disposed");

  const rtDispose = trackDispose(envHandle.renderTarget);
  const texDispose = trackDispose(envHandle.texture);
  assert.equal(envHandle.texture, envHandle.renderTarget.texture);
  assert.equal(rtDispose(), 0);
  envHandle.dispose();
  envHandle.dispose();
  assert.equal(rtDispose(), 1, "PMREM render target must be disposed exactly once");
  assert.equal(texDispose(), 0, "RenderTarget disposal must not double-dispatch texture dispose");

  // Exception during fromScene still cleans up RoomEnvironment and PMREMGenerator
  let failRoomDisposed = 0;
  let failPmremDisposed = 0;
  let failInstancedDisposed = 0;
  assert.throws(() => {
    createStageEnvironment({} as THREE.WebGLRenderer, {
      createRoom() {
        const room = new RoomEnvironment();
        room.traverse((obj) => {
          if (obj instanceof THREE.InstancedMesh) {
            obj.addEventListener("dispose", () => failInstancedDisposed++);
          }
        });
        const orig = room.dispose.bind(room);
        room.dispose = () => {
          failRoomDisposed++;
          orig();
        };
        return room;
      },
      createPmrem() {
        return {
          fromScene() {
            throw new Error("simulated WebGL error");
          },
          dispose() {
            failPmremDisposed++;
          },
        };
      },
    });
  }, /simulated WebGL error/);
  assert.equal(failRoomDisposed, 1);
  assert.equal(failInstancedDisposed, 1);
  assert.equal(failPmremDisposed, 1);
}

// 2. Real UnrealBloomPass high-pass filter leak fix and no double-free if upstream fixes it
{
  const bloom = new UnrealBloomPass(new THREE.Vector2(64, 64), 0.3, 0.5, 1.02);
  const trackers: Array<[string, () => number]> = [
    ["highPass", trackDispose(bloom.materialHighPassFilter)],
    ["composite", trackDispose(bloom.compositeMaterial)],
    ["blend", trackDispose(bloom.blendMaterial)],
    ["brightRT", trackDispose(bloom.renderTargetBright)],
    ...bloom.separableBlurMaterials.map((m, i): [string, () => number] => [`blurMat[${i}]`, trackDispose(m)]),
    ...bloom.renderTargetsHorizontal.map((rt, i): [string, () => number] => [`rtH[${i}]`, trackDispose(rt)]),
    ...bloom.renderTargetsVertical.map((rt, i): [string, () => number] => [`rtV[${i}]`, trackDispose(rt)]),
  ];
  disposeBloomPass(bloom);
  for (const [label, count] of trackers) {
    assert.equal(count(), 1, `UnrealBloomPass ${label} should be disposed exactly once`);
  }

  // Mock future Three.js bloom where bloom.dispose() already disposes materialHighPassFilter
  const futureMat = new THREE.ShaderMaterial();
  const futureCount = trackDispose(futureMat);
  disposeBloomPass({
    materialHighPassFilter: futureMat,
    dispose() {
      futureMat.dispose();
    },
  });
  assert.equal(futureCount(), 1, "disposeBloomPass must not double-free if bloom.dispose already disposes high-pass");
}

// 3. Spark-owned objects (named and minified-style) and subtrees are never touched
{
  const scene = new THREE.Scene();

  class SparkRenderer extends THREE.Mesh {
    orderingTexture: THREE.Texture | null = null;
    accumulators: unknown[] = [];
    maxSplats = 100;
    sparkDisposed = 0;
    dispose() {
      this.sparkDisposed++;
    }
  }
  const sparkGeo = new THREE.BufferGeometry();
  const sparkMat = new THREE.ShaderMaterial();
  const sparkRenderer = new SparkRenderer(sparkGeo, sparkMat);
  const sparkChildGeo = new THREE.BoxGeometry();
  const sparkChildMat = new THREE.MeshBasicMaterial({ map: new THREE.Texture() });
  const sparkChild = new THREE.Mesh(sparkChildGeo, sparkChildMat);
  sparkRenderer.add(sparkChild);
  scene.add(sparkRenderer);

  // Minified custom Mesh subclass with custom dispose()
  const minifiedSparkGeo = new THREE.BufferGeometry();
  const minifiedSparkMat = new THREE.MeshBasicMaterial({ map: new THREE.Texture() });
  const MinifiedMesh = class extends THREE.Mesh {
    orderingTexture = null;
    accumulators = [];
    maxSplats = 10;
    dispose() {}
  };
  Object.defineProperty(MinifiedMesh, "name", { value: "e" });
  const minifiedSpark = new MinifiedMesh(minifiedSparkGeo, minifiedSparkMat);
  scene.add(minifiedSpark);

  // SplatMesh-like Object3D with child mesh
  const splatGroup = Object.assign(new THREE.Object3D(), {
    numSplats: 52045,
    updateVersion() {},
    dispose() {},
  });
  const splatChildGeo = new THREE.PlaneGeometry();
  const splatChildMat = new THREE.MeshBasicMaterial();
  splatGroup.add(new THREE.Mesh(splatChildGeo, splatChildMat));
  scene.add(splatGroup);

  assert.equal(isSparkOwnedObject(sparkRenderer), true);
  assert.equal(isSparkOwnedObject(minifiedSpark), true);
  assert.equal(isSparkOwnedObject(splatGroup), true);

  // Reflector-like Mesh (isReflector: true with dispose) must NOT be treated as Spark
  const reflectorRt = new THREE.WebGLRenderTarget(16, 16);
  reflectorRt.texture.isRenderTargetTexture = true;
  const reflectorGeo = new THREE.PlaneGeometry(4, 4);
  const reflectorMat = new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: reflectorRt.texture } } });
  const reflectorMesh = Object.assign(new THREE.Mesh(reflectorGeo, reflectorMat), {
    isReflector: true,
    dispose() {},
  });
  scene.add(reflectorMesh);
  assert.equal(isSparkOwnedObject(reflectorMesh), false);

  const untouched = [
    trackDispose(sparkGeo),
    trackDispose(sparkMat),
    trackDispose(sparkChildGeo),
    trackDispose(sparkChildMat),
    trackDispose(sparkChildMat.map!),
    trackDispose(minifiedSparkGeo),
    trackDispose(minifiedSparkMat),
    trackDispose(minifiedSparkMat.map!),
    trackDispose(splatChildGeo),
    trackDispose(splatChildMat),
    trackDispose(reflectorRt),
    trackDispose(reflectorRt.texture),
  ];
  const reflGeoCount = trackDispose(reflectorGeo);
  const reflMatCount = trackDispose(reflectorMat);

  disposeOwnedSceneResources(scene);

  assert.equal(sparkRenderer.sparkDisposed, 0);
  for (const count of untouched) {
    assert.equal(count(), 0, "Spark-owned resources and Reflector RT must remain untouched by scene sweep");
  }
  assert.equal(reflGeoCount(), 1, "Reflector geometry must be disposed once");
  assert.equal(reflMatCount(), 1, "Reflector material must be disposed once");
  reflectorRt.dispose();
}

// 4. Repeated enter/leave cycles + duplicate disposal + VOID/concertLights/SkinnedMesh/shared resources + order
{
  const CYCLES = 5;
  for (let cycle = 0; cycle < CYCLES; cycle++) {
    const order: string[] = [];
    const scene = new THREE.Scene();
    const renderer = makeFakeRenderer(order);
    const environment = createStageEnvironment(renderer as unknown as THREE.WebGLRenderer, {
      sigma: 0.04,
      createRoom: () => new RoomEnvironment(),
      createPmrem: () => ({
        fromScene() {
          const rt = new THREE.WebGLRenderTarget(16, 16, { depthBuffer: true });
          rt.texture.isRenderTargetTexture = true;
          return rt;
        },
        dispose() {},
      }),
    });
    scene.environment = environment.texture;

    // Real VOID stage and concert lights (contain shared geometries and shared materials)
    createVoidStage(scene, 0.14);
    createConcertLights(scene, 0.14);

    // Lights including shadow-casting key light with shadow map render target
    const key = new THREE.DirectionalLight(0xdfe8ff, 1.0);
    key.castShadow = true;
    const shadowMapRt = new THREE.WebGLRenderTarget(32, 32);
    key.shadow.map = shadowMapRt;
    const spotA = new THREE.SpotLight(0xe3edff, 55, 20, 0.6, 0.9, 2);
    const hemi = new THREE.HemisphereLight(0x9fc6ff, 0x05060a, 0.4);
    scene.add(key, spotA, hemi);

    // Detached owned object (e.g. contactShadow removed from scene before dispose)
    const contactTex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    const contactGeo = new THREE.PlaneGeometry(3, 3);
    const contactMat = new THREE.MeshBasicMaterial({ map: contactTex, transparent: true, depthWrite: false });
    const contactShadow = new THREE.Mesh(contactGeo, contactMat);
    // Intentionally NOT added to scene to prove ownedObjects fallback works without double-free.

    // Shared PBR textures (roughnessMap === metalnessMap, clearcoatMap, envMap === environment.texture)
    const ormTex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    const clearcoatTex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    const sharedMat = new THREE.MeshPhysicalMaterial({
      roughnessMap: ormTex,
      metalnessMap: ormTex,
      clearcoatMap: clearcoatTex,
      envMap: environment.texture,
    });
    const bone = new THREE.Bone();
    const skeleton = new THREE.Skeleton([bone]);
    const boneTex = new THREE.DataTexture(new Float32Array(16), 2, 2);
    skeleton.boneTexture = boneTex;
    const skinA = new THREE.SkinnedMesh(new THREE.BoxGeometry(), sharedMat);
    skinA.bind(skeleton);
    const skinB = new THREE.SkinnedMesh(new THREE.BoxGeometry(), sharedMat);
    skinB.bind(skeleton);
    scene.add(skinA, skinB);

    // InstancedMesh inside scene
    const instMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3);
    scene.add(instMesh);

    // External layer texture in ShaderMaterial.uniforms must NOT be disposed by scene sweep
    const externalUniformTex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    const customShaderMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({ uniforms: { externalMap: { value: externalUniformTex } } }),
    );
    scene.add(customShaderMesh);

    // Collect every unique resource in the scene (+ detached contactShadow) to assert exact-once disposal
    const allGeos = new Set<THREE.BufferGeometry>([contactGeo]);
    const allMats = new Set<THREE.Material>([contactMat]);
    const allTexs = new Set<THREE.Texture>([contactTex, ormTex, clearcoatTex]);
    const allLights = new Set<THREE.Light>();
    scene.traverse((obj) => {
      if (obj instanceof THREE.Light) allLights.add(obj);
      if (obj instanceof THREE.Mesh) {
        allGeos.add(obj.geometry);
        const list = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of list) {
          allMats.add(m);
          if ("map" in m && m.map instanceof THREE.Texture && !m.map.isRenderTargetTexture) {
            allTexs.add(m.map);
          }
        }
      }
    });

    const geoTrackers = [...allGeos].map((g) => trackDispose(g));
    const matTrackers = [...allMats].map((m) => trackDispose(m));
    const texTrackers = [...allTexs].map((t) => trackDispose(t));
    const lightTrackers = [...allLights].map((l) => trackDispose(l));
    const shadowMapCount = trackDispose(shadowMapRt);
    const boneTexCount = trackDispose(boneTex);
    const instMeshCount = trackDispose(instMesh);
    const envRtCount = trackDispose(environment.renderTarget);
    const envTexCount = trackDispose(environment.texture);
    const extUniformCount = trackDispose(externalUniformTex);

    let stageDispose = 0;
    let splatsDispose = 0;
    let renderPassDispose = 0;
    let outputDispose = 0;
    let fxaaDispose = 0;
    let composerDispose = 0;

    const bloom = new UnrealBloomPass(new THREE.Vector2(32, 32), 0.3, 0.5, 1.02);
    const bloomHighPassCount = trackDispose(bloom.materialHighPassFilter);

    // Record order for environment & key shadow
    environment.renderTarget.addEventListener("dispose", () => order.push("envRT.dispose"));
    shadowMapRt.addEventListener("dispose", () => order.push("key.shadow.dispose"));

    const disposeScene = createStageDisposer({
      scene,
      renderer,
      stage: {
        dispose() {
          stageDispose++;
          order.push("stage.dispose");
        },
      },
      splats: {
        dispose() {
          splatsDispose++;
          order.push("splats.dispose");
        },
      },
      environment,
      renderPass: {
        dispose() {
          renderPassDispose++;
          order.push("renderPass.dispose");
        },
      },
      bloom,
      output: {
        dispose() {
          outputDispose++;
          order.push("output.dispose");
        },
      },
      fxaa: {
        dispose() {
          fxaaDispose++;
          order.push("fxaa.dispose");
        },
      },
      composer: {
        dispose() {
          composerDispose++;
          order.push("composer.dispose");
        },
      },
      ownedObjects: [hemi, key, spotA, contactShadow],
    });

    // Leave + duplicate disposal calls
    disposeScene();
    disposeScene();
    disposeScene();

    assert.equal(stageDispose, 1, `cycle ${cycle}: stage.dispose`);
    assert.equal(splatsDispose, 1, `cycle ${cycle}: splats.dispose`);
    assert.equal(renderPassDispose, 1, `cycle ${cycle}: renderPass.dispose`);
    assert.equal(bloomHighPassCount(), 1, `cycle ${cycle}: bloom.materialHighPassFilter`);
    assert.equal(outputDispose, 1, `cycle ${cycle}: output.dispose`);
    assert.equal(fxaaDispose, 1, `cycle ${cycle}: fxaa.dispose`);
    assert.equal(composerDispose, 1, `cycle ${cycle}: composer.dispose`);
    assert.equal(envRtCount(), 1, `cycle ${cycle}: environment.renderTarget`);
    assert.equal(envTexCount(), 0, `cycle ${cycle}: environment.texture must not double-dispose`);
    assert.equal(shadowMapCount(), 1, `cycle ${cycle}: key.shadow.map`);
    assert.equal(boneTexCount(), 1, `cycle ${cycle}: SkinnedMesh skeleton boneTexture`);
    assert.equal(instMeshCount(), 1, `cycle ${cycle}: InstancedMesh`);
    assert.equal(extUniformCount(), 0, `cycle ${cycle}: external ShaderMaterial uniform texture untouched`);
    assert.deepEqual(renderer.counts(), { disposeCalls: 1, removeCalls: 1 });
    assert.equal(scene.environment, null);
    assert.equal(scene.children.length, 0);

    for (const c of geoTrackers) assert.equal(c(), 1, `cycle ${cycle}: geometry disposed once`);
    for (const c of matTrackers) assert.equal(c(), 1, `cycle ${cycle}: material disposed once`);
    for (const c of texTrackers) assert.equal(c(), 1, `cycle ${cycle}: texture disposed once`);
    for (const c of lightTrackers) assert.equal(c(), 1, `cycle ${cycle}: light disposed once`);

    // Ordering: all GPU resources must dispose BEFORE renderer.dispose(), and domElement.remove() last
    const rendererIdx = order.indexOf("renderer.dispose");
    const domRemoveIdx = order.indexOf("domElement.remove");
    assert.ok(rendererIdx > 0);
    assert.equal(domRemoveIdx, order.length - 1);
    for (const label of ["stage.dispose", "splats.dispose", "composer.dispose", "envRT.dispose", "key.shadow.dispose"]) {
      assert.ok(order.indexOf(label) >= 0 && order.indexOf(label) < rendererIdx, `${label} must precede renderer.dispose`);
    }

    externalUniformTex.dispose();
  }
}

// 5. Integration with real VEIL curtain/light/focus layers: ownership stays per layer, no double free
{
  const scene = new THREE.Scene();
  const stageGroup = new THREE.Group();
  stageGroup.position.y = 0.14;
  scene.add(stageGroup);

  const organza = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const curtains = addCurtains(stageGroup, {
    time: { value: 0 },
    lift: { value: 0 },
    glow: { value: 1 },
    organza: { value: organza },
  });
  const veilLight = createVeilLight(stageGroup);
  const veilFocus = createVeilFocus(stageGroup, curtains.rear, veilLight.texture);

  const organzaCount = trackDispose(organza);
  const sail = stageGroup.getObjectByName("Right sail") as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const silkSurfaceCount = trackDispose(sail.material.uniforms.silkSurface.value as THREE.DataTexture);
  const silkFibreCount = trackDispose(sail.material.uniforms.silkFibre.value as THREE.DataTexture);
  const curtainGeos: Array<() => number> = [];
  const curtainMats: Array<() => number> = [];
  stageGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      curtainGeos.push(trackDispose(obj.geometry));
      curtainMats.push(trackDispose(obj.material as THREE.Material));
    }
  });

  const renderer = makeFakeRenderer();
  const disposeScene = createStageDisposer({
    scene,
    renderer,
    stage: {
      dispose() {
        veilLight.dispose();
        veilFocus.dispose();
        curtains.dispose();
        organza.dispose();
      },
    },
    splats: { dispose() {} },
  });

  disposeScene();
  disposeScene();

  assert.equal(organzaCount(), 1, "VEIL organza texture disposed once by veil layer");
  assert.equal(silkSurfaceCount(), 1, "VEIL silkSurface disposed once by veilWeave");
  assert.equal(silkFibreCount(), 1, "VEIL silkFibre disposed once by veilWeave");
  for (const c of curtainGeos) assert.equal(c(), 1, "VEIL mesh geometry disposed once");
  for (const c of curtainMats) assert.equal(c(), 1, "VEIL mesh material disposed once");
  assert.deepEqual(renderer.counts(), { disposeCalls: 1, removeCalls: 1 });
}

console.log("Stage resource lifetime: PMREM/RoomEnvironment, Bloom high-pass, Spark guard, shared resources, repeated enter/leave and VEIL layering passed");
