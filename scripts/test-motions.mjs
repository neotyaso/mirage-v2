// 焼いた Mixamo モーション（VRM 正規化ボーンの JSON）の自己テスト。
// 生成: node scripts/glb2motion.mjs studio/public/models/mixamo studio/public/motions

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(rootDir, "studio", "public", "motions");

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`ok - ${msg}`);
  else {
    failures += 1;
    console.error(`FAIL - ${msg}`);
  }
}

const files = [
  "walking.json",
  "robot_hip_hop_dance.json",
  "twist_dance.json",
  "macarena_dance.json",
  "house_dancing.json",
];

for (const file of files) {
  const full = path.join(dir, file);
  assert(statSync(full).size > 1000, `${file} がある`);
  const motion = JSON.parse(readFileSync(full, "utf8"));
  assert(motion.duration > 0.5, `${file} に duration がある`);
  const hips = motion.tracks?.hips;
  assert(Boolean(hips?.rotation), `${file} に hips の回転がある`);
  assert(Array.isArray(hips.rotation.times) && hips.rotation.times.length > 1, `${file} にキーフレームがある`);
  assert(hips.rotation.values.every(Number.isFinite), `${file} の回転が有限値`);
  assert(Boolean(hips.position), `${file} に腰の位置がある`);
  assert(
    hips.position.values.every((v) => Number.isFinite(v) && Math.abs(v) < 10),
    `${file} の腰の位置が妥当`,
  );
  // 主要ボーンが揃っている（指は任意）
  for (const bone of ["spine", "chest", "head", "leftUpperArm", "rightUpperArm", "leftUpperLeg", "rightUpperLeg"]) {
    assert(Boolean(motion.tracks[bone]?.rotation), `${file} に ${bone}`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nPASS motions");
