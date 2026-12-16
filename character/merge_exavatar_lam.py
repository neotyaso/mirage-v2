"""ExAvatar 全身 3DGS (.ply) の首から下と、LAM-20K 頭部 3DGS (.ply) の首から上を
精密位置合わせして 1 つの標準 3DGS (.ply) に合体するスクリプト。

実行例:
    python3 character/merge_exavatar_lam.py \
      --body character/exavatar_preview/mirage_exavatar_neutral.ply \
      --head character/lam_preview/mirage_LAM20K_canonical.ply \
      --out character/hybrid_preview/mirage_hybrid_fullbody.ply
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

PROPS = [
    "x", "y", "z",
    "nx", "ny", "nz",
    "f_dc_0", "f_dc_1", "f_dc_2",
    "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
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


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--body", type=Path, default=Path("character/exavatar_preview/mirage_exavatar_neutral.ply"))
    parser.add_argument("--head", type=Path, default=Path("character/lam_preview/mirage_LAM20K_canonical.ply"))
    parser.add_argument("--out", type=Path, default=Path("character/hybrid_preview/mirage_hybrid_fullbody.ply"))
    parser.add_argument("--body-y-cut", type=float, default=0.882, help="ExAvatar ボディを残す最大 Y (m)")
    parser.add_argument("--head-y-min", type=float, default=-0.168, help="LAM-20K ヘッドを残す最小 Y (m)")
    parser.add_argument("--back-hair-z", type=float, default=-0.015, help="ExAvatar の後頭部黒髪を残す最大 Z (m)")
    parser.add_argument("--head-z-min", type=float, default=-0.032, help="LAM-20K 頭部を残す最小 Z (合成後座標, m)")
    parser.add_argument("--scale", type=float, default=0.98, help="LAM-20K 頭部の等倍スケール")
    parser.add_argument("--dx", type=float, default=0.004, help="頭部 X オフセット (m)")
    parser.add_argument("--dy", type=float, default=1.022, help="頭部 Y オフセット (m)")
    parser.add_argument("--dz", type=float, default=0.022, help="頭部 Z オフセット (m)")
    parser.add_argument("--min-head-opacity", type=float, default=0.005, help="不可視ガウシアンの除外閾値")
    args = parser.parse_args()

    body = read_ply(args.body)
    head = read_ply(args.head)

    # 1. ExAvatar は「首元より下の全身」＋「後頭部（耳より後ろ）の360°黒髪ボブ」を保持
    body_keep = body[(body[:, 1] <= args.body_y_cut) | (body[:, 2] <= args.back_hair_z)]

    # 2. LAM-20K のタートルネック下端より下＆不可視点を除外し、剛体変換＋スケール適用
    head_op = sigmoid(head[:, 9])
    head_keep = head[(head[:, 1] >= args.head_y_min) & (head_op >= args.min_head_opacity)].copy()
    head_keep[:, 0:3] = head_keep[:, 0:3] * args.scale + np.array([args.dx, args.dy, args.dz], dtype=np.float32)
    head_keep[:, 10:13] = head_keep[:, 10:13] + np.log(args.scale)
    # 単眼推論の後頭部ハゲ・尖り・後方フローターを耳ラインより後ろでカット
    head_keep = head_keep[head_keep[:, 2] >= args.head_z_min]

    # 3. 結合して書き出し
    merged = np.concatenate([body_keep, head_keep], axis=0)
    write_ply(args.out, merged)

    print(
        f"[merge] body={len(body_keep)} + head={len(head_keep)} -> merged={len(merged)} Gaussians\n"
        f"[merge] Saved {args.out} ({args.out.stat().st_size / 1024 / 1024:.2f} MB)"
    )


if __name__ == "__main__":
    main()
