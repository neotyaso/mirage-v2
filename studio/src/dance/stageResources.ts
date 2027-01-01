import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

export interface Disposable {
  dispose(): void;
}

export interface PmremGeneratorLike extends Disposable {
  fromScene(scene: THREE.Scene, sigma?: number): THREE.WebGLRenderTarget;
}

export interface StageEnvironmentHandle extends Disposable {
  readonly renderTarget: THREE.WebGLRenderTarget;
  readonly texture: THREE.Texture;
}

export interface CreateStageEnvironmentOptions {
  sigma?: number;
  createRoom?: () => THREE.Scene & Disposable;
  createPmrem?: (renderer: THREE.WebGLRenderer) => PmremGeneratorLike;
}

export interface BloomPassLike extends Disposable {
  materialHighPassFilter?: THREE.Material;
}

export interface RendererLike extends Disposable {
  domElement?: { remove(): void } | null;
}

export interface StageDisposerDeps {
  scene: THREE.Scene;
  renderer: RendererLike;
  stage?: Partial<Disposable> | null;
  splats?: Disposable | null;
  environment?: StageEnvironmentHandle | null;
  composer?: Disposable | null;
  renderPass?: Partial<Disposable> | null;
  bloom?: BloomPassLike | null;
  output?: Disposable | null;
  fxaa?: Disposable | null;
  ownedObjects?: Iterable<THREE.Object3D>;
}

export interface DisposeOwnedSceneOptions {
  extraObjects?: Iterable<THREE.Object3D>;
  skipTextures?: Iterable<THREE.Texture>;
}

function disposeEnvironmentScene(room: THREE.Scene & Disposable): void {
  // three@0.185.1 RoomEnvironment.dispose() disposes geometry and materials,
  // but skips InstancedMesh.dispose() for its internal box instances.
  const instanced = new Set<THREE.InstancedMesh>();
  room.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) instanced.add(obj);
  });
  for (const mesh of instanced) mesh.dispose();
  room.dispose();
}

export function createStageEnvironment(
  renderer: THREE.WebGLRenderer,
  options: CreateStageEnvironmentOptions = {},
): StageEnvironmentHandle {
  const sigma = options.sigma ?? 0.04;
  const room = options.createRoom ? options.createRoom() : new RoomEnvironment();
  const pmrem = options.createPmrem ? options.createPmrem(renderer) : new THREE.PMREMGenerator(renderer);
  let renderTarget: THREE.WebGLRenderTarget;
  try {
    renderTarget = pmrem.fromScene(room, sigma);
  } finally {
    disposeEnvironmentScene(room);
    pmrem.dispose();
  }
  let disposed = false;
  return {
    renderTarget,
    texture: renderTarget.texture,
    dispose() {
      if (disposed) return;
      disposed = true;
      renderTarget.dispose();
    },
  };
}

export function isSparkOwnedObject(obj: THREE.Object3D): boolean {
  if (obj.userData?.sparkOwned === true) return true;
  const candidate = obj as unknown as Record<string, unknown>;
  const ctorName = obj.constructor?.name;
  if (
    ctorName === "SparkRenderer" ||
    ctorName === "SplatMesh" ||
    ctorName === "SplatGenerator" ||
    ctorName === "SparkViewpoint"
  ) {
    return true;
  }
  if ("isSplatEdit" in candidate || "isSplatEditSdf" in candidate) return true;
  if ("numSplats" in candidate && typeof candidate.updateVersion === "function") return true;
  if ("orderingTexture" in candidate && "accumulators" in candidate && "maxSplats" in candidate) return true;
  // Guard against minified external Mesh subclasses (such as SparkRenderer)
  // that own their own geometry/material/GPU targets via a custom dispose().
  if (
    obj instanceof THREE.Mesh &&
    typeof candidate.dispose === "function" &&
    !("isInstancedMesh" in candidate && candidate.isInstancedMesh) &&
    !("isReflector" in candidate && candidate.isReflector)
  ) {
    return true;
  }
  return false;
}

export function disposeBloomPass(bloom: BloomPassLike | null | undefined): void {
  if (!bloom) return;
  const highPass = bloom.materialHighPassFilter;
  let highPassDisposed = false;
  const onHighPassDispose = () => {
    highPassDisposed = true;
  };
  highPass?.addEventListener("dispose", onHighPassDispose);
  try {
    bloom.dispose();
  } finally {
    highPass?.removeEventListener("dispose", onHighPassDispose);
  }
  // three@0.185.1 UnrealBloomPass.dispose() omits materialHighPassFilter.dispose().
  if (highPass && !highPassDisposed) highPass.dispose();
}

function collectMaterialTextures(
  material: THREE.Material,
  textures: Set<THREE.Texture>,
  skipTextures: Set<THREE.Texture>,
): void {
  // Inspect direct material texture slots only; ShaderMaterial.uniforms textures
  // are owned and disposed by their respective stage layers (veilStage, Reflector, etc.).
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    if (!(value instanceof THREE.Texture)) continue;
    if (value.isRenderTargetTexture) continue;
    if (skipTextures.has(value)) continue;
    textures.add(value);
  }
}

export function disposeOwnedSceneResources(
  scene: THREE.Scene,
  options: DisposeOwnedSceneOptions = {},
): void {
  const skipTextures = new Set<THREE.Texture>(options.skipTextures ?? []);
  const visited = new Set<THREE.Object3D>();
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();
  const instancedMeshes = new Set<THREE.InstancedMesh>();
  const lights = new Set<THREE.Light>();

  const stack: THREE.Object3D[] = [scene];
  if (options.extraObjects) {
    for (const obj of options.extraObjects) stack.push(obj);
  }

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);
    if (isSparkOwnedObject(node)) continue;

    if (node instanceof THREE.Light) lights.add(node);
    if (node instanceof THREE.InstancedMesh) instancedMeshes.add(node);
    if (node instanceof THREE.SkinnedMesh && node.skeleton) skeletons.add(node.skeleton);

    if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Points ||
      node instanceof THREE.Line ||
      node instanceof THREE.Sprite
    ) {
      if (node.geometry) geometries.add(node.geometry);
      const material = node.material;
      const list = Array.isArray(material) ? material : material ? [material] : [];
      for (const m of list) {
        if (!m) continue;
        materials.add(m);
        collectMaterialTextures(m, textures, skipTextures);
      }
    }

    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }

  for (const light of lights) light.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
  for (const mesh of instancedMeshes) mesh.dispose();
  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
}

export function createStageDisposer(deps: StageDisposerDeps): () => void {
  let disposed = false;
  return function disposeStageScene(): void {
    if (disposed) return;
    disposed = true;

    deps.stage?.dispose?.();
    deps.splats?.dispose();
    deps.renderPass?.dispose?.();
    disposeBloomPass(deps.bloom);
    deps.fxaa?.dispose();
    deps.output?.dispose();
    deps.composer?.dispose();

    const skipTextures: THREE.Texture[] = [];
    if (deps.environment) {
      skipTextures.push(deps.environment.texture);
      if (deps.scene.environment === deps.environment.texture) {
        deps.scene.environment = null;
      }
      deps.environment.dispose();
    }

    disposeOwnedSceneResources(deps.scene, {
      extraObjects: deps.ownedObjects,
      skipTextures,
    });
    deps.scene.clear();

    deps.renderer.dispose();
    deps.renderer.domElement?.remove();
  };
}
