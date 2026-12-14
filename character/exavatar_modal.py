"""ExAvatar (mks0601/ExAvatar_RELEASE) を Modal GPU 上で実行し、
MIRAGE の 1080p 360° ターンアラウンド動画から全身個別最適化 3DGS アバターを生成する。

構成:
  1. prepare_exavatar_assets (CPU): yc4ny/SVAD-models から必須チェックポイントを
     Modal Volume `mirage-exavatar-cache` に高速ダウンロード＆キャッシュ
  2. run_exavatar_pipeline (GPU A10G):
     - Stage 1 (fit): 仮想カメラ + DECA + Hand4Whole + MMPose + SMPL-X fitting + SAM + Depth-Anything-V2
     - Stage 2 (train): ExAvatar 3DGS 個別最適化（デフォルト 5 epoch）
     - Stage 3 (render): 1024x1024 360° ニュートラルポーズ動画 + プレビュー画像 + SuperSplat 用 .ply 出力

実行例:
    uvx --with pydantic modal run character/exavatar_modal.py \
      --video character/exavatar_input/mirage_omni12_1080p.mp4 \
      --subject mirage \
      --out-dir character/exavatar_preview
"""

from __future__ import annotations

import base64
import os
import subprocess
import sys
import time
from pathlib import Path

import modal

APP_NAME = "mirage-exavatar"
CACHE_VOL_NAME = "mirage-exavatar-cache"
LHM_VOL_NAME = "mirage-lhm-cache"

app = modal.App(APP_NAME)
exavatar_vol = modal.Volume.from_name(CACHE_VOL_NAME, create_if_missing=True)
lhm_vol = modal.Volume.from_name(LHM_VOL_NAME, create_if_missing=True)

SVAD_REPO = "yc4ny/SVAD-models"

# ダウンロード対象の必要最小ファイル一覧（約 5.8 GB、LHM キャッシュ重複は除外可能）
REQUIRED_SVAD_FILES = [
    # DECA
    "fitting/tools/DECA/data/deca_model.tar",
    "fitting/tools/DECA/data/generic_model.pkl",
    "fitting/tools/DECA/data/FLAME2020/female_model.pkl",
    "fitting/tools/DECA/data/FLAME2020/male_model.pkl",
    "fitting/tools/DECA/data/fixed_displacement_256.npy",
    "fitting/tools/DECA/data/head_template.obj",
    "fitting/tools/DECA/data/landmark_embedding.npy",
    "fitting/tools/DECA/data/mean_texture.jpg",
    "fitting/tools/DECA/data/texture_data_256.npy",
    "fitting/tools/DECA/data/uv_face_eye_mask.png",
    "fitting/tools/DECA/data/uv_face_mask.png",
    # Depth-Anything-V2
    "fitting/tools/Depth-Anything-V2/depth_anything_v2_vitl.pth",
    # Hand4Whole
    "fitting/tools/Hand4Whole_RELEASE/snapshot_6.pth.tar",
    # MMPose
    "fitting/tools/mmpose/checkpoints/dw-ll_ucoco_384.pth",
    "fitting/tools/mmpose/checkpoints/rtmdet_m_8xb32-100e_coco-obj365-person-235e8209.pth",
    # SAM
    "fitting/tools/segment-anything/sam_vit_h_4b8939.pth",
    # Human model files (LHM volume に無いもの + 互換用一式)
    "avatar/common/utils/human_model_files/flame/2019/female_model.pkl",
    "avatar/common/utils/human_model_files/flame/2019/generic_model.pkl",
    "avatar/common/utils/human_model_files/flame/2019/male_model.pkl",
    "avatar/common/utils/human_model_files/flame/FLAME_NEUTRAL.pkl",
    "avatar/common/utils/human_model_files/flame/flame_dynamic_embedding.npy",
    "avatar/common/utils/human_model_files/flame/flame_static_embedding.pkl",
    "avatar/common/utils/human_model_files/mano/MANO_LEFT.pkl",
    "avatar/common/utils/human_model_files/mano/MANO_RIGHT.pkl",
    "avatar/common/utils/human_model_files/smpl/SMPL_FEMALE.pkl",
    "avatar/common/utils/human_model_files/smpl/SMPL_MALE.pkl",
    "avatar/common/utils/human_model_files/smpl/SMPL_NEUTRAL.pkl",
    "avatar/common/utils/human_model_files/smplx/SMPLX_NEUTRAL.pkl",
    "avatar/common/utils/human_model_files/smplx/smplx_uv/smplx_uv.obj",
]

# CPU 専用ダウンロードイメージ（安価）
cpu_dl_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install("huggingface_hub>=0.24.0", "hf_transfer>=0.1.8")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1"})
)

# Python 3.11 + NumPy 1.26 互換シム（chumpy / DECA / Hand4Whole 用）
SITECUSTOMIZE_SHIM = r'''
import inspect
if not hasattr(inspect, "getargspec"):
    inspect.getargspec = inspect.getfullargspec

import numpy as np
for _alias, _target in [
    ("bool", bool),
    ("int", int),
    ("float", float),
    ("complex", complex),
    ("object", object),
    ("str", str),
    ("unicode", str),
]:
    if not hasattr(np, _alias):
        setattr(np, _alias, _target)

try:
    import scipy.integrate as _si
    if not hasattr(_si, "simps") and hasattr(_si, "simpson"):
        _si.simps = _si.simpson
except Exception:
    pass
'''

exavatar_gpu_image = (
    modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install(
        "git",
        "wget",
        "ffmpeg",
        "libgl1-mesa-glx",
        "libglib2.0-0",
        "libsm6",
        "libxext6",
        "libxrender-dev",
        "libosmesa6-dev",
        "libegl1-mesa-dev",
        "ninja-build",
        "build-essential",
        "clang",
    )
    .env(
        {
            "CUDA_HOME": "/usr/local/cuda",
            "FORCE_CUDA": "1",
            "TORCH_CUDA_ARCH_LIST": "8.0;8.6;8.9",
            "PYOPENGL_PLATFORM": "osmesa",
            "PIP_NO_CACHE_DIR": "1",
        }
    )
    # 1. PyTorch 2.1.2 + cu121（OpenMMLab プリビルド mmcv 2.1.0 と完全一致）
    .run_commands(
        "pip install --upgrade pip setuptools wheel",
        "pip install torch==2.1.2 torchvision==0.16.2 torchaudio==2.1.2 "
        "--index-url https://download.pytorch.org/whl/cu121",
        "printf 'torch==2.1.2\\ntorchvision==0.16.2\\ntorchaudio==2.1.2\\nnumpy==1.26.4\\n' > /tmp/constraints.txt",
        "pip install -c /tmp/constraints.txt numpy==1.26.4 scipy==1.11.4 cython==3.0.10",
    )
    # 2. Python 3.11 / NumPy 1.26 互換シムを site-packages に常設（base64 経由でクォート衝突を回避）
    .run_commands(
        "python3 -c 'import base64, pathlib, site; "
        'p = pathlib.Path(site.getsitepackages()[0]) / "sitecustomize.py"; '
        f'p.write_bytes(base64.b64decode("{base64.b64encode(SITECUSTOMIZE_SHIM.encode()).decode()}")); '
        'print("Wrote", p)\''
    )
    # 3. 汎用依存パッケージ
    .run_commands(
        "pip install -c /tmp/constraints.txt "
        "opencv-python-headless==4.9.0.80 pillow tqdm pyyaml yacs fvcore iopath "
        "scikit-image==0.22.0 matplotlib==3.8.4 trimesh pyrender smplx==0.1.28 "
        "lpips==0.1.4 plyfile==1.0.3 timm==0.9.16 einops kornia==0.7.2 "
        "face-alignment==1.4.1 gdown chumpy==0.70 --no-build-isolation || true",
        "pip install -c /tmp/constraints.txt "
        "opencv-python-headless==4.9.0.80 pillow tqdm pyyaml yacs fvcore iopath "
        "scikit-image==0.22.0 matplotlib==3.8.4 trimesh pyrender smplx==0.1.28 "
        "lpips==0.1.4 plyfile==1.0.3 timm==0.9.16 einops kornia==0.7.2 "
        "face-alignment==1.4.1 gdown",
        "pip install --no-build-isolation --no-deps chumpy==0.70",
    )
    # 4. OpenMMLab (プリビルドホイールで数秒インストール)
    .run_commands(
        "pip install -c /tmp/constraints.txt mmengine==0.10.4",
        "pip install -c /tmp/constraints.txt mmcv==2.1.0 "
        "-f https://download.openmmlab.com/mmcv/dist/cu121/torch2.1/index.html",
        "pip install -c /tmp/constraints.txt mmdet==3.2.0 xtcocotools json_tricks munkres",
    )
    # 5. PyTorch3D + diff-gaussian-rasterization-depth（ExAvatar 用）
    # ※ PyTorch 2.1 の cpp_extension は pkg_resources を参照するため setuptools<81 を固定
    .run_commands(
        "pip install 'setuptools<81'",
        "MAX_JOBS=8 CC=gcc CXX=g++ pip install --no-build-isolation "
        "'git+https://github.com/facebookresearch/pytorch3d.git@v0.7.6'",
        "MAX_JOBS=8 CC=gcc CXX=g++ pip install --no-build-isolation "
        "'git+https://github.com/leo-frank/diff-gaussian-rasterization-depth.git'",
    )
    # 6. ExAvatar 本体 + 5 つの前処理ツールリポジトリをクローン＆セットアップ
    .run_commands(
        "git clone --depth 1 https://github.com/mks0601/ExAvatar_RELEASE.git /opt/ExAvatar",
        "cd /opt/ExAvatar/fitting/tools && git clone --depth 1 https://github.com/yfeng95/DECA.git",
        "cd /opt/ExAvatar/fitting/tools && git clone --depth 1 https://github.com/mks0601/Hand4Whole_RELEASE.git",
        "cd /opt/ExAvatar/fitting/tools && git clone --depth 1 --branch v1.3.2 https://github.com/open-mmlab/mmpose.git",
        "cd /opt/ExAvatar/fitting/tools && git clone --depth 1 https://github.com/facebookresearch/segment-anything.git",
        "cd /opt/ExAvatar/fitting/tools && git clone --depth 1 https://github.com/DepthAnything/Depth-Anything-V2.git",
        "pip install --no-deps -e /opt/ExAvatar/fitting/tools/mmpose",
        "pip install --no-deps -e /opt/ExAvatar/fitting/tools/segment-anything",
        "cd /opt/ExAvatar/fitting/tools && python3 copy_code.py",
    )
    # 7. Hand4Whole / fitting 用の軽量追加パッケージ（上位レイヤーのキャッシュを維持）
    .run_commands(
        "pip install -c /tmp/constraints.txt "
        "torchgeometry==0.1.2 easydict omegaconf==2.3.0 scikit-learn tensorboardx"
    )
)


@app.function(
    image=cpu_dl_image,
    volumes={"/cache/exavatar": exavatar_vol, "/cache/lhm": lhm_vol},
    timeout=1800,
    cpu=4,
    memory=8192,
)
def prepare_exavatar_assets() -> dict:
    from huggingface_hub import hf_hub_download

    root = Path("/cache/exavatar/svad")
    root.mkdir(parents=True, exist_ok=True)
    lhm_hmf = Path("/cache/lhm/pretrained_models/human_model_files")

    downloaded = 0
    skipped = 0
    t0 = time.time()

    for rel_path in REQUIRED_SVAD_FILES:
        dst = root / rel_path
        if dst.exists() and dst.stat().st_size > 100:
            skipped += 1
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        print(f"[ExAvatar-DL] Downloading {rel_path} ...", flush=True)
        local_f = hf_hub_download(
            repo_id=SVAD_REPO,
            filename=rel_path,
            local_dir=str(root),
            local_dir_use_symlinks=False,
        )
        size_mb = Path(local_f).stat().st_size / (1024 * 1024)
        print(f"[ExAvatar-DL] Saved {rel_path} ({size_mb:.1f} MB)", flush=True)
        downloaded += 1

    # LHM ボリュームに無い場合のみ FLAME_texture.npz & SMPLX_*.npz を補完
    extra_if_missing = [
        ("avatar/common/utils/human_model_files/flame/FLAME_texture.npz", lhm_hmf / "flame/FLAME_texture.npz"),
        ("avatar/common/utils/human_model_files/smplx/SMPLX_FEMALE.npz", lhm_hmf / "smplx/SMPLX_FEMALE.npz"),
        ("avatar/common/utils/human_model_files/smplx/SMPLX_MALE.npz", lhm_hmf / "smplx/SMPLX_MALE.npz"),
        ("avatar/common/utils/human_model_files/smplx/SMPLX_NEUTRAL.npz", lhm_hmf / "smplx/SMPLX_NEUTRAL.npz"),
        ("avatar/common/utils/human_model_files/smplx/MANO_SMPLX_vertex_ids.pkl", lhm_hmf / "smplx/MANO_SMPLX_vertex_ids.pkl"),
        ("avatar/common/utils/human_model_files/smplx/SMPL-X__FLAME_vertex_ids.npy", lhm_hmf / "smplx/SMPL-X__FLAME_vertex_ids.npy"),
        ("avatar/common/utils/human_model_files/smplx/SMPLX_to_J14.pkl", lhm_hmf / "smplx/SMPLX_to_J14.pkl"),
        ("avatar/common/utils/human_model_files/smplx/smplx_flip_correspondences.npz", lhm_hmf / "smplx/smplx_flip_correspondences.npz"),
    ]
    for rel_path, lhm_path in extra_if_missing:
        dst = root / rel_path
        if (dst.exists() and dst.stat().st_size > 100) or (lhm_path.exists() and lhm_path.stat().st_size > 100):
            skipped += 1
            continue
        print(f"[ExAvatar-DL] Downloading fallback {rel_path} ...", flush=True)
        hf_hub_download(
            repo_id=SVAD_REPO,
            filename=rel_path,
            local_dir=str(root),
            local_dir_use_symlinks=False,
        )
        downloaded += 1

    exavatar_vol.commit()
    return {"downloaded": downloaded, "skipped": skipped, "elapsed_s": round(time.time() - t0, 1)}


def _run_cmd(cmd: list[str] | str, cwd: Path, env: dict | None = None) -> None:
    print(f"[ExAvatar] >>> ({cwd}) {cmd}", flush=True)
    proc = subprocess.run(
        cmd,
        cwd=str(cwd),
        env=env,
        shell=isinstance(cmd, str),
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed (rc={proc.returncode}): {cmd}")


def _link_file(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() or dst.is_symlink():
        dst.unlink()
    dst.symlink_to(src)


def _setup_symlinks(exavatar_root: Path, svad_root: Path, lhm_hmf: Path) -> None:
    """Volume キャッシュ上のモデルファイルを ExAvatar の期待パスへすべてリンクする。"""
    # 1. human_model_files 統合ディレクトリを /tmp/human_model_files に構築
    hmf = Path("/tmp/exavatar_hmf")
    for sub in ("smplx/smplx_uv", "flame/2019", "mano", "smpl"):
        (hmf / sub).mkdir(parents=True, exist_ok=True)

    svad_hmf = svad_root / "avatar/common/utils/human_model_files"

    def pick(*candidates: Path) -> Path:
        for c in candidates:
            if c.exists() and c.stat().st_size > 0:
                return c
        raise FileNotFoundError(f"Missing model file in candidates: {candidates}")

    hmf_map = {
        "smplx/SMPLX_FEMALE.npz": [lhm_hmf / "smplx/SMPLX_FEMALE.npz", svad_hmf / "smplx/SMPLX_FEMALE.npz"],
        "smplx/SMPLX_MALE.npz": [lhm_hmf / "smplx/SMPLX_MALE.npz", svad_hmf / "smplx/SMPLX_MALE.npz"],
        "smplx/SMPLX_NEUTRAL.npz": [lhm_hmf / "smplx/SMPLX_NEUTRAL.npz", svad_hmf / "smplx/SMPLX_NEUTRAL.npz"],
        "smplx/SMPLX_NEUTRAL.pkl": [svad_hmf / "smplx/SMPLX_NEUTRAL.pkl"],
        "smplx/MANO_SMPLX_vertex_ids.pkl": [lhm_hmf / "smplx/MANO_SMPLX_vertex_ids.pkl", svad_hmf / "smplx/MANO_SMPLX_vertex_ids.pkl"],
        "smplx/SMPL-X__FLAME_vertex_ids.npy": [lhm_hmf / "smplx/SMPL-X__FLAME_vertex_ids.npy", svad_hmf / "smplx/SMPL-X__FLAME_vertex_ids.npy"],
        "smplx/SMPLX_to_J14.pkl": [lhm_hmf / "smplx/SMPLX_to_J14.pkl", svad_hmf / "smplx/SMPLX_to_J14.pkl"],
        "smplx/smplx_flip_correspondences.npz": [lhm_hmf / "smplx/smplx_flip_correspondences.npz", svad_hmf / "smplx/smplx_flip_correspondences.npz"],
        "smplx/smplx_uv/smplx_uv.obj": [svad_hmf / "smplx/smplx_uv/smplx_uv.obj"],
        "flame/FLAME_texture.npz": [lhm_hmf / "flame/FLAME_texture.npz", svad_hmf / "flame/FLAME_texture.npz"],
        "flame/FLAME_FEMALE.pkl": [svad_root / "fitting/tools/DECA/data/FLAME2020/female_model.pkl", lhm_hmf / "flame/FLAME_FEMALEl.pkl"],
        "flame/FLAME_MALE.pkl": [svad_root / "fitting/tools/DECA/data/FLAME2020/male_model.pkl", lhm_hmf / "flame/FLAME_MALE.pkl"],
        "flame/FLAME_NEUTRAL.pkl": [svad_hmf / "flame/FLAME_NEUTRAL.pkl", lhm_hmf / "flame/FLAME_NEUTRAL.pkl"],
        "flame/flame_dynamic_embedding.npy": [svad_hmf / "flame/flame_dynamic_embedding.npy", lhm_hmf / "flame/flame_dynamic_embedding.npy"],
        "flame/flame_static_embedding.pkl": [svad_hmf / "flame/flame_static_embedding.pkl", lhm_hmf / "flame/flame_static_embedding.pkl"],
        "flame/2019/generic_model.pkl": [svad_hmf / "flame/2019/generic_model.pkl"],
        "flame/2019/female_model.pkl": [svad_hmf / "flame/2019/female_model.pkl"],
        "flame/2019/male_model.pkl": [svad_hmf / "flame/2019/male_model.pkl"],
        "mano/MANO_LEFT.pkl": [svad_hmf / "mano/MANO_LEFT.pkl"],
        "mano/MANO_RIGHT.pkl": [svad_hmf / "mano/MANO_RIGHT.pkl"],
        "smpl/SMPL_FEMALE.pkl": [svad_hmf / "smpl/SMPL_FEMALE.pkl"],
        "smpl/SMPL_MALE.pkl": [svad_hmf / "smpl/SMPL_MALE.pkl"],
        "smpl/SMPL_NEUTRAL.pkl": [svad_hmf / "smpl/SMPL_NEUTRAL.pkl"],
    }
    for rel, cands in hmf_map.items():
        _link_file(pick(*cands), hmf / rel)

    # fitting / avatar / Hand4Whole の 3 箇所へ human_model_files をリンク
    for target in (
        exavatar_root / "fitting/common/utils/human_model_files",
        exavatar_root / "avatar/common/utils/human_model_files",
        exavatar_root / "fitting/tools/Hand4Whole_RELEASE/common/utils/human_model_files",
    ):
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.is_symlink():
            target.unlink()
        elif target.exists():
            import shutil
            shutil.rmtree(target)
        target.symlink_to(hmf)

    # 2. DECA data
    deca_src = svad_root / "fitting/tools/DECA/data"
    deca_dst = exavatar_root / "fitting/tools/DECA/data"
    for f in deca_src.rglob("*"):
        if f.is_file():
            rel = f.relative_to(deca_src)
            _link_file(f, deca_dst / rel)

    # 3. Hand4Whole checkpoint
    _link_file(
        svad_root / "fitting/tools/Hand4Whole_RELEASE/snapshot_6.pth.tar",
        exavatar_root / "fitting/tools/Hand4Whole_RELEASE/demo/snapshot_6.pth.tar",
    )

    # 4. MMPose checkpoints
    _link_file(
        svad_root / "fitting/tools/mmpose/checkpoints/dw-ll_ucoco_384.pth",
        exavatar_root / "fitting/tools/mmpose/dw-ll_ucoco_384.pth",
    )
    _link_file(
        svad_root / "fitting/tools/mmpose/checkpoints/rtmdet_m_8xb32-100e_coco-obj365-person-235e8209.pth",
        exavatar_root / "fitting/tools/mmpose/rtmdet_m_8xb32-100e_coco-obj365-person-235e8209.pth",
    )

    # 5. SAM checkpoint
    _link_file(
        svad_root / "fitting/tools/segment-anything/sam_vit_h_4b8939.pth",
        exavatar_root / "fitting/tools/segment-anything/sam_vit_h_4b8939.pth",
    )

    # 6. Depth-Anything-V2 checkpoint
    _link_file(
        svad_root / "fitting/tools/Depth-Anything-V2/depth_anything_v2_vitl.pth",
        exavatar_root / "fitting/tools/Depth-Anything-V2/checkpoints/depth_anything_v2_vitl.pth",
    )


def _patch_runtime_compat(exavatar_root: Path) -> None:
    """DECA の古い face_alignment API と chumpy/NumPy 互換シム(.pth)を実行時パッチする。"""
    import site

    sp = Path(site.getsitepackages()[0])
    (sp / "zz_mirage_compat.py").write_text(SITECUSTOMIZE_SHIM, encoding="utf-8")
    (sp / "zz_mirage_compat.pth").write_text("import zz_mirage_compat\n", encoding="utf-8")
    print(f"[ExAvatar] Installed .pth compat hook in {sp}", flush=True)

    det_py = exavatar_root / "fitting/tools/DECA/decalib/datasets/detectors.py"
    if det_py.exists():
        txt = det_py.read_text(encoding="utf-8")
        if "LandmarksType._2D" in txt:
            det_py.write_text(txt.replace("LandmarksType._2D", "LandmarksType.TWO_D"), encoding="utf-8")
            print("[ExAvatar] Patched DECA detectors.py (LandmarksType._2D -> TWO_D)", flush=True)

    # PyTorch 2.x + torchgeometry==0.1.2 互換（bool Tensor の 1 - mask 演算エラー回避）
    tgm_conv = sp / "torchgeometry/core/conversions.py"
    if tgm_conv.exists():
        import re

        txt = tgm_conv.read_text(encoding="utf-8")
        patched = re.sub(
            r"(mask_d(?:2|0_d1|0_nd1)\s*=\s*)([^\n]+)",
            lambda m: f"{m.group(1)}({m.group(2).strip()}).float()"
            if not m.group(2).strip().endswith(".float()")
            else m.group(0),
            txt,
        )
        if patched != txt:
            tgm_conv.write_text(patched, encoding="utf-8")
            print("[ExAvatar] Patched torchgeometry conversions.py for PyTorch 2.x", flush=True)


def _patch_avatar_config(exavatar_root: Path, epochs: int, gender: str) -> None:
    cfg_path = exavatar_root / "avatar/main/config.py"
    txt = cfg_path.read_text(encoding="utf-8")
    txt = txt.replace("dataset = 'NeuMan'", "dataset = 'Custom'")
    txt = txt.replace("end_epoch = 5", f"end_epoch = {epochs}")
    txt = txt.replace("smplx_gender = 'male'", f"smplx_gender = '{gender}'")
    cfg_path.write_text(txt, encoding="utf-8")
    print(f"[ExAvatar] Patched avatar/main/config.py (dataset=Custom, end_epoch={epochs}, gender={gender})", flush=True)


def _export_neutral_ply(exavatar_root: Path, subject_id: str, test_epoch: int, out_ply: Path) -> None:
    """学習済み ExAvatar のニュートラルポーズ HumanGaussian を標準 3DGS .ply (SuperSplat互換) へ書き出す。"""
    export_code = f"""
import json, math, os, sys
import base64
import os.path as osp
import numpy as np
import torch
from plyfile import PlyData, PlyElement

sys.path.insert(0, "{exavatar_root}/avatar/main")
sys.path.insert(0, "{exavatar_root}/avatar/common")
os.chdir("{exavatar_root}/avatar/main")

from config import cfg
from base import Tester
from utils.smpl_x import smpl_x

cfg.set_args("{subject_id}")
tester = Tester("{test_epoch}")

root_path = osp.join('..', 'data', cfg.dataset, 'data', cfg.subject_id)
with open(osp.join(root_path, 'smplx_optimized', 'shape_param.json')) as f:
    shape_param = torch.FloatTensor(json.load(f))
with open(osp.join(root_path, 'smplx_optimized', 'face_offset.json')) as f:
    face_offset = torch.FloatTensor(json.load(f))
with open(osp.join(root_path, 'smplx_optimized', 'joint_offset.json')) as f:
    joint_offset = torch.FloatTensor(json.load(f))
with open(osp.join(root_path, 'smplx_optimized', 'locator_offset.json')) as f:
    locator_offset = torch.FloatTensor(json.load(f))
smpl_x.set_id_info(shape_param, face_offset, joint_offset, locator_offset)

tester.smplx_params = None
tester._make_model()
model = tester.model.module
model.eval()

zero_pose = torch.zeros((3)).float().cuda()
body_pose = torch.zeros((len(smpl_x.joint_part['body']) - 1, 3)).float().cuda()
# 両肩を軽く下げて自然な直立 A ポーズにする
body_pose[15, 2] = -0.55
body_pose[16, 2] = 0.55
smplx_param = {{
    'root_pose': torch.FloatTensor([math.pi, 0, 0]).cuda(),
    'body_pose': body_pose.view(-1),
    'jaw_pose': zero_pose,
    'leye_pose': zero_pose,
    'reye_pose': zero_pose,
    'lhand_pose': torch.zeros((len(smpl_x.joint_part['lhand']) * 3)).float().cuda(),
    'rhand_pose': torch.zeros((len(smpl_x.joint_part['rhand']) * 3)).float().cuda(),
    'expr': torch.zeros((smpl_x.expr_param_dim)).float().cuda(),
    'trans': torch.FloatTensor((0, 0, 0)).float().cuda(),
}}
cam_param = {{
    'R': torch.eye(3).float().cuda(),
    't': torch.zeros((3)).float().cuda(),
    'focal': torch.FloatTensor((1500, 1500)).cuda(),
    'princpt': torch.FloatTensor((512, 512)).cuda(),
}}

with torch.no_grad():
    human_asset, human_asset_refined, _, _ = model.human_gaussian(smplx_param, cam_param)
    human_asset = human_asset_refined

xyz = human_asset['mean_3d'].detach().cpu().numpy().astype(np.float32)
# root_pose=[pi,0,0] を反転して標準 Y-up (SuperSplat 正立) へ補正
xyz[:, 1] *= -1.0
xyz[:, 2] *= -1.0

rgb = human_asset['rgb'].detach().cpu().numpy().astype(np.float32).clip(0.0, 1.0)
C0 = 0.28209479177387814
f_dc = (rgb - 0.5) / C0

opacity_prob = human_asset['opacity'].detach().cpu().numpy().astype(np.float32).reshape(-1).clip(1e-5, 1.0 - 1e-5)
opacity_logit = np.log(opacity_prob / (1.0 - opacity_prob))

scale_lin = human_asset['scale'].detach().cpu().numpy().astype(np.float32).clip(1e-6, 10.0)
if scale_lin.ndim == 1 or scale_lin.shape[-1] == 1:
    scale_lin = np.repeat(scale_lin.reshape(-1, 1), 3, axis=1)
scale_log = np.log(scale_lin)

N = xyz.shape[0]
rot = np.zeros((N, 4), dtype=np.float32)
rot[:, 0] = 1.0
if 'rotation' in human_asset and human_asset['rotation'] is not None:
    r = human_asset['rotation'].detach().cpu().numpy().astype(np.float32)
    if r.shape == (N, 4):
        rot = r

dtype = [
    ('x', 'f4'), ('y', 'f4'), ('z', 'f4'),
    ('nx', 'f4'), ('ny', 'f4'), ('nz', 'f4'),
    ('f_dc_0', 'f4'), ('f_dc_1', 'f4'), ('f_dc_2', 'f4'),
    ('opacity', 'f4'),
    ('scale_0', 'f4'), ('scale_1', 'f4'), ('scale_2', 'f4'),
    ('rot_0', 'f4'), ('rot_1', 'f4'), ('rot_2', 'f4'), ('rot_3', 'f4'),
]
arr = np.zeros(N, dtype=dtype)
arr['x'], arr['y'], arr['z'] = xyz[:, 0], xyz[:, 1], xyz[:, 2]
arr['f_dc_0'], arr['f_dc_1'], arr['f_dc_2'] = f_dc[:, 0], f_dc[:, 1], f_dc[:, 2]
arr['opacity'] = opacity_logit
arr['scale_0'], arr['scale_1'], arr['scale_2'] = scale_log[:, 0], scale_log[:, 1], scale_log[:, 2]
arr['rot_0'], arr['rot_1'], arr['rot_2'], arr['rot_3'] = rot[:, 0], rot[:, 1], rot[:, 2], rot[:, 3]

PlyData([PlyElement.describe(arr, 'vertex')]).write("{out_ply}")
print(f"[ExAvatar] Exported {{N}} Gaussians to {out_ply}")
"""
    script = Path("/tmp/export_exavatar_ply.py")
    script.write_text(export_code, encoding="utf-8")
    _run_cmd(["python3", str(script)], cwd=exavatar_root / "avatar/main")


@app.function(
    image=exavatar_gpu_image,
    gpu="L40S",
    volumes={"/cache/exavatar": exavatar_vol, "/cache/lhm": lhm_vol},
    timeout=7200,
    memory=32768,
)
def run_exavatar_pipeline(
    video_bytes: bytes,
    subject_id: str = "mirage",
    stage: str = "all",
    epochs: int = 5,
    gender: str = "neutral",
    frame_stride: int = 2,
) -> dict:
    import cv2
    import shutil
    import torch

    t0 = time.time()
    print(f"[ExAvatar] GPU: {torch.cuda.get_device_name(0)} | stage={stage} | epochs={epochs}", flush=True)

    exavatar_root = Path("/opt/ExAvatar")
    svad_root = Path("/cache/exavatar/svad")
    lhm_hmf = Path("/cache/lhm/pretrained_models/human_model_files")
    _setup_symlinks(exavatar_root, svad_root, lhm_hmf)
    _patch_runtime_compat(exavatar_root)
    _patch_avatar_config(exavatar_root, epochs=epochs, gender=gender)

    # Volume 上の永続ディレクトリを fitting/data/Custom/data/<subject> と avatar/data/Custom/data/<subject> の両方にリンク
    vol_subject_dir = Path(f"/cache/exavatar/runs/{subject_id}/data")
    vol_output_dir = Path(f"/cache/exavatar/runs/{subject_id}/avatar_output")
    vol_subject_dir.mkdir(parents=True, exist_ok=True)
    vol_output_dir.mkdir(parents=True, exist_ok=True)

    for data_root in (
        exavatar_root / "fitting/data/Custom/data",
        exavatar_root / "avatar/data/Custom/data",
    ):
        data_root.mkdir(parents=True, exist_ok=True)
        link = data_root / subject_id
        if link.is_symlink():
            link.unlink()
        elif link.exists():
            shutil.rmtree(link)
        link.symlink_to(vol_subject_dir)

    avatar_out_link = exavatar_root / "avatar/output"
    if avatar_out_link.is_symlink():
        avatar_out_link.unlink()
    elif avatar_out_link.exists():
        shutil.rmtree(avatar_out_link)
    avatar_out_link.symlink_to(vol_output_dir)

    # Stage 1: Fitting
    if stage in ("all", "fit"):
        # 既抽出のフレームがある場合は上書きせずレジュームできるようにする
        video_path = vol_subject_dir / "video.mp4"
        frames_dir = vol_subject_dir / "frames"
        if not frames_dir.exists() or not any(frames_dir.glob("*.png")):
            video_path.write_bytes(video_bytes)
            frames_dir.mkdir(parents=True, exist_ok=True)
            cap = cv2.VideoCapture(str(video_path))
            total_raw = 0
            kept_indices: list[int] = []
            while True:
                ok, frame = cap.read()
                if not ok:
                    break
                if total_raw % frame_stride == 0:
                    idx = total_raw
                    cv2.imwrite(str(frames_dir / f"{idx}.png"), frame)
                    kept_indices.append(idx)
                total_raw += 1
            cap.release()
            print(f"[ExAvatar] Extracted {len(kept_indices)} frames from {total_raw} raw frames (stride={frame_stride})", flush=True)

            train_indices = kept_indices[::2]
            test_indices = [idx for i, idx in enumerate(kept_indices) if i % 12 == 1][:10]
            if not test_indices:
                test_indices = kept_indices[:4]

            (vol_subject_dir / "frame_list_all.txt").write_text("\n".join(map(str, kept_indices)) + "\n")
            (vol_subject_dir / "frame_list_train.txt").write_text("\n".join(map(str, train_indices)) + "\n")
            (vol_subject_dir / "frame_list_test.txt").write_text("\n".join(map(str, test_indices)) + "\n")
            print(
                f"[ExAvatar] Splits: all={len(kept_indices)}, train={len(train_indices)}, test={len(test_indices)}",
                flush=True,
            )
            exavatar_vol.commit()
        else:
            print(f"[ExAvatar] Reusing existing {len(list(frames_dir.glob('*.png')))} extracted frames", flush=True)

        # Stage 1 各サブステップを成果物チェック＋Volume commit 付きで順次実行（途中再開可能）
        fitting_subject_path = exavatar_root / "fitting/data/Custom/data" / subject_id
        tools_dir = exavatar_root / "fitting/tools"

        if not (vol_subject_dir / "cam_params").exists() or not any((vol_subject_dir / "cam_params").glob("*.json")):
            _run_cmd(["python3", "make_virtual_cam_params.py", "--root_path", str(fitting_subject_path)], cwd=tools_dir)
            exavatar_vol.commit()
        else:
            print("[ExAvatar] Reusing existing cam_params", flush=True)

        if not (vol_subject_dir / "flame_init/shape_param.json").exists():
            _run_cmd(["python3", "run_deca.py", "--root_path", str(fitting_subject_path)], cwd=tools_dir / "DECA")
            exavatar_vol.commit()
        else:
            print("[ExAvatar] Reusing existing flame_init (DECA)", flush=True)

        if not (vol_subject_dir / "smplx_init").exists() or not any((vol_subject_dir / "smplx_init").glob("*.json")):
            _run_cmd(
                ["python3", "run_hand4whole.py", "--gpu", "0", "--root_path", str(fitting_subject_path)],
                cwd=tools_dir / "Hand4Whole_RELEASE/demo",
            )
            exavatar_vol.commit()
        else:
            print("[ExAvatar] Reusing existing smplx_init (Hand4Whole)", flush=True)

        if not (vol_subject_dir / "keypoints_whole_body").exists() or not any(
            (vol_subject_dir / "keypoints_whole_body").glob("*.json")
        ):
            _run_cmd(["python3", "run_mmpose.py", "--root_path", str(fitting_subject_path)], cwd=tools_dir / "mmpose")
            exavatar_vol.commit()
        else:
            print("[ExAvatar] Reusing existing keypoints_whole_body (MMPose)", flush=True)

        if not (vol_subject_dir / "smplx_optimized/shape_param.json").exists():
            _run_cmd(["python3", "fit.py", "--subject_id", subject_id], cwd=exavatar_root / "fitting/main")
            _run_cmd(f"cp -r ../output/result/{subject_id}/* {fitting_subject_path}/", cwd=tools_dir)
            exavatar_vol.commit()
        else:
            print("[ExAvatar] Reusing existing smplx_optimized (fit.py)", flush=True)

        if not (vol_subject_dir / "smplx_optimized/face_texture.png").exists():
            _run_cmd(["python3", "unwrap.py", "--subject_id", subject_id], cwd=exavatar_root / "fitting/main")
            _run_cmd(
                f"cp -r ../output/result/{subject_id}/unwrapped_textures/* {fitting_subject_path}/smplx_optimized/",
                cwd=tools_dir,
            )
            _run_cmd(
                ["python3", "smooth_smplx_params.py", "--root_path", str(fitting_subject_path)],
                cwd=tools_dir,
            )
            exavatar_vol.commit()
        else:
            print("[ExAvatar] Reusing existing unwrapped face texture & smoothed SMPL-X", flush=True)

        if not (vol_subject_dir / "masks").exists() or not any((vol_subject_dir / "masks").glob("*.png")):
            _run_cmd(
                ["python3", "run_sam.py", "--root_path", str(fitting_subject_path)],
                cwd=tools_dir / "segment-anything",
            )
            exavatar_vol.commit()
        else:
            print("[ExAvatar] Reusing existing SAM masks", flush=True)

        if not (vol_subject_dir / "depthmaps").exists() or not any((vol_subject_dir / "depthmaps").glob("*.png")):
            _run_cmd(
                ["python3", "run_depth_anything.py", "--root_path", str(fitting_subject_path)],
                cwd=tools_dir / "Depth-Anything-V2",
            )
            exavatar_vol.commit()
        else:
            print("[ExAvatar] Reusing existing Depth-Anything-V2 depthmaps", flush=True)

        print("[ExAvatar] Stage 1 (fit + SAM + Depth-Anything-V2) complete & committed!", flush=True)

    # Stage 2: Avatar 3DGS Training
    if stage in ("all", "train", "train_render"):
        _run_cmd(
            ["python3", "train.py", "--subject_id", subject_id],
            cwd=exavatar_root / "avatar/main",
        )
        exavatar_vol.commit()
        print("[ExAvatar] Stage 2 (train) committed to Volume!", flush=True)

    # Stage 3: Render 360° neutral pose + Export .ply
    result_files: dict[str, bytes] = {}
    if stage in ("all", "render", "train_render"):
        test_epoch = epochs - 1
        _run_cmd(
            ["python3", "get_neutral_pose.py", "--subject_id", subject_id, "--test_epoch", str(test_epoch)],
            cwd=exavatar_root / "avatar/main",
        )

        neutral_dir = exavatar_root / "avatar/main/neutral_pose"
        rendered_imgs = sorted(neutral_dir.glob("*.png"), key=lambda p: int(p.stem) if p.stem.isdigit() else 0)
        print(f"[ExAvatar] Rendered {len(rendered_imgs)} neutral-pose 360° images", flush=True)

        if rendered_imgs:
            mp4_out = Path("/tmp/mirage_exavatar_360.mp4")
            _run_cmd(
                [
                    "ffmpeg",
                    "-y",
                    "-framerate",
                    "15",
                    "-i",
                    str(neutral_dir / "%d.png"),
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-crf",
                    "18",
                    str(mp4_out),
                ],
                cwd=neutral_dir,
            )
            result_files["mirage_exavatar_360.mp4"] = mp4_out.read_bytes()
            # 4 方向キーフレームを回収
            n = len(rendered_imgs)
            for k, frac in enumerate((0.0, 0.25, 0.5, 0.75), start=1):
                img_p = rendered_imgs[int(frac * n) % n]
                result_files[f"frame_0{k}.png"] = img_p.read_bytes()

        # SuperSplat 用 .ply 出力
        ply_out = Path("/tmp/mirage_exavatar_neutral.ply")
        try:
            _export_neutral_ply(exavatar_root, subject_id, test_epoch, ply_out)
            if ply_out.exists():
                result_files["mirage_exavatar_neutral.ply"] = ply_out.read_bytes()
        except Exception as e:
            print(f"[ExAvatar] Warning: PLY export failed (360 mp4 still saved): {e}", flush=True)

        # 完成品も Modal Volume 側へ永続コピー（ローカル切断対策）
        vol_export_dir = Path(f"/cache/exavatar/runs/{subject_id}/exports")
        vol_export_dir.mkdir(parents=True, exist_ok=True)
        for fname, fbytes in result_files.items():
            (vol_export_dir / fname).write_bytes(fbytes)

        exavatar_vol.commit()

    elapsed = round(time.time() - t0, 1)
    print(f"[ExAvatar] Pipeline complete in {elapsed}s | outputs={list(result_files.keys())}", flush=True)
    return {"elapsed_s": elapsed, "files": result_files}


@app.local_entrypoint()
def main(
    video: str = "character/exavatar_input/mirage_omni12_1080p.mp4",
    subject: str = "mirage",
    stage: str = "all",
    epochs: int = 5,
    gender: str = "neutral",
    frame_stride: int = 2,
    out_dir: str = "character/exavatar_preview",
):
    video_path = Path(video)
    if not video_path.exists():
        raise FileNotFoundError(f"Video not found: {video_path}")

    print("[local] Step 1/2: Preparing ExAvatar checkpoints on CPU container ...", flush=True)
    dl_info = prepare_exavatar_assets.remote()
    print(f"[local] Assets ready: {dl_info}", flush=True)

    print(
        f"[local] Step 2/2: Running ExAvatar on Modal A10G (video={video_path}, subject={subject}, stage={stage}, epochs={epochs}) ...",
        flush=True,
    )
    res = run_exavatar_pipeline.remote(
        video_bytes=video_path.read_bytes(),
        subject_id=subject,
        stage=stage,
        epochs=epochs,
        gender=gender,
        frame_stride=frame_stride,
    )

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    for name, data in res["files"].items():
        dst = out_path / name
        dst.write_bytes(data)
        print(f"[local] Saved {dst} ({len(data) / 1024:.1f} KB)", flush=True)
    print(f"[local] Done in {res['elapsed_s']}s!", flush=True)
