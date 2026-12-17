"""FlexAvatar (CVPR 2026 / FLEX-1) の 58k 点 3DGS 頭部 (.ply) を
mirage_final.glb の mixamorig:Head ボーン原点 (0,0,0) 用の標準 3DGS PLY へ変換する。

- FlexAvatar の線形 opacity [0..1] / 線形 scale [m] を標準 3DGS の logit / log へ正確変換
- 正面・左60°/90°・右60°/90°・耳・シルバーピアスは 100% 無加工保持
- 背面180°最奥 (z < -0.072) のみ ExAvatar 学習済み艶黒ボブ髪で綺麗に補強
- 仮モーフマニフェスト (targets: {}) を出力（後続の FlexAvatar FLAME 表情モーフ書き出しと互換）

実行例:
    python3 character/build_flexavatar_head_ply.py
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from character.build_hybrid_head_ply import C0, PROPS, logit, read_ply, sigmoid, write_ply


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--flex", type=Path, default=Path("character/flexavatar_preview_360/mirage_flexavatar_neutral.ply"))
    parser.add_argument("--morphs-npz", type=Path, default=Path("character/flexavatar_preview_360/mirage_flexavatar_morphs_raw.npz"))
    parser.add_argument("--exavatar", type=Path, default=Path("character/exavatar_preview/mirage_exavatar_neutral.ply"))
    parser.add_argument("--out", type=Path, default=Path("studio/public/models/mirage/mirage_3dgs_head.ply"))
    parser.add_argument("--pivot-x", type=float, default=-0.002)
    parser.add_argument("--pivot-y", type=float, default=0.918)
    parser.add_argument("--pivot-z", type=float, default=-0.015)
    parser.add_argument("--final-scale", type=float, default=0.96)
    parser.add_argument("--with-exavatar-back", action="store_true", help="（旧互換）ExAvatar 後頭部補強を有効にする")
    args = parser.parse_args()

    flex = read_ply(args.flex)

    # 1. FlexAvatar の線形 opacity [0..1] / 線形 scale [m] を標準 3DGS (logit / log) へ変換
    lin_op = np.clip(flex[:, 9], 0.0, 1.0)
    lin_sc = np.clip(flex[:, 10:13], 1e-6, 0.05)

    flex_scale = 0.892
    flex_pos_ex = flex[:, 0:3] * flex_scale + np.array([0.0054, 1.0251, 0.0374], dtype=np.float32)

    # 8アングル 360° 完全最適化済みなので、正面・左右90°・背面180°すべて 100% 無加工・継ぎ目ゼロで保持！
    # 首下の余分な浮遊点 (y < -0.148) と完全透明点 (op < 0.012) のみ除外
    keep = (flex[:, 1] >= -0.148) & (lin_op >= 0.012)
    if args.with_exavatar_back:
        # 最背面中央180°奥の緑ボケ領域 (z < -0.072 かつ |x| < 0.068) のみトリム
        is_far_back_center = (flex_pos_ex[:, 2] < -0.072) & (np.abs(flex_pos_ex[:, 0]) < 0.068)
        keep = keep & (~is_far_back_center)

    flex_kept = flex[keep].copy()
    flex_kept[:, 0:3] = flex_pos_ex[keep]
    flex_kept[:, 9] = logit(np.clip(lin_op[keep], 1e-5, 1.0 - 1e-5))
    flex_kept[:, 10:13] = np.log(lin_sc[keep] * flex_scale)

    # 2. デフォルトは純粋 360° FlexAvatar 単体（継ぎ目ゼロ）。--with-exavatar-back 指定時のみ後頭部補強
    if not args.with_exavatar_back:
        ex_back = np.zeros((0, len(PROPS)), dtype=np.float32)
    else:
        ex = read_ply(args.exavatar)
        ex_shifted = ex.copy()
        ex_shifted[:, 2] += 0.032
        ex_shifted[:, 1] -= 0.004
        ex_rgb = np.clip(ex_shifted[:, 6:9] * C0 + 0.5, 0.0, 1.0)
        ex_raw_op = sigmoid(ex_shifted[:, 9])
        ex_mask = (
            (ex_shifted[:, 1] >= 0.870)
            & (ex_shifted[:, 2] <= -0.056)
            & (ex_raw_op >= 0.06)
            & (ex_rgb.mean(axis=1) < 0.28)
        )
        ex_back = ex_shifted[ex_mask].copy()
        ex_op = sigmoid(ex_back[:, 9])
        ex_op = np.power(ex_op, 0.80)
        front_fade = np.clip((-0.055 - ex_back[:, 2]) / 0.014, 0.0, 1.0)
        ex_op = np.where(ex_back[:, 2] > -0.069, ex_op * front_fade, ex_op)
        ex_back[:, 9] = logit(ex_op)

    # 3. 結合して mixamorig:Head ローカル座標へ変換
    head = np.concatenate([ex_back, flex_kept], axis=0)
    pivot = np.array([args.pivot_x, args.pivot_y, args.pivot_z], dtype=np.float32)
    head[:, 0:3] = (head[:, 0:3] - pivot) * args.final_scale
    head[:, 10:13] = head[:, 10:13] + np.log(args.final_scale)

    # 首中心の真下 (r < 6.4cm) に突き出る 3DGS 側の旧タートルネック裾スプラットのみ滑らかにフェード除去し、
    # 4K PBR ボディ側の本物タートルネック襟へシームレスに繋げる（外側のボブ毛先 r >= 6.4cm は 100% 維持）
    r_neck = np.hypot(head[:, 0], head[:, 2] + 0.012)
    in_neck_skirt = r_neck < 0.064
    neck_fade = np.clip((head[:, 1] - (-0.010)) / 0.016, 0.0, 1.0)
    h_op_cur = sigmoid(head[:, 9])
    h_op_new = np.where(in_neck_skirt & (head[:, 1] < 0.006), h_op_cur * neck_fade, h_op_cur)
    head[:, 9] = logit(np.clip(h_op_new, 1e-5, 1.0 - 1e-5))
    keep_after_neck = (~in_neck_skirt) | (head[:, 1] >= -0.010)
    ex_offset = int(keep_after_neck[:len(ex_back)].sum())
    kept_flex_indices = np.nonzero(keep)[0][keep_after_neck[len(ex_back):]]
    head = head[keep_after_neck]

    write_ply(args.out, head)
    xyz = head[:, 0:3]
    print(
        f"[flex_head] ex_back={ex_offset} + flex={len(kept_flex_indices)} -> total={len(head)}\n"
        f"[flex_head] local bbox min={np.round(xyz.min(0), 4)}, max={np.round(xyz.max(0), 4)}\n"
        f"[flex_head] Saved {args.out} ({args.out.stat().st_size / 1024 / 1024:.2f} MB)"
    )

    # 4. 髪揺れ物理ウェイト（根元 0.0 -> ボブ毛先 1.0）＋ FLAME 表情モーフ (dxyz / drgb / dop) を v2 バイナリへ統合書き出し

    # 4a. 髪揺れ物理ウェイト算出（顔・目・唇・耳・ピアス・首は 100% 固定）
    # head ローカル座標: 顎 y ≈ 0.04, 耳 y ≈ 0.08, 目 y ≈ 0.12, 頭頂 y ≈ 0.22, 中心 z ≈ -0.015
    h_xyz = head[:, 0:3]
    h_rgb = np.clip(head[:, 6:9] * C0 + 0.5, 0.0, 1.0)
    h_op = sigmoid(head[:, 9])
    # 肌・唇・首（暖色＆明るい）と顔中央コア・耳ピアス領域は絶対固定
    is_skin_or_lip = (h_rgb[:, 0] > h_rgb[:, 2] + 0.032) & (h_rgb[:, 0] > 0.16)
    in_face_box = (
        (np.abs(h_xyz[:, 0]) < 0.068)
        & (h_xyz[:, 1] > -0.025)
        & (h_xyz[:, 1] < 0.165)
        & (h_xyz[:, 2] > -0.030)
    )
    in_ear_box = (
        (np.abs(h_xyz[:, 0]) < 0.088)
        & (h_xyz[:, 1] > 0.035)
        & (h_xyz[:, 1] < 0.125)
        & (h_xyz[:, 2] > -0.045)
        & (h_xyz[:, 2] < 0.020)
        & (is_skin_or_lip | (h_rgb.mean(axis=1) > 0.24))
    )
    in_neck_collar = (h_xyz[:, 1] < 0.032) & (np.hypot(h_xyz[:, 0], h_xyz[:, 2] + 0.012) < 0.056)
    is_hair_candidate = (~is_skin_or_lip) & (~in_face_box) & (~in_ear_box) & (~in_neck_collar) & (h_op >= 0.04)

    # 頭頂 (y=0.19) で 0.0、ボブ下端 (y=0.01) で 1.0 となる滑らかな二次カーブ（根元の隙間ゼロ）
    root_y, tip_y = 0.185, 0.012
    vertical_t = np.clip((root_y - h_xyz[:, 1]) / (root_y - tip_y), 0.0, 1.0)
    # 頭蓋中心からの半径が外側の毛束ほど大きく揺れる
    dx_c = h_xyz[:, 0]
    dz_c = h_xyz[:, 2] + 0.015
    rad_xz = np.hypot(dx_c, dz_c)
    radial_t = np.clip((rad_xz - 0.048) / 0.042, 0.0, 1.0)
    hair_w_all = np.where(is_hair_candidate, (vertical_t ** 1.65) * (0.35 + 0.65 * radial_t), 0.0).astype(np.float32)

    # 有意に揺れる髪スプラットのみ抽出 (w >= 0.07)
    hair_out_indices = np.nonzero(hair_w_all >= 0.07)[0].astype(np.uint32)
    hair_weights_sel = hair_w_all[hair_out_indices]
    # ターン時の遠心広がり＆接線遅れ用の単位水平ベクトル (rx, rz)
    rx = dx_c[hair_out_indices] / (rad_xz[hair_out_indices] + 1e-6)
    rz = dz_c[hair_out_indices] / (rad_xz[hair_out_indices] + 1e-6)
    hair_rad_xz_sel = np.stack([rx, rz], axis=1).astype(np.float32)

    # 4b. FLAME 表情モーフ (.npz が存在する場合に統合)
    meta_targets: dict[str, dict[str, int]] = {}
    target_entries_raw: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = []
    affected_set: set[int] = set(hair_out_indices.tolist())

    if args.morphs_npz.exists():
        npz = np.load(args.morphs_npz)
        total_delta_scale = flex_scale * args.final_scale
        target_names = sorted({k[: -len("_dxyz")] for k in npz.files if k.endswith("_dxyz")})
        # 表情差分は顔〜首エリア (z > -0.048 かつ y < 0.185) に限定して後頭部髪の微小揺らぎを防止
        in_expr_zone = (h_xyz[ex_offset:, 2] > -0.048) & (h_xyz[ex_offset:, 1] < 0.185)
        # 目・眉系モーフは上顔面 (y >= 0.095) に限定し、口・唇・歯への干渉・黒ずみを完全防止
        upper_face_w = np.clip((h_xyz[ex_offset:, 1] - 0.095) / 0.020, 0.0, 1.0).astype(np.float32)
        # 片眉クイッ用の滑らかな左右マスク（x=0 付近 ±1.2cm でシームレスにフェード）
        left_w = np.clip((h_xyz[ex_offset:, 0] + 0.012) / 0.024, 0.0, 1.0).astype(np.float32)
        right_w = (1.0 - left_w).astype(np.float32)

        def append_target(t_name: str, dxyz_t: np.ndarray, drgb_t: np.ndarray, dop_t: np.ndarray) -> None:
            pos_mag = np.linalg.norm(dxyz_t, axis=1)
            rgb_mag = np.abs(drgb_t).max(axis=1)
            op_mag = np.abs(dop_t)
            active = in_expr_zone & ((pos_mag >= 0.0014) | (rgb_mag >= 0.075) | (op_mag >= 0.085))
            out_idx = (ex_offset + np.nonzero(active)[0]).astype(np.uint32)
            target_entries_raw.append((t_name, out_idx, dxyz_t[active], drgb_t[active], dop_t[active]))
            affected_set.update(out_idx.tolist())

        for name in target_names:
            dxyz = npz[f"{name}_dxyz"].astype(np.float32)[kept_flex_indices] * total_delta_scale
            drgb = npz[f"{name}_drgb"].astype(np.float32)[kept_flex_indices]
            dop = npz[f"{name}_dop"].astype(np.float32)[kept_flex_indices]
            if name in ("browInnerUp", "browFurrow", "browSad", "eyeBlinkLeft", "eyeBlinkRight"):
                dxyz = dxyz * upper_face_w[:, None]
                drgb = drgb * upper_face_w[:, None]
                dop = dop * upper_face_w
            append_target(name, dxyz, drgb, dop)
            if name == "browInnerUp":
                # 片眉上げ（クール / 挑発表情）用に左右独立モーフを自動生成
                append_target("browRaiseLeft", dxyz * left_w[:, None], drgb * left_w[:, None], dop * left_w)
                append_target("browRaiseRight", dxyz * right_w[:, None], drgb * right_w[:, None], dop * right_w)

    affected_sorted = np.array(sorted(affected_set), dtype=np.uint32)
    out_to_slot = np.full(len(head), -1, dtype=np.int32)
    out_to_slot[affected_sorted] = np.arange(len(affected_sorted), dtype=np.int32)

    hair_slots = out_to_slot[hair_out_indices].astype(np.uint32)

    slot_chunks: list[np.ndarray] = []
    dxyz_chunks: list[np.ndarray] = []
    drgb_chunks: list[np.ndarray] = []
    dop_chunks: list[np.ndarray] = []
    cursor = 0
    for name, out_idx, dxyz_a, drgb_a, dop_a in target_entries_raw:
        slots = out_to_slot[out_idx].astype(np.uint32)
        meta_targets[name] = {"offset": cursor, "count": int(len(slots))}
        slot_chunks.append(slots)
        dxyz_chunks.append(dxyz_a.astype(np.float32))
        drgb_chunks.append(drgb_a.astype(np.float32))
        dop_chunks.append(dop_a.astype(np.float32))
        cursor += int(len(slots))

    all_slots = np.concatenate(slot_chunks) if slot_chunks else np.zeros(0, dtype=np.uint32)
    all_dxyz = np.concatenate(dxyz_chunks, axis=0) if dxyz_chunks else np.zeros((0, 3), dtype=np.float32)
    all_drgb = np.concatenate(drgb_chunks, axis=0) if drgb_chunks else np.zeros((0, 3), dtype=np.float32)
    all_dop = np.concatenate(dop_chunks) if dop_chunks else np.zeros(0, dtype=np.float32)

    bin_path = args.out.with_name(f"{args.out.stem}_morphs.bin")
    json_path = args.out.with_name(f"{args.out.stem}_morphs.json")
    # v2 バイナリ構造:
    # [affected_indices u32] [hair_slots u32] [hair_weights f32] [hair_rad_xz f32x2]
    # [entry_slots u32] [entry_dxyz f32x3] [entry_drgb f32x3] [entry_dop f32]
    with bin_path.open("wb") as bf:
        bf.write(affected_sorted.tobytes())
        bf.write(hair_slots.tobytes())
        bf.write(hair_weights_sel.tobytes())
        bf.write(hair_rad_xz_sel.tobytes())
        bf.write(all_slots.tobytes())
        bf.write(all_dxyz.tobytes())
        bf.write(all_drgb.tobytes())
        bf.write(all_dop.tobytes())

    manifest = {
        "version": 2,
        "totalSplats": int(len(head)),
        "affectedCount": int(len(affected_sorted)),
        "hairCount": int(len(hair_slots)),
        "entryCount": int(len(all_slots)),
        "binUrl": f"/models/mirage/{bin_path.name}",
        "targets": meta_targets,
    }
    json_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(
        f"[flex_head] Exported v2 runtime: affected={len(affected_sorted)}, "
        f"hair_physics={len(hair_slots)} splats, morphs={len(meta_targets)} ({len(all_slots)} entries), "
        f"bin={bin_path.stat().st_size / 1024:.1f} KB"
    )


if __name__ == "__main__":
    main()
