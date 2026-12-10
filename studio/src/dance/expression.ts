import * as THREE from "three";
import type { ShowMode } from "./show";

export type ViewerGaze = {
  present: boolean;
  /** 正規化座標 0〜1（0.5 が正面中央） */
  x: number;
  y: number;
  /** ユーザーの笑顔度 0〜1 */
  smile?: number;
};

export type MirageExpressionController = {
  update: (
    dt: number,
    t: number,
    mode: ShowMode,
    pulse: number,
    camera?: THREE.Camera,
    viewerGaze?: ViewerGaze,
  ) => void;
};

type MorphHost = {
  mesh: THREE.Mesh;
  dict: Record<string, number>;
  infl: number[];
};

/**
 * フル表情モデル（Mirage_Head / eyelashes / eyebrows / teeth / tongue / Mirage_Hair）の
 * 11種解剖学 BlendShapes + 独立回転眼球（mixamorig:LeftEye / RightEye）+ 独立ボブ髪スプリング物理
 * を毎フレーム駆動するコントローラ。
 */
export function createMirageExpressionController(model: THREE.Object3D): MirageExpressionController | null {
  const faceHosts: MorphHost[] = [];
  const hairHosts: MorphHost[] = [];
  let headBone: THREE.Bone | null = null;
  let leftEyeBone: THREE.Bone | null = null;
  let rightEyeBone: THREE.Bone | null = null;

  model.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.morphTargetDictionary && obj.morphTargetInfluences) {
      const dict = obj.morphTargetDictionary;
      const infl = obj.morphTargetInfluences;
      if ("blink" in dict || "happy" in dict || "aa" in dict) {
        faceHosts.push({ mesh: obj, dict, infl });
      }
      if ("hairSwayX" in dict) {
        hairHosts.push({ mesh: obj, dict, infl });
      }
    }
    if (obj instanceof THREE.Bone) {
      if (!headBone && /Head$/i.test(obj.name)) headBone = obj;
      if (!leftEyeBone && /LeftEye$/i.test(obj.name)) leftEyeBone = obj;
      if (!rightEyeBone && /RightEye$/i.test(obj.name)) rightEyeBone = obj;
    }
  });

  if (faceHosts.length === 0 && hairHosts.length === 0) return null;

  const setFaceMorph = (name: string, val: number) => {
    const v = THREE.MathUtils.clamp(val, 0, 1);
    for (const h of faceHosts) {
      const idx = h.dict[name];
      if (idx !== undefined) h.infl[idx] = v;
    }
  };

  const setHairMorph = (name: string, val: number) => {
    for (const h of hairHosts) {
      const idx = h.dict[name];
      if (idx !== undefined) h.infl[idx] = val;
    }
  };

  // まばたき・ウインク状態
  let nextBlinkAt = 1.6;
  let blinkPhase = -1;
  const BLINK_DUR = 0.14;
  let nextWinkAt = 7.5;
  let winkPhase = -1;
  let winkSide: "blinkL" | "blinkR" = "blinkL";
  const WINK_DUR = 0.28;

  // 表情スムージング値
  let curSmile = 0.30;
  let curHappy = 0.0;
  let curBrowUp = 0.0;
  let curBrowCool = 0.0;
  let curAa = 0.0;
  let curIh = 0.0;
  let curOu = 0.0;
  let curOh = 0.0;

  // 視線追従（カメラへの本物のアイコンタクト + マイクロサッケード）
  const leftEyeRestQuat = leftEyeBone ? (leftEyeBone as THREE.Bone).quaternion.clone() : new THREE.Quaternion();
  const rightEyeRestQuat = rightEyeBone ? (rightEyeBone as THREE.Bone).quaternion.clone() : new THREE.Quaternion();
  let saccadeYaw = 0;
  let saccadePitch = 0;
  let nextSaccadeAt = 1.2;
  let curEyeYaw = 0;
  let curEyePitch = 0;
  const tmpEyeWorld = new THREE.Vector3();
  const tmpCamWorld = new THREE.Vector3();
  const tmpHeadQuat = new THREE.Quaternion();
  const tmpHeadInv = new THREE.Quaternion();
  const tmpLocalDir = new THREE.Vector3();
  const tmpEuler = new THREE.Euler();
  const tmpEyeDeltaQ = new THREE.Quaternion();

  // 髪揺れスプリング物理状態
  const prevPos = new THREE.Vector3();
  const curPos = new THREE.Vector3();
  const prevQuat = new THREE.Quaternion();
  const curQuat = new THREE.Quaternion();
  const invQuat = new THREE.Quaternion();
  const worldVel = new THREE.Vector3();
  const localVel = new THREE.Vector3();
  let initialized = false;

  let sx = 0, vx = 0;
  let sz = 0, vz = 0;
  let sy = 0, vy = 0;

  const stepSpring = (pos: number, vel: number, target: number, k: number, c: number, dt: number) => {
    const acc = (target - pos) * k - vel * c;
    const nv = vel + acc * dt;
    const np = pos + nv * dt;
    return [np, nv] as const;
  };

  return {
    update(dt, t, mode, pulse, camera, viewerGaze) {
      const safeDt = Math.min(Math.max(dt, 1 / 240), 0.05);

      // 1. 自動まばたき + ダンス中の可愛いウインク
      let blinkVal = 0;
      let winkLVal = 0;
      let winkRVal = 0;

      if (mode === "dance" && winkPhase < 0 && blinkPhase < 0 && t >= nextWinkAt && pulse > 0.35) {
        winkPhase = 0;
        winkSide = Math.random() < 0.5 ? "blinkL" : "blinkR";
      }
      if (winkPhase >= 0) {
        winkPhase += safeDt;
        const u = winkPhase / WINK_DUR;
        if (u >= 1) {
          winkPhase = -1;
          nextWinkAt = t + 7.5 + Math.random() * 6.0;
        } else {
          const wv = Math.sin(u * Math.PI);
          if (winkSide === "blinkL") winkLVal = wv;
          else winkRVal = wv;
        }
      } else {
        if (blinkPhase < 0 && t >= nextBlinkAt) {
          blinkPhase = 0;
        }
        if (blinkPhase >= 0) {
          blinkPhase += safeDt;
          const u = blinkPhase / BLINK_DUR;
          if (u >= 1) {
            blinkPhase = -1;
            nextBlinkAt = t + (Math.random() < 0.22 ? 0.22 : 2.5 + Math.random() * 2.8);
          } else {
            blinkVal = Math.sin(u * Math.PI);
          }
        }
      }

      setFaceMorph("blink", blinkVal);
      setFaceMorph("blinkL", winkLVal);
      setFaceMorph("blinkR", winkRVal);

      // 2. 表情（待機は自然な閉口微笑み / ダンスは閉口スマイル〜上品な歯見せ笑顔を自然に往復 / トークは柔らかい微笑み）
      // カメラ前のユーザーが笑顔のときは 60fps 反射で自然に微笑み返す
      const viewerSmile = viewerGaze?.present ? THREE.MathUtils.clamp(viewerGaze.smile ?? 0, 0, 1) : 0;
      const wavePhrase = 0.5 + 0.5 * Math.sin(t * 0.55);
      const rawHappy =
        (mode === "dance"
          ? Math.max(0, wavePhrase - 0.35) * 0.95 + pulse * 0.18
          : mode === "talk"
            ? 0.08
            : 0.0) +
        viewerSmile * 0.28;
      const targetSmile = THREE.MathUtils.clamp(
        (mode === "dance"
          ? 0.42 * (1 - Math.min(rawHappy, 0.7))
          : mode === "talk"
            ? 0.48
            : 0.34 + Math.sin(t * 0.6) * 0.08) +
          viewerSmile * 0.24,
        0,
        0.92,
      );
      const targetBrowUp =
        mode === "talk"
          ? 0.20 + 0.18 * Math.max(0, Math.sin(t * 2.6))
          : mode === "dance"
            ? pulse * 0.35
            : 0.04;
      const targetBrowCool =
        mode === "dance" && wavePhrase < 0.35 ? 0.38 : mode === "idle" ? 0.14 : 0.0;

      // 3. 母音リップシンク（talk 中は 4 母音 aa/ih/ou/oh、dance 中は控えめな口パク。開口時は happy を自動減衰して多重開口を防ぐ）
      let tAa = 0, tIh = 0, tOu = 0, tOh = 0;
      if (mode === "talk") {
        const syl = (Math.sin(t * 9.5) * 0.5 + 0.5) * (0.4 + 0.6 * Math.abs(Math.cos(t * 3.1)));
        const sel = Math.floor(t * 4.2) % 4;
        if (sel === 0) tAa = syl * 0.72;
        else if (sel === 1) tIh = syl * 0.65;
        else if (sel === 2) tOh = syl * 0.68;
        else tOu = syl * 0.60;
      } else if (mode === "dance") {
        const sing = Math.max(0, Math.sin(t * 4.6) - 0.35) * 1.1 * pulse;
        tAa = sing * 0.24;
        tOh = Math.max(0, Math.cos(t * 3.2) - 0.45) * pulse * 0.18;
      }
      const mouthRate = Math.min(1, safeDt * 16);
      curAa += (tAa - curAa) * mouthRate;
      curIh += (tIh - curIh) * mouthRate;
      curOu += (tOu - curOu) * mouthRate;
      curOh += (tOh - curOh) * mouthRate;

      const mouthBusy = THREE.MathUtils.clamp(curAa + curOh + curOu + curIh, 0, 1);
      const targetHappy = THREE.MathUtils.clamp(rawHappy * (1 - mouthBusy * 0.85), 0, 0.78);

      const lerpRate = Math.min(1, safeDt * 6.5);
      curHappy += (targetHappy - curHappy) * lerpRate;
      curSmile += (targetSmile - curSmile) * lerpRate;
      curBrowUp += (targetBrowUp - curBrowUp) * lerpRate;
      curBrowCool += (targetBrowCool - curBrowCool) * lerpRate;

      setFaceMorph("happy", curHappy);
      setFaceMorph("smile", curSmile);
      setFaceMorph("browUp", curBrowUp);
      setFaceMorph("browCool", curBrowCool);
      setFaceMorph("aa", curAa);
      setFaceMorph("ih", curIh);
      setFaceMorph("ou", curOu);
      setFaceMorph("oh", curOh);
      setFaceMorph("mouthOpen", curAa);

      // 4. 視線追従（カメラアイコンタクト + 人間らしいマイクロサッケード）
      // 独立眼球ボーンがあれば回転、HY3D 統合顔モデルなら eyeLookL/R/U/D BlendShape でリアルな茶色い瞳を滑らかに追従
      if (headBone) {
        if (t >= nextSaccadeAt) {
          nextSaccadeAt = t + 1.1 + Math.random() * 2.4;
          saccadeYaw = (Math.random() - 0.5) * 0.16;
          saccadePitch = (Math.random() - 0.5) * 0.10;
        }
        let aimYaw = saccadeYaw;
        let aimPitch = saccadePitch;
        if (camera) {
          camera.getWorldPosition(tmpCamWorld);
          headBone.getWorldPosition(tmpEyeWorld);
          headBone.getWorldQuaternion(tmpHeadQuat);
          tmpHeadInv.copy(tmpHeadQuat).invert();
          tmpLocalDir.subVectors(tmpCamWorld, tmpEyeWorld).normalize().applyQuaternion(tmpHeadInv);
          // 顔の正面方向に対するカメラ角度を現実的な眼球可動域 (±20° / ±12°) にクランプ
          // MediaPipe でユーザーの目の位置が取れているときは、相手の左右・上下位置へリアルに視線を追従させる
          const gazeYawOffset = viewerGaze?.present ? THREE.MathUtils.clamp((0.5 - viewerGaze.x) * 0.52, -0.24, 0.24) : 0;
          const gazePitchOffset = viewerGaze?.present ? THREE.MathUtils.clamp((0.5 - viewerGaze.y) * 0.30, -0.14, 0.14) : 0;
          const saccadeScale = viewerGaze?.present ? 0.22 : 0.45;
          aimYaw =
            THREE.MathUtils.clamp(
              Math.atan2(tmpLocalDir.x, Math.max(Math.abs(tmpLocalDir.z), 0.15)) + gazeYawOffset,
              -0.38,
              0.38,
            ) +
            saccadeYaw * saccadeScale;
          aimPitch =
            THREE.MathUtils.clamp(
              Math.asin(THREE.MathUtils.clamp(tmpLocalDir.y, -0.5, 0.5)) + gazePitchOffset,
              -0.22,
              0.22,
            ) +
            saccadePitch * saccadeScale;
        }
        const eyeRate = Math.min(1, safeDt * 12);
        curEyeYaw += (aimYaw - curEyeYaw) * eyeRate;
        curEyePitch += (aimPitch - curEyePitch) * eyeRate;

        if (leftEyeBone && rightEyeBone) {
          tmpEuler.set(-curEyePitch, curEyeYaw, 0, "YXZ");
          tmpEyeDeltaQ.setFromEuler(tmpEuler);
          leftEyeBone.quaternion.copy(leftEyeRestQuat).multiply(tmpEyeDeltaQ);
          rightEyeBone.quaternion.copy(rightEyeRestQuat).multiply(tmpEyeDeltaQ);
        } else {
          const normYaw = THREE.MathUtils.clamp(curEyeYaw / 0.35, -1, 1);
          const normPitch = THREE.MathUtils.clamp(curEyePitch / 0.20, -1, 1);
          // まばたき中は瞳スライドを抑えてまぶたの閉じを綺麗に保つ
          const eyeVis = 1 - Math.max(blinkVal, winkLVal, winkRVal);
          setFaceMorph("eyeLookL", Math.max(0, normYaw) * eyeVis);
          setFaceMorph("eyeLookR", Math.max(0, -normYaw) * eyeVis);
          setFaceMorph("eyeLookU", Math.max(0, normPitch) * eyeVis);
          setFaceMorph("eyeLookD", Math.max(0, -normPitch) * eyeVis);
        }
      }

      // 5. 黒ボブ毛先の自然なバネ揺れ（シルエットを崩さない控えめ＆品のある範囲に収める）
      if (hairHosts.length > 0) {
        const tracker = headBone ?? model;
        tracker.getWorldPosition(curPos);
        tracker.getWorldQuaternion(curQuat);

        let targetX = Math.sin(t * 1.6) * 0.12 + (mode === "dance" ? Math.sin(t * 4.0) * 0.25 : 0);
        let targetZ = Math.cos(t * 1.3) * 0.08 + (mode === "dance" ? Math.cos(t * 3.4) * 0.14 : 0);
        let targetY = pulse * 0.45 + (mode === "dance" ? 0.10 : 0.03 * Math.sin(t * 2.0));

        if (initialized) {
          worldVel.subVectors(curPos, prevPos).divideScalar(safeDt);
          invQuat.copy(curQuat).invert();
          localVel.copy(worldVel).applyQuaternion(invQuat);

          const dq = curQuat.clone().multiply(prevQuat.clone().invert());
          const yawVel = (2 * dq.y) / safeDt;
          const rollVel = (2 * dq.z) / safeDt;

          targetX += THREE.MathUtils.clamp(-localVel.x * 1.6 - yawVel * 0.45 - rollVel * 0.35, -0.75, 0.75);
          targetZ += THREE.MathUtils.clamp(-localVel.z * 1.4, -0.65, 0.65);
          targetY += THREE.MathUtils.clamp(-localVel.y * 1.4 + Math.abs(localVel.x) * 0.45, 0.0, 0.65);
        }
        prevPos.copy(curPos);
        prevQuat.copy(curQuat);
        initialized = true;

        [sx, vx] = stepSpring(sx, vx, targetX, 55, 6.5, safeDt);
        [sz, vz] = stepSpring(sz, vz, targetZ, 55, 6.5, safeDt);
        [sy, vy] = stepSpring(sy, vy, targetY, 72, 7.5, safeDt);

        setHairMorph("hairSwayX", THREE.MathUtils.clamp(sx, -0.65, 0.65));
        setHairMorph("hairSwayZ", THREE.MathUtils.clamp(sz, -0.65, 0.65));
        setHairMorph("hairBounceY", THREE.MathUtils.clamp(sy, 0.0, 0.65));
      }
    },
  };
}
