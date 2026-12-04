// 先生の live3d と同じ経路: VRM を読み、`/motions/*.json` を正規化ボーンのクリップにする。
// 生成モーションも同じ形式（{duration, tracks}）で返ってくるので、同じ関数で再生できる。

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from "@pixiv/three-vrm";
import { toClip, type MotionData } from "./motion-clips";

export const MOTIONS = [
  "idle",
  "dance",
  "walking",
  "robot_hip_hop_dance",
  "twist_dance",
  "macarena_dance",
  "house_dancing",
  "talking1",
  "talking2",
  "thinking",
  "wave",
  "nod",
  "bow",
] as const;
export type Motion = (typeof MOTIONS)[number];

const MODEL_URL = "/models/character.vrm";
const TARGET_HEIGHT = 1.72;

export type VrmRig = {
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  /** 生成モーション（22関節）を VRM のトラックへ変換するときに使う */
  hipsHeight: number;
  flip: number;
  nodeName: (bone: string) => string | undefined;
  vrm: VRM;
};

/** モデルの高さを 1.72m に揃え、足を床（y=0）に合わせる。 */
function ground(model: THREE.Object3D, hips: THREE.Object3D | null) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  if (size.y > 0.01) model.scale.multiplyScalar(TARGET_HEIGHT / size.y);

  model.updateMatrixWorld(true);
  const grounded = new THREE.Box3().setFromObject(model);
  model.position.y -= grounded.min.y;

  if (hips) {
    const p = new THREE.Vector3();
    hips.getWorldPosition(p);
    model.position.x -= p.x;
    model.position.z -= p.z;
  }
  model.updateMatrixWorld(true);
}

export async function loadVrmRig(): Promise<VrmRig> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(MODEL_URL);
  const vrm: VRM = (gltf.userData as { vrm: VRM }).vrm;

  // VRM 0.x は向きが逆。正規化ボーンの x / z 回転の符号も逆になる。
  VRMUtils.rotateVRM0(vrm);
  vrm.scene.traverse((object) => {
    if ((object as THREE.Mesh).isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
      object.frustumCulled = false;
    }
  });

  const flip = vrm.meta.metaVersion === "0" ? -1 : 1;
  const bone = vrm.humanoid.getNormalizedBoneNode.bind(vrm.humanoid);
  const hips = bone("hips");
  ground(vrm.scene, hips ?? null);
  // 接地・スケールを揃えた後の腰の高さを使う（生成モーションの位置はこの比で来る）
  const hipsHeight = hips ? hips.getWorldPosition(new THREE.Vector3()).y : TARGET_HEIGHT * 0.55;
  const nodeName = (name: string) => bone(name as VRMHumanBoneName)?.name;

  const data = (
    await Promise.all(
      MOTIONS.map(async (name) => {
        try {
          const response = await fetch(`/motions/${name}.json`);
          if (!response.ok) return null;
          return { name, data: (await response.json()) as MotionData };
        } catch {
          return null;
        }
      }),
    )
  ).filter((item): item is { name: (typeof MOTIONS)[number]; data: MotionData } => item !== null);
  const mixer = new THREE.AnimationMixer(vrm.scene);
  const actions = new Map<string, THREE.AnimationAction>();
  for (const { name, data: motion } of data) {
    actions.set(name, mixer.clipAction(toClip(name, motion, nodeName, hipsHeight, flip)));
  }

  return { model: vrm.scene, mixer, actions, hipsHeight, flip, nodeName, vrm };
}
