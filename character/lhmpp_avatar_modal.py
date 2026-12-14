"""aigc3d/LHM-plusplus (LHMPP-700M-PixelShuffle) を Modal (L4 / A10G) でスポット実行し、
MIRAGE の多視点画像セットから 160,000 点の高精細 3DGS アバター (.ply) とプレビューを生成する。

既存の mirage-lhm-cache Volume 内の事前モデル (18.8GB) を流用するため、
初回ダウンロードは LHMPP-700M-PixelShuffle 本体のみで済む。

実行例:
    uvx --with pydantic modal run character/lhmpp_avatar_modal.py \
      --images-dir character/lhmpp_views \
      --model-name LHMPP-700M-PixelShuffle \
      --out-dir character/lhmpp_preview
"""

from __future__ import annotations

import os
from pathlib import Path

import modal

APP_NAME = "mirage-lhmpp-avatar"
LHM_CACHE_VOL = modal.Volume.from_name("mirage-lhm-cache", create_if_missing=True)

image = (
    modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install(
        "git",
        "wget",
        "curl",
        "ffmpeg",
        "build-essential",
        "clang",
        "cmake",
        "ninja-build",
        "libgl1",
        "libglib2.0-0",
        "libsm6",
        "libxext6",
        "libxrender-dev",
        "libegl1",
        "libgles2",
    )
    .env(
        {
            "CUDA_HOME": "/usr/local/cuda",
            "FORCE_CUDA": "1",
            "TORCH_CUDA_ARCH_LIST": "8.0;8.6;8.9",
            "MAX_JOBS": "8",
            "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
            "HF_HOME": "/cache/lhm/hf",
            "TORCH_HOME": "/cache/lhm/torch",
        }
    )
    .run_commands(
        "pip install --no-cache-dir --upgrade pip setuptools==74.0.0 wheel cython packaging ninja",
        "pip install --no-cache-dir torch==2.3.0 torchvision==0.18.0 torchaudio==2.3.0 --index-url https://download.pytorch.org/whl/cu121",
        "pip install --no-cache-dir xformers==0.0.26.post1 --index-url https://download.pytorch.org/whl/cu121",
    )
    .run_commands(
        "git clone --depth 1 https://github.com/aigc3d/LHM-plusplus.git /opt/LHM-plusplus",
        "sed -i 's/^numpy==1\\.23\\.0/numpy==1.26.4/; s/^matplotlib==3\\.5\\.3/matplotlib==3.8.4/' /opt/LHM-plusplus/requirements.txt",
        "pip install --no-cache-dir --no-build-isolation chumpy",
        "cd /opt/LHM-plusplus && pip install --no-cache-dir -r requirements.txt",
        "pip install --no-cache-dir spconv-cu121",
        "pip install --no-cache-dir torch-scatter -f https://data.pyg.org/whl/torch-2.3.0+cu121.html",
    )
    .run_commands(
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation 'git+https://github.com/facebookresearch/pytorch3d.git@v0.7.7'",
    )
    .run_commands(
        "cd /opt/LHM-plusplus/lib/pointops && CC=gcc CXX=g++ python setup.py install",
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation git+https://github.com/ashawkey/diff-gaussian-rasterization/",
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation git+https://github.com/camenduru/simple-knn/",
    )
    .run_commands(
        "pip install --no-cache-dir onnxruntime",
    )
)

cpu_download_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("aria2", "ca-certificates")
    .pip_install("huggingface_hub==0.23.2")
    .env({"HF_HOME": "/cache/lhm/hf"})
)

app = modal.App(APP_NAME)


def _aria2_download(url: str, dst: Path) -> None:
    import subprocess

    dst.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "aria2c",
        "-x",
        "16",
        "-s",
        "16",
        "-k",
        "4M",
        "--continue=true",
        "--console-log-level=notice",
        "--summary-interval=15",
        "--download-result=full",
        "-d",
        str(dst.parent),
        "-o",
        dst.name,
        url,
    ]
    print(f"[LHMPP-DL] 16-conn download: {dst.name}", flush=True)
    subprocess.run(cmd, check=True)


@app.function(
    image=cpu_download_image,
    cpu=4.0,
    memory=8192,
    timeout=2400,
    volumes={"/cache/lhm": LHM_CACHE_VOL},
)
def prepare_lhmpp_weights(model_name: str = "LHMPP-700M-PixelShuffle", hf_token: str = "") -> str:
    """GPU を使わない CPU コンテナで LHMPP モデル本体を aria2c 16並列で高速取得する。"""
    import json
    import urllib.parse
    import urllib.request

    if hf_token:
        os.environ["HF_TOKEN"] = hf_token
        os.environ["HUGGING_FACE_HUB_TOKEN"] = hf_token

    cache_root = Path("/cache/lhm")
    pretrained_cache = cache_root / "pretrained_models"
    target_dir = pretrained_cache / "Damo_XR_Lab" / model_name
    target_dir.mkdir(parents=True, exist_ok=True)

    # ModelScope repo のファイル一覧を取得して不足ファイルのみ aria2c 16並列で取得
    list_url = f"https://www.modelscope.cn/api/v1/models/Damo_XR_Lab/{model_name}/repo/files"
    with urllib.request.urlopen(list_url, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    files = (data.get("Data") or {}).get("Files") or []
    if not files:
        raise RuntimeError(f"Failed to list ModelScope files for {model_name}")

    changed = False
    for f in files:
        rel_path = f.get("Path")
        expected_size = int(f.get("Size") or 0)
        if not rel_path or f.get("Type") == "tree":
            continue
        dst = target_dir / rel_path
        if dst.exists() and (expected_size == 0 or dst.stat().st_size == expected_size):
            print(f"[LHMPP-DL] cached: {rel_path} ({dst.stat().st_size} B)", flush=True)
            continue
        encoded = urllib.parse.quote(rel_path)
        dl_url = (
            f"https://www.modelscope.cn/api/v1/models/Damo_XR_Lab/{model_name}"
            f"/repo?Revision=master&FilePath={encoded}"
        )
        _aria2_download(dl_url, dst)
        changed = True

    # LHMPP-Prior の不足ファイル（16万点 dense_sample_points・voxel_grid 差分）を補完
    prior_needed = [
        "dense_sample_points/1_160000.ply",
        "voxel_grid/human_prior_constrain.npz",
        "voxel_grid/cano_1_volume.npz",
        "voxel_grid/voxel_192.pth",
    ]
    for rel_path in prior_needed:
        dst = pretrained_cache / rel_path
        if dst.exists() and dst.stat().st_size > 0:
            print(f"[LHMPP-DL] prior cached: {rel_path} ({dst.stat().st_size} B)", flush=True)
            continue
        encoded = urllib.parse.quote(rel_path)
        dl_url = (
            "https://www.modelscope.cn/api/v1/models/Damo_XR_Lab/LHMPP-Prior"
            f"/repo?Revision=master&FilePath={encoded}"
        )
        _aria2_download(dl_url, dst)
        changed = True

    if changed:
        LHM_CACHE_VOL.commit()
    print(f"[LHMPP-DL] Ready at {target_dir}", flush=True)
    return str(target_dir)


def _link_cached_assets(cache_root: Path, repo_root: Path) -> None:
    import subprocess

    pretrained_cache = cache_root / "pretrained_models"
    motion_cache = cache_root / "motion_video"
    for src, dst in [
        (pretrained_cache, repo_root / "pretrained_models"),
        (motion_cache, repo_root / "motion_video"),
        (motion_cache, repo_root / "train_data" / "motion_video"),
    ]:
        if not src.exists():
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.is_symlink() or dst.exists():
            subprocess.run(["rm", "-rf", str(dst)], check=True)
        dst.symlink_to(src)


@app.function(
    image=image,
    gpu=["L4", "A10G"],
    timeout=900,
    volumes={"/cache/lhm": LHM_CACHE_VOL},
)
def run_lhmpp_export(
    images: list[tuple[str, bytes]],
    model_name: str = "LHMPP-700M-PixelShuffle",
    model_path: str = "",
    pose_frame_rel: str = "",
    hf_token: str = "",
) -> dict[str, bytes]:
    import shutil
    import subprocess
    import tempfile
    import time

    import torch

    if hf_token:
        os.environ["HF_TOKEN"] = hf_token
        os.environ["HUGGING_FACE_HUB_TOKEN"] = hf_token

    t0 = time.time()
    print(f"[LHMPP] GPU: {torch.cuda.get_device_name(0)} | views={len(images)}", flush=True)

    repo_root = Path("/opt/LHM-plusplus")
    cache_root = Path("/cache/lhm")
    LHM_CACHE_VOL.reload()
    _link_cached_assets(cache_root, repo_root)

    # 既存 Volume に不足する LHMPP-Prior 差分があれば公式スクリプトで補完
    resolved_model_path = model_path or str(
        repo_root / "pretrained_models" / "Damo_XR_Lab" / model_name
    )

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        input_dir = tmp_path / "mirage_views"
        input_dir.mkdir(parents=True, exist_ok=True)
        for name, data in images:
            (input_dir / name).write_bytes(data)

        # Python 3.11 / NumPy 1.26 で chumpy が参照する廃止 API の互換シムを注入
        sitecustomize = tmp_path / "sitecustomize.py"
        sitecustomize.write_text(
            "import inspect, numpy as np\n"
            "if not hasattr(inspect, 'getargspec'):\n"
            "    inspect.getargspec = inspect.getfullargspec\n"
            "for _k, _v in [('bool', bool), ('int', int), ('float', float), "
            "('complex', complex), ('object', object), ('str', str), ('unicode', str)]:\n"
            "    if not hasattr(np, _k):\n"
            "        setattr(np, _k, _v)\n",
            encoding="utf-8",
        )
        run_env = dict(os.environ)
        prev_pp = run_env.get("PYTHONPATH", "")
        run_env["PYTHONPATH"] = f"{tmp_path}:{prev_pp}" if prev_pp else str(tmp_path)

        out_dir = repo_root / "outputs" / "tpose_output"
        if out_dir.exists():
            shutil.rmtree(out_dir)

        cmd = [
            "python",
            "scripts/inference/to_gs_ply.py",
            "--model_name",
            model_name,
            "--model_path",
            resolved_model_path,
            "--image_glob",
            f"{input_dir}/*",
        ]
        if pose_frame_rel:
            pose_abs = repo_root / "motion_video" / pose_frame_rel
            if pose_abs.exists():
                cmd += ["--pose_dir", str(pose_abs)]

        print(f"[LHMPP] Running: {' '.join(cmd)}", flush=True)
        proc = subprocess.run(
            cmd,
            cwd=str(repo_root),
            env=run_env,
            check=False,
            text=True,
            capture_output=True,
        )
        print(proc.stdout[-4000:], flush=True)
        if proc.returncode != 0:
            print(proc.stderr[-4000:], flush=True)
            raise RuntimeError(f"LHM++ to_gs_ply failed (exit={proc.returncode})")

        LHM_CACHE_VOL.commit()

        plys = sorted((repo_root / "outputs").rglob("*.ply")) if (repo_root / "outputs").exists() else []
        print(f"[LHMPP] Done in {time.time() - t0:.1f}s | ply={len(plys)}", flush=True)
        if not plys:
            raise RuntimeError("No .ply file produced by LHM++ to_gs_ply.py")

        outputs: dict[str, bytes] = {}
        outputs[f"mirage_{model_name}_{len(images)}v.ply"] = plys[0].read_bytes()
        return outputs


@app.local_entrypoint()
def main(
    images_dir: str = "character/lhmpp_views",
    model_name: str = "LHMPP-700M-PixelShuffle",
    pose_frame: str = "",
    out_dir: str = "character/lhmpp_preview",
):
    src_dir = Path(images_dir)
    if not src_dir.exists():
        raise FileNotFoundError(f"Images directory not found: {src_dir}")

    exts = {".png", ".jpg", ".jpeg", ".webp"}
    img_files = sorted(p for p in src_dir.iterdir() if p.is_file() and p.suffix.lower() in exts)
    if not img_files:
        raise FileNotFoundError(f"No images found in {src_dir}")

    hf_token = os.environ.get("HF_TOKEN", "")
    if not hf_token:
        env_local = Path("studio/.env.local")
        if env_local.exists():
            for line in env_local.read_text(encoding="utf-8").splitlines():
                if line.startswith("HF_TOKEN="):
                    hf_token = line.split("=", 1)[1].strip().strip("\"'")
                    break

    print(f"[local] Found {len(img_files)} view(s): {[p.name for p in img_files]}")
    print(f"[local] Step 1/2: Downloading {model_name} weights on cheap CPU container ...")
    model_path = prepare_lhmpp_weights.remote(model_name=model_name, hf_token=hf_token)

    print(f"[local] Step 2/2: Running LHM++ on Modal L4/A10G ({len(img_files)} views) ...")
    payload = [(p.name, p.read_bytes()) for p in img_files]
    results = run_lhmpp_export.remote(
        images=payload,
        model_name=model_name,
        model_path=model_path,
        pose_frame_rel=pose_frame,
        hf_token=hf_token,
    )

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    for name, data in results.items():
        dst = out_path / name
        dst.write_bytes(data)
        print(f"[local] Saved {dst} ({len(data) / 1024:.1f} KB)")
