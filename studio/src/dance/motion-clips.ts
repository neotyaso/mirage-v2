// 先生の live3d/frontend/lib/motion-clips.ts をそのまま持ってきたもの（一部型を簡略化）。
// VRM の正規化ボーン用 JSON を AnimationClip にする。

import * as THREE from "three";

type Keys = { times: number[]; values: number[] };
export type MotionData = {
  duration: number;
  tracks: Record<string, { rotation?: Keys; position?: Keys }>;
};

/**
 * toClip は VRM 0.x で -1 を渡す（向きが逆なので x / z の符号も逆になる）。
 * nodeName は VRM の正規化ボーン名 → three のノード名を返す。
 */
export function toClip(
  name: string,
  { duration, tracks }: MotionData,
  nodeName: (bone: string) => string | undefined,
  hipsHeight: number,
  flip: number,
) {
  const keyframes = Object.entries(tracks).flatMap(([bone, { rotation, position }]) => {
    const node = nodeName(bone);
    if (!node) return []; // chest などは VRM によっては無い
    const result: THREE.KeyframeTrack[] = [];
    if (rotation) {
      const values = rotation.values.map((v, i) => (i % 4 === 0 || i % 4 === 2 ? v * flip : v));
      result.push(new THREE.QuaternionKeyframeTrack(`${node}.quaternion`, rotation.times, values));
    }
    if (position) {
      const values = position.values.map((v, i) => v * hipsHeight * (i % 3 === 1 ? 1 : flip));
      result.push(new THREE.VectorKeyframeTrack(`${node}.position`, position.times, values));
    }
    return result;
  });
  return new THREE.AnimationClip(name, duration, keyframes);
}

const yawOf = (q: THREE.Quaternion) => new THREE.Euler().setFromQuaternion(q, "YXZ").y;

/** 生成した動きの向き（腰の Y 軸回り）と位置の差を取り出し、最後のキーから取り除く。 */
export function takeRootMotion(clip: THREE.AnimationClip, hips: string) {
  const start = new THREE.Vector3();
  const end = new THREE.Vector3();
  let yaw = 0;
  const rotation = clip.tracks.find((track) => track.name === `${hips}.quaternion`);
  if (rotation && rotation.values.length >= 8) {
    const values = rotation.values;
    const last = values.length - 4;
    const q = new THREE.Quaternion().fromArray(values, last);
    yaw = yawOf(q) - yawOf(new THREE.Quaternion().fromArray(values, 0));
    q.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw));
    q.toArray(values, last);
  }
  const position = clip.tracks.find((track) => track.name === `${hips}.position`);
  if (position && position.values.length >= 6) {
    const values = position.values;
    const last = values.length - 3;
    start.set(values[0], 0, values[2]);
    end.set(values[last], 0, values[last + 2]);
    values[last] = values[0];
    values[last + 2] = values[2];
  }
  return { yaw, start, end };
}
