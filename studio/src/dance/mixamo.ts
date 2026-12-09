import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { DanceStyle } from "./dance";
import { captureRetargetRest, type RetargetRest } from "./generated";
import type { MotionData } from "./motion-clips";
import { TRACKS, type Track } from "./show";

const DIR = "/models/mixamo";
const IDLE_MOTION_URL = "/motions/idle.json";
const PRESET_GESTURES = ["wave", "nod", "bow"] as const;

/** VRM 正規化ボーン名 → Mixamo ボーン名（scripts/glb2motion.mjs の逆写像）。 */
const VRM_TO_MIXAMO: Record<string, string> = (() => {
  const map: Record<string, string> = {
    hips: "mixamorigHips",
    spine: "mixamorigSpine",
    chest: "mixamorigSpine1",
    upperChest: "mixamorigSpine2",
    neck: "mixamorigNeck",
    head: "mixamorigHead",
  };
  for (const [side, S] of [["left", "Left"], ["right", "Right"]] as const) {
    Object.assign(map, {
      [`${side}Shoulder`]: `mixamorig${S}Shoulder`,
      [`${side}UpperArm`]: `mixamorig${S}Arm`,
      [`${side}LowerArm`]: `mixamorig${S}ForeArm`,
      [`${side}Hand`]: `mixamorig${S}Hand`,
      [`${side}UpperLeg`]: `mixamorig${S}UpLeg`,
      [`${side}LowerLeg`]: `mixamorig${S}Leg`,
      [`${side}Foot`]: `mixamorig${S}Foot`,
      [`${side}Toes`]: `mixamorig${S}ToeBase`,
      [`${side}ThumbMetacarpal`]: `mixamorig${S}HandThumb1`,
      [`${side}ThumbProximal`]: `mixamorig${S}HandThumb2`,
      [`${side}ThumbDistal`]: `mixamorig${S}HandThumb3`,
    });
    for (const [f, F] of [["Index", "Index"], ["Middle", "Middle"], ["Ring", "Ring"], ["Little", "Pinky"]] as const) {
      Object.assign(map, {
        [`${side}${f}Proximal`]: `mixamorig${S}Hand${F}1`,
        [`${side}${f}Intermediate`]: `mixamorig${S}Hand${F}2`,
        [`${side}${f}Distal`]: `mixamorig${S}Hand${F}3`,
      });
    }
  }
  return map;
})();

type MixamoClipOptions = {
  /** 腕を外側へ開く角度（度）。VRM/SMPL の細身腕が Mixamo 体型へめり込むのを防ぐ。 */
  armOutDeg?: number;
  /** 首の前後傾き補正（度、負で上向き）。SMPL の NECK→HEAD 前傾バイアスを打ち消す。 */
  neckPitchDeg?: number;
};

type MixamoBoneRest = {
  mixamoName: string;
  restWorld: THREE.Quaternion;
  parentInv: THREE.Quaternion;
};

type MixamoRestMap = Map<string, MixamoBoneRest>;

/**
 * 指・親指ボーンのバインドポーズが丸まっているモデル（mirage_final.glb は指 ~35°・親指 ~43° 下向き）でも、
 * VRM/SMPL-X フラットハンド基準（qWorld = Identity で水平なパー）と厳密一致させる整列回転を算出する。
 */
function computeFlatHandRestWorld(vrmBone: string, node: THREE.Object3D, rawWorld: THREE.Quaternion): THREE.Quaternion {
  const thumbMatch = /^(left|right)Thumb(Metacarpal|Proximal|Distal)$/.exec(vrmBone);
  const fingerMatch = /^(left|right)(Index|Middle|Ring|Little)(Proximal|Intermediate|Distal)$/.exec(vrmBone);
  if (!thumbMatch && !fingerMatch) return rawWorld;

  const child = node.children[0];
  if (!child) return rawWorld;

  const p0 = node.getWorldPosition(new THREE.Vector3());
  const p1 = child.getWorldPosition(new THREE.Vector3());
  const uGlb = p1.sub(p0);
  if (uGlb.lengthSq() < 1e-10) return rawWorld;
  uGlb.normalize();

  let uFlat: THREE.Vector3;
  if (fingerMatch) {
    // 4本指は水平面 (X, Z) の自然な開き角を保ったまま、下向き垂れ下がり (Y) だけを 0° 水平へ起こす
    uFlat = new THREE.Vector3(uGlb.x, 0, uGlb.z);
    if (uFlat.lengthSq() < 1e-8) return rawWorld;
    uFlat.normalize();
  } else {
    // 親指は SMPL-X フラットハンドの基準単位ベクトル（左右ミラー）へ合わせる
    const xSign = thumbMatch![1] === "left" ? 1 : -1;
    const seg = thumbMatch![2];
    if (seg === "Metacarpal") uFlat = new THREE.Vector3(xSign * 0.563, 0.032, 0.826).normalize();
    else if (seg === "Proximal") uFlat = new THREE.Vector3(xSign * 0.782, -0.197, 0.591).normalize();
    else uFlat = new THREE.Vector3(xSign * 0.820, -0.200, 0.536).normalize();
  }

  const qAlign = new THREE.Quaternion().setFromUnitVectors(uGlb, uFlat);
  return qAlign.multiply(rawWorld).normalize();
}

/** モデルが T ポーズ（`normalizeMixamoModel` の前）の状態で、各ボーンの基準回転を記録する。 */
function captureMixamoRest(model: THREE.Object3D, rootRotationX: number): MixamoRestMap {
  model.updateMatrixWorld(true);
  const rootFix = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rootRotationX);
  const alignedByNode = new Map<THREE.Object3D, THREE.Quaternion>();

  for (const [vrmBone, mixamoName] of Object.entries(VRM_TO_MIXAMO)) {
    const node = model.getObjectByName(mixamoName);
    if (!node) continue;
    const rawWorld = node.getWorldQuaternion(new THREE.Quaternion());
    alignedByNode.set(node, computeFlatHandRestWorld(vrmBone, node, rawWorld));
  }

  const restMap: MixamoRestMap = new Map();
  for (const [vrmBone, mixamoName] of Object.entries(VRM_TO_MIXAMO)) {
    const node = model.getObjectByName(mixamoName);
    if (!node) continue;
    const restWorld = alignedByNode.get(node)!.clone();
    const parentRest = node.parent
      ? (alignedByNode.get(node.parent)?.clone() ?? node.parent.getWorldQuaternion(new THREE.Quaternion()))
      : new THREE.Quaternion();
    // Hips の親は再生時に rootRotationX で打ち消された向きになる
    const parentRef = vrmBone === "hips" ? rootFix.clone().multiply(parentRest) : parentRest;
    restMap.set(vrmBone, { mixamoName, restWorld, parentInv: parentRef.clone().invert() });
  }
  return restMap;
}

/** 生成モーションの腰の移動（腰の高さ=1 とした比）。ステージ側で hipsHeight を掛けて robotRoot に反映する。 */
export type RootMotion = { times: ArrayLike<number>; x: number[]; y: number[]; z: number[] };

/**
 * `/motions/*.json` や生成サーバの `{duration, tracks}`（VRM 正規化ボーンの絶対回転）を
 * Mixamo 骨格のローカル回転クリップへ変換する。腰の水平移動はクリップに入れず `root` で返す。
 */
function motionToMixamoClip(
  name: string,
  motion: MotionData,
  restMap: MixamoRestMap,
  options: MixamoClipOptions = {},
): { clip: THREE.AnimationClip; root: RootMotion | null } {
  const tracks: THREE.KeyframeTrack[] = [];
  const qWorld = new THREE.Quaternion();
  const qLocal = new THREE.Quaternion();
  const armRad = THREE.MathUtils.degToRad(options.armOutDeg ?? 0);
  const leftArmOut = armRad ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), armRad) : null;
  const rightArmOut = armRad ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -armRad) : null;
  const neckPitch = options.neckPitchDeg
    ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(options.neckPitchDeg))
    : null;
  let root: RootMotion | null = null;

  for (const [vrmBone, track] of Object.entries(motion.tracks)) {
    const boneRest = restMap.get(vrmBone);
    if (!boneRest) continue;
    const { mixamoName, restWorld, parentInv } = boneRest;

    if (track.rotation) {
      const offset =
        vrmBone === "leftUpperArm"
          ? leftArmOut
          : vrmBone === "rightUpperArm"
            ? rightArmOut
            : vrmBone === "neck"
              ? neckPitch
              : null;

      const src = track.rotation.values;
      const dst = new Array<number>(src.length);
      for (let i = 0; i < src.length; i += 4) {
        qWorld.set(src[i], src[i + 1], src[i + 2], src[i + 3]).normalize();
        if (offset) qWorld.premultiply(offset).normalize();
        qLocal.copy(parentInv).multiply(qWorld).multiply(restWorld).normalize();
        dst[i] = qLocal.x;
        dst[i + 1] = qLocal.y;
        dst[i + 2] = qLocal.z;
        dst[i + 3] = qLocal.w;
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${mixamoName}.quaternion`, track.rotation.times, dst));
    }

    if (vrmBone === "hips" && track.position) {
      const src = track.position.values;
      const dst = new Array<number>(src.length);
      const xs: number[] = [];
      const ys: number[] = [];
      const zs: number[] = [];
      for (let i = 0; i < src.length; i += 3) {
        // クリップ側は他 Mixamo クリップと同じ基準に揃えて床ズレを防ぎ、実移動は root で robotRoot へ渡す
        dst[i] = 0;
        dst[i + 1] = src[i + 1];
        dst[i + 2] = 0;
        xs.push(src[i]);
        ys.push(src[i + 1]);
        zs.push(src[i + 2]);
      }
      tracks.push(new THREE.VectorKeyframeTrack(`${mixamoName}.position`, track.position.times, dst));
      root = { times: track.position.times, x: xs, y: ys, z: zs };
    }
  }

  return { clip: new THREE.AnimationClip(name, motion.duration, tracks), root };
}

/**
 * ステージの身体。自作モデル（`character/build_mirage.py`）で、
 * 骨格は Mixamo 互換（mixamorig 65本）なので、下のクリップがそのまま刺さる。
 * 差し替えるときはこの3行だけ。
 */
export type CharacterDef = { dir: string; file: string; rootRotationX: number };

/** 既定の身体（MIRAGE オリジナルモデル）。?avatar=michelle で元の Michelle、?avatar=robot で mirage.glb、?avatar=vrm で先生の VRM。 */
export const CHARACTER: CharacterDef = {
  dir: "/models/mirage",
  file: "mirage_final.glb",
  // Blender 由来の GLB はルートに +90°X が付く。Michelle.glb と同じ補正で打ち消す。
  rootRotationX: -Math.PI / 2,
};

export const MICHELLE: CharacterDef = {
  dir: "/models/mixamo",
  file: "Michelle.glb",
  rootRotationX: -Math.PI / 2,
};

export const ROBOT: CharacterDef = {
  dir: "/models/mirage",
  file: "mirage.glb",
  rootRotationX: -Math.PI / 2,
};

/**
 * Mixamo のモーションは 30fps のモーションキャプチャで、曲のテンポとは独立している。
 * 再生速度は timeScaleForClip がクリップ長を整数小節にフィットさせて決める。
 */
export const MIXAMO_CLIPS = [
  { id: "Idle", file: "Idle" },
  { id: "Walking", file: "Walking" },
  // firstBeat は「クリップ先頭から1拍目まで」の秒数。Mixamo は先頭が拍頭の前提。
  // 拍がズレるクリップだけここを調整する。
  { id: "Robot_Hip_Hop_Dance", file: "Robot_Hip_Hop_Dance", firstBeat: 0 },
  { id: "Twist_Dance", file: "Twist_Dance", firstBeat: 0 },
  { id: "Macarena_Dance", file: "Macarena_Dance", firstBeat: 0 },
  { id: "House_Dancing", file: "House_Dancing", firstBeat: 0 },
] as const;

type ClipDef = (typeof MIXAMO_CLIPS)[number];
export type MixamoClipId = ClipDef["id"];

const STYLE_CLIP: Record<DanceStyle, MixamoClipId> = {
  hype: "Robot_Hip_Hop_Dance",
  cool: "Twist_Dance",
  cute: "Macarena_Dance",
  chill: "House_Dancing",
};

export function clipForStyle(style: DanceStyle): MixamoClipId {
  return STYLE_CLIP[style] ?? "Robot_Hip_Hop_Dance";
}

/** 横方向のルートモーションだけ殺して、ステージ中央で踊らせる。上下は残す。 */
function makeInPlace(clip: THREE.AnimationClip, name: string) {
  clip.name = name;
  for (const track of clip.tracks) {
    if (!/Hips\.position$/.test(track.name)) continue;
    for (let i = 0; i < track.values.length; i += 3) {
      track.values[i] = 0;
      track.values[i + 2] = 0;
    }
  }
}

/** SkinnedMesh は Box3.setFromObject だとバインドポーズを拾うので、今のポーズで測る。 */
function measure(model: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  model.updateMatrixWorld(true);
  model.traverse((obj) => {
    if (!(obj instanceof THREE.SkinnedMesh)) return;
    obj.computeBoundingBox();
    if (obj.boundingBox) box.union(obj.boundingBox.clone().applyMatrix4(obj.matrixWorld));
  });
  return box;
}

/**
 * Michelle.glb は Blender 書き出しの Character ルートに +90° X と 0.01 スケールが残っている。
 * 親で回転を打ち消し、Idle の立ち姿で 1.72m に正規化して足を床に合わせる。
 */
export function normalizeMixamoModel(
  model: THREE.Object3D,
  mixer: THREE.AnimationMixer,
  idle: THREE.AnimationAction,
  rootRotationX = 0,
  targetHeight = 1.72,
): RetargetRest {
  model.rotation.x = rootRotationX;
  idle.reset().play();
  idle.time = 0.5;
  mixer.update(0);
  const retarget = captureRetargetRest(model);

  const box = measure(model);
  const height = Math.max(box.max.y - box.min.y, 0.001);
  model.scale.multiplyScalar(targetHeight / height);

  const grounded = measure(model);
  model.position.y -= grounded.min.y;

  const hips = model.getObjectByName("mixamorigHips");
  if (hips) {
    const p = new THREE.Vector3();
    hips.getWorldPosition(p);
    model.position.x -= p.x;
    model.position.z -= p.z;
  }
  model.updateMatrixWorld(true);
  idle.stop();
  return retarget;
}

export type MixamoRig = {
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  retarget: RetargetRest | null;
  hipsHeight: number;
  toMotionClip: (name: string, motion: MotionData) => { clip: THREE.AnimationClip; root: RootMotion | null };
};

export async function loadMixamoRig(loader: GLTFLoader, character: CharacterDef = CHARACTER): Promise<MixamoRig> {
  const gltf = await loader.loadAsync(`${character.dir}/${character.file}`);
  const model = gltf.scene;
  const isMirageCustom = character.file === "mirage_final.glb";
  model.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const isHeadMesh = /head/i.test(obj.name);
    const isHairMesh = /hair/i.test(obj.name);
    const isEyeMesh = /eyes/i.test(obj.name);
    const isOralMesh = /teeth|tongue|mouth/i.test(obj.name);
    const isCardMesh = /hair|eyebrow|eyelash/i.test(obj.name);
    // 髪・眉・まつ毛・口腔パーツから頬や口へ落ちる不自然な硬い影を防ぐ
    obj.castShadow = !(isCardMesh || isOralMesh);
    obj.receiveShadow = !isOralMesh;
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const material of materials) {
      if (!(material instanceof THREE.MeshStandardMaterial)) continue;
      if (isMirageCustom) {
        // 頭部はブルーム＋環境マップによるキラキラ反射を完全カットし、ボディのレザー・ブーツ質感は活かす
        if (isHeadMesh) {
          material.metalness = 0.0;
          material.roughness = Math.max(material.roughness, 0.90);
          material.envMapIntensity = 0.10;
          if (material instanceof THREE.MeshPhysicalMaterial) {
            material.specularIntensity = 0.0;
          }
        }
        if (isEyeMesh) {
          material.metalness = 0.0;
          material.roughness = 0.14;
          material.envMapIntensity = 0.45;
        }
        if (isCardMesh) material.side = THREE.DoubleSide;
        if (isHairMesh) {
          material.alphaTest = 0.35;
          material.transparent = false;
          material.depthWrite = true;
          material.roughness = Math.max(material.roughness, 0.60);
          material.envMapIntensity = 0.25;
        }
      } else {
        // 布と肌がスポットライトで鏡面発光してブルームに飛ぶのを抑える。
        material.metalness = Math.min(material.metalness, 0.02);
        material.roughness = Math.max(material.roughness, 0.82);
      }
    }
  });

  const mixer = new THREE.AnimationMixer(model);
  const actions = new Map<string, THREE.AnimationAction>();
  const add = (clip: THREE.AnimationClip, name: string) => {
    makeInPlace(clip, name);
    actions.set(name, mixer.clipAction(clip));
  };

  for (const clip of gltf.animations) add(clip, clip.name);

  const fetchMotion = (url: string) =>
    fetch(url)
      .then((res) => (res.ok ? (res.json() as Promise<MotionData>) : null))
      .catch(() => null);

  const trackMotions = Object.entries(TRACKS)
    .map(([id, t]: [string, Track]) => ({ name: t.danceClip ?? id, url: t.motionFile }))
    .filter((entry): entry is { name: string; url: string } => Boolean(entry.url));

  const [external, frontIdle, gestures, customDances] = await Promise.all([
    Promise.allSettled(
      MIXAMO_CLIPS.map(async (def) => ({ def, gltf: await loader.loadAsync(`${DIR}/${def.file}.glb`) })),
    ),
    fetchMotion(IDLE_MOTION_URL),
    Promise.all(PRESET_GESTURES.map(async (name) => ({ name, data: await fetchMotion(`/motions/${name}.json`) }))),
    Promise.all(trackMotions.map(async ({ name, url }) => ({ name, data: await fetchMotion(url) }))),
  ]);
  for (const result of external) {
    // 1本欠けても他のクリップで公演を続ける（manifest を増やしたときの事故を局所化）
    if (result.status === "rejected") {
      console.error("Mixamo clip failed to load", result.reason);
      continue;
    }
    const { def, gltf: clipGltf } = result.value;
    for (const clip of clipGltf.animations) add(clip, def.id);
  }
  const restMap = captureMixamoRest(model, character.rootRotationX);
  const toMotionClip = (name: string, motion: MotionData) =>
    motionToMixamoClip(name, motion, restMap, {
      armOutDeg: 10,
      neckPitchDeg: motion.tracks.head ? 0 : -28,
    });
  if (frontIdle?.tracks) {
    add(motionToMixamoClip("Idle", frontIdle, restMap, { armOutDeg: 12 }).clip, "Idle");
  }
  for (const { name, data } of gestures) {
    if (data?.tracks) add(motionToMixamoClip(name, data, restMap, { armOutDeg: 10 }).clip, name);
  }
  for (const { name, data } of customDances) {
    if (data?.tracks) add(motionToMixamoClip(name, data, restMap, { armOutDeg: 10, neckPitchDeg: -20 }).clip, name);
  }

  const idle = actions.get("Idle");
  const retarget = idle ? normalizeMixamoModel(model, mixer, idle, character.rootRotationX) : null;
  const hipsNode = model.getObjectByName("mixamorigHips");
  const hipsHeight = hipsNode ? Math.max(hipsNode.getWorldPosition(new THREE.Vector3()).y, 0.5) : 0.95;

  return { model, mixer, actions, retarget, hipsHeight, toMotionClip };
}

/**
 * 再生速度を「クリップ1周が整数小節になる」ように決める。
 * こうするとループの継ぎ目が必ず小節頭に戻り、同じ動きの繰り返しが規則的なフレーズとして見える。
 * bpm同期とのトレードオフで、身体のテンポは自然の速度から最大±25%ずれる。
 */
export function timeScaleForClip(clip: THREE.AnimationClip, bpm: number): number {
  const bar = 240 / bpm; // 1小節の秒数
  const natural = clip.duration;
  const nMin = Math.ceil(natural / (bar * 1.25));
  const nMax = Math.floor(natural / (bar * 0.8));
  if (nMax < nMin) return 1; // 整数小節に収まらないクリップは等速のまま
  const bars = THREE.MathUtils.clamp(Math.round(natural / bar), nMin, nMax);
  return natural / (bars * bar);
}

/** 小節頭でクリップを開始するときの、クリップ内の開始秒。 */
export function clipStartOffset(id: string): number {
  const def = MIXAMO_CLIPS.find((clip) => clip.id === id);
  return def && "firstBeat" in def ? def.firstBeat : 0;
}
