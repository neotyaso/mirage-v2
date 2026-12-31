import * as THREE from "three";
import type { Direction } from "./direction";
import type { ShowMode } from "./show";

export type CameraShotId =
  | "portrait"
  | "front"
  | "wide_pull"
  | "closeup_pan"
  | "low_hero"
  | "side_orbit"
  | "dolly_in"
  | "high_stage";

const DANCE_SHOTS: CameraShotId[] = [
  "dolly_in",
  "closeup_pan",
  "side_orbit",
  "low_hero",
  "wide_pull",
  "high_stage",
];

const SHOT_DURATION = 6.5; // 1カットあたりの秒数（音楽番組の標準的なカット割りテンポ）

export type StageCameraState = {
  shot: CameraShotId;
  shotIndex: number;
  shotElapsed: number;
  sideSign: number;
  wasDancing: boolean;
  scored: boolean;
  pos: THREE.Vector3;
  look: THREE.Vector3;
  initialized: boolean;
};

export function createStageCamera(): StageCameraState {
  return {
    shot: "front",
    shotIndex: 0,
    shotElapsed: 0,
    sideSign: 1,
    wasDancing: false,
    scored: false,
    pos: new THREE.Vector3(0, 1.62, 4.2),
    look: new THREE.Vector3(0, 1.05, 0),
    initialized: false,
  };
}

/** 音楽番組のスイッチャーのように次のカットへ切り替える。 */
export function advanceCameraShot(state: StageCameraState) {
  state.shotIndex = (state.shotIndex + 1) % DANCE_SHOTS.length;
  state.shot = DANCE_SHOTS[state.shotIndex];
  state.shotElapsed = 0;
  state.sideSign = state.shotIndex % 2 === 0 ? 1 : -1;
}

export function updateStageCamera(
  camera: THREE.PerspectiveCamera,
  state: StageCameraState,
  params: {
    dt: number;
    mode: ShowMode;
    direction?: Direction;
    head?: THREE.Vector3;
    fixed: boolean;
    reduceMotion: boolean;
    baseRadius: number;
    introEase: number;
    isVeil?: boolean;
    pulse: number;
    targetX: number;
    targetY: number;
    targetZ: number;
  },
) {
  const { dt, mode, fixed, reduceMotion, baseRadius, introEase, pulse, targetX, targetY, targetZ } = params;
  const dancing = mode === "dance" && !fixed && !reduceMotion;

  const previous = state.shot;
  const cue = dancing ? params.direction : undefined;
  // ダンス開始・終了の切り替わり
  const leaving = state.scored && !cue;
  state.scored = !!cue;
  if (dancing && (!state.wasDancing || leaving)) {
    state.shotIndex = 0;
    state.shot = DANCE_SHOTS[0];
    state.shotElapsed = 0;
    state.sideSign = 1;
  } else if (!dancing && state.wasDancing) {
    state.shot = "front";
    state.shotElapsed = 0;
  }
  state.wasDancing = dancing;

  let cutSnap = leaving;
  if (cue) {
    state.shot = cue.shot === "portrait" && !params.head ? "closeup_pan" : cue.shot;
    cutSnap = previous !== state.shot || state.shotIndex !== cue.index;
    state.shotIndex = cue.index;
    state.sideSign = cue.index % 2 ? -1 : 1;
    state.shotElapsed = 0;
  } else if (dancing) {
    state.shotElapsed += dt;
    if (state.shotElapsed >= SHOT_DURATION) {
      advanceCameraShot(state);
      cutSnap = true;
    }
  }

  // ショット内の進行度 (0..1)
  const u = cue?.progress ?? Math.min(1, state.shotElapsed / SHOT_DURATION);
  const smoothU = u * u * (3 - 2 * u);
  const s = state.sideSign;
  const introOffset = (1 - introEase) * 1.8;

  let angle = 0;
  let radius = baseRadius + introOffset;
  let camY = 1.62;
  let lookY = 1.05;
  let fov = 36;

  if (!dancing) {
    // 普段（待機・会話・歩行）は落ち着いた正面固定
    angle = 0;
    radius = (mode === "talk" ? baseRadius * 0.84 : baseRadius) + introOffset;
    camY = mode === "talk" ? 1.56 : 1.62;
    lookY = mode === "talk" ? 1.24 : 1.05;
    fov = 36;
  } else {
    switch (state.shot) {
      case "dolly_in":
        if (params.isVeil) {
          // Start in the opening between the curtains. Ease closer without
          // losing the feet or the floor reflection before the first cut.
          angle = s * .12 * smoothU;
          radius = baseRadius * (1.07 - .13 * smoothU) + introOffset * .42;
          camY = .94 + .11 * smoothU;
          lookY = 1.12 + .04 * smoothU;
          fov = 36 - smoothU;
          break;
        }
        // 正面やや斜めからグッと寄ってくる（サビ定番のドリーイン）
        angle = s * (0.28 - smoothU * 0.22);
        radius = baseRadius * (1.12 - smoothU * 0.42);
        camY = 1.65 - smoothU * 0.15;
        lookY = 1.05 + smoothU * 0.18;
        fov = 36 - smoothU * 3;
        break;
      case "closeup_pan":
        // バストアップ〜顔の寄り＋ゆっくり横パン
        angle = s * (-0.32 + smoothU * 0.64);
        radius = baseRadius * 0.54;
        camY = 1.52;
        lookY = 1.38;
        fov = 32;
        break;
      case "side_orbit":
        // 斜めサイドから回り込み（ステップの立体感を見せる）
        angle = s * (0.55 + smoothU * 0.45);
        radius = baseRadius * (0.92 - smoothU * 0.1);
        camY = 1.42;
        lookY = 1.02;
        fov = 36;
        break;
      case "low_hero":
        // ローアングル・アオリ（下から見上げてライブ感を出す）
        angle = s * (0.35 - smoothU * 0.5);
        radius = baseRadius * (0.82 - smoothU * 0.12);
        camY = 0.78 + smoothU * 0.18;
        lookY = 1.18;
        fov = 38;
        break;
      case "wide_pull":
        // 引きのワイドショット（ステージ全体と照明を見せる）
        angle = s * (-0.22 + smoothU * 0.44);
        radius = baseRadius * (1.18 + smoothU * 0.24);
        camY = 1.85 + smoothU * 0.25;
        lookY = 1.0;
        fov = 40;
        break;
      case "high_stage":
        // 斜め上からのハイアングル俯瞰
        angle = s * (-0.4 + smoothU * 0.55);
        radius = baseRadius * (1.05 - smoothU * 0.15);
        camY = 2.85 - smoothU * 0.3;
        lookY = 0.92;
        fov = 38;
        break;
      default:
        break;
    }
    // ビートの頭でほんの少しだけ躍動感（ハンドヘルド感）を乗せる
    radius -= pulse * 0.06;
  }

  if (params.isVeil && !dancing && mode !== "talk") {
    // Lower the horizon to keep the silk behind the shoulders in full shots.
    camY = .94;
    lookY = 1.12;
    radius = baseRadius * 1.07 + introOffset * .42;
  }
  if (params.isVeil && camera.aspect < .8 && mode !== "talk") {
    // Leave room for extended arms in the full shots. In the portrait
    // close-up, place the eyes in the upper third rather than mid-frame.
    const portrait = 1 - THREE.MathUtils.smoothstep(camera.aspect, .48, .8);
    const close = state.shot === "closeup_pan";
    const wide = state.shot === "wide_pull";
    const width = wide ? 1.95 + .26 * smoothU : 1.69;
    const safeRadius = width / (2 * Math.tan(THREE.MathUtils.degToRad(fov) * .5) * camera.aspect);
    const distance = close ? radius : Math.max(safeRadius, radius * (wide ? .76 : .84));
    radius = THREE.MathUtils.lerp(radius, distance, portrait);
    lookY = THREE.MathUtils.lerp(lookY, close ? 1.095 : .98, portrait);
  }

  const desiredPos = new THREE.Vector3(
    targetX + Math.sin(angle) * radius,
    camY + targetY * 0.35,
    targetZ + Math.cos(angle) * radius,
  );
  const desiredLook = new THREE.Vector3(targetX, lookY + targetY * 0.4, targetZ);

  const focusHands = cue?.naturalHands && state.shot === "closeup_pan";
  if (focusHands && params.head) {
    const distance = Math.max(1.5, .61 / (2 * camera.aspect * Math.tan(THREE.MathUtils.degToRad(fov / 2))));
    desiredLook.copy(params.head);
    desiredLook.y += .015;
    desiredPos.set(Math.sin(angle)*distance, .14, Math.cos(angle)*distance).add(desiredLook);
  }
  const portrait = state.shot === "portrait" && params.head;
  if (portrait) {
    fov = 22;
    const height = Math.max(.38 - .056 * smoothU, .278 / camera.aspect);
    radius = height / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
    angle = s * (.21 - .26 * smoothU);
    desiredLook.copy(portrait).add(new THREE.Vector3(0, .077, .046));
    desiredPos.set(Math.sin(angle) * radius, .033, Math.cos(angle) * radius).add(desiredLook);
  }

  if (!state.initialized || cutSnap) {
    // 音楽番組のスイッチャー切替時はズバッとカット
    state.pos.copy(desiredPos);
    state.look.copy(desiredLook);
    state.initialized = true;
  } else {
    const k = 1 - Math.exp(-(portrait ? 24 : focusHands ? 14 : dancing ? 7 : 5) * dt);
    state.pos.lerp(desiredPos, k);
    state.look.lerp(desiredLook, k);
  }

  if (cutSnap || Math.abs(camera.fov - fov) > 0.05) {
    camera.fov = cutSnap ? fov : THREE.MathUtils.lerp(camera.fov, fov, 1 - Math.exp(-6 * dt));
    camera.updateProjectionMatrix();
  }
  camera.position.copy(state.pos);
  camera.lookAt(state.look);
}
