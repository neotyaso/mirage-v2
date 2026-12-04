// Mixamo の GLB から骨の動きだけを抜き出し、VRM の正規化ボーン用 JSON にする。
// 先生の scripts/fbx2motion.mjs と同じ変換式:
//   q_world = parentRest * q_local * restWorld^-1   （T ポーズ基準のワールド軸）
//   hips position は腰の高さを 1 とした比
//
// usage: node scripts/glb2motion.mjs <inDir> <outDir>

import fs from "node:fs";
import path from "node:path";

// Mixamo のボーン名 → VRM の正規化ボーン名（先生の fbx2motion.mjs と同じ対応）
const BONES = {
  Hips: "hips", Spine: "spine", Spine1: "chest", Spine2: "upperChest", Neck: "neck", Head: "head",
};
for (const [side, S] of [["left", "Left"], ["right", "Right"]]) {
  Object.assign(BONES, {
    [`${S}Shoulder`]: `${side}Shoulder`, [`${S}Arm`]: `${side}UpperArm`,
    [`${S}ForeArm`]: `${side}LowerArm`, [`${S}Hand`]: `${side}Hand`,
    [`${S}UpLeg`]: `${side}UpperLeg`, [`${S}Leg`]: `${side}LowerLeg`,
    [`${S}Foot`]: `${side}Foot`, [`${S}ToeBase`]: `${side}Toes`,
    [`${S}HandThumb1`]: `${side}ThumbMetacarpal`, [`${S}HandThumb2`]: `${side}ThumbProximal`,
    [`${S}HandThumb3`]: `${side}ThumbDistal`,
  });
  for (const [f, F] of [["Index", "Index"], ["Middle", "Middle"], ["Ring", "Ring"], ["Little", "Pinky"]]) {
    Object.assign(BONES, {
      [`${S}Hand${F}1`]: `${side}${f}Proximal`, [`${S}Hand${F}2`]: `${side}${f}Intermediate`,
      [`${S}Hand${F}3`]: `${side}${f}Distal`,
    });
  }
}

const round = (v) => Math.round(v * 1e4) / 1e4;

// --- 最小 GLB / glTF パーサ ---
function readGlb(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file}: GLB ではない`);
  const jsonLength = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLength).toString("utf8"));
  const binStart = 20 + jsonLength + 8;
  return { json, bin: buf, binStart };
}

function accessor(glb, index) {
  const { json, bin, binStart } = glb;
  const a = json.accessors[index];
  const bv = json.bufferViews[a.bufferView];
  const offset = binStart + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const count = a.count;
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type] ?? 1;
  const Type = { 5126: Float32Array, 5123: Uint16Array, 5121: Uint8Array, 5125: Uint32Array }[a.componentType];
  const array = new Type(bin.buffer, bin.byteOffset + offset, count * comps);
  return { array, comps, count };
}

// --- クォータニオン ---
const mul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const inv = (q) => [-q[0], -q[1], -q[2], q[3]];
const norm = (q) => {
  const l = Math.hypot(...q) || 1;
  return q.map((v) => v / l);
};

// --- ノードのレスト姿勢（T ポーズ）---
function restWorldQuats(json) {
  const parent = {};
  json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => (parent[c] = i)));
  const world = {};
  const visit = (i) => {
    const q = json.nodes[i].rotation ?? [0, 0, 0, 1];
    world[i] = parent[i] === undefined ? norm(q) : mul(world[parent[i]], norm(q));
    for (const c of json.nodes[i].children ?? []) visit(c);
  };
  for (const root of json.scenes[json.scene ?? 0].nodes) visit(root);
  return { world, parent };
}

// Character ノード（+90°X / 0.01 スケール）を通して、メートル・Y-up のワールドへ直す
function toWorld(local, parentNode) {
  if (!parentNode) return [local[0], local[1], local[2]];
  const s = parentNode.scale ?? [1, 1, 1];
  const t = parentNode.translation ?? [0, 0, 0];
  const r = parentNode.rotation;
  const rotated = r && (Math.abs(r[0]) > 1e-6 || Math.abs(r[1]) > 1e-6 || Math.abs(r[2]) > 1e-6);
  if (rotated) {
    // Character ノード（+90°X / 0.01）を通す
    return [local[0] * s[0] + t[0], -local[2] * s[2] + t[1], local[1] * s[1] + t[2]];
  }
  return [local[0] * s[0] + t[0], local[1] * s[1] + t[1], local[2] * s[2] + t[2]];
}

let PARENT = {};

function convert(file) {
  const glb = readGlb(file);
  const { json } = glb;
  PARENT = {};
  json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => (PARENT[c] = i)));
  const { world } = restWorldQuats(json);

  const anim = json.animations?.[0];
  if (!anim) throw new Error(`${file}: アニメーションがありません`);

  const channels = new Map();
  for (const ch of anim.channels) channels.set(`${ch.target.node}:${ch.target.path}`, ch.sampler);

  const sample = (samplerIndex) => {
    const s = anim.samplers[samplerIndex];
    return { times: accessor(glb, s.input).array, values: accessor(glb, s.output).array };
  };

  let hipsHeight = null;
  const tracks = {};

  for (const [nodeIndex, node] of json.nodes.entries()) {
    const rigName = (node.name ?? "").replace(/^mixamorig:?/, "");
    const bone = BONES[rigName];
    if (!bone) continue;

    const rotSampler = channels.get(`${nodeIndex}:rotation`);
    if (rotSampler !== undefined) {
      const { times, values } = sample(rotSampler);
      const parentIndex = PARENT[nodeIndex];
      const parentRest = parentIndex === undefined ? [0, 0, 0, 1] : world[parentIndex];
      const restInverse = inv(world[nodeIndex]);
      const q = [];
      const outTimes = [];
      for (let i = 0; i < values.length / 4; i++) {
        const local = norm([values[i * 4], values[i * 4 + 1], values[i * 4 + 2], values[i * 4 + 3]]);
        const worldQ = mul(mul(parentRest, local), restInverse);
        q.push(...worldQ.map(round));
        outTimes.push(round(times[i]));
      }
      (tracks[bone] ??= {}).rotation = { times: outTimes, values: q };
    }

    if (bone === "hips") {
      const parentNode = PARENT[nodeIndex] === undefined ? null : json.nodes[PARENT[nodeIndex]];
      const restWorld = toWorld(node.translation ?? [0, 0, 0], parentNode);
      hipsHeight = restWorld[1];

      const posSampler = channels.get(`${nodeIndex}:translation`);
      if (posSampler !== undefined) {
        const { times, values } = sample(posSampler);
        const pos = [];
        const outTimes = [];
        for (let i = 0; i < values.length / 3; i++) {
          const world = toWorld([values[i * 3], values[i * 3 + 1], values[i * 3 + 2]], parentNode);
          // 体格差を吸収するため、腰の高さを 1 とした比で持つ
          pos.push(round(world[0] / hipsHeight), round(world[1] / hipsHeight), round(world[2] / hipsHeight));
          outTimes.push(round(times[i]));
        }
        tracks[bone].position = { times: outTimes, values: pos };
      }
    }
  }

  const hips = tracks.hips;
  const duration = hips?.rotation?.times.at(-1) ?? anim.samplers[0].input.max ?? 0;
  return { duration: round(duration), tracks };
}

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/glb2motion.mjs <inDir> <outDir>");
  process.exit(1);
}
fs.mkdirSync(output, { recursive: true });
for (const file of fs.readdirSync(input).filter((name) => name.endsWith(".glb"))) {
  const stem = path.basename(file, ".glb");
  if (stem === "Michelle") continue;
  try {
    const motion = convert(path.join(input, file));
    const target = path.join(output, `${stem.toLowerCase()}.json`);
    fs.writeFileSync(target, JSON.stringify(motion));
    const hips = motion.tracks.hips;
    console.log(
      target, `${(JSON.stringify(motion).length / 1024) | 0}KB`,
      `${motion.duration.toFixed(2)}s`, `bones=${Object.keys(motion.tracks).length}`,
      `pos=${hips.position?.values.slice(0, 3)}`,
    );
  } catch (error) {
    console.error(`${file}: ${error.message}`);
  }
}
