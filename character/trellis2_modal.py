"""Microsoft TRELLIS.2-4B を Modal (H100 / A100-80GB) でスポット実行し、
単一画像からフル PBR テクスチャ付き GLB を生成してローカルへ保存する。

実行例:
    uvx --with pydantic modal run character/trellis2_modal.py \
      --image mirage_concept_clean.png \
      --out mirage_trellis2.glb
"""

import os
from pathlib import Path

import modal

APP_NAME = "mirage-trellis2"
FLASH_ATTN_WHEEL = (
    "https://github.com/Dao-AILab/flash-attention/releases/download/v2.7.4.post1/"
    "flash_attn-2.7.4.post1%2Bcu12torch2.6cxx11abiFALSE-cp311-cp311-linux_x86_64.whl"
)

hf_cache = modal.Volume.from_name("mirage-trellis2-hf-cache", create_if_missing=True)

image = (
    modal.Image.from_registry("nvidia/cuda:12.4.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install(
        "git",
        "build-essential",
        "cmake",
        "ninja-build",
        "libjpeg-dev",
        "libgl1",
        "libglib2.0-0",
        "libegl1",
        "libgles2",
        "wget",
    )
    .env(
        {
            "CUDA_HOME": "/usr/local/cuda",
            "TORCH_CUDA_ARCH_LIST": "8.0;8.9;9.0",
            "MAX_JOBS": "8",
            "OPENCV_IO_ENABLE_OPENEXR": "1",
            "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
            "HF_HOME": "/cache/hf",
        }
    )
    .run_commands(
        "pip install --no-cache-dir torch==2.6.0 torchvision==0.21.0 --index-url https://download.pytorch.org/whl/cu124",
        f"pip install --no-cache-dir {FLASH_ATTN_WHEEL}",
        "pip install --no-cache-dir imageio imageio-ffmpeg tqdm easydict opencv-python-headless ninja trimesh transformers pandas lpips zstandard kornia timm pillow huggingface_hub rembg onnxruntime",
        "pip install --no-cache-dir git+https://github.com/EasternJournalist/utils3d.git@9a4eb15e4021b67b12c460c7057d642626897ec8",
    )
    .run_commands(
        "apt-get update && apt-get install -y --no-install-recommends clang && rm -rf /var/lib/apt/lists/*",
        "pip install --no-cache-dir wheel setuptools packaging cython",
        "git clone --recursive https://github.com/microsoft/TRELLIS.2.git /opt/TRELLIS.2",
        "git clone -b v0.4.0 https://github.com/NVlabs/nvdiffrast.git /tmp/nvdiffrast && pip install --no-cache-dir /tmp/nvdiffrast --no-build-isolation && rm -rf /tmp/nvdiffrast",
        "git clone -b renderutils https://github.com/JeffreyXiang/nvdiffrec.git /tmp/nvdiffrec && pip install --no-cache-dir /tmp/nvdiffrec --no-build-isolation && rm -rf /tmp/nvdiffrec",
        "git clone --recursive https://github.com/JeffreyXiang/CuMesh.git /tmp/CuMesh && pip install --no-cache-dir /tmp/CuMesh --no-build-isolation && rm -rf /tmp/CuMesh",
        "git clone --recursive https://github.com/JeffreyXiang/FlexGEMM.git /tmp/FlexGEMM && pip install --no-cache-dir /tmp/FlexGEMM --no-build-isolation && rm -rf /tmp/FlexGEMM",
        "pip install --no-cache-dir /opt/TRELLIS.2/o-voxel --no-build-isolation",
    )
)

app = modal.App(APP_NAME)


@app.function(
    image=image,
    gpu=["H100", "A100-80GB"],
    timeout=900,
    volumes={"/cache/hf": hf_cache},
)
def generate_glb(
    image_bytes: bytes,
    hf_token: str = "",
    seed: int = 42,
    decimation_target: int = 60000,
    texture_size: int = 2048,
    pipeline_type: str = "1536_cascade",
) -> bytes:
    import io
    import sys
    import tempfile
    import time

    if hf_token:
        os.environ["HF_TOKEN"] = hf_token
        os.environ["HUGGING_FACE_HUB_TOKEN"] = hf_token

    from PIL import Image
    import torch

    if "/opt/TRELLIS.2" not in sys.path:
        sys.path.insert(0, "/opt/TRELLIS.2")

    import o_voxel
    from trellis2.pipelines import Trellis2ImageTo3DPipeline
    from trellis2.pipelines.rembg import BiRefNet as _BiRefNetCls

    # briaai/RMBG-2.0 は Gated Repo のため、同一アーキテクチャのオープン版 ZhengPeng7/BiRefNet へ自動フォールバック
    _orig_birefnet_init = _BiRefNetCls.__init__

    def _patched_birefnet_init(self, model_name: str = "ZhengPeng7/BiRefNet"):
        if "briaai/RMBG-2.0" in model_name:
            model_name = "ZhengPeng7/BiRefNet"
        return _orig_birefnet_init(self, model_name=model_name)

    _BiRefNetCls.__init__ = _patched_birefnet_init

    t0 = time.time()
    print("[TRELLIS.2] GPU:", torch.cuda.get_device_name(0), flush=True)
    pipeline = Trellis2ImageTo3DPipeline.from_pretrained("microsoft/TRELLIS.2-4B")
    pipeline.cuda()
    if hasattr(pipeline, "rembg_model") and hasattr(pipeline.rembg_model, "model"):
        pipeline.rembg_model.model.float()
    if hasattr(pipeline, "image_cond_model") and hasattr(pipeline.image_cond_model, "model"):
        dm = pipeline.image_cond_model.model
        if not hasattr(dm, "layer"):
            def _extract_features_compat(img_tensor: torch.Tensor) -> torch.Tensor:
                img_tensor = img_tensor.to(dm.embeddings.patch_embeddings.weight.dtype)
                out = dm(pixel_values=img_tensor, output_hidden_states=True)
                hidden_states = out.hidden_states[-1]
                return torch.nn.functional.layer_norm(hidden_states, hidden_states.shape[-1:])

            pipeline.image_cond_model.extract_features = _extract_features_compat
    hf_cache.commit()
    print(f"[TRELLIS.2] Pipeline loaded in {time.time() - t0:.1f}s", flush=True)

    image = Image.open(io.BytesIO(image_bytes)).convert("RGBA")
    t1 = time.time()
    mesh = pipeline.run(image, seed=seed, pipeline_type=pipeline_type)[0]
    mesh.simplify(16777216)
    print(f"[TRELLIS.2] Inference done in {time.time() - t1:.1f}s (verts={len(mesh.vertices)}, faces={len(mesh.faces)})", flush=True)

    t2 = time.time()
    glb = o_voxel.postprocess.to_glb(
        vertices=mesh.vertices,
        faces=mesh.faces,
        attr_volume=mesh.attrs,
        coords=mesh.coords,
        attr_layout=mesh.layout,
        voxel_size=mesh.voxel_size,
        aabb=[[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]],
        decimation_target=decimation_target,
        texture_size=texture_size,
        remesh=True,
        remesh_band=1,
        remesh_project=0,
        verbose=True,
    )
    with tempfile.NamedTemporaryFile(suffix=".glb", delete=False) as tmp:
        out_path = tmp.name
    try:
        glb.export(out_path, extension_webp=True)
        data = Path(out_path).read_bytes()
    finally:
        if os.path.exists(out_path):
            os.remove(out_path)

    print(f"[TRELLIS.2] GLB exported in {time.time() - t2:.1f}s ({len(data) / 1024 / 1024:.2f} MB)", flush=True)
    return data


def _read_local_hf_token() -> str:
    token = os.environ.get("HF_TOKEN", "").strip()
    if token:
        return token
    env_local = Path("studio/.env.local")
    if env_local.exists():
        for line in env_local.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, _, v = s.partition("=")
            if k.strip() == "HF_TOKEN":
                return v.strip().strip('"').strip("'")
    hf_cache_tok = Path.home() / ".cache" / "huggingface" / "token"
    if hf_cache_tok.exists():
        return hf_cache_tok.read_text(encoding="utf-8").strip()
    return ""


@app.local_entrypoint()
def main(
    image: str = "mirage_concept_clean.png",
    out: str = "mirage_trellis2.glb",
    seed: int = 42,
    decimation_target: int = 60000,
    texture_size: int = 2048,
    pipeline_type: str = "1536_cascade",
) -> None:
    in_path = Path(image)
    if not in_path.exists():
        raise FileNotFoundError(f"Input image not found: {in_path}")
    hf_token = _read_local_hf_token()
    if not hf_token:
        raise RuntimeError(
            "HF_TOKEN is required for facebook/dinov3-vitl16-pretrain-lvd1689m. "
            "Set HF_TOKEN in studio/.env.local or environment."
        )
    print(f"Uploading {in_path} ({in_path.stat().st_size / 1024:.1f} KB) to Modal TRELLIS.2-4B...")
    glb_bytes = generate_glb.remote(
        in_path.read_bytes(),
        hf_token=hf_token,
        seed=seed,
        decimation_target=decimation_target,
        texture_size=texture_size,
        pipeline_type=pipeline_type,
    )
    out_path = Path(out)
    out_path.write_bytes(glb_bytes)
    print(f"Saved: {out_path.resolve()} ({len(glb_bytes) / 1024 / 1024:.2f} MB)")
