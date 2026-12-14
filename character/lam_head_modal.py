"""aigc3d/LAM (LAM-20K) を Modal (L4 / A10G) でスポット実行し、
MIRAGE の顔アップ画像 (mirage_head_input.png) から 52 ARKit 表情対応の
超リアル 3DGS 頭部アバター (.ply) と表情プレビュー動画 (.mp4) を生成する。

実行例:
    uvx --with pydantic modal run character/lam_head_modal.py \
      --image mirage_head_input.png \
      --out-dir character/lam_preview
"""

from __future__ import annotations

import os
from pathlib import Path

import modal

APP_NAME = "mirage-lam-head"
LAM_CACHE_VOL = modal.Volume.from_name("mirage-lam-cache", create_if_missing=True)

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
            "HF_HOME": "/cache/lam/hf",
            "TORCH_HOME": "/cache/lam/torch",
        }
    )
    .run_commands(
        "pip install --no-cache-dir --upgrade pip setuptools==74.0.0 wheel cython packaging ninja",
        "pip install --no-cache-dir torch==2.3.0 torchvision==0.18.0 torchaudio==2.3.0 --index-url https://download.pytorch.org/whl/cu121",
        "pip install --no-cache-dir xformers==0.0.26.post1 --index-url https://download.pytorch.org/whl/cu121",
    )
    .run_commands(
        "git clone --depth 1 https://github.com/aigc3d/LAM.git /opt/LAM",
        # git+ 依存は別層でビルドし、Python 3.11 互換調整＋torch==2.3.0+cu121 を constraints で固定
        "printf 'torch==2.3.0\\ntorchvision==0.18.0\\ntorchaudio==2.3.0\\nxformers==0.0.26.post1\\nnumpy==1.26.4\\n' > /tmp/lam_constraints.txt",
        "grep -v -E '^(git\\+|nvdiffrast@)' /opt/LAM/requirements.txt "
        "| sed 's/^numpy==1\\.23\\.0/numpy==1.26.4/; s/^scikit-image==0\\.20\\.0/scikit-image==0.22.0/; s/^tensorflow==2\\.12\\.0/tensorflow==2.15.0/; s/^accelerate$/accelerate==1.1.1/; s/^diffusers$/diffusers==0.31.0/' "
        "> /tmp/lam_req.txt",
        "pip install --no-cache-dir --no-build-isolation -c /tmp/lam_constraints.txt chumpy",
        "pip install --no-cache-dir -c /tmp/lam_constraints.txt -r /tmp/lam_req.txt",
        "cd /opt/LAM/external/landmark_detection/FaceBoxesV2/utils && CC=gcc CXX=g++ sh make.sh",
    )
    .run_commands(
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation 'git+https://github.com/facebookresearch/pytorch3d.git@v0.7.7'",
    )
    .run_commands(
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation git+https://github.com/ashawkey/diff-gaussian-rasterization/",
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation 'git+https://github.com/ShenhanQian/nvdiffrast.git@backface-culling'",
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation git+https://github.com/camenduru/simple-knn/",
    )
)

cpu_download_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ca-certificates", "tar")
    .pip_install("huggingface_hub==0.23.2")
    .env({"HF_HOME": "/cache/lam/hf"})
)

app = modal.App(APP_NAME)


@app.function(
    image=cpu_download_image,
    cpu=4.0,
    memory=8192,
    timeout=1200,
    volumes={"/cache/lam": LAM_CACHE_VOL},
)
def prepare_lam_assets(hf_token: str = "") -> None:
    """GPU を使わない CPU コンテナで HuggingFace から LAM-assets と LAM-20K を高速取得する。"""
    import shutil
    import subprocess
    from huggingface_hub import snapshot_download

    if hf_token:
        os.environ["HF_TOKEN"] = hf_token
        os.environ["HUGGING_FACE_HUB_TOKEN"] = hf_token

    cache_root = Path("/cache/lam")
    cache_root.mkdir(parents=True, exist_ok=True)
    extracted_root = cache_root / "extracted"
    extracted_root.mkdir(parents=True, exist_ok=True)

    # 1) LAM-assets (LAM_assets.tar + thirdparty_models.tar)
    marker = extracted_root / ".assets_ready"
    if not marker.exists():
        tmp_dl = cache_root / "_dl_assets"
        print("[LAM-DL] Downloading 3DAIGC/LAM-assets from HuggingFace ...", flush=True)
        snapshot_download(repo_id="3DAIGC/LAM-assets", local_dir=str(tmp_dl))
        for tar_name in ["LAM_assets.tar", "thirdparty_models.tar"]:
            tar_file = tmp_dl / tar_name
            if tar_file.exists():
                print(f"[LAM-DL] Extracting {tar_name} ...", flush=True)
                subprocess.run(["tar", "-xf", str(tar_file), "-C", str(extracted_root)], check=True)
        shutil.rmtree(tmp_dl, ignore_errors=True)
        marker.write_text("ok\n", encoding="utf-8")
        LAM_CACHE_VOL.commit()
        print("[LAM-DL] LAM-assets ready & committed.", flush=True)
    else:
        print("[LAM-DL] LAM-assets already cached.", flush=True)

    # 2) LAM-20K モデル重み
    model_dir = extracted_root / "model_zoo" / "lam_models" / "releases" / "lam" / "lam-20k" / "step_045500"
    if not model_dir.exists() or not any(model_dir.iterdir()):
        model_dir.mkdir(parents=True, exist_ok=True)
        print("[LAM-DL] Downloading 3DAIGC/LAM-20K from HuggingFace ...", flush=True)
        snapshot_download(repo_id="3DAIGC/LAM-20K", local_dir=str(model_dir))
        LAM_CACHE_VOL.commit()
        print("[LAM-DL] LAM-20K ready & committed.", flush=True)
    else:
        print("[LAM-DL] LAM-20K already cached.", flush=True)


def _link_lam_assets(extracted_root: Path, lam_root: Path) -> None:
    import subprocess

    for child in extracted_root.iterdir():
        if child.name.startswith("."):
            continue
        dst = lam_root / child.name
        if child.is_dir() and dst.exists() and not dst.is_symlink():
            # 既存ディレクトリ（assets 等）は中身単位でリンクしてリポジトリ同梱ファイルを壊さない
            for sub in child.iterdir():
                sub_dst = dst / sub.name
                if sub_dst.is_symlink() or sub_dst.exists():
                    subprocess.run(["rm", "-rf", str(sub_dst)], check=True)
                sub_dst.symlink_to(sub)
        else:
            if dst.is_symlink() or dst.exists():
                subprocess.run(["rm", "-rf", str(dst)], check=True)
            dst.symlink_to(child)


@app.function(
    image=image,
    gpu=["L4", "A10G"],
    timeout=900,
    volumes={"/cache/lam": LAM_CACHE_VOL},
)
def run_lam_head(
    image_bytes: bytes,
    image_filename: str = "mirage_head.png",
    motion_name: str = "Look_In_My_Eyes",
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
    print(f"[LAM] GPU: {torch.cuda.get_device_name(0)}", flush=True)

    lam_root = Path("/opt/LAM")
    extracted_root = Path("/cache/lam/extracted")
    LAM_CACHE_VOL.reload()
    _link_lam_assets(extracted_root, lam_root)

    motion_root = lam_root / "assets" / "sample_motion" / "export"
    available_motions = sorted(p.name for p in motion_root.iterdir() if p.is_dir()) if motion_root.exists() else []
    print(f"[LAM] available motions: {available_motions}", flush=True)
    chosen_motion = motion_name if motion_name in available_motions else (available_motions[0] if available_motions else motion_name)
    motion_dir = motion_root / chosen_motion

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        img_path = tmp_path / image_filename
        img_path.write_bytes(image_bytes)

        # Python 3.11 / NumPy 1.26 / SciPy 1.17 互換シム（chumpy・simps 用）
        sitecustomize = tmp_path / "sitecustomize.py"
        sitecustomize.write_text(
            "import inspect, numpy as np, scipy.integrate as _si\n"
            "if not hasattr(inspect, 'getargspec'):\n"
            "    inspect.getargspec = inspect.getfullargspec\n"
            "if not hasattr(_si, 'simps') and hasattr(_si, 'simpson'):\n"
            "    _si.simps = _si.simpson\n"
            "for _k, _v in [('bool', bool), ('int', int), ('float', float), "
            "('complex', complex), ('object', object), ('str', str), ('unicode', str)]:\n"
            "    if not hasattr(np, _k):\n"
            "        setattr(np, _k, _v)\n",
            encoding="utf-8",
        )
        run_env = dict(os.environ)
        prev_pp = run_env.get("PYTHONPATH", "")
        run_env["PYTHONPATH"] = f"{tmp_path}:{lam_root}:{prev_pp}" if prev_pp else f"{tmp_path}:{lam_root}"

        exps_dir = lam_root / "exps"
        if exps_dir.exists():
            shutil.rmtree(exps_dir)

        # 519フレーム全てのPLY保存を避け、0フレーム目の本物 3DGS (0000.ply) と標準座標カノニカル PLY を書き出す
        lam_py = lam_root / "lam" / "runners" / "infer" / "lam.py"
        lam_src = lam_py.read_text(encoding="utf-8")
        lam_src = lam_src.replace(
            "if save_ply and dump_mesh_path is not None:",
            "if save_ply and i == 0:",
        ).replace(
            "# res['cano_gs_lst'][0].save_ply(cano_ply_pth, rgb2sh=True, offset2xyz=False)",
            "res['cano_gs_lst'][0].save_ply(cano_ply_pth, rgb2sh=True, offset2xyz=False)",
        )
        lam_py.write_text(lam_src, encoding="utf-8")

        cmd = [
            "python",
            "-m",
            "lam.launch",
            "infer.lam",
            "--config",
            "configs/inference/lam-20k-8gpu.yaml",
            "model_name=model_zoo/lam_models/releases/lam/lam-20k/step_045500/",
            f"image_input={img_path}",
            "export_video=true",
            "export_mesh=false",
            f"motion_seqs_dir={motion_dir}/",
            "motion_img_dir=null",
            "vis_motion=false",
            "motion_img_need_mask=true",
            "render_fps=30",
            "motion_video_read_fps=30",
            "save_ply=true",
            "save_img=true",
            "gaga_track_type=",
            "cross_id=false",
            "test_sample=false",
            "rank=0",
            "nodes=0",
        ]
        print(f"[LAM] Running: {' '.join(cmd)}", flush=True)
        proc = subprocess.run(
            cmd,
            cwd=str(lam_root),
            env=run_env,
            check=False,
            text=True,
            capture_output=True,
        )
        print(proc.stdout[-4000:], flush=True)
        if proc.returncode != 0:
            print(proc.stderr[-4000:], flush=True)
            raise RuntimeError(f"LAM inference failed (exit={proc.returncode})")

        mp4s = sorted(exps_dir.rglob("*.mp4")) if exps_dir.exists() else []
        plys = sorted(exps_dir.rglob("*.ply")) if exps_dir.exists() else []
        print(
            f"[LAM] Done in {time.time() - t0:.1f}s | mp4={len(mp4s)} ply={len(plys)}",
            flush=True,
        )
        if not mp4s and not plys:
            found = [str(p.relative_to(exps_dir)) for p in exps_dir.rglob("*") if p.is_file()] if exps_dir.exists() else []
            raise RuntimeError(f"No .mp4 or .ply generated. Found: {found[:30]}")

        outputs: dict[str, bytes] = {}
        if mp4s:
            main_mp4 = mp4s[0]
            outputs[f"mirage_LAM20K_{chosen_motion}.mp4"] = main_mp4.read_bytes()

            probe = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    str(main_mp4),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            try:
                dur = max(float(probe.stdout.strip()), 1.0)
            except Exception:
                dur = 4.0

            for idx, frac in enumerate([0.1, 0.35, 0.6, 0.85], start=1):
                ts = dur * frac
                png_path = tmp_path / f"frame_{idx:02d}.png"
                subprocess.run(
                    [
                        "ffmpeg",
                        "-y",
                        "-ss",
                        f"{ts:.2f}",
                        "-i",
                        str(main_mp4),
                        "-frames:v",
                        "1",
                        str(png_path),
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False,
                )
                if png_path.exists():
                    outputs[f"frame_{idx:02d}.png"] = png_path.read_bytes()

        for ply in plys:
            if ply.name == "0000.ply":
                outputs["mirage_LAM20K_posed_0000.ply"] = ply.read_bytes()
            elif ply.name.endswith("_gs_offset.ply"):
                outputs["offset.ply"] = ply.read_bytes()
            else:
                outputs["mirage_LAM20K_canonical.ply"] = ply.read_bytes()

        objs = sorted((lam_root / "exps" / "cano_gs").glob("*_shaped_mesh.obj")) if (lam_root / "exps" / "cano_gs").exists() else []
        if objs:
            outputs["shaped_mesh.obj"] = objs[0].read_bytes()

        return outputs


@app.local_entrypoint()
def main(
    image: str = "mirage_head_input.png",
    motion: str = "Look_In_My_Eyes",
    out_dir: str = "character/lam_preview",
):
    img_path = Path(image)
    if not img_path.exists():
        raise FileNotFoundError(f"Image not found: {img_path}")

    hf_token = os.environ.get("HF_TOKEN", "")
    if not hf_token:
        env_local = Path("studio/.env.local")
        if env_local.exists():
            for line in env_local.read_text(encoding="utf-8").splitlines():
                if line.startswith("HF_TOKEN="):
                    hf_token = line.split("=", 1)[1].strip().strip("\"'")
                    break

    print("[local] Step 1/2: Preparing LAM-assets & LAM-20K from HuggingFace on CPU ...")
    prepare_lam_assets.remote(hf_token=hf_token)

    print(f"[local] Step 2/2: Running LAM-20K on Modal L4/A10G ({img_path.name}, motion={motion}) ...")
    results = run_lam_head.remote(
        image_bytes=img_path.read_bytes(),
        image_filename=img_path.name,
        motion_name=motion,
        hf_token=hf_token,
    )

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    for name, data in results.items():
        dst = out_path / name
        dst.write_bytes(data)
        print(f"[local] Saved {dst} ({len(data) / 1024:.1f} KB)")
