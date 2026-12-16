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

    write_ply(args.out, head)
    xyz = head[:, 0:3]
    print(
        f"[flex_head] ex_back={len(ex_back)} + flex={len(flex_kept)} -> total={len(head)}\n"
        f"[flex_head] local bbox min={np.round(xyz.min(0), 4)}, max={np.round(xyz.max(0), 4)}\n"
        f"[flex_head] Saved {args.out} ({args.out.stat().st_size / 1024 / 1024:.2f} MB)"
    )

    # 4. モーフマニフェストを現総点数に同期（旧 LAM インデックス誤適用を防止）
    bin_path = args.out.with_name(f"{args.out.stem}_morphs.bin")
    json_path = args.out.with_name(f"{args.out.stem}_morphs.json")
    bin_path.write_bytes(b"")
    manifest = {
        "totalSplats": int(len(head)),
        "affectedCount": 0,
        "entryCount": 0,
        "binUrl": f"/models/mirage/{bin_path.name}",
        "targets": {},
    }
    json_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"[flex_head] Synced morph manifest ({json_path})")


if __name__ == "__main__":
    main()
