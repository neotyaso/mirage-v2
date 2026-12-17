"""aigc3d/LHM (LHM-1B-HF) を Modal (L4 / A10G) でスポット実行し、
MIRAGE コンセプト画像から SMPL-X 駆動の全身 3DGS アバターとプレビュー動画を生成する。

実行例:
    uvx --with pydantic modal run character/lhm_avatar_modal.py \
      --image mirage_concept_clean.png \
      --model-name LHM-1B-HF \
      --motion mimo1 \
      --out-dir character/lhm_preview
"""

from __future__ import annotations

import os
from pathlib import Path

import modal

APP_NAME = "mirage-lhm-avatar"
LHM_CACHE_VOL = modal.Volume.from_name("mirage-lhm-cache", create_if_missing=True)

PRIOR_TAR_URL = (
    "https://virutalbuy-public.oss-cn-hangzhou.aliyuncs.com/share/aigc3d/data/LHM/LHM_prior_model.tar"
)
MOTION_TAR_URL = (
    "https://virutalbuy-public.oss-cn-hangzhou.aliyuncs.com/share/aigc3d/data/LHM/motion_video.tar"
)
DENSE_PLY_URL = (
    "https://virutalbuy-public.oss-cn-hangzhou.aliyuncs.com/share/aigc3d/data/LHM/1_20000.ply"
)

image = (
    modal.Image.from_registry("nvidia/cuda:12.1.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install(
        "git",
        "wget",
        "curl",
        "ffmpeg",
        "build-essential",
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
        "git clone --depth 1 https://github.com/aigc3d/LHM.git /opt/LHM",
        "sed -i 's/^numpy==1\\.23\\.0/numpy==1.26.4/; s/^matplotlib==3\\.5\\.3/matplotlib==3.8.4/' /opt/LHM/requirements.txt",
        "pip install --no-cache-dir --no-build-isolation chumpy",
        "cd /opt/LHM && pip install --no-cache-dir -r requirements.txt",
        "pip uninstall -y basicsr && pip install --no-cache-dir --no-build-isolation git+https://github.com/XPixelGroup/BasicSR",
    )
    .run_commands(
        "apt-get update && apt-get install -y --no-install-recommends clang && rm -rf /var/lib/apt/lists/*",
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation 'git+https://github.com/facebookresearch/pytorch3d.git@v0.7.7'",
    )
    .run_commands(
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation git+https://github.com/hitsz-zuoqi/sam2/",
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation git+https://github.com/ashawkey/diff-gaussian-rasterization/",
        "CC=gcc CXX=g++ pip install --no-cache-dir --no-build-isolation git+https://github.com/camenduru/simple-knn/",
    )
)

app = modal.App(APP_NAME)

cpu_download_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("aria2", "ca-certificates", "tar")
    .pip_install("huggingface_hub==0.23.2")
    .env({"HF_HOME": "/cache/lhm/hf"})
)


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
    print(f"[LHM-DL] Starting 16-conn download: {dst.name}", flush=True)
    subprocess.run(cmd, check=True)


@app.function(
    image=cpu_download_image,
    cpu=4.0,
    memory=8192,
    timeout=1800,
    volumes={"/cache/lhm": LHM_CACHE_VOL},
)
def prepare_assets(model_name: str = "LHM-1B-HF", hf_token: str = "") -> None:
    """GPU を使わない CPU コンテナで 22GB 超の事前モデル・重みを Volume へ高速ダウンロードする。"""
    import subprocess
    from huggingface_hub import snapshot_download

    if hf_token:
        os.environ["HF_TOKEN"] = hf_token
        os.environ["HUGGING_FACE_HUB_TOKEN"] = hf_token

    cache_root = Path("/cache/lhm")
    cache_root.mkdir(parents=True, exist_ok=True)
    pretrained_cache = cache_root / "pretrained_models"
    motion_cache = cache_root / "motion_video"

    if not (pretrained_cache / "human_model_files").exists():
        tar_path = cache_root / "LHM_prior_model.tar"
        _aria2_download(PRIOR_TAR_URL, tar_path)
        print("[LHM-DL] Extracting LHM_prior_model.tar ...", flush=True)
        subprocess.run(["tar", "-xf", str(tar_path), "-C", str(cache_root)], check=True)
        tar_path.unlink(missing_ok=True)
        LHM_CACHE_VOL.commit()
        print("[LHM-DL] LHM_prior_model ready & committed.", flush=True)
    else:
        print("[LHM-DL] LHM_prior_model already cached.", flush=True)

    dense_ply = pretrained_cache / "dense_sample_points" / "1_20000.ply"
    if not dense_ply.exists():
        _aria2_download(DENSE_PLY_URL, dense_ply)
        LHM_CACHE_VOL.commit()

    if not motion_cache.exists() or not any(motion_cache.iterdir()):
        tar_path = cache_root / "motion_video.tar"
        _aria2_download(MOTION_TAR_URL, tar_path)
        extract_tmp = cache_root / "_motion_extract"
        extract_tmp.mkdir(parents=True, exist_ok=True)
        print("[LHM-DL] Extracting motion_video.tar ...", flush=True)
        subprocess.run(["tar", "-xf", str(tar_path), "-C", str(extract_tmp)], check=True)
        tar_path.unlink(missing_ok=True)
        cand = extract_tmp / "train_data" / "motion_video"
        if not cand.exists():
            cand = extract_tmp / "motion_video"
        if cand.exists():
            if motion_cache.exists():
                subprocess.run(["rm", "-rf", str(motion_cache)], check=True)
            cand.rename(motion_cache)
        subprocess.run(["rm", "-rf", str(extract_tmp)], check=True)
        LHM_CACHE_VOL.commit()
        print("[LHM-DL] motion_video ready & committed.", flush=True)
    else:
        print("[LHM-DL] motion_video already cached.", flush=True)

    hf_cache_dir = pretrained_cache / "huggingface"
    hf_cache_dir.mkdir(parents=True, exist_ok=True)
    repo_id = f"3DAIGC/{model_name}"
    print(f"[LHM-DL] Ensuring HuggingFace model {repo_id} ...", flush=True)
    snapshot_download(repo_id=repo_id, cache_dir=str(hf_cache_dir))
    LHM_CACHE_VOL.commit()
    print("[LHM-DL] All assets ready!", flush=True)


def _link_cached_assets(cache_root: Path, lhm_root: Path) -> None:
    """Volume 上の事前モデル・サンプルモーションを /opt/LHM へシンボリックリンクする。"""
    import subprocess

    pretrained_cache = cache_root / "pretrained_models"
    motion_cache = cache_root / "motion_video"
    for src, dst in [
        (pretrained_cache, lhm_root / "pretrained_models"),
        (motion_cache, lhm_root / "train_data" / "motion_video"),
    ]:
        if not src.exists():
            raise RuntimeError(f"Missing cached asset directory: {src}")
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
def run_lhm_preview(
    image_bytes: bytes,
    image_filename: str = "mirage.png",
    model_name: str = "LHM-1B-HF",
    motion_name: str = "mimo1",
    hf_token: str = "",
    export_ply: bool = False,
    export_video: bool = True,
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
    print(f"[LHM] GPU: {torch.cuda.get_device_name(0)}", flush=True)

    lhm_root = Path("/opt/LHM")
    cache_root = Path("/cache/lhm")
    LHM_CACHE_VOL.reload()
    _link_cached_assets(cache_root, lhm_root)

    # 利用可能なモーション一覧を確認し、指定が無ければ先頭を使用
    motion_root = lhm_root / "train_data" / "motion_video"
    available_motions = sorted(
        p.name for p in motion_root.iterdir() if p.is_dir() and (p / "smplx_params").exists()
    )
    print(f"[LHM] available motions: {available_motions}", flush=True)
    chosen_motion = motion_name if motion_name in available_motions else available_motions[0]
    motion_dir = motion_root / chosen_motion / "smplx_params"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        input_dir = tmp_path / "input_imgs"
        input_dir.mkdir(parents=True, exist_ok=True)
        img_path = input_dir / image_filename
        img_path.write_bytes(image_bytes)

        # 古い出力を掃除して今回生成物だけを確実に回収する
        exps_dir = lhm_root / "exps"
        if exps_dir.exists():
            shutil.rmtree(exps_dir)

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

        cmd = [
            "python",
            "-m",
            "LHM.launch",
            "infer.human_lrm",
            f"model_name={model_name}",
            f"image_input={input_dir}",
            f"export_video={'True' if export_video else 'False'}",
            f"export_mesh={'True' if export_ply else 'False'}",
            f"motion_seqs_dir={motion_dir}",
            "motion_img_dir=None",
            "vis_motion=true",
            "motion_img_need_mask=true",
            "render_fps=30",
            "motion_video_read_fps=30",
        ]
        print(f"[LHM] Running: {' '.join(cmd)}", flush=True)
        proc = subprocess.run(
            cmd,
            cwd=str(lhm_root),
            env=run_env,
            check=False,
            text=True,
            capture_output=True,
        )
        print(proc.stdout[-4000:], flush=True)
        if proc.returncode != 0:
            print(proc.stderr[-4000:], flush=True)
            raise RuntimeError(f"LHM inference failed (exit={proc.returncode})")

        LHM_CACHE_VOL.commit()

        outputs: dict[str, bytes] = {}
        mp4s = sorted(exps_dir.rglob("*.mp4")) if exps_dir.exists() else []
        plys = sorted(exps_dir.rglob("*.ply")) if exps_dir.exists() else []
        print(
            f"[LHM] Done in {time.time() - t0:.1f}s | mp4={len(mp4s)} ply={len(plys)}",
            flush=True,
        )

        if not mp4s and not plys:
            all_files = [str(p.relative_to(exps_dir)) for p in exps_dir.rglob("*") if p.is_file()] if exps_dir.exists() else []
            raise RuntimeError(f"No .mp4 or .ply generated. Found files: {all_files[:30]}")

        if mp4s:
            main_mp4 = mp4s[0]
            outputs[f"mirage_{model_name}_{chosen_motion}.mp4"] = main_mp4.read_bytes()

            # 動画から均等4フレームを PNG 抽出（AI/目視チェック用）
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

        for ply in plys[:2]:
            outputs[f"mirage_{model_name}.ply" if len(plys) == 1 else ply.name] = ply.read_bytes()

        return outputs


@app.local_entrypoint()
def main(
    image: str = "mirage_concept_clean.png",
    model_name: str = "LHM-1B-HF",
    motion: str = "mimo1",
    out_dir: str = "character/lhm_preview",
    export_ply: bool = False,
    export_video: bool = True,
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

    print(f"[local] Step 1/2: Preparing assets on cheap CPU container ({model_name}) ...")
    prepare_assets.remote(model_name=model_name, hf_token=hf_token)

    print(
        f"[local] Step 2/2: Sending {img_path} -> Modal L4 "
        f"({model_name}, motion={motion}, ply={export_ply}, video={export_video}) ..."
    )
    results = run_lhm_preview.remote(
        image_bytes=img_path.read_bytes(),
        image_filename=img_path.name,
        model_name=model_name,
        motion_name=motion,
        hf_token=hf_token,
        export_ply=export_ply,
        export_video=export_video,
    )

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    for name, data in results.items():
        dst = out_path / name
        dst.write_bytes(data)
        print(f"[local] Saved {dst} ({len(data) / 1024:.1f} KB)")
