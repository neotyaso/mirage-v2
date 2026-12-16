import * as THREE from "three";
import type { PackedSplats } from "@sparkjsdev/spark";

export type HybridExpressionPreset =
  | "neutral"
  | "smile"
  | "talk_demo"
  | "wink"
  | "surprised"
  | "brow_up"
  | "brow_one"
  | "cool"
  | "sad";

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
  version?: number;
  totalSplats: number;
  affectedCount: number;
  hairCount?: number;
  entryCount: number;
  binUrl: string;
  targets: Record<string, { offset: number; count: number }>;
}

interface MorphRuntime {
  version: number;
  affectedCount: number;
  affectedIndices: Uint32Array;
  // 髪揺れ物理（v2）
  hairCount: number;
  hairSlots: Uint32Array;
  hairWeights: Float32Array;
  hairRadXz: Float32Array;
  // 表情モーフ差分（v2 は dxyz + drgb + dop の3属性対応）
  entrySlots: Uint32Array;
  entryDxyz: Float32Array;
  entryDrgb: Float32Array | null;
  entryDop: Float32Array | null;
  targets: Record<string, { offset: number; count: number }>;
  // ベーススプラット属性（GC ゼロで高速更新するためのフラット配列）
  basePos: Float32Array;
  baseScale: Float32Array;
  baseQuat: Float32Array;
  baseOpacity: Float32Array;
  baseColor: Float32Array;
  workPos: Float32Array;
  workColor: Float32Array;
  workOpacity: Float32Array;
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
    const metaRes = await fetch(HEAD_MORPHS_JSON_URL, { cache: "no-store" });
    if (!metaRes.ok) return null;
    const manifest = (await metaRes.json()) as MorphManifest;
    if (packed.numSplats < manifest.totalSplats || manifest.affectedCount <= 0) return null;

    const binRes = await fetch(manifest.binUrl, { cache: "no-store" });
    if (!binRes.ok) return null;
    const ab = await binRes.arrayBuffer();

    const version = manifest.version ?? 1;
    const n = manifest.affectedCount;
    const hairCount = manifest.hairCount ?? 0;
    const entryCount = manifest.entryCount;

    let cursor = 0;
    const affectedIndices = new Uint32Array(ab, cursor, n);
    cursor += n * 4;

    let hairSlots: Uint32Array;
    let hairWeights: Float32Array;
    let hairRadXz: Float32Array;
    let entrySlots: Uint32Array;
    let entryDxyz: Float32Array;
    let entryDrgb: Float32Array | null = null;
    let entryDop: Float32Array | null = null;

    if (version >= 2) {
      hairSlots = new Uint32Array(ab, cursor, hairCount);
      cursor += hairCount * 4;
      hairWeights = new Float32Array(ab, cursor, hairCount);
      cursor += hairCount * 4;
      hairRadXz = new Float32Array(ab, cursor, hairCount * 2);
      cursor += hairCount * 2 * 4;
      entrySlots = new Uint32Array(ab, cursor, entryCount);
      cursor += entryCount * 4;
      entryDxyz = new Float32Array(ab, cursor, entryCount * 3);
      cursor += entryCount * 3 * 4;
      entryDrgb = new Float32Array(ab, cursor, entryCount * 3);
      cursor += entryCount * 3 * 4;
      entryDop = new Float32Array(ab, cursor, entryCount);
    } else {
      hairSlots = new Uint32Array(0);
      hairWeights = new Float32Array(0);
      hairRadXz = new Float32Array(0);
      const rawEntryIndices = new Uint32Array(ab, cursor, entryCount);
      cursor += entryCount * 4;
      entryDxyz = new Float32Array(ab, cursor, entryCount * 3);
      const map = new Int32Array(packed.numSplats);
      map.fill(-1);
      for (let s = 0; s < n; s++) map[affectedIndices[s]] = s;
      entrySlots = new Uint32Array(entryCount);
      for (let i = 0; i < entryCount; i++) {
        entrySlots[i] = Math.max(0, map[rawEntryIndices[i]]);
      }
    }

    const basePos = new Float32Array(n * 3);
    const baseScale = new Float32Array(n * 3);
    const baseQuat = new Float32Array(n * 4);
    const baseOpacity = new Float32Array(n);
    const baseColor = new Float32Array(n * 3);

    for (let slot = 0; slot < n; slot++) {
      const idx = affectedIndices[slot];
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
      version,
      affectedCount: n,
      affectedIndices,
      hairCount,
      hairSlots,
      hairWeights,
      hairRadXz,
      entrySlots,
      entryDxyz,
      entryDrgb,
      entryDop,
      targets: manifest.targets,
      basePos,
      baseScale,
      baseQuat,
      baseOpacity,
      baseColor,
      workPos: new Float32Array(n * 3),
      workColor: new Float32Array(n * 3),
      workOpacity: new Float32Array(n),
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

  // 60fps 髪揺れスプリング物理状態（mixamorig:Head のワールド加速度＆Yaw回転からボブ毛先を自然に揺らす）
  let prevTimeSec = -1;
  let hasPrevHead = false;
  const prevHeadPos = new THREE.Vector3();
  const prevHeadVel = new THREE.Vector3();
  const prevHeadQuat = new THREE.Quaternion();
  const curHeadVel = new THREE.Vector3();
  const worldAccel = new THREE.Vector3();
  const localForce = new THREE.Vector3();
  const invHostQuat = new THREE.Quaternion();
  const deltaQuat = new THREE.Quaternion();
  const hairDisp = new THREE.Vector3();
  const hairVel = new THREE.Vector3();
  let spinLag = 0;
  let spinLagVel = 0;
  let spinFlare = 0;
  let lastHairHash = 0;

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

  const updateHairPhysics = (t: number) => {
    if (!headBone || !headHost.visible) return;
    const dt = prevTimeSec < 0 ? 1 / 60 : Math.min(0.05, Math.max(0.004, t - prevTimeSec));
    prevTimeSec = t;

    if (!hasPrevHead) {
      prevHeadPos.copy(headHost.position);
      prevHeadQuat.copy(headHost.quaternion);
      prevHeadVel.set(0, 0, 0);
      hasPrevHead = true;
      return;
    }

    // ワールド線形速度・加速度（テレポート等の異常スパイクはクランプ）
    curHeadVel.copy(headHost.position).sub(prevHeadPos).divideScalar(dt);
    const speed = curHeadVel.length();
    if (speed > 4.5) {
      // ポーズ切替等による瞬間ワープ時はリセット
      prevHeadPos.copy(headHost.position);
      prevHeadQuat.copy(headHost.quaternion);
      prevHeadVel.set(0, 0, 0);
      return;
    }
    worldAccel.copy(curHeadVel).sub(prevHeadVel).divideScalar(dt);
    const accLen = worldAccel.length();
    if (accLen > 24.0) worldAccel.multiplyScalar(24.0 / accLen);

    // ワールド Yaw 回転速度（ダンスのターン・首振りを検出）
    invHostQuat.copy(prevHeadQuat).invert();
    deltaQuat.copy(invHostQuat).multiply(headHost.quaternion);
    if (deltaQuat.w < 0) {
      deltaQuat.x = -deltaQuat.x;
      deltaQuat.y = -deltaQuat.y;
      deltaQuat.z = -deltaQuat.z;
      deltaQuat.w = -deltaQuat.w;
    }
    const yawRate = Math.max(-10, Math.min(10, (2 * deltaQuat.y) / dt));

    prevHeadPos.copy(headHost.position);
    prevHeadVel.copy(curHeadVel);
    prevHeadQuat.copy(headHost.quaternion);

    // 慣性反力（加速の逆方向＋速度ドラッグ）を headHost ローカル座標へ変換
    invHostQuat.copy(headHost.quaternion).invert();
    localForce
      .copy(worldAccel)
      .multiplyScalar(-0.005)
      .addScaledVector(curHeadVel, -0.024)
      .applyQuaternion(invHostQuat);

    // 待機時でも生きている感じの微風・呼吸ゆらぎ（約 1.6mm）
    localForce.x += Math.sin(t * 1.85) * 0.0015 + Math.sin(t * 3.1) * 0.0006;
    localForce.z += Math.cos(t * 1.45) * 0.0012;
    localForce.y += Math.sin(t * 2.4) * 0.0007;

    // 3軸スプリングダンパー積分（ボブ髪らしい軽やかなコシと収束）
    const k = 74.0;
    const damp = 8.8;
    hairVel.x += (localForce.x * k - hairDisp.x * k - hairVel.x * damp) * dt;
    hairVel.y += (localForce.y * k - hairDisp.y * k - hairVel.y * damp) * dt;
    hairVel.z += (localForce.z * k - hairDisp.z * k - hairVel.z * damp) * dt;
    hairDisp.addScaledVector(hairVel, dt);
    // 毛先最大変位を ±3.2cm に制限して破綻防止
    const dispLen = hairDisp.length();
    if (dispLen > 0.032) hairDisp.multiplyScalar(0.032 / dispLen);

    // ターン時の接線方向なびき（spinLag）＋遠心ふわっと広がり（spinFlare）
    const targetLag = Math.max(-0.028, Math.min(0.028, -yawRate * 0.0052));
    spinLagVel += ((targetLag - spinLag) * 68.0 - spinLagVel * 8.4) * dt;
    spinLag = Math.max(-0.03, Math.min(0.03, spinLag + spinLagVel * dt));

    const targetFlare = Math.min(0.015, Math.abs(yawRate) * 0.002 + speed * 0.0042);
    spinFlare += (targetFlare - spinFlare) * Math.min(1, dt * 8.0);
  };

  const applyExpressionsAndHair = (expr?: HybridExpressionInput) => {
    const packed = splatObj?.packedSplats;
    if (!packed || !morphRt || !headHost.visible) return;

    const t = performance.now() / 1000;
    if (morphRt.hairCount > 0) {
      updateHairPhysics(t);
    }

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
    const blinkScale = morphRt.version >= 2 ? 0.55 : 1.0;
    weights.eyeBlinkLeft = clamp01(blinkW * blinkScale);
    weights.eyeBlinkRight = clamp01(blinkW * blinkScale);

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
      weights.jawOpen = clamp01(smoothedAudio * (0.38 + 0.28 * waveA));
      weights.mouthFunnel = 0;
      weights.mouthPucker = clamp01(smoothedAudio * 0.18 * (1 - waveA));
      weights.mouthUpperUpLeft = clamp01(smoothedAudio * 0.16);
      weights.mouthUpperUpRight = clamp01(smoothedAudio * 0.16);
      weights.mouthLowerDownLeft = clamp01(smoothedAudio * 0.24 * waveA);
      weights.mouthLowerDownRight = clamp01(smoothedAudio * 0.24 * waveA);
      weights.browInnerUp = clamp01(smoothedAudio * 0.35);
    }

    // 3. 笑顔・驚きミラーリング + 自然な微微笑
    const targetSmile = Math.max(0.06 + 0.03 * Math.sin(t * 0.7), clamp01((expr?.smile ?? 0) * 0.85));
    smoothedSmile += (targetSmile - smoothedSmile) * 0.18;
    weights.smile = smoothedSmile;
    weights.mouthSmileLeft = smoothedSmile;
    weights.mouthSmileRight = smoothedSmile;
    if (smoothedSmile > 0.2) {
      weights.cheekSquintLeft = smoothedSmile * 0.45;
      weights.cheekSquintRight = smoothedSmile * 0.45;
    }

    const surp = clamp01(expr?.surprised ?? 0);
    if (surp > 0.18) {
      weights.eyeWide = surp * 0.7;
      weights.eyeWideLeft = surp * 0.6;
      weights.eyeWideRight = surp * 0.6;
      weights.browInnerUp = Math.max(weights.browInnerUp ?? 0, surp * 0.65);
    }

    // 4. 手動プリセット上書き
    if (preset === "smile") {
      weights.smile = 0.9;
      weights.mouthSmileLeft = 0.78;
      weights.mouthSmileRight = 0.78;
      weights.cheekSquintLeft = 0.52;
      weights.cheekSquintRight = 0.52;
    } else if (preset === "wink") {
      weights.eyeBlinkLeft = 0.98;
      weights.eyeBlinkRight = 0.0;
      weights.smile = 0.62;
      weights.mouthSmileLeft = 0.58;
      weights.mouthSmileRight = 0.3;
      weights.cheekSquintLeft = 0.44;
    } else if (preset === "surprised") {
      // eyeWide 単体に自然な目見開き＋上品な口元開きが含まれるため jawOpen を多重加算しない
      weights.eyeWide = 0.92;
      weights.eyeWideLeft = 0.78;
      weights.eyeWideRight = 0.78;
      weights.browInnerUp = 0.85;
      weights.smile = 0.0;
    } else if (preset === "brow_up") {
      weights.browInnerUp = 0.95;
      weights.smile = 0.08;
    } else if (preset === "brow_one") {
      // クールな片眉クイッ（左眉リフト＋微笑顔）
      weights.browRaiseLeft = 1.0;
      weights.browFurrow = 0.12;
      weights.smile = 0.28;
    } else if (preset === "cool") {
      // RE:4 カットシーン風の真剣・キリッ眉
      weights.browFurrow = 0.95;
      weights.smile = 0.0;
    } else if (preset === "sad") {
      // 眉頭が優しく上がる困り眉
      weights.browSad = 0.95;
      weights.smile = 0.0;
    }

    // 表情・髪揺れのどちらにも変化が無ければスキップ（省CPU）
    let changed = false;
    for (const name of Object.keys(morphRt.targets)) {
      const next = weights[name] ?? 0;
      const prev = morphRt.lastWeights[name] ?? 0;
      if (Math.abs(next - prev) > 0.004) {
        changed = true;
        break;
      }
    }
    const hairHash =
      morphRt.hairCount > 0
        ? Math.round((hairDisp.x + hairDisp.y * 1.3 + hairDisp.z * 1.7 + spinLag * 2.1 + spinFlare * 2.7) * 5000)
        : 0;
    if (hairHash !== lastHairHash) {
      lastHairHash = hairHash;
      changed = true;
    }
    if (!changed) return;

    // ベース属性をコピー
    const {
      affectedCount,
      affectedIndices,
      basePos,
      baseScale,
      baseQuat,
      baseOpacity,
      baseColor,
      workPos,
      workColor,
      workOpacity,
      entrySlots,
      entryDxyz,
      entryDrgb,
      entryDop,
      targets,
      hairCount,
      hairSlots,
      hairWeights,
      hairRadXz,
    } = morphRt;

    workPos.set(basePos);
    workColor.set(baseColor);
    workOpacity.set(baseOpacity);

    // A. FLAME 表情モーフ差分を加算（位置＋色＋不透明度）
    for (const name of Object.keys(targets)) {
      const w = weights[name] ?? 0;
      morphRt.lastWeights[name] = w;
      if (w <= 0.003) continue;
      const { offset, count } = targets[name];
      const end = offset + count;
      for (let i = offset; i < end; i++) {
        const slot = entrySlots[i];
        const p3 = slot * 3;
        const d3 = i * 3;
        workPos[p3] += entryDxyz[d3] * w;
        workPos[p3 + 1] += entryDxyz[d3 + 1] * w;
        workPos[p3 + 2] += entryDxyz[d3 + 2] * w;
        if (entryDrgb) {
          workColor[p3] += entryDrgb[d3] * w;
          workColor[p3 + 1] += entryDrgb[d3 + 1] * w;
          workColor[p3 + 2] += entryDrgb[d3 + 2] * w;
        }
        if (entryDop) {
          workOpacity[slot] += entryDop[i] * w;
        }
      }
    }

    // B. 60fps スプリング髪揺れ（慣性揺れ＋ターン接線遅れ＋遠心広がり）を加算
    if (hairCount > 0) {
      const hx = hairDisp.x;
      const hy = hairDisp.y;
      const hz = hairDisp.z;
      const lag = spinLag;
      const flare = spinFlare;
      for (let h = 0; h < hairCount; h++) {
        const w = hairWeights[h];
        const slot = hairSlots[h];
        const p3 = slot * 3;
        const rx = hairRadXz[h * 2];
        const rz = hairRadXz[h * 2 + 1];
        // 接線方向 (-rz, +rx) にターン遅れ、放射方向 (+rx, +rz) に遠心広がり
        workPos[p3] += (hx - rz * lag + rx * flare) * w;
        workPos[p3 + 1] += (hy + flare * 0.25) * w;
        workPos[p3 + 2] += (hz + rx * lag + rz * flare) * w;
      }
    }

    // C. 稼働スプラットのみ PackedSplats へ一括書き戻し
    for (let slot = 0; slot < affectedCount; slot++) {
      const p3 = slot * 3;
      const q4 = slot * 4;
      tmpCenter.set(workPos[p3], workPos[p3 + 1], workPos[p3 + 2]);
      tmpScale.set(baseScale[p3], baseScale[p3 + 1], baseScale[p3 + 2]);
      tmpSplatQuat.set(baseQuat[q4], baseQuat[q4 + 1], baseQuat[q4 + 2], baseQuat[q4 + 3]);
      tmpColor.setRGB(
        clamp01(workColor[p3]),
        clamp01(workColor[p3 + 1]),
        clamp01(workColor[p3 + 2]),
      );
      packed.setSplat(
        affectedIndices[slot],
        tmpCenter,
        tmpScale,
        tmpSplatQuat,
        clamp01(workOpacity[slot]),
        tmpColor,
      );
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
              `[hybrid3dgsHead] Ready! splats=${splat.numSplats}, morphs=${morphRt ? Object.keys(morphRt.targets).length : 0}, hairPhysics=${morphRt ? morphRt.hairCount : 0}, oldHeadMeshes=${oldHeadMeshes.length}, scale=${scaleFactor.toFixed(3)}`,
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
      applyExpressionsAndHair(expr);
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
