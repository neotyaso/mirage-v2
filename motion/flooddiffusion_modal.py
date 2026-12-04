"""FloodDiffusion を Modal で動かし、22関節のモーションを返す。

    uvx --with pydantic modal deploy motion/flooddiffusion_modal.py

- モデル: https://huggingface.co/AlayaLab/FloodDiffusion (Apache-2.0, 113M + UMT5-XXL)
- 出力: `{duration, tracks}`（VRM 正規化ボーン。先生の server/retarget.py と同じ形式）
- `NEXT_PUBLIC_MOTION_URL` でクライアントが叩く

注意:
- flash-attn はビルド済みホイール（torch2.6 / cu12 / cp311）を使う
- UMT5-XXL のテキストエンコーダを含むのでイメージが大きい。16GB+ VRAM 推奨
"""

import time

import modal

APP_NAME = "mirage-flooddiffusion"
HF_REPO = "AlayaLab/FloodDiffusion"  # フル版（113M + UMT5-XXL）。Tiny は AlayaLab/FloodDiffusionTiny
FPS = 20

# flash-attn はビルドに時間がかかるので、torch 2.6 / cu12 / cp311 のビルド済みホイールを使う。
# torch 2.5 では transformers が pickle 重みのロードを拒否する（CVE-2025-32434）。
FLASH_ATTN_WHEEL = (
    "https://github.com/Dao-AILab/flash-attention/releases/download/v2.7.4.post1/"
    "flash_attn-2.7.4.post1%2Bcu12torch2.6cxx11abiFALSE-cp311-cp311-linux_x86_64.whl"
)

image = (
    modal.Image.debian_slim(python_version="3.11")
    .add_local_file("motion/retarget.py", remote_path="/root/retarget.py", copy=True)
    .pip_install(
        "torch==2.6.0",
        "transformers>=4.40,<5",
        "diffusers",
        "lightning",
        "omegaconf",
        "ftfy",
        "numpy",
        "huggingface_hub",
        "fastapi[standard]",
        "pydantic>=2",
    )
    .pip_install(FLASH_ATTN_WHEEL)
    .run_commands(
        "python -c \"import torch, transformers, flash_attn; print('torch', torch.__version__, 'transformers', transformers.__version__, 'flash', flash_attn.__version__)\""
    )
    .run_commands(f"python -c \"from huggingface_hub import snapshot_download; snapshot_download('{HF_REPO}')\"")
)

app = modal.App(APP_NAME)

# ストリーミング生成で内部状態を持つモデル。展示中は min_containers=1 にして
# コールドスタートを避ける（課金は動いている間ずっと）。
GPU = "A10G"
# これより動きが小さい結果は「失敗」とみなして作り直す（腰の回転の変化量）
MIN_ENERGY = 0.05
KEEP_WARM = 0

_MODEL = None


def motion_energy(motion: dict) -> float:
    """腰の回転が最初のフレームからどれだけ動いたか（0=静止）。"""
    rotation = motion["tracks"]["hips"]["rotation"]["values"]
    first = rotation[:4]
    total = 0.0
    count = 0
    for i in range(4, len(rotation), 4):
        for k in range(4):
            total += abs(rotation[i + k] - first[k])
        count += 1
    return total / max(count, 1)


def _load():
    global _MODEL
    if _MODEL is None:
        from transformers import AutoModel

        _MODEL = AutoModel.from_pretrained(HF_REPO, trust_remote_code=True)
    return _MODEL


@app.function(image=image, gpu=GPU, timeout=600, scaledown_window=300, min_containers=KEEP_WARM)
def generate(text: str, seconds: float = 2.0, smoothing: float = 1.0) -> dict:
    started = time.time()
    model = _load()
    # length は潜在トークン数。出力フレーム ≒ length * 4（20fps）
    length = max(10, round(seconds * FPS / 4))
    import numpy as np
    import torch

    from retarget import to_motion_data

    # 生成は確率的で、まれに「ほぼ動かない」結果が出る。小さければ別シードで作り直す。
    best = None
    best_joints = None
    best_score = -1.0
    attempts = 0
    with torch.inference_mode():
        while attempts < 3:
            attempts += 1
            torch.manual_seed(attempts)
            out = model(text, length=length, output_joints=True, smoothing_alpha=smoothing)
            while hasattr(out, "dim") and out.dim() > 3:
                out = out[0]
            joints = out.detach().cpu().numpy() if hasattr(out, "detach") else np.asarray(out)
            motion = to_motion_data(joints)
            score = motion_energy(motion)
            if score > best_score:
                best, best_score, best_joints = motion, score, joints
            if score >= MIN_ENERGY:
                break

    # Mixamo 用（クライアント側で 22関節から回転へ変換する）にも同じ結果を返す
    best["positions"] = best_joints.round(4).tolist()
    best["fps"] = FPS
    best["elapsed"] = round(time.time() - started, 2)
    best["provider"] = "flooddiffusion"
    best["attempts"] = attempts
    best["energy"] = round(best_score, 4)
    return best



@app.function(image=image, scaledown_window=300, min_containers=KEEP_WARM)
@modal.asgi_app()
def api():
    from fastapi import FastAPI
    from fastapi.middleware.cors import CORSMiddleware
    from pydantic import BaseModel, Field

    web_app = FastAPI()
    web_app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    class Request(BaseModel):
        text: str = Field(default="a person dancing", min_length=1, max_length=300)
        seconds: float = 2.0
        smoothing: float = 1.0
        format: str = "joints"

    @web_app.get("/health")
    def health() -> dict:
        return {"ok": True}

    @web_app.post("/generate")
    def generate_endpoint(req: Request) -> dict:
        return generate.remote(req.text, req.seconds, req.smoothing)

    return web_app


@app.local_entrypoint()
def main(text: str = "a person dancing", seconds: float = 2.0) -> None:
    out = generate.remote(text, seconds)
    print(out["provider"], "duration", out["duration"], "tracks", len(out["tracks"]), "elapsed", out["elapsed"])
