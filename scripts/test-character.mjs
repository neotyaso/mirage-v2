// ステージのキャラクター（自作モデル）の自己テスト。
// Mixamo のクリップが刺さる骨格か、スキンがあるかを GLB の JSON だけで確認する。
// 生成: `blender -b -P character/build_human.py`

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modelDir = path.join(rootDir, "studio", "public", "models", "mirage");
const file = path.join(modelDir, "mirage.glb");

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`ok - ${msg}`);
  else {
    failures += 1;
    console.error(`FAIL - ${msg}`);
  }
}

assert(statSync(file).size > 10000, "mirage.glb がある");

const buf = readFileSync(file);
assert(buf.readUInt32LE(0) === 0x46546c67, "mirage.glb は GLB");
const jsonLength = buf.readUInt32LE(12);
const json = JSON.parse(buf.subarray(20, 20 + jsonLength).toString("utf8"));

// 1. スキンがある
assert((json.skins?.length ?? 0) === 1, "スキンが1つある");
const joints = json.skins[0].joints.map((i) => json.nodes[i].name);
assert(joints.length === 65, `Mixamo と同じ65ボーン（実際: ${joints.length}）`);

// 2. 生成モーションとクリップが使うボーンが揃っている
const required = [
  "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
  "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
  "RightShoulder", "RightArm", "RightForeArm", "RightHand",
  "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase",
  "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase",
];
for (const name of required) {
  assert(joints.includes(`mixamorig:${name}`), `ボーン mixamorig:${name}`);
}

// 3. メッシュがスキンに紐付いている（ウェイト欠けの検出）
const meshNodes = json.nodes.filter((n) => n.mesh !== undefined);
assert(meshNodes.length === 1, "メッシュノードが1つ");
assert(meshNodes[0].skin === 0, "メッシュがスキン0を参照している");
const primitive = json.meshes[meshNodes[0].mesh].primitives[0];
assert(Boolean(primitive.attributes.JOINTS_0), "JOINTS_0 がある");
assert(Boolean(primitive.attributes.WEIGHTS_0), "WEIGHTS_0 がある");
assert((json.meshes[meshNodes[0].mesh].primitives.length ?? 0) >= 1, "プリミティブがある");
assert((json.materials?.length ?? 0) >= 2, "マテリアルが複数ある");

if (failures > 0) {
  console.error(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nPASS character");
