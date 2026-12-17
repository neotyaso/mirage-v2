"""mirage_final.glb の mixamorig:Head ボーン原点 (0,0,0) に直接アタッチできる
ハイブリッド頭部専用 3DGS (.ply) と、Spark 60fps リアルタイム表情駆動用の
スパース ARKit モーフ差分データ (.json + .bin) を同時生成する。

実行例:
    python3 character/build_hybrid_head_ply.py
"""

from __future__ import annotations

import argparse
import json
import struct
import zipfile
from pathlib import Path

import numpy as np

C0 = 0.28209479177387814
PROPS = [
    "x", "y", "z",
    "nx", "ny", "nz",
    "f_dc_0", "f_dc_1", "f_dc_2",
    "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
]

CORE_MORPH_NAMES = [
    "jawOpen",
    "mouthFunnel",
    "mouthPucker",
    "mouthSmileLeft",
    "mouthSmileRight",
    "mouthLowerDownLeft",
    "mouthLowerDownRight",
    "mouthUpperUpLeft",
    "mouthUpperUpRight",
    "eyeBlinkLeft",
    "eyeBlinkRight",
    "eyeWideLeft",
    "eyeWideRight",
    "browInnerUp",
    "cheekSquintLeft",
    "cheekSquintRight",
]


def read_ply(path: Path) -> np.ndarray:
    with path.open("rb") as f:
        n = 0
        props: list[str] = []
        while True:
            line = f.readline().decode("ascii").strip()
            if line.startswith("element vertex "):
                n = int(line.split()[-1])
            elif line.startswith("property float "):
                props.append(line.split()[-1])
            elif line == "end_header":
                break
        if props != PROPS:
            raise ValueError(f"Unexpected PLY properties in {path}: {props}")
        return np.frombuffer(f.read(n * len(props) * 4), dtype="<f4").reshape(n, len(props)).copy()


def write_ply(path: Path, data: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {len(data)}\n"
        + "".join(f"property float {p}\n" for p in PROPS)
        + "end_header\n"
    )
    with path.open("wb") as f:
        f.write(header.encode("ascii"))
        f.write(np.ascontiguousarray(data, dtype="<f4").tobytes())


def sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -20.0, 20.0)))


def logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, 1e-5, 1.0 - 1e-5)
    return np.log(p / (1.0 - p))


def load_skin_glb_morphs(lam_zip: Path) -> dict[str, np.ndarray]:
    with zipfile.ZipFile(lam_zip) as zf:
        skin_entry = next(n for n in zf.namelist() if n.endswith("/skin.glb") or n == "skin.glb")
        raw = zf.read(skin_entry)

    clen, _ = struct.unpack("<I4s", raw[12:20])
    g = json.loads(raw[20 : 20 + clen].decode("utf-8"))
    buf = raw[20 + clen + 8 :]

    def read_vec3(acc_idx: int) -> np.ndarray:
        acc = g["accessors"][acc_idx]
        cnt = acc["count"]
        out = np.zeros((cnt, 3), dtype=np.float32)
        if "bufferView" in acc:
            bv = g["bufferViews"][acc["bufferView"]]
            off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
            out[:] = np.frombuffer(buf, dtype="<f4", count=cnt * 3, offset=off).reshape(cnt, 3)
        if "sparse" in acc:
            sp = acc["sparse"]
            sc = sp["count"]
            ibv = g["bufferViews"][sp["indices"]["bufferView"]]
            ioff = ibv.get("byteOffset", 0) + sp["indices"].get("byteOffset", 0)
            itype = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32}[sp["indices"]["componentType"]]
            idxs = np.frombuffer(buf, dtype=itype, count=sc, offset=ioff)
            vbv = g["bufferViews"][sp["values"]["bufferView"]]
            voff = vbv.get("byteOffset", 0) + sp["values"].get("byteOffset", 0)
            vals = np.frombuffer(buf, dtype="<f4", count=sc * 3, offset=voff).reshape(sc, 3)
            out[idxs] = vals
        return out

    mesh = g["meshes"][0]
    prim = mesh["primitives"][0]
    names: list[str] = mesh["extras"]["targetNames"]
    result: dict[str, np.ndarray] = {}
    for target_name in CORE_MORPH_NAMES:
        if target_name in names:
            idx = names.index(target_name)
            result[target_name] = read_vec3(prim["targets"][idx]["POSITION"])
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--exavatar", type=Path, default=Path("character/exavatar_preview/mirage_exavatar_neutral.ply"))
    parser.add_argument("--lam", type=Path, default=Path("character/lam_preview/mirage_LAM20K_canonical.ply"))
    parser.add_argument("--lam-zip", type=Path, default=Path("studio/public/models/mirage/mirage_lam_head.zip"))
    parser.add_argument("--out", type=Path, default=Path("studio/public/models/mirage/mirage_3dgs_head.ply"))
    # 首元を -1.3cm 深く座らせて PBR タートルネック襟のギザギザ境界を完全隠蔽
    parser.add_argument("--pivot-x", type=float, default=-0.002)
    parser.add_argument("--pivot-y", type=float, default=0.918)
    parser.add_argument("--pivot-z", type=float, default=-0.015)
    parser.add_argument("--final-scale", type=float, default=0.96)
    parser.add_argument("--with-exavatar-back", action="store_true", help="後頭部のみ ExAvatar 髪を合成する")
    args = parser.parse_args()

    lam = read_ply(args.lam)

    # 1. オプション時のみ ExAvatar 後頭部髪を合成（デフォルトは純粋 LAM-20K 単体）
    if args.with_exavatar_back:
        ex = read_ply(args.exavatar)
        ex_rgb = np.clip(ex[:, 6:9] * C0 + 0.5, 0.0, 1.0)
        ex_raw_op = sigmoid(ex[:, 9])
        ex_mask = (
            (ex[:, 1] >= 0.860)
            & (ex[:, 2] <= -0.038)
            & (ex_raw_op >= 0.04)
            & (ex_rgb.mean(axis=1) < 0.30)
        )
        ex_back_head = ex[ex_mask].copy()
        ex_op = sigmoid(ex_back_head[:, 9])
        ex_op = np.power(ex_op, 0.78)
        ex_front_fade = np.clip((-0.037 - ex_back_head[:, 2]) / 0.013, 0.0, 1.0)
        ex_op = np.where(ex_back_head[:, 2] > -0.050, ex_op * ex_front_fade, ex_op)
        ex_back_head[:, 9] = logit(ex_op)
    else:
        ex_back_head = np.zeros((0, len(PROPS)), dtype=np.float32)

    # 2. LAM-20K 頭部（デフォルトは /head と完全同一の全 20,018 点を無加工・無カットで保持）
    lam_orig_idx = np.arange(len(lam), dtype=np.int32)
    lam_scale = 0.98
    lam_pos_ex = lam[:, 0:3] * lam_scale + np.array([0.004, 1.022, 0.022], dtype=np.float32)

    if args.with_exavatar_back:
        lam_op = sigmoid(lam[:, 9])
        in_ear_or_front = (lam_pos_ex[:, 2] >= -0.055) | ((np.abs(lam_pos_ex[:, 0]) >= 0.052) & (lam_pos_ex[:, 1] <= 1.06))
        lam_keep_mask = (lam[:, 1] >= -0.172) & (lam_op >= 0.003) & in_ear_or_front
    else:
        lam_keep_mask = np.ones(len(lam), dtype=bool)
    lam_front = lam[lam_keep_mask].copy()
    kept_lam_orig_idx = lam_orig_idx[lam_keep_mask]
    lam_front[:, 0:3] = lam_pos_ex[lam_keep_mask]
    lam_front[:, 10:13] = lam_front[:, 10:13] + np.log(lam_scale)

    # 3. 結合して mixamorig:Head 原点 (0, 0, 0) 基準へシフト＆スケーリング
    ex_count = len(ex_back_head)
    head = np.concatenate([ex_back_head, lam_front], axis=0)
    pivot = np.array([args.pivot_x, args.pivot_y, args.pivot_z], dtype=np.float32)
    head[:, 0:3] = (head[:, 0:3] - pivot) * args.final_scale
    head[:, 10:13] = head[:, 10:13] + np.log(args.final_scale)

    write_ply(args.out, head)
    xyz = head[:, 0:3]
    print(
        f"[hybrid_head] ex_hair={ex_count} + lam_front={len(lam_front)} -> total={len(head)}\n"
        f"[hybrid_head] local bbox min={np.round(xyz.min(0), 4)}, max={np.round(xyz.max(0), 4)}\n"
        f"[hybrid_head] Saved {args.out} ({args.out.stat().st_size / 1024 / 1024:.2f} MB)"
    )

    # 4. リアルタイム表情用スパースモーフ差分データ (.json + .bin) を生成
    if args.lam_zip.exists():
        morph_deltas = load_skin_glb_morphs(args.lam_zip)
        total_delta_scale = lam_scale * args.final_scale
        # orig_idx -> out_splat_idx 逆引き表
        orig_to_out = np.full(len(lam), -1, dtype=np.int32)
        orig_to_out[kept_lam_orig_idx] = ex_count + np.arange(len(kept_lam_orig_idx), dtype=np.int32)

        meta_targets: dict[str, dict[str, int]] = {}
        idx_chunks: list[np.ndarray] = []
        delta_chunks: list[np.ndarray] = []
        cursor = 0
        # 全モーフで影響を受けるユニークスプラット集合も把握
        affected_set: set[int] = set()

        for name, full_delta in morph_deltas.items():
            # 出力に含まれる LAM 点のみ抽出し、0.35mm 以上の有意な変位のみ保持
            scaled = full_delta[kept_lam_orig_idx] * total_delta_scale
            mags = np.linalg.norm(scaled, axis=1)
            active = mags >= 0.00035
            out_indices = (ex_count + np.nonzero(active)[0]).astype(np.uint32)
            out_deltas = scaled[active].astype(np.float32)
            meta_targets[name] = {"offset": cursor, "count": int(len(out_indices))}
            idx_chunks.append(out_indices)
            delta_chunks.append(out_deltas)
            affected_set.update(out_indices.tolist())
            cursor += int(len(out_indices))

        all_indices = np.concatenate(idx_chunks) if idx_chunks else np.zeros(0, dtype=np.uint32)
        all_deltas = np.concatenate(delta_chunks, axis=0) if delta_chunks else np.zeros((0, 3), dtype=np.float32)
        affected_sorted = np.array(sorted(affected_set), dtype=np.uint32)

        bin_path = args.out.with_name(f"{args.out.stem}_morphs.bin")
        json_path = args.out.with_name(f"{args.out.stem}_morphs.json")

        # バイナリ構造: [affected_indices uint32] [entry_indices uint32] [entry_deltas float32x3]
        with bin_path.open("wb") as bf:
            bf.write(affected_sorted.tobytes())
            bf.write(all_indices.tobytes())
            bf.write(all_deltas.tobytes())

        manifest = {
            "totalSplats": int(len(head)),
            "affectedCount": int(len(affected_sorted)),
            "entryCount": int(len(all_indices)),
            "binUrl": f"/models/mirage/{bin_path.name}",
            "targets": meta_targets,
        }
        json_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        print(
            f"[hybrid_head] Exported {len(meta_targets)} ARKit morphs: "
            f"affected={len(affected_sorted)} splats, entries={len(all_indices)} "
            f"({bin_path.stat().st_size / 1024:.1f} KB)"
        )


if __name__ == "__main__":
    main()
