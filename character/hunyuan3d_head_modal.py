"""Tencent Hunyuan3D-2 (ShapeGen + Paint) を Modal GPU でスポット実行し、
コンセプト顔画像 (mirage_head_input.png) から滑らかな 3D 顔メッシュ＋高精細テクスチャ GLB を生成する。

実行例:
    uvx --with pydantic modal run character/hunyuan3d_head_modal.py \
      --image mirage_head_input.png \
      --out mirage_head_hy3d.glb
"""

import os
from pathlib import Path

import modal

APP_NAME = "mirage-hunyuan3d"
hf_cache = modal.Volume.from_name("mirage-hunyuan3d-hf-cache", create_if_missing=True)

image = (
    modal.Image.from_registry("nvidia/cuda:12.4.1-devel-ubuntu22.04", add_python="3.11")
    .apt_install(
        "git",
        "build-essential",
        "cmake",
        "ninja-build",
        "libgl1",
        "libglib2.0-0",
        "libgomp1",
        "wget",
    )
    .env(
        {
            "CUDA_HOME": "/usr/local/cuda",
            "TORCH_CUDA_ARCH_LIST": "8.0;8.9;9.0",
            "MAX_JOBS": "8",
            "HF_HOME": "/cache/hf",
            "HY3DGEN_MODELS": "/cache/hf/hy3dgen",
        }
    )
    .run_commands(
        "pip install --no-cache-dir torch==2.5.1 torchvision==0.20.1 --index-url https://download.pytorch.org/whl/cu124",
        "pip install --no-cache-dir wheel setuptools packaging cython pybind11",
        "git clone --depth 1 https://github.com/Tencent/Hunyuan3D-2.git /opt/Hunyuan3D-2",
        "pip install --no-cache-dir -r /opt/Hunyuan3D-2/requirements.txt",
        "pip install --no-cache-dir -e /opt/Hunyuan3D-2",
    )
    .run_commands(
        "apt-get update && apt-get install -y --no-install-recommends clang && rm -rf /var/lib/apt/lists/*",
        "cd /opt/Hunyuan3D-2/hy3dgen/texgen/custom_rasterizer && pip install --no-cache-dir . --no-build-isolation",
    )
    .run_commands(
        "cd /opt/Hunyuan3D-2/hy3dgen/texgen/differentiable_renderer && python setup.py install",
    )
    .run_commands(
        "pip install --no-cache-dir transformers==4.48.3 diffusers==0.32.2",
    )
)

app = modal.App(APP_NAME)


@app.function(
    image=image,
    gpu=["H100", "A100-80GB", "L40S"],
    timeout=900,
    volumes={"/cache/hf": hf_cache},
)
def generate_head_glb(
    image_bytes: bytes,
    seed: int = 42,
    steps: int = 50,
    octree_resolution: int = 256,
) -> bytes:
    import io
    import sys
    import tempfile
    import time

    from PIL import Image
    import torch

    if "/opt/Hunyuan3D-2" not in sys.path:
        sys.path.insert(0, "/opt/Hunyuan3D-2")

    from hy3dgen.rembg import BackgroundRemover
    from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline
    from hy3dgen.texgen import Hunyuan3DPaintPipeline

    t0 = time.time()
    img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    rembg = BackgroundRemover()
    img_rgba = rembg(img)
    print(f"[hy3d] background removed in {time.time() - t0:.1f}s, size={img_rgba.size}", flush=True)

    t1 = time.time()
    print("[hy3d] loading Hunyuan3DDiTFlowMatchingPipeline...", flush=True)
    pipe_shape = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(
        "tencent/Hunyuan3D-2",
        subfolder="hunyuan3d-dit-v2-0",
        use_safetensors=True,
        device="cuda",
    )
    mesh = pipe_shape(
        image=img_rgba,
        num_inference_steps=steps,
        octree_resolution=octree_resolution,
        num_chunks=20000,
        generator=torch.manual_seed(seed),
        output_type="trimesh",
    )[0]
    # pymeshlab を使わず trimesh ネイティブで最大連結成分（頭部本体）のみ残して浮遊ゴミを除去
    parts = mesh.split(only_watertight=False)
    if parts:
        mesh = max(parts, key=lambda m: len(m.faces))
    print(
        f"[hy3d] shape generated in {time.time() - t1:.1f}s "
        f"(verts={len(mesh.vertices)}, faces={len(mesh.faces)})",
        flush=True,
    )
    del pipe_shape
    torch.cuda.empty_cache()

    t2 = time.time()
    print("[hy3d] loading Hunyuan3DPaintPipeline...", flush=True)
    pipe_tex = Hunyuan3DPaintPipeline.from_pretrained(
        "tencent/Hunyuan3D-2",
        subfolder="hunyuan3d-paint-v2-0",
    )
    textured_mesh = pipe_tex(mesh, image=img_rgba)
    print(f"[hy3d] texture painted in {time.time() - t2:.1f}s", flush=True)

    with tempfile.TemporaryDirectory() as tmp:
        out_path = os.path.join(tmp, "head.glb")
        textured_mesh.export(out_path)
        data = Path(out_path).read_bytes()

    hf_cache.commit()
    print(f"[hy3d] total={time.time() - t0:.1f}s, glb={len(data) / 1024 / 1024:.2f} MB", flush=True)
    return data


@app.local_entrypoint()
def main(
    image: str = "mirage_head_input.png",
    out: str = "mirage_head_hy3d.glb",
    seed: int = 42,
    steps: int = 50,
    octree_resolution: int = 256,
):
    img_path = Path(image)
    if not img_path.exists():
        raise FileNotFoundError(f"Image not found: {img_path}")
    print(f"Uploading {img_path} to Modal Hunyuan3D-2 (seed={seed}, steps={steps}, octree={octree_resolution})...")
    glb_bytes = generate_head_glb.remote(
        image_bytes=img_path.read_bytes(),
        seed=seed,
        steps=steps,
        octree_resolution=octree_resolution,
    )
    out_path = Path(out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(glb_bytes)
    print(f"Saved: {out_path.resolve()} ({len(glb_bytes) / 1024 / 1024:.2f} MB)")
