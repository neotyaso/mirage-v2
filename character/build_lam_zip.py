"""LAM-20K 出力 (canonical.ply + offset.ply) と公式 OpenAvatarChat テンプレート
(template_file.fbx + animation.glb) から、ローカル Blender 5.x を使って
gaussian-splat-renderer-for-lam 互換の WebGL アバター .zip を生成する。

実行例:
    python3 character/build_lam_zip.py \
      --canonical-ply character/lam_preview/mirage_LAM20K_canonical.ply \
      --offset-ply character/lam_preview/offset.ply \
      --out studio/public/models/mirage/mirage_lam_head.zip
"""

from __future__ import annotations

import argparse
import json
import struct
import subprocess
import tempfile
import zipfile
from pathlib import Path

import numpy as np


def read_ply_xyz(ply_path: Path) -> np.ndarray:
    vertex_count = 0
    prop_count = 0
    with ply_path.open("rb") as f:
        while True:
            line = f.readline().decode("ascii").strip()
            if line.startswith("element vertex "):
                vertex_count = int(line.split()[-1])
            elif line.startswith("property float "):
                prop_count += 1
            elif line == "end_header":
                break
        raw = f.read(vertex_count * prop_count * 4)
    arr = np.frombuffer(raw, dtype="<f4").reshape(vertex_count, prop_count)
    return arr[:, :3].copy()


def inject_shape_into_ascii_fbx(verts: np.ndarray, template_fbx: Path, out_fbx: Path) -> None:
    flat = verts.reshape(-1)
    expected_count = int(flat.shape[0])
    header_token = f"Vertices: *{expected_count} {{"

    lines = template_fbx.read_text(encoding="utf-8").splitlines(keepends=True)
    out_lines: list[str] = []
    in_verts = False
    replaced = False

    # ASCII FBX は 1 行あたり適度に改行するとパーサーが安定する
    chunk_size = 12
    formatted_chunks = [
        ",".join(f"{float(v):.6f}" for v in flat[i : i + chunk_size])
        for i in range(0, expected_count, chunk_size)
    ]

    for line in lines:
        if not replaced and header_token in line:
            in_verts = True
            replaced = True
            out_lines.append(line)
            out_lines.append("        a: " + ",\n".join(formatted_chunks) + "\n")
            continue
        if in_verts:
            if "}" in line:
                in_verts = False
                out_lines.append(line)
            continue
        out_lines.append(line)

    if not replaced:
        raise RuntimeError(f"Could not find '{header_token}' in {template_fbx}")

    out_fbx.write_text("".join(out_lines), encoding="utf-8")


def run_blender_convert(ascii_fbx: Path, out_glb: Path, blender_bin: str = "blender") -> None:
    py_code = """
import bpy, sys
from pathlib import Path

argv = sys.argv[sys.argv.index("--") + 1:]
in_fbx, out_glb = Path(argv[0]), Path(argv[1])

bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()
for col in (bpy.data.meshes, bpy.data.materials, bpy.data.textures, bpy.data.armatures, bpy.data.actions):
    for item in list(col):
        col.remove(item)

if hasattr(bpy.ops.wm, "fbx_import"):
    bpy.ops.wm.fbx_import(filepath=str(in_fbx))
else:
    bpy.ops.import_scene.fbx(filepath=str(in_fbx))

# skin.glb はメッシュ＋スケルトン＋モーフターゲットのみ（animations=0 必須）
for act in list(bpy.data.actions):
    bpy.data.actions.remove(act)

bpy.ops.export_scene.gltf(
    filepath=str(out_glb),
    export_format='GLB',
    export_skins=True,
    export_morph=True,
    export_animations=False,
    export_texcoords=False,
    export_normals=False,
    export_vertex_color='NONE',
)
print("EXPORTED_GLB_OK:", out_glb)
"""
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as tf:
        tf.write(py_code)
        script_path = Path(tf.name)
    try:
        proc = subprocess.run(
            [blender_bin, "--background", "--python", str(script_path), "--", str(ascii_fbx), str(out_glb)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0 or not out_glb.exists():
            raise RuntimeError(f"Blender export failed:\n{proc.stdout[-2000:]}\n{proc.stderr[-2000:]}")
    finally:
        script_path.unlink(missing_ok=True)


def inspect_glb(glb_path: Path) -> dict:
    raw = glb_path.read_bytes()
    magic, version, length = struct.unpack("<4sII", raw[:12])
    assert magic == b"glTF", f"Invalid GLB magic: {magic}"
    chunk_len, chunk_type = struct.unpack("<I4s", raw[12:20])
    assert chunk_type == b"JSON"
    gltf = json.loads(raw[20 : 20 + chunk_len].decode("utf-8"))

    meshes = gltf.get("meshes", [])
    prim = meshes[0]["primitives"][0] if meshes else {}
    pos_idx = prim.get("attributes", {}).get("POSITION")
    vert_count = gltf["accessors"][pos_idx]["count"] if pos_idx is not None else 0
    targets = prim.get("targets", [])
    target_names = meshes[0].get("extras", {}).get("targetNames", []) if meshes else []
    node_names = [n.get("name", "") for n in gltf.get("nodes", [])]
    anims = gltf.get("animations", [])
    skins = gltf.get("skins", [])
    return {
        "vertex_count": vert_count,
        "morph_target_count": len(targets),
        "morph_target_names_sample": target_names[:8],
        "has_hip_bone": "hip" in node_names,
        "skin_count": len(skins),
        "animation_count": len(anims),
        "node_names": node_names[:15],
    }


def write_vertex_order(verts: np.ndarray, out_json: Path) -> None:
    # Blender の X 軸 +90° 回転後の Z 座標 (= 元の Y 座標) 昇順でソート
    order = np.argsort(verts[:, 1]).astype(int).tolist()
    out_json.write_text(json.dumps(order, indent=2), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--canonical-ply", required=True, type=Path)
    parser.add_argument("--offset-ply", required=True, type=Path)
    parser.add_argument(
        "--template-dir",
        type=Path,
        default=Path("character/lam_oac_template/sample_oac"),
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("studio/public/models/mirage/mirage_lam_head.zip"),
    )
    parser.add_argument("--blender", default="blender")
    args = parser.parse_args()

    template_fbx = args.template_dir / "template_file.fbx"
    anim_glb = args.template_dir / "animation.glb"
    for p in (args.canonical_ply, args.offset_ply, template_fbx, anim_glb):
        if not p.exists():
            raise FileNotFoundError(f"Missing required file: {p}")

    cano = read_ply_xyz(args.canonical_ply)
    offs = read_ply_xyz(args.offset_ply)
    if cano.shape != offs.shape:
        raise ValueError(f"Vertex count mismatch: canonical={cano.shape}, offset={offs.shape}")
    verts = cano - offs
    print(f"[build_lam_zip] Computed {len(verts)} subdivided canonical vertices (canonical - offset)")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        mod_fbx = tmp_path / "mirage_ascii.fbx"
        skin_glb = tmp_path / "skin.glb"
        vorder_json = tmp_path / "vertex_order.json"

        inject_shape_into_ascii_fbx(verts, template_fbx, mod_fbx)
        run_blender_convert(mod_fbx, skin_glb, args.blender)
        info = inspect_glb(skin_glb)
        print("[build_lam_zip] skin.glb inspection:", json.dumps(info, ensure_ascii=False))
        if info["vertex_count"] != len(verts):
            raise RuntimeError(
                f"skin.glb vertex count mismatch! expected={len(verts)}, got={info['vertex_count']}"
            )
        if info["morph_target_count"] < 50:
            raise RuntimeError(f"Missing morph targets in skin.glb! got={info['morph_target_count']}")
        if info["animation_count"] != 0:
            raise RuntimeError(f"skin.glb must have 0 animations, got={info['animation_count']}")

        write_vertex_order(verts, vorder_json)

        args.out.parent.mkdir(parents=True, exist_ok=True)
        root_name = args.out.stem
        with zipfile.ZipFile(args.out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            # GaussianSplatRenderer は zip 内の dir エントリからルートフォルダ名を取得する
            zf.writestr(f"{root_name}/", "")
            zf.write(args.offset_ply, arcname=f"{root_name}/offset.ply")
            zf.write(skin_glb, arcname=f"{root_name}/skin.glb")
            zf.write(vorder_json, arcname=f"{root_name}/vertex_order.json")
            zf.write(anim_glb, arcname=f"{root_name}/animation.glb")

        print(
            f"[build_lam_zip] Built {args.out} "
            f"({args.out.stat().st_size / 1024:.1f} KB, skin.glb={skin_glb.stat().st_size / 1024:.1f} KB)"
        )


if __name__ == "__main__":
    main()
