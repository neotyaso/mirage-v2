"""FlexAvatar (CVPR 2026 / tobias-kirschstein/flexavatar, FLEX-1) を Modal L40S 上で実行し、
MIRAGE の複数アングル高解像度顔画像から 360° 完全3DGS頭部（.ply + 360°プレビュー）を生成する。

構成:
  1. prepare_flexavatar_weights (CPU): FLEX-1/checkpoints/ckpt-900k.pt と
     Pixel3DMM / MICA / PIPNet / InsightFace 重みを Modal Volume `mirage-flexavatar-cache` にキャッシュ
  2. run_flexavatar_pipeline (GPU L40S):
     - 既存の `mirage-exavatar-cache` の FLAME2020 資産を再利用（FLAMEログイン不要）
     - easy-pixel3dmm で複数アングル画像のカメラ＆FLAME姿勢を推定（途中結果を Volume キャッシュ）
     - FLEX-1 でマルチビュー latent inversion (300 steps) を実行し 360° 完全頭部アバターを再構成
     - 360° ターン動画 + 5方向確認PNG (front / left60 / left90 / back / right60) + neutral .ply を書き出し

実行例:
    uvx --with pydantic modal run character/flexavatar_modal.py \
      --input-dir character/flexavatar_input \
      --out-dir character/flexavatar_preview
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

import modal

APP_NAME = "mirage-flexavatar"
FLEX_VOL_NAME = "mirage-flexavatar-cache"
EXAVATAR_VOL_NAME = "mirage-exavatar-cache"

app = modal.App(APP_NAME)
flex_vol = modal.Volume.from_name(FLEX_VOL_NAME, create_if_missing=True)
exavatar_vol = modal.Volume.from_name(EXAVATAR_VOL_NAME, create_if_missing=True)

FLEX1_CKPT_URL = "https://kaldir.vc.cit.tum.de/flexavatar/models/FLEX-1/checkpoints/ckpt-900k.pt"
HF_DIRECT_FILES = {
    "mica/mica.tar": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/mica.tar",
    "pipnet/epoch59.pth": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/epoch59.pth",
    "pixel3dmm/uv.ckpt": "https://huggingface.co/SimonGiebenhain/Pixel3dmm/resolve/main/uv.ckpt",
    "pixel3dmm/normals.ckpt": "https://huggingface.co/SimonGiebenhain/Pixel3dmm/resolve/main/normals.ckpt",
    "insightface/antelopev2/1k3d68.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/antelopev2/1k3d68.onnx",
    "insightface/antelopev2/2d106det.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/antelopev2/2d106det.onnx",
    "insightface/antelopev2/genderage.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/antelopev2/genderage.onnx",
    "insightface/antelopev2/glintr100.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/antelopev2/glintr100.onnx",
    "insightface/antelopev2/scrfd_10g_bnkps.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/antelopev2/scrfd_10g_bnkps.onnx",
    "insightface/buffalo_l/1k3d68.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/buffalo_l/1k3d68.onnx",
    "insightface/buffalo_l/2d106det.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/buffalo_l/2d106det.onnx",
    "insightface/buffalo_l/det_10g.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/buffalo_l/det_10g.onnx",
    "insightface/buffalo_l/genderage.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/buffalo_l/genderage.onnx",
    "insightface/buffalo_l/w600k_r50.onnx": "https://huggingface.co/alexnasa/pixel3dmm/resolve/main/insightface/models/buffalo_l/w600k_r50.onnx",
}

cpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("curl", "wget", "unzip")
    .pip_install("gdown", "requests")
)

gpu_image = (
    modal.Image.from_registry("nvidia/cuda:11.8.0-devel-ubuntu22.04", add_python="3.11")
    .env(
        {
            "DEBIAN_FRONTEND": "noninteractive",
            "CUDA_HOME": "/usr/local/cuda",
            "TORCH_CUDA_ARCH_LIST": "8.6;8.9",
            "FORCE_CUDA": "1",
            "MAX_JOBS": "4",
        }
    )
    .apt_install(
        "git",
        "wget",
        "curl",
        "ffmpeg",
        "unzip",
        "ninja-build",
        "build-essential",
        "cmake",
        "libgl1",
        "libglib2.0-0",
        "libsm6",
        "libxext6",
        "libxrender1",
        "libeigen3-dev",
    )
    .run_commands(
        'pip install --upgrade pip "setuptools<81" wheel gdown requests',
        "pip install --index-url https://download.pytorch.org/whl/cu118 torch==2.7.1 torchvision==0.22.1",
        "pip install --extra-index-url https://miropsota.github.io/torch_packages_builder pytorch3d==0.7.9+pt2.7.1cu118",
        'CC=gcc CXX=g++ LDSHARED="g++ -pthread -shared" pip install --no-build-isolation "numpy<2" git+https://github.com/NVlabs/nvdiffrast.git',
        'ln -sf /usr/bin/gcc /usr/local/bin/clang && ln -sf /usr/bin/g++ /usr/local/bin/clang++ && CC=gcc CXX=g++ LDSHARED="g++ -pthread -shared" pip install "numpy<2" dreifus elias visage environs einops diffusers mediapy tyro tqdm opencv-python-headless scikit-image scipy onnxruntime-gpu insightface',
        'CC=gcc CXX=g++ LDSHARED="g++ -pthread -shared" pip install --no-build-isolation git+https://github.com/tobias-kirschstein/stylegan-generators.git git+https://github.com/tobias-kirschstein/gaussian-splatting.git git+https://github.com/tobias-kirschstein/MODNet.git',
        "git clone --depth 1 https://github.com/tobias-kirschstein/easy-pixel3dmm.git /opt/easy-pixel3dmm && pip install -e /opt/easy-pixel3dmm",
        # facer / MICA / PIPNet を HTTPS でクローンして replacement_code を適用
        "PREP=/opt/easy-pixel3dmm/src/pixel3dmm/preprocessing && "
        "git clone --depth 1 https://github.com/FacePerceiver/facer.git $PREP/facer && "
        "cp $PREP/replacement_code/farl.py $PREP/facer/facer/face_parsing/farl.py && "
        "cp $PREP/replacement_code/facer_transform.py $PREP/facer/facer/transform.py && "
        "pip install -e $PREP/facer && "
        "git -c core.autocrlf=false clone --depth 1 https://github.com/Zielon/MICA.git $PREP/MICA && "
        "cp $PREP/replacement_code/mica_demo.py $PREP/MICA/demo.py && "
        "cp $PREP/replacement_code/mica.py $PREP/MICA/micalib/models/mica.py && "
        "git clone --depth 1 https://github.com/jhb86253817/PIPNet.git $PREP/PIPNet",
        "git clone --depth 1 https://github.com/tobias-kirschstein/flexavatar.git /opt/flexavatar && pip install -e /opt/flexavatar",
        # inversion fitting 用 loss 群 + distwar ラスタライザを末尾層へ追加（既存層は全キャッシュ利用）
        'CC=gcc CXX=g++ LDSHARED="g++ -pthread -shared" pip install --no-build-isolation '
        "git+https://github.com/tobias-kirschstein/sam-loss.git "
        "git+https://github.com/tobias-kirschstein/dino-loss.git "
        "git+https://github.com/tobias-kirschstein/diff-gaussian-rasterization-distwar.git",
    )
    .pip_install("transformers", "accelerate", "safetensors")
)


@app.function(image=cpu_image, volumes={"/cache": flex_vol}, timeout=1800)
def prepare_flexavatar_weights() -> str:
    import requests

    def download_url(url: str, dst: Path, min_bytes: int = 10_000) -> None:
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists() and dst.stat().st_size >= min_bytes:
            print(f"[prepare] Cached: {dst.name} ({dst.stat().st_size / 1024 / 1024:.1f} MB)", flush=True)
            return
        print(f"[prepare] Downloading {dst.name} from {url} ...", flush=True)
        with requests.get(url, stream=True, timeout=600) as r:
            r.raise_for_status()
            tmp = dst.with_suffix(dst.suffix + ".tmp")
            downloaded = 0
            with tmp.open("wb") as f:
                for chunk in r.iter_content(chunk_size=4 * 1024 * 1024):
                    if chunk:
                        f.write(chunk)
                        downloaded += len(chunk)
            tmp.rename(dst)
        print(f"[prepare] Saved {dst.name} ({downloaded / 1024 / 1024:.1f} MB)", flush=True)

    cache = Path("/cache")
    ckpt_path = cache / "models" / "FLEX-1" / "checkpoints" / "ckpt-900k.pt"
    download_url(FLEX1_CKPT_URL, ckpt_path, min_bytes=50_000_000)
    flex_vol.commit()

    for rel, url in HF_DIRECT_FILES.items():
        download_url(url, cache / "deps" / rel, min_bytes=10_000)
    flex_vol.commit()
    return "OK"


def _symlink_force(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.is_symlink() or dst.exists():
        if dst.is_dir() and not dst.is_symlink():
            shutil.rmtree(dst)
        else:
            dst.unlink()
    dst.symlink_to(src)


def _setup_runtime_links() -> None:
    # scipy>=1.14 (simps -> simpson) / 旧 NumPy エイリアス互換フックを全サブプロセス Python へ自動注入
    site_pkg = Path("/usr/local/lib/python3.11/site-packages")
    compat_py = site_pkg / "zz_flex_compat_hook.py"
    compat_py.write_text(
        "import inspect, numpy as np, scipy.integrate\n"
        "if not hasattr(scipy.integrate, 'simps'):\n"
        "    scipy.integrate.simps = scipy.integrate.simpson\n"
        "for _k, _v in [('bool', bool), ('int', int), ('float', float), ('complex', complex), ('object', object), ('str', str)]:\n"
        "    if not hasattr(np, _k):\n"
        "        setattr(np, _k, _v)\n"
        "if not hasattr(inspect, 'getargspec'):\n"
        "    inspect.getargspec = inspect.getfullargspec\n",
        encoding="utf-8",
    )
    (site_pkg / "zz_flex_compat.pth").write_text("import zz_flex_compat_hook\n", encoding="utf-8")
    import importlib
    importlib.import_module("zz_flex_compat_hook")

    cache = Path("/cache")
    ex_cache = Path("/exavatar_cache")
    prep = Path("/opt/easy-pixel3dmm/src/pixel3dmm/preprocessing")
    flex_root = Path("/opt/flexavatar")

    # 1. FLEX-1 checkpoint
    _symlink_force(
        cache / "models" / "FLEX-1" / "checkpoints" / "ckpt-900k.pt",
        flex_root / "models" / "FLEX-1" / "checkpoints" / "ckpt-900k.pt",
    )

    # 2. Pixel3DMM pretrained weights (~/.cache/pixel3dmm)
    p3_cache = Path.home() / ".cache" / "pixel3dmm"
    p3_cache.mkdir(parents=True, exist_ok=True)
    _symlink_force(cache / "deps" / "pixel3dmm" / "uv.ckpt", p3_cache / "uv.ckpt")
    _symlink_force(cache / "deps" / "pixel3dmm" / "normals.ckpt", p3_cache / "normals.ckpt")

    # 3. MICA pretrained weights + FLAME assets (既存の mirage-exavatar-cache を再利用)
    mica_data = prep / "MICA" / "data"
    _symlink_force(cache / "deps" / "mica" / "mica.tar", mica_data / "pretrained" / "mica.tar")

    # FLAME2020 & FLAME2023 (generic_model.pkl を共有)
    deca_candidates = [
        ex_cache / "svad" / "fitting" / "tools" / "DECA" / "data",
        ex_cache / "fitting" / "tools" / "DECA" / "data",
    ]
    deca_data = next((c for c in deca_candidates if (c / "generic_model.pkl").exists()), None)
    if deca_data is None:
        # フォールバック探索
        found = list(ex_cache.rglob("generic_model.pkl"))
        if not found:
            raise FileNotFoundError("generic_model.pkl not found in /exavatar_cache")
        deca_data = found[0].parent
    print(f"[setup] Using FLAME assets from {deca_data}", flush=True)

    generic_pkl = deca_data / "generic_model.pkl"
    lmk_emb = deca_data / "landmark_embedding.npy"
    if not lmk_emb.exists():
        found_lmk = list(ex_cache.rglob("landmark_embedding.npy"))
        if found_lmk:
            lmk_emb = found_lmk[0]

    _symlink_force(generic_pkl, mica_data / "FLAME2020" / "generic_model.pkl")
    _symlink_force(lmk_emb, mica_data / "FLAME2020" / "landmark_embedding.npy")
    _symlink_force(generic_pkl, mica_data / "FLAME2023" / "flame2023_no_jaw.pkl")
    _symlink_force(generic_pkl, mica_data / "FLAME2023" / "generic_model.pkl")
    for extra_name in ("female_model.pkl", "male_model.pkl"):
        p = deca_data / "FLAME2020" / extra_name
        if p.exists():
            _symlink_force(p, mica_data / "FLAME2020" / extra_name)

    # 4. PIPNet snapshot
    _symlink_force(
        cache / "deps" / "pipnet" / "epoch59.pth",
        prep / "PIPNet" / "snapshots" / "WFLW" / "pip_32_16_60_r18_l2_l1_10_1_nb10" / "epoch59.pth",
    )

    # 5. InsightFace models (~/.insightface/models)
    ins_dir = Path.home() / ".insightface" / "models"
    ins_dir.mkdir(parents=True, exist_ok=True)
    for model_name in ("antelopev2", "buffalo_l"):
        src_dir = cache / "deps" / "insightface" / model_name
        _symlink_force(src_dir, ins_dir / model_name)

    # 6. MODNet matting checkpoint (~/.cache/visage/MODNet/modnet_photographic_portrait_matting.ckpt)
    modnet_cache = cache / "deps" / "modnet" / "modnet_photographic_portrait_matting.ckpt"
    if not modnet_cache.exists() or modnet_cache.stat().st_size < 1_000_000:
        import requests

        modnet_url = "https://huggingface.co/DavG25/modnet-pretrained-models/resolve/main/models/modnet_photographic_portrait_matting.ckpt"
        modnet_cache.parent.mkdir(parents=True, exist_ok=True)
        print(f"[setup] Downloading MODNet checkpoint from {modnet_url} ...", flush=True)
        with requests.get(modnet_url, stream=True, timeout=300) as r:
            r.raise_for_status()
            with modnet_cache.open("wb") as f:
                for chunk in r.iter_content(chunk_size=1024 * 1024):
                    if chunk:
                        f.write(chunk)
        flex_vol.commit()
    modnet_dst = Path.home() / ".cache" / "visage" / "MODNet" / "modnet_photographic_portrait_matting.ckpt"
    _symlink_force(modnet_cache, modnet_dst)


@app.function(
    image=gpu_image,
    gpu="L40S",
    volumes={"/cache": flex_vol, "/exavatar_cache": exavatar_vol},
    timeout=3600,
)
def run_flexavatar_pipeline(
    images: list[tuple[str, bytes]],
    subject: str = "mirage_4v",
    fitting_steps: int = 300,
    force_retrack: bool = False,
    force_refit: bool = False,
    dark_bg_inversion: bool = True,
    back_views: list[tuple[int, bytes]] | None = None,
) -> dict[str, bytes]:
    import mediapy
    import numpy as np
    import torch
    from PIL import Image

    t0 = time.time()
    _setup_runtime_links()

    flex_root = Path("/opt/flexavatar")
    os.chdir(flex_root)

    # 入力画像フォルダを配置
    input_dir = flex_root / "data" / "inputs" / "itw" / subject
    if input_dir.exists():
        shutil.rmtree(input_dir)
    input_dir.mkdir(parents=True, exist_ok=True)
    for fname, raw in images:
        (input_dir / fname).write_bytes(raw)
    print(f"[flexavatar] Wrote {len(images)} input images to {input_dir}", flush=True)

    # Volume 上の途中キャッシュ（tracking & avatar_code）
    work_cache = Path("/cache") / "work" / subject
    work_cache.mkdir(parents=True, exist_ok=True)
    proc_dst = flex_root / "data" / "pixel3dmm_processing" / "processing" / "itw" / subject
    track_dst = flex_root / "data" / "pixel3dmm_processing" / "tracking" / "itw" / subject
    proc_cache = work_cache / "processing"
    track_cache = work_cache / "tracking"

    # 1. Pixel3DMM トラッキング（キャッシュがあればスキップ）
    if not force_retrack and proc_cache.exists() and track_cache.exists():
        print("[flexavatar] Restoring cached Pixel3DMM tracking from volume...", flush=True)
        if proc_dst.exists():
            shutil.rmtree(proc_dst)
        if track_dst.exists():
            shutil.rmtree(track_dst)
        shutil.copytree(proc_cache, proc_dst)
        shutil.copytree(track_cache, track_dst)
    else:
        print(f"[flexavatar] Running Pixel3DMM tracking on {subject} ({len(images)} images)...", flush=True)
        subprocess.run(
            [sys.executable, "scripts/track_pixel3dmm_itw.py", subject],
            cwd=flex_root,
            check=True,
        )
        if proc_cache.exists():
            shutil.rmtree(proc_cache)
        if track_cache.exists():
            shutil.rmtree(track_cache)
        if proc_dst.exists():
            shutil.copytree(proc_dst, proc_cache)
        if track_dst.exists():
            shutil.copytree(track_dst, track_cache)
        flex_vol.commit()
        print(f"[flexavatar] Pixel3DMM tracking completed & cached ({time.time() - t0:.1f}s)", flush=True)

    # 2. FlexAvatar FLEX-1 マルチビュー fitting & 360° レンダリング + .ply 書き出し
    from dreifus.camera import PoseType
    from dreifus.matrix import Intrinsics, Pose
    from dreifus.trajectory import circle_around_axis
    from dreifus.vector import Vec3
    from gaussian_splatting.arguments import PipelineParams2
    from gaussian_splatting.gaussian_renderer import render_distwar
    from gaussian_splatting.scene.cameras import pose_to_rendercam

    from flexavatar.config.dataset_config import SampleMetadata
    from flexavatar.data_adapter.example_data import create_example_batch
    from flexavatar.data_adapter.in_the_wild_data_adapter import InTheWildDataAdapter
    from flexavatar.model.flexavatar_preprocessor import FlexAvatarPreprocessor
    from flexavatar.model.inversion import FittingConfig, FittingManager
    from flexavatar.model_manager.flexavatar_model_manager import FlexAvatarModelManager

    device = torch.device("cuda")
    model_manager = FlexAvatarModelManager("FLEX-1")
    dataset_config = model_manager.load_dataset_config()

    data_adapter = InTheWildDataAdapter(subject, expression_code_config=dataset_config.expression_code_config)
    batch = create_example_batch(data_adapter, subject, n_frames=-1)
    batch = batch.to(device)
    print(
        f"[flexavatar] Loaded multi-view batch: input_images={tuple(batch.input_images.shape)}",
        flush=True,
    )

    preprocessor = FlexAvatarPreprocessor(dataset_config)
    batch = preprocessor.process(batch)

    model = model_manager.load_checkpoint(900)
    model.to(device)
    model.eval()

    bg_tag = "darkbg" if dark_bg_inversion else "whitebg"
    if back_views:
        bg_tag += f"_back{len(back_views)}"
    avatar_code_file = work_cache / f"avatar_code_{bg_tag}_steps{fitting_steps}.pt"
    if not force_refit and avatar_code_file.exists():
        print(f"[flexavatar] Loading cached avatar_code from {avatar_code_file}...", flush=True)
        avatar_code = torch.load(avatar_code_file, map_location=device)
    else:
        print(f"[flexavatar] Running FLEX-1 multi-view fitting ({fitting_steps} steps, mode={bg_tag})...", flush=True)
        t_fit = time.time()
        fitting_config = FittingConfig(steps=fitting_steps)
        fitting_manager = FittingManager(model, fitting_config)
        if not dark_bg_inversion:
            avatar_code, _fitting_history, _ = fitting_manager.run_inversion(batch)
        else:
            # MODNet の白背景合成ボケを完全排除：
            # 1) 初期 latent は白背景 batch（またはキャッシュ済み darkbg latent）から開始
            # 2) 最適化ターゲット画像と render_bg_color は元画像の暗スタジオ背景色そのままを使用
            # 3) back_views 指定時は 135°/180°/225° の厳密カメラポーズも同時最適化し、全360°を1本で完成させる
            import io
            from dreifus.graphics import Dimensions
            from elias.config import better_replace
            from gaussian_splatting.utils.loss_utils import l1_loss, ssim
            from torch import nn
            from torch.optim import Adam
            from torch.optim.lr_scheduler import CosineAnnealingLR
            from tqdm import tqdm

            raw_imgs = []
            bg_samples = []
            for ts in data_adapter.list_timesteps(None):
                im_u8 = data_adapter.load_image(SampleMetadata(subject, None, ts, None)).copy()
                border = np.concatenate(
                    [im_u8[:16, :48].reshape(-1, 3), im_u8[:16, -48:].reshape(-1, 3)],
                    axis=0,
                )
                border_nw = border[(border[:, 0] < 245) | (border[:, 1] < 245) | (border[:, 2] < 245)]
                bg_rgb = (
                    np.median(border_nw, axis=0).astype(np.uint8)
                    if len(border_nw)
                    else np.array([24, 26, 31], dtype=np.uint8)
                )
                bg_samples.append(bg_rgb)
                white_pad = (im_u8[:, :, 0] >= 252) & (im_u8[:, :, 1] >= 252) & (im_u8[:, :, 2] >= 252)
                im_u8[white_pad] = bg_rgb
                raw_imgs.append(torch.tensor(im_u8 / 255.0, dtype=torch.float32).permute(2, 0, 1))

            studio_bg = tuple(int(x) for x in np.median(np.stack(bg_samples, axis=0), axis=0))
            raw_imgs_t = torch.stack(raw_imgs, dim=0)[None].to(device)
            print(
                f"[flexavatar] Dark-BG crisp-hair inversion: studio_bg={studio_bg}, front_views={raw_imgs_t.shape[1]}, back_views={len(back_views or [])}",
                flush=True,
            )

            n_inputs = model._config.n_input_views
            init_batch = better_replace(
                batch,
                input_images=batch.input_images[:, :n_inputs],
                input_expression_codes=batch.input_expression_codes[:, :n_inputs],
                features=batch.features[:, :n_inputs],
                input_cam2worlds=[batch.input_cam2worlds[0][:n_inputs]],
                input_intrinsics=[batch.input_intrinsics[0][:n_inputs]],
                render_cam2world_poses=[batch.input_cam2worlds[0][:n_inputs]],
                render_intrinsics=[
                    [intr.rescale(batch.input_images.shape[-2], inplace=False) for intr in intr_list[:n_inputs]]
                    for intr_list in batch.input_intrinsics
                ],
                render_resolution=[Dimensions(im.shape[-1], im.shape[-2]) for im in batch.input_images],
                expression_codes=batch.input_expression_codes[:, :n_inputs],
                render_bg_color=[studio_bg],
            )
            with torch.no_grad():
                latent_init = (
                    model.forward(init_batch, only_internal_representations=True)
                    .gaussian_models_output.internal_representations.clone()
                )

            render_batches = []
            for i in range(0, batch.VI, n_inputs):
                rb = better_replace(
                    batch,
                    input_images=raw_imgs_t[:, i : i + n_inputs],
                    input_expression_codes=batch.input_expression_codes[:, i : i + n_inputs],
                    features=batch.features[:, i : i + n_inputs],
                    input_cam2worlds=[batch.input_cam2worlds[0][i : i + n_inputs]],
                    input_intrinsics=[batch.input_intrinsics[0][i : i + n_inputs]],
                    render_cam2world_poses=[batch.input_cam2worlds[0][i : i + n_inputs]],
                    render_intrinsics=[
                        [intr.rescale(raw_imgs_t.shape[-2], inplace=False) for intr in intr_list[i : i + n_inputs]]
                        for intr_list in batch.input_intrinsics
                    ],
                    render_resolution=[Dimensions(im.shape[-1], im.shape[-2]) for im in raw_imgs_t],
                    expression_codes=batch.input_expression_codes[:, i : i + n_inputs],
                    render_bg_color=[studio_bg],
                )
                render_batches.append(rb)

            # 背面3アングル（circle_around_axis(120) の厳密フレーム番号指定）を追加バッチ化
            if back_views:
                circle_poses = circle_around_axis(
                    120,
                    axis=Vec3(0, 1, 0),
                    up=Vec3(0, 1, 0),
                    move=Vec3(0, 0, -0.05),
                    look_at=Vec3(0, 0, -0.05),
                    distance=1.0,
                )
                back_intr = Intrinsics(1500.0, 1500.0, 256.0, 256.0)
                neutral_ex_for_back = batch.input_expression_codes[:, 0:1].detach().clone()
                for frame_idx, raw_bytes in back_views:
                    bim = Image.open(io.BytesIO(raw_bytes)).convert("RGB").resize((512, 512), Image.LANCZOS)
                    bim_np = np.array(bim, dtype=np.uint8)
                    # 背面画像の四隅中央値から厳密背景色を取得
                    bb = np.concatenate([bim_np[:16, :48].reshape(-1, 3), bim_np[:16, -48:].reshape(-1, 3)], axis=0)
                    back_bg = tuple(int(x) for x in np.median(bb, axis=0))
                    bim_t = torch.tensor(bim_np / 255.0, dtype=torch.float32).permute(2, 0, 1)[None, None].to(device)
                    rb_back = better_replace(
                        batch,
                        input_images=bim_t,
                        input_expression_codes=neutral_ex_for_back,
                        features=batch.features[:, :1],
                        input_cam2worlds=[[circle_poses[frame_idx]]],
                        input_intrinsics=[[back_intr.rescale(1.0 / 512.0, inplace=False)]],
                        render_cam2world_poses=[[circle_poses[frame_idx]]],
                        render_intrinsics=[[back_intr]],
                        render_resolution=[Dimensions(512, 512)],
                        expression_codes=neutral_ex_for_back.clone(),
                        render_bg_color=[back_bg],
                    )
                    render_batches.append(rb_back)
                    print(f"[flexavatar] Added analytical back view frame={frame_idx}, bg={back_bg}", flush=True)

            with torch.enable_grad():
                latent_param = nn.Parameter(latent_init)
                params: list[nn.Parameter] = [latent_param]
                if fitting_config.optimize_expression_code:
                    # 背面ビューはニュートラル表情を固定し、前面・側面ビューのみ表情微調整を許可
                    n_front_batches = len(render_batches) - len(back_views or [])
                    for rb in render_batches[:n_front_batches]:
                        ex_off = nn.Parameter(torch.zeros_like(rb.expression_codes))
                        rb.expression_codes = rb.expression_codes + ex_off
                        params.append(ex_off)

                optimizer = Adam(params, lr=fitting_config.lr)
                scheduler = CosineAnnealingLR(optimizer, fitting_config.steps, eta_min=fitting_config.lr_min)
                for p in model.parameters():
                    p.requires_grad = False

                prog = tqdm(range(fitting_config.steps), desc="Fitting Avatar Code (360° Dark-BG)")
                for step in prog:
                    rb = render_batches[step % len(render_batches)]
                    target_im = rb.input_images
                    out_inv = model.forward(rb, cached_internal_representations=latent_param)
                    ren_im = out_inv.rendering_output.rendered_images
                    loss = 0.8 * l1_loss(ren_im, target_im) + 0.2 * (
                        1.0 - ssim(ren_im.flatten(0, 1), target_im.flatten(0, 1))
                    )
                    if fitting_config.lambda_sam_loss > 0:
                        loss = loss + fitting_config.lambda_sam_loss * fitting_manager._sam_criterion(
                            ren_im.flatten(0, 1), target_im.flatten(0, 1)
                        )
                    if fitting_config.lambda_dino_loss > 0:
                        loss = loss + fitting_config.lambda_dino_loss * fitting_manager._dino_criterion(
                            ren_im.flatten(0, 1), target_im.flatten(0, 1)
                        )
                    loss.backward()
                    optimizer.step()
                    scheduler.step()
                    optimizer.zero_grad()
                    if step % 25 == 0 or step == fitting_config.steps - 1:
                        prog.set_postfix({"loss": f"{loss.item():.4f}"})
                avatar_code = latent_param.detach()

        torch.save(avatar_code, avatar_code_file)
        flex_vol.commit()
        print(f"[flexavatar] Fitting done & cached in {time.time() - t_fit:.1f}s", flush=True)

    # ニュートラル表情コード（正面 image_0 のトラッキング済み表情コードを使用）
    neutral_ex_np = data_adapter.load_expression_code(SampleMetadata(None, None, 0, None))
    neutral_ex = torch.tensor(neutral_ex_np, device=device, dtype=torch.float32)[None, None]
    print(f"[flexavatar] neutral expression_code shape={tuple(neutral_ex.shape)}", flush=True)

    with torch.no_grad():
        out = model.create_gaussian_models(
            batch.input_images,
            batch.features,
            batch.input_cam2worlds,
            batch.input_intrinsics,
            expression_codes=neutral_ex,
            dataset_ids=batch.dataset_ids,
            cached_internal_representations=avatar_code,
        )
        gm = out.gaussian_models[0][0]

        # .ply 書き出し
        ply_path = Path("/tmp/mirage_flexavatar_neutral.ply")
        gm.save_ply(str(ply_path))
        xyz = gm.get_xyz.detach().cpu().numpy()
        print(
            f"[flexavatar] Exported PLY: num_splats={len(xyz)}, "
            f"sh_degree={gm.max_sh_degree}, "
            f"bbox min={np.round(xyz.min(0), 4)}, max={np.round(xyz.max(0), 4)}, "
            f"size={ply_path.stat().st_size / 1024 / 1024:.2f} MB",
            flush=True,
        )

        # 360° ターンアラウンド動画 (120 frames, 512x512, 黒背景) + 5方向確認PNG
        resolution = 512
        intrinsics = Intrinsics(1500.0 * resolution / 512.0, 1500.0 * resolution / 512.0, resolution / 2.0, resolution / 2.0)
        bg = torch.tensor([0.04, 0.045, 0.06], device=device, dtype=torch.float32)

        n_frames = 120
        poses = circle_around_axis(
            n_frames,
            axis=Vec3(0, 1, 0),
            up=Vec3(0, 1, 0),
            move=Vec3(0, 0, -0.05),
            look_at=Vec3(0, 0, -0.05),
            distance=1.0,
        )
        frames = []
        for pose in poses:
            cam = pose_to_rendercam(pose, intrinsics, resolution, resolution)
            ren = render_distwar(cam, gm, PipelineParams2(), bg)
            img = (ren["render"].clamp(0, 1).permute(1, 2, 0).detach().cpu().numpy() * 255).astype(np.uint8)
            frames.append(img)

        mp4_path = Path("/tmp/mirage_flexavatar_360.mp4")
        mediapy.write_video(str(mp4_path), frames, fps=30)

        # 5方向の静的チェックPNG (0°, 60°, 90°, 180°, 300°)
        results: dict[str, bytes] = {
            "mirage_flexavatar_neutral.ply": ply_path.read_bytes(),
            "mirage_flexavatar_360.mp4": mp4_path.read_bytes(),
        }
        angle_specs = [
            ("view_000_front.png", 0),
            ("view_060_left60.png", 60),
            ("view_090_left90.png", 90),
            ("view_180_back.png", 180),
            ("view_300_right60.png", 300),
        ]
        for fname, deg in angle_specs:
            rad = np.deg2rad(deg)
            pose = Pose(pose_type=PoseType.CAM_2_WORLD)
            pose.set_translation(Vec3(float(np.sin(rad)), 0.0, float(np.cos(rad) - 0.05)))
            pose.look_at(Vec3(0, 0, -0.05), up=Vec3(0, 1, 0))
            cam = pose_to_rendercam(pose, intrinsics, resolution, resolution)
            ren = render_distwar(cam, gm, PipelineParams2(), bg)
            img = (ren["render"].clamp(0, 1).permute(1, 2, 0).detach().cpu().numpy() * 255).astype(np.uint8)
            png_path = Path(f"/tmp/{fname}")
            Image.fromarray(img).save(png_path)
            results[fname] = png_path.read_bytes()

        meta = {
            "subject": subject,
            "num_input_images": len(images),
            "fitting_steps": fitting_steps,
            "num_splats": int(len(xyz)),
            "sh_degree": int(gm.max_sh_degree),
            "bbox_min": xyz.min(0).round(5).tolist(),
            "bbox_max": xyz.max(0).round(5).tolist(),
            "expression_code_dim": int(neutral_ex.shape[-1]),
            "elapsed_sec": round(time.time() - t0, 1),
        }
        results["mirage_flexavatar_meta.json"] = json.dumps(meta, indent=2).encode("utf-8")

    print(f"[flexavatar] ALL DONE in {time.time() - t0:.1f}s!", flush=True)
    return results


@app.function(
    image=gpu_image,
    gpu="L40S",
    volumes={"/cache": flex_vol, "/exavatar_cache": exavatar_vol},
    timeout=900,
)
def export_flexavatar_morphs(
    images: list[tuple[str, bytes]],
    subject: str = "mirage_5v",
    avatar_code_name: str = "avatar_code_darkbg_back3_steps560.pt",
) -> dict[str, bytes]:
    import numpy as np
    import torch
    from PIL import Image
    from dreifus.camera import PoseType
    from dreifus.matrix import Intrinsics, Pose
    from dreifus.vector import Vec3
    from gaussian_splatting.arguments import PipelineParams2
    from gaussian_splatting.gaussian_renderer import render_distwar
    from gaussian_splatting.scene.cameras import pose_to_rendercam

    from flexavatar.config.dataset_config import SampleMetadata
    from flexavatar.data_adapter.example_data import create_example_batch
    from flexavatar.data_adapter.in_the_wild_data_adapter import InTheWildDataAdapter
    from flexavatar.model.flexavatar_preprocessor import FlexAvatarPreprocessor
    from flexavatar.model_manager.flexavatar_model_manager import FlexAvatarModelManager

    t0 = time.time()
    _setup_runtime_links()
    flex_root = Path("/opt/flexavatar")
    os.chdir(flex_root)

    input_dir = flex_root / "data" / "inputs" / "itw" / subject
    if input_dir.exists():
        shutil.rmtree(input_dir)
    input_dir.mkdir(parents=True, exist_ok=True)
    for fname, raw in images:
        (input_dir / fname).write_bytes(raw)

    work_cache = Path("/cache") / "work" / subject
    proc_dst = flex_root / "data" / "pixel3dmm_processing" / "processing" / "itw" / subject
    track_dst = flex_root / "data" / "pixel3dmm_processing" / "tracking" / "itw" / subject
    if proc_dst.exists():
        shutil.rmtree(proc_dst)
    if track_dst.exists():
        shutil.rmtree(track_dst)
    shutil.copytree(work_cache / "processing", proc_dst)
    shutil.copytree(work_cache / "tracking", track_dst)

    device = torch.device("cuda")
    model_manager = FlexAvatarModelManager("FLEX-1")
    dataset_config = model_manager.load_dataset_config()
    data_adapter = InTheWildDataAdapter(subject, expression_code_config=dataset_config.expression_code_config)
    batch = create_example_batch(data_adapter, subject, n_frames=-1).to(device)
    batch = FlexAvatarPreprocessor(dataset_config).process(batch)

    model = model_manager.load_checkpoint(900)
    model.to(device)
    model.eval()

    avatar_code_path = work_cache / avatar_code_name
    if not avatar_code_path.exists():
        raise FileNotFoundError(f"Cached avatar_code not found: {avatar_code_path}")
    avatar_code = torch.load(avatar_code_path, map_location=device)
    print(f"[morphs] Loaded {avatar_code_path}", flush=True)

    # ニュートラル表情コード（正面 image_0）
    neutral_np = data_adapter.load_expression_code(SampleMetadata(None, None, 0, None)).astype(np.float32)

    def make_jaw_6d_add(base_6d: np.ndarray, rad_x: float) -> np.ndarray:
        # PyTorch3D 公式の 6D 回転 (row-major R[:2, :]) で正確に X 軸下顎開き回転を合成
        from pytorch3d.transforms import matrix_to_rotation_6d, rotation_6d_to_matrix

        R_base = rotation_6d_to_matrix(torch.tensor(base_6d, dtype=torch.float32)[None])[0]
        c, s = float(np.cos(rad_x)), float(np.sin(rad_x))
        Rx = torch.tensor([[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]], dtype=torch.float32)
        R_new = R_base @ Rx
        return matrix_to_rotation_6d(R_new[None])[0].numpy().astype(np.float32)

    # NeRSemble 240 の実測表情（同梱済み）からも自然な笑顔・驚き・すぼめベクトルを参照可能
    def make_ex(mod_fn) -> np.ndarray:
        v = neutral_np.copy()
        mod_fn(v)
        return v

    # 8種のコア表情ターゲットを定義（FLAME exp[0:100], eyelids[112:114], jaw[120:126]）
    def mod_jaw_open(v: np.ndarray) -> None:
        v[120:126] = make_jaw_6d_add(v[120:126], 0.36)
        v[1] += 0.7

    def mod_mouth_funnel(v: np.ndarray) -> None:
        v[120:126] = make_jaw_6d_add(v[120:126], 0.18)
        v[2] += 2.2
        v[0] -= 0.5

    def mod_mouth_pucker(v: np.ndarray) -> None:
        v[2] += 2.6
        v[0] -= 1.0

    def mod_smile(v: np.ndarray) -> None:
        v[0] += 2.6
        v[3] += 1.0
        v[1] -= 0.4

    def mod_blink_l(v: np.ndarray) -> None:
        v[112] = max(float(v[112]), 0.0) + 1.65

    def mod_blink_r(v: np.ndarray) -> None:
        v[113] = max(float(v[113]), 0.0) + 1.65

    def mod_eye_wide(v: np.ndarray) -> None:
        v[112] = float(v[112]) - 0.35
        v[113] = float(v[113]) - 0.35
        v[1] += 1.8

    def mod_brow_up(v: np.ndarray) -> None:
        v[1] += 1.6
        v[4] += 1.4

    base_specs = {
        "jawOpen": make_ex(mod_jaw_open),
        "mouthFunnel": make_ex(mod_mouth_funnel),
        "mouthPucker": make_ex(mod_mouth_pucker),
        "smile": make_ex(mod_smile),
        "eyeBlinkLeft": make_ex(mod_blink_l),
        "eyeBlinkRight": make_ex(mod_blink_r),
        "eyeWide": make_ex(mod_eye_wide),
    }

    C0 = 0.28209479177387814

    def decode_gm(ex_np: np.ndarray):
        ex_t = torch.tensor(ex_np, device=device, dtype=torch.float32)[None, None]
        out = model.create_gaussian_models(
            batch.input_images,
            batch.features,
            batch.input_cam2worlds,
            batch.input_intrinsics,
            expression_codes=ex_t,
            dataset_ids=batch.dataset_ids,
            cached_internal_representations=avatar_code,
        )
        return out.gaussian_models[0][0]

    def extract_arrays(gm) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        xyz = gm.get_xyz.detach().cpu().numpy().astype(np.float32)
        dc = gm._features_dc.detach().cpu().numpy().reshape(-1, 3).astype(np.float32)
        rgb = np.clip(dc * C0 + 0.5, 0.0, 1.0)
        op = gm.get_opacity.detach().cpu().numpy().reshape(-1).astype(np.float32)
        return xyz, rgb, op

    with torch.no_grad():
        gm_base = decode_gm(neutral_np)
        base_xyz, base_rgb, base_op = extract_arrays(gm_base)
        print(f"[morphs] Base decoded: splats={len(base_xyz)}", flush=True)

        resolution = 512
        intr = Intrinsics(1500.0, 1500.0, 256.0, 256.0)
        bg = torch.tensor([0.04, 0.045, 0.06], device=device, dtype=torch.float32)
        pose = Pose(pose_type=PoseType.CAM_2_WORLD)
        pose.set_translation(Vec3(0.0, 0.0, 0.95))
        pose.look_at(Vec3(0.0, 0.0, -0.05), up=Vec3(0.0, 1.0, 0.0))
        cam = pose_to_rendercam(pose, intr, resolution, resolution)

        # ニュートラル基準画像（眉比較 2x2 用）
        ren_base = render_distwar(cam, gm_base, PipelineParams2(), bg)
        neutral_img = (ren_base["render"].clamp(0, 1).permute(1, 2, 0).detach().cpu().numpy() * 255).astype(np.uint8)

        # FLAME exp[0:30] を自動スキャンして「眉上げ / キリッ(眉ひそめ) / 困り眉」の最適ベクトルを算出
        inner_brow_m = (
            (base_xyz[:, 1] > 0.036) & (base_xyz[:, 1] < 0.058)
            & (base_xyz[:, 2] > 0.008) & (np.abs(base_xyz[:, 0]) >= 0.008) & (np.abs(base_xyz[:, 0]) <= 0.030)
            & (base_op > 0.12)
        )
        outer_brow_m = (
            (base_xyz[:, 1] > 0.036) & (base_xyz[:, 1] < 0.062)
            & (base_xyz[:, 2] > -0.005) & (np.abs(base_xyz[:, 0]) > 0.030) & (np.abs(base_xyz[:, 0]) <= 0.064)
            & (base_op > 0.12)
        )
        mouth_m = (
            (base_xyz[:, 1] > -0.068) & (base_xyz[:, 1] < -0.024)
            & (base_xyz[:, 2] > 0.005) & (np.abs(base_xyz[:, 0]) < 0.045)
            & (base_op > 0.12)
        )
        inner_sign_x = np.sign(base_xyz[inner_brow_m, 0])

        n_scan = 30
        probe_sigma = 2.5
        scores_raise = np.zeros(n_scan, dtype=np.float32)
        scores_furrow = np.zeros(n_scan, dtype=np.float32)
        scores_sad = np.zeros(n_scan, dtype=np.float32)
        for k in range(n_scan):
            v_p = neutral_np.copy()
            v_p[k] += probe_sigma
            p_xyz, _, _ = extract_arrays(decode_gm(v_p))
            d_p = p_xyz - base_xyz
            dy_in = float(d_p[inner_brow_m, 1].mean()) * 1000.0
            dy_out = float(d_p[outer_brow_m, 1].mean()) * 1000.0
            inward_dx = float((-inner_sign_x * d_p[inner_brow_m, 0]).mean()) * 1000.0
            mouth_move = float(np.linalg.norm(d_p[mouth_m], axis=1).mean()) * 1000.0
            penalty = 1.0 / (1.0 + 0.35 * mouth_move)
            scores_raise[k] = (dy_in + 0.9 * dy_out) * penalty
            scores_furrow[k] = (-(dy_in + 0.55 * dy_out) + 0.9 * inward_dx) * penalty
            scores_sad[k] = (1.25 * dy_in - 0.85 * dy_out + 0.35 * inward_dx) * penalty

        def build_brow_vec(scores: np.ndarray, l2_norm: float, max_abs: float = 2.6, top_k: int = 8) -> tuple[np.ndarray, list[tuple[int, float]]]:
            idx = np.argsort(np.abs(scores))[::-1][:top_k]
            w = np.zeros(n_scan, dtype=np.float32)
            w[idx] = scores[idx]
            norm = float(np.linalg.norm(w))
            if norm > 1e-6:
                w = np.clip(w * (l2_norm / norm), -max_abs, max_abs)
            v = neutral_np.copy()
            v[:n_scan] += w
            top_info = [(int(i), round(float(w[i]), 2)) for i in idx[:5]]
            return v, top_info

        brow_raise_ex, info_raise = build_brow_vec(scores_raise, l2_norm=4.2, max_abs=2.8)
        brow_furrow_ex, info_furrow = build_brow_vec(scores_furrow, l2_norm=4.0, max_abs=2.6)
        brow_sad_ex, info_sad = build_brow_vec(scores_sad, l2_norm=4.0, max_abs=2.6)
        print(f"[morphs] Auto-discovered FLAME brow PCs: raise={info_raise}, furrow={info_furrow}, sad={info_sad}", flush=True)

        specs = {
            **base_specs,
            "browInnerUp": brow_raise_ex,
            "browFurrow": brow_furrow_ex,
            "browSad": brow_sad_ex,
        }

        npz_dict: dict[str, np.ndarray] = {}
        preview_imgs: dict[str, np.ndarray] = {}
        brow_preview_imgs: dict[str, np.ndarray] = {"neutral": neutral_img}
        for name, ex_np in specs.items():
            gm_t = decode_gm(ex_np)
            t_xyz, t_rgb, t_op = extract_arrays(gm_t)
            d_xyz = (t_xyz - base_xyz).astype(np.float16)
            d_rgb = (t_rgb - base_rgb).astype(np.float16)
            d_op = (t_op - base_op).astype(np.float16)
            npz_dict[f"{name}_dxyz"] = d_xyz
            npz_dict[f"{name}_drgb"] = d_rgb
            npz_dict[f"{name}_dop"] = d_op
            max_mm = float(np.linalg.norm(t_xyz - base_xyz, axis=1).max() * 1000.0)
            brow_in_mm = float((t_xyz - base_xyz)[inner_brow_m, 1].mean() * 1000.0)
            brow_out_mm = float((t_xyz - base_xyz)[outer_brow_m, 1].mean() * 1000.0)
            print(
                f"[morphs] Target {name}: max_disp={max_mm:.2f} mm, brow_dy(in/out)={brow_in_mm:+.2f}/{brow_out_mm:+.2f} mm, "
                f"max_drgb={float(np.abs(t_rgb - base_rgb).max()):.3f}",
                flush=True,
            )
            if name in ("jawOpen", "smile", "eyeBlinkLeft", "eyeWide", "browInnerUp", "browFurrow", "browSad"):
                ren = render_distwar(cam, gm_t, PipelineParams2(), bg)
                img_u8 = (ren["render"].clamp(0, 1).permute(1, 2, 0).detach().cpu().numpy() * 255).astype(np.uint8)
                if name in ("jawOpen", "smile", "eyeBlinkLeft", "eyeWide"):
                    preview_imgs[name] = img_u8
                if name in ("browInnerUp", "browFurrow", "browSad"):
                    brow_preview_imgs[name] = img_u8

        # 2x2 表情目視チェック PNG (jawOpen / smile / wink / surprised)
        tiles = [preview_imgs[k] for k in ("jawOpen", "smile", "eyeBlinkLeft", "eyeWide")]
        grid = np.concatenate(
            [np.concatenate([tiles[0], tiles[1]], axis=1), np.concatenate([tiles[2], tiles[3]], axis=1)],
            axis=0,
        )
        grid_path = Path("/tmp/morphs_preview.png")
        Image.fromarray(grid).save(grid_path)

        # 2x2 眉表情チェック PNG (neutral / browInnerUp / browFurrow / browSad)
        b_tiles = [brow_preview_imgs[k] for k in ("neutral", "browInnerUp", "browFurrow", "browSad")]
        b_grid = np.concatenate(
            [np.concatenate([b_tiles[0], b_tiles[1]], axis=1), np.concatenate([b_tiles[2], b_tiles[3]], axis=1)],
            axis=0,
        )
        b_grid_path = Path("/tmp/brows_preview.png")
        Image.fromarray(b_grid).save(b_grid_path)

        npz_path = Path("/tmp/mirage_flexavatar_morphs_raw.npz")
        np.savez_compressed(npz_path, **npz_dict)

    print(f"[morphs] Exported {len(specs)} FLAME morphs in {time.time() - t0:.1f}s ({npz_path.stat().st_size / 1024 / 1024:.2f} MB)", flush=True)
    return {
        "mirage_flexavatar_morphs_raw.npz": npz_path.read_bytes(),
        "morphs_preview.png": grid_path.read_bytes(),
        "brows_preview.png": b_grid_path.read_bytes(),
    }


@app.local_entrypoint()
def main(
    input_dir: str = "character/flexavatar_input",
    out_dir: str = "character/flexavatar_preview",
    subject: str = "mirage_4v",
    fitting_steps: int = 450,
    skip_prepare: bool = False,
    force_retrack: bool = False,
    force_refit: bool = False,
    white_bg_inversion: bool = False,
    back_views_dir: str = "",
    export_morphs_only: bool = False,
    avatar_code_name: str = "avatar_code_darkbg_back3_steps560.pt",
) -> None:
    in_path = Path(input_dir)
    img_paths = sorted(p for p in in_path.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
    if not img_paths:
        raise FileNotFoundError(f"No input images found in {in_path}")
    print(f"[local] Found {len(img_paths)} input images: {[p.name for p in img_paths]}")

    if export_morphs_only:
        print(f"[local] Exporting 8 FLAME expression morphs from cached {avatar_code_name} on Modal L40S...")
        payload = [(p.name, p.read_bytes()) for p in img_paths]
        outputs = export_flexavatar_morphs.remote(
            images=payload,
            subject=subject,
            avatar_code_name=avatar_code_name,
        )
        out_path = Path(out_dir)
        out_path.mkdir(parents=True, exist_ok=True)
        for fname, raw in outputs.items():
            dst = out_path / fname
            dst.write_bytes(raw)
            print(f"[local] Saved {dst} ({len(raw) / 1024 / 1024:.2f} MB)")
        return

    back_payload: list[tuple[int, bytes]] | None = None
    if back_views_dir:
        bp = Path(back_views_dir)
        # ファイル名と circle_around_axis(120) フレーム番号の厳密対応
        frame_map = {"back_135.jpg": 105, "back_180.jpg": 0, "back_225.jpg": 15}
        back_payload = []
        for fname, fidx in frame_map.items():
            fp = bp / fname
            if fp.exists():
                back_payload.append((fidx, fp.read_bytes()))
                print(f"[local] Added back view: {fp.name} -> circle_frame={fidx}")

    if not skip_prepare:
        print("[local] Step 1/2: Preparing FlexAvatar weights on Modal CPU...")
        prepare_flexavatar_weights.remote()

    dark_bg = not white_bg_inversion
    print(
        f"[local] Step 2/2: Running FlexAvatar (FLEX-1) on Modal L40S "
        f"({fitting_steps} steps, dark_bg={dark_bg}, back_views={len(back_payload or [])})..."
    )
    payload = [(p.name, p.read_bytes()) for p in img_paths]
    outputs = run_flexavatar_pipeline.remote(
        images=payload,
        subject=subject,
        fitting_steps=fitting_steps,
        force_retrack=force_retrack,
        force_refit=force_refit,
        dark_bg_inversion=dark_bg,
        back_views=back_payload,
    )

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    for fname, raw in outputs.items():
        dst = out_path / fname
        dst.write_bytes(raw)
        print(f"[local] Saved {dst} ({len(raw) / 1024 / 1024:.2f} MB)")
