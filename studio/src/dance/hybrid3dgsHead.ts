import * as THREE from "three";
import type { PackedSplats } from "@sparkjsdev/spark";

export type HybridExpressionPreset = "neutral" | "smile" | "talk_demo" | "wink" | "surprised";

export interface HybridExpressionInput {
  audioLevel?: number;
  smile?: number;
  surprised?: number;
  preset?: HybridExpressionPreset;
}

export interface Hybrid3dgsHeadController {
  update: (expr?: HybridExpressionInput) => void;
  setEnabled: (enabled: boolean) => void;
  setAdjust: (opts: { dy?: number; dz?: number; scaleMul?: number }) => void;
  isReady: () => boolean;
  dispose: () => void;
}

interface MorphManifest {
  totalSplats: number;
  affectedCount: number;
  entryCount: number;
  binUrl: string;
  targets: Record<string, { offset: number; count: number }>;
}

interface MorphRuntime {
  affectedCount: number;
  affectedIndices: Uint32Array;
  entryIndices: Uint32Array;
  entryDeltas: Float32Array;
  targets: Record<string, { offset: number; count: number }>;
  // ベーススプラット属性（GC ゼロで高速更新するためのフラット配列）
  basePos: Float32Array;
  baseScale: Float32Array;
  baseQuat: Float32Array;
  baseOpacity: Float32Array;
  baseColor: Float32Array;
  // 逆引き: splatIndex -> localAffectedSlot
  slotBySplat: Int32Array;
  workPos: Float32Array;
  lastWeights: Record<string, number>;
}

const HEAD_PLY_URL = "/models/mirage/mirage_3dgs_head.ply";
const HEAD_MORPHS_JSON_URL = "/models/mirage/mirage_3dgs_head_morphs.json";
const OLD_HEAD_MAT_NAMES = new Set([
  "Material_0.001",
  "Mirage_OralCavity_Mat",
  "Mirage_UpperTeeth_Mat",
  "Mirage_OralBg_Mat",
]);
const RAW_MIRAGE_HEIGHT = 1.661;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function isOldHeadMesh(obj: THREE.Object3D): boolean {
  if (!(obj as THREE.Mesh).isMesh) return false;
  if (/001|UpperTeeth/i.test(obj.name)) return true;
  const mat = (obj as THREE.Mesh).material;
  const mats = Array.isArray(mat) ? mat : [mat];
  return mats.some((m) => m && OLD_HEAD_MAT_NAMES.has(m.name));
}

function findHeadBone(root: THREE.Object3D): THREE.Object3D | null {
  let found: THREE.Object3D | null = null;
  root.traverse((obj) => {
    if (found) return;
    if (obj.name === "mixamorigHead" || obj.name === "mixamorig:Head") {
      found = obj;
    }
  });
  return found;
}

function createInnerOccluderCore(): THREE.Group {
  const core = new THREE.Group();
  core.name = "mirage_3dgs_inner_occluder";
  // 首元のギザギザ胴体開口縁 (geometry_0 上端) を自然に包む漆黒フレア・タートルネック襟
  const collarMat = new THREE.MeshStandardMaterial({
    color: 0x050508,
    roughness: 0.9,
    metalness: 0.02,
  });
  const collarProfile = [
    new THREE.Vector2(0.088, -0.078),
    new THREE.Vector2(0.072, -0.056),
    new THREE.Vector2(0.058, -0.036),
    new THREE.Vector2(0.052, -0.020),
    new THREE.Vector2(0.049, -0.014),
    new THREE.Vector2(0.045, -0.016),
    new THREE.Vector2(0.043, -0.030),
  ];
  const collar = new THREE.Mesh(new THREE.LatheGeometry(collarProfile, 36), collarMat);
  collar.position.set(0.0, 0.0, -0.011);
  collar.scale.set(1.04, 1.0, 0.96);
  collar.frustumCulled = false;
  core.add(collar);

  return core;
}

async function initMorphRuntime(packed: PackedSplats): Promise<MorphRuntime | null> {
  try {
    const metaRes = await fetch(HEAD_MORPHS_JSON_URL);
    if (!metaRes.ok) return null;
    const manifest = (await metaRes.json()) as MorphManifest;
    if (packed.numSplats < manifest.totalSplats) return null;

    const binRes = await fetch(manifest.binUrl);
    if (!binRes.ok) return null;
    const ab = await binRes.arrayBuffer();

    const affectedBytes = manifest.affectedCount * 4;
    const entryIdxBytes = manifest.entryCount * 4;
    const affectedIndices = new Uint32Array(ab, 0, manifest.affectedCount);
    const entryIndices = new Uint32Array(ab, affectedBytes, manifest.entryCount);
    const entryDeltas = new Float32Array(ab, affectedBytes + entryIdxBytes, manifest.entryCount * 3);

    const n = manifest.affectedCount;
    const basePos = new Float32Array(n * 3);
    const baseScale = new Float32Array(n * 3);
    const baseQuat = new Float32Array(n * 4);
    const baseOpacity = new Float32Array(n);
    const baseColor = new Float32Array(n * 3);
    const slotBySplat = new Int32Array(packed.numSplats);
    slotBySplat.fill(-1);

    for (let slot = 0; slot < n; slot++) {
      const idx = affectedIndices[slot];
      slotBySplat[idx] = slot;
      const sp = packed.getSplat(idx);
      basePos[slot * 3] = sp.center.x;
      basePos[slot * 3 + 1] = sp.center.y;
      basePos[slot * 3 + 2] = sp.center.z;
      baseScale[slot * 3] = sp.scales.x;
      baseScale[slot * 3 + 1] = sp.scales.y;
      baseScale[slot * 3 + 2] = sp.scales.z;
      baseQuat[slot * 4] = sp.quaternion.x;
      baseQuat[slot * 4 + 1] = sp.quaternion.y;
      baseQuat[slot * 4 + 2] = sp.quaternion.z;
      baseQuat[slot * 4 + 3] = sp.quaternion.w;
      baseOpacity[slot] = sp.opacity;
      baseColor[slot * 3] = sp.color.r;
      baseColor[slot * 3 + 1] = sp.color.g;
      baseColor[slot * 3 + 2] = sp.color.b;
    }

    return {
      affectedCount: n,
      affectedIndices,
      entryIndices,
      entryDeltas,
      targets: manifest.targets,
      basePos,
      baseScale,
      baseQuat,
      baseOpacity,
      baseColor,
      slotBySplat,
      workPos: new Float32Array(n * 3),
      lastWeights: {},
    };
  } catch (err) {
    console.warn("[hybrid3dgsHead] Morphs unavailable (running static 3DGS head):", err);
    return null;
  }
}

export function createHybrid3dgsHead(params: {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  model: THREE.Object3D;
  initialEnabled?: boolean;
  onStatusChange?: (status: "loading" | "ready" | "error") => void;
}): Hybrid3dgsHeadController {
  const { renderer, scene, model, onStatusChange } = params;
  let enabled = params.initialEnabled ?? true;
  let disposed = false;
  let ready = false;

  const headBone = findHeadBone(model);
  const oldHeadMeshes: THREE.Object3D[] = [];
  model.traverse((obj) => {
    if (isOldHeadMesh(obj)) {
      oldHeadMeshes.push(obj);
    }
  });

  // モデルの現在スケールと Head ボーンのレスト回転オフセットを記録
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const modelHeight = box.max.y - box.min.y;
  const scaleFactor = modelHeight > 0.2 ? modelHeight / RAW_MIRAGE_HEIGHT : 1.0;

  const restBoneQuat = new THREE.Quaternion();
  const restModelQuat = new THREE.Quaternion();
  const restOffsetQuat = new THREE.Quaternion();
  if (headBone) {
    headBone.getWorldQuaternion(restBoneQuat);
    model.getWorldQuaternion(restModelQuat);
    restOffsetQuat.copy(restBoneQuat).invert().multiply(restModelQuat);
  }

  const headHost = new THREE.Group();
  headHost.name = "mirage_3dgs_head_host";
  headHost.visible = false;
  headHost.scale.setScalar(scaleFactor);
  scene.add(headHost);

  const occluderCore = createInnerOccluderCore();
  headHost.add(occluderCore);

  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpOffset = new THREE.Vector3();
  const tmpCenter = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();
  const tmpSplatQuat = new THREE.Quaternion();
  const tmpColor = new THREE.Color();

  let adjDy = 0;
  let adjDz = 0;
  let adjScaleMul = 1;

  let sparkObj: (THREE.Object3D & { dispose?: () => void }) | null = null;
  let splatObj: (THREE.Object3D & { packedSplats?: PackedSplats; dispose?: () => void }) | null = null;
  let morphRt: MorphRuntime | null = null;

  let smoothedAudio = 0;
  let smoothedSmile = 0;
  const blinkState = { nextAt: 2.6, startAt: -1, duration: 0.15 };

  const applyVisibility = () => {
    const show3dgs = enabled && ready;
    headHost.visible = show3dgs;
    for (const m of oldHeadMeshes) {
      m.visible = !show3dgs;
    }
  };

  const syncTransform = () => {
    if (!headBone || !headHost.visible) return;
    headBone.getWorldPosition(tmpPos);
    headBone.getWorldQuaternion(tmpQuat);
    headHost.quaternion.copy(tmpQuat).multiply(restOffsetQuat);
    tmpOffset.set(0, adjDy, adjDz).applyQuaternion(headHost.quaternion);
    headHost.position.copy(tmpPos).add(tmpOffset);
    headHost.scale.setScalar(scaleFactor * adjScaleMul);
  };

  const applyExpressions = (expr?: HybridExpressionInput) => {
    const packed = splatObj?.packedSplats;
    if (!packed || !morphRt || !headHost.visible) return;

    const t = performance.now() / 1000;
    const weights: Record<string, number> = {};

    // 1. 自然な自動まばたき
    let blinkW = 0;
    if (blinkState.startAt < 0 && t >= blinkState.nextAt) {
      blinkState.startAt = t;
      blinkState.duration = 0.14 + Math.random() * 0.05;
    }
    if (blinkState.startAt >= 0) {
      const p = (t - blinkState.startAt) / blinkState.duration;
      if (p >= 1) {
        blinkState.startAt = -1;
        blinkState.nextAt = t + 2.6 + Math.random() * 2.8;
      } else {
        blinkW = p < 0.38 ? p / 0.38 : (1 - p) / 0.62;
      }
    }
    weights.eyeBlinkLeft = clamp01(blinkW);
    weights.eyeBlinkRight = clamp01(blinkW);

    // 2. 音声リップシンク（Gemini 4 Live 実声 or talk_demo）
    const preset = expr?.preset ?? "neutral";
    const targetAudio =
      preset === "talk_demo"
        ? clamp01(0.32 + 0.28 * Math.sin(t * 9.5) + 0.22 * Math.sin(t * 15.3) + 0.12 * Math.cos(t * 4.2))
        : clamp01((expr?.audioLevel ?? 0) * 2.6);
    smoothedAudio += (targetAudio - smoothedAudio) * (targetAudio > smoothedAudio ? 0.48 : 0.24);

    if (smoothedAudio > 0.025) {
      const waveA = 0.5 + 0.5 * Math.sin(t * 11.4);
      const waveB = 0.5 + 0.5 * Math.cos(t * 7.6);
      weights.jawOpen = clamp01(smoothedAudio * (0.45 + 0.3 * waveA));
      weights.mouthFunnel = clamp01(smoothedAudio * 0.25 * waveB);
      weights.mouthPucker = clamp01(smoothedAudio * 0.16 * (1 - waveA));
      weights.mouthUpperUpLeft = clamp01(smoothedAudio * 0.16);
      weights.mouthUpperUpRight = clamp01(smoothedAudio * 0.16);
      weights.mouthLowerDownLeft = clamp01(smoothedAudio * 0.24 * waveA);
      weights.mouthLowerDownRight = clamp01(smoothedAudio * 0.24 * waveA);
      weights.browInnerUp = clamp01(smoothedAudio * 0.2);
    }

    // 3. 笑顔・驚きミラーリング + 自然な微微笑
    const targetSmile = Math.max(0.06 + 0.03 * Math.sin(t * 0.7), clamp01((expr?.smile ?? 0) * 0.8));
    smoothedSmile += (targetSmile - smoothedSmile) * 0.18;
    weights.mouthSmileLeft = smoothedSmile;
    weights.mouthSmileRight = smoothedSmile;
    if (smoothedSmile > 0.2) {
      weights.cheekSquintLeft = smoothedSmile * 0.45;
      weights.cheekSquintRight = smoothedSmile * 0.45;
    }

    const surp = clamp01(expr?.surprised ?? 0);
    if (surp > 0.18) {
      weights.eyeWideLeft = surp * 0.6;
      weights.eyeWideRight = surp * 0.6;
      weights.browInnerUp = Math.max(weights.browInnerUp ?? 0, surp * 0.6);
    }

    // 4. 手動プリセット上書き
    if (preset === "smile") {
      weights.mouthSmileLeft = 0.78;
      weights.mouthSmileRight = 0.78;
      weights.cheekSquintLeft = 0.52;
      weights.cheekSquintRight = 0.52;
    } else if (preset === "wink") {
      weights.eyeBlinkLeft = 0.96;
      weights.eyeBlinkRight = 0.0;
      weights.mouthSmileLeft = 0.58;
      weights.mouthSmileRight = 0.3;
      weights.cheekSquintLeft = 0.44;
    } else if (preset === "surprised") {
      weights.eyeWideLeft = 0.78;
      weights.eyeWideRight = 0.78;
      weights.browInnerUp = 0.75;
      weights.jawOpen = Math.max(weights.jawOpen ?? 0, 0.4);
    }

    // 変化が無ければスキップ（省CPU）
    let changed = false;
    for (const name of Object.keys(morphRt.targets)) {
      const next = weights[name] ?? 0;
      const prev = morphRt.lastWeights[name] ?? 0;
      if (Math.abs(next - prev) > 0.004) {
        changed = true;
        break;
      }
    }
    if (!changed) return;

    // ベース座標をコピーして有意なモーフ差分を加算
    const { workPos, basePos, slotBySplat, entryIndices, entryDeltas, targets } = morphRt;
    workPos.set(basePos);

    for (const name of Object.keys(targets)) {
      const w = weights[name] ?? 0;
      morphRt.lastWeights[name] = w;
      if (w <= 0.003) continue;
      const { offset, count } = targets[name];
      const end = offset + count;
      for (let i = offset; i < end; i++) {
        const slot = slotBySplat[entryIndices[i]];
        if (slot < 0) continue;
        const p3 = slot * 3;
        const d3 = i * 3;
        workPos[p3] += entryDeltas[d3] * w;
        workPos[p3 + 1] += entryDeltas[d3 + 1] * w;
        workPos[p3 + 2] += entryDeltas[d3 + 2] * w;
      }
    }

    // 稼働スプラットのみ PackedSplats へ書き戻し
    const { affectedCount, affectedIndices, baseScale, baseQuat, baseOpacity, baseColor } = morphRt;
    for (let slot = 0; slot < affectedCount; slot++) {
      const p3 = slot * 3;
      const q4 = slot * 4;
      tmpCenter.set(workPos[p3], workPos[p3 + 1], workPos[p3 + 2]);
      tmpScale.set(baseScale[p3], baseScale[p3 + 1], baseScale[p3 + 2]);
      tmpSplatQuat.set(baseQuat[q4], baseQuat[q4 + 1], baseQuat[q4 + 2], baseQuat[q4 + 3]);
      tmpColor.setRGB(baseColor[p3], baseColor[p3 + 1], baseColor[p3 + 2]);
      packed.setSplat(affectedIndices[slot], tmpCenter, tmpScale, tmpSplatQuat, baseOpacity[slot], tmpColor);
    }
    packed.needsUpdate = true;
  };

  if (headBone) {
    onStatusChange?.("loading");
    void import("@sparkjsdev/spark")
      .then(({ SparkRenderer, SplatMesh }) => {
        if (disposed) return;
        // /head (gaussian-splat-renderer-for-lam, antialiased=false) と同一の鮮明シェーダー数式:
        // blurAmount=0 にして極小スプラット（まつ毛・毛先・シルバーピアス・肌目）のアルファ減衰を無効化
        const spark = new SparkRenderer({
          renderer,
          preBlurAmount: 0.22,
          blurAmount: 0.0,
        });
        spark.frustumCulled = false;
        scene.add(spark);
        sparkObj = spark as unknown as THREE.Object3D & { dispose?: () => void };

        const splat = new SplatMesh({
          url: HEAD_PLY_URL,
          onLoad: async () => {
            if (disposed) return;
            ready = true;
            applyVisibility();
            syncTransform();
            if (splat.packedSplats) {
              morphRt = await initMorphRuntime(splat.packedSplats);
            }
            if (disposed) return;
            console.info(
              `[hybrid3dgsHead] Ready! splats=${splat.numSplats}, morphs=${morphRt ? Object.keys(morphRt.targets).length : 0}, oldHeadMeshes=${oldHeadMeshes.length}, scale=${scaleFactor.toFixed(3)}`,
            );
            onStatusChange?.("ready");
          },
        });
        splat.frustumCulled = false;
        headHost.add(splat);
        splatObj = splat as unknown as THREE.Object3D & {
          packedSplats?: PackedSplats;
          dispose?: () => void;
        };
      })
      .catch((err) => {
        console.error("[hybrid3dgsHead] Failed to init Spark 3DGS head:", err);
        onStatusChange?.("error");
      });
  }

  return {
    update: (expr?: HybridExpressionInput) => {
      syncTransform();
      applyExpressions(expr);
    },
    setEnabled: (next: boolean) => {
      enabled = next;
      applyVisibility();
      syncTransform();
    },
    setAdjust: (opts) => {
      if (opts.dy !== undefined) adjDy = opts.dy;
      if (opts.dz !== undefined) adjDz = opts.dz;
      if (opts.scaleMul !== undefined) adjScaleMul = opts.scaleMul;
      syncTransform();
    },
    isReady: () => ready,
    dispose: () => {
      disposed = true;
      for (const m of oldHeadMeshes) m.visible = true;
      occluderCore.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (obj.material instanceof THREE.Material) obj.material.dispose();
        }
      });
      headHost.remove(occluderCore);
      if (splatObj) {
        headHost.remove(splatObj);
        splatObj.dispose?.();
        splatObj = null;
      }
      scene.remove(headHost);
      if (sparkObj) {
        scene.remove(sparkObj);
        sparkObj.dispose?.();
        sparkObj = null;
      }
    },
  };
}
