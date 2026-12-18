"""GVHMR (SIGGRAPH Asia 2024 / World-Grounded Human Motion Recovery) を Modal (L4 / A10G GPU) で
全モデル VRAM 常駐インメモリ推論し、VRM 正規化ボーン JSON を高速に返す専用ワーカー。

デプロイ:
    uvx --with pydantic modal deploy motion/gvhmr_worker_modal.py

特徴:
- 動画全体を時系列 Transformer（GVHMR）＋世界座標（重力軸）で一括推定するため、
  単フレーム推定（NLF等）特有のガタつきや足滑りが原理的に劇的に少なく、ダンスのキレと滑らかさを両立
- 固定カメラモード（static_cam=True）で重い DPVO SLAM を完全スキップし、全モデルを @modal.enter() で
  GPU VRAM に常駐させてチャンク毎の高速推論を実現
- 既存の pose_worker_modal.py と完全互換の FastAPI エンドポイント（/health, /warmup, /extract_pose）
"""

import math
import os
import sys
import tempfile
import time
from pathlib import Path

import modal

APP_NAME = "mirage-gvhmr-worker"
GPU = ["L4", "A10G"]  # L4 ($0.80/h) 最優先、L4 枯渇時のみ A10G で空き待ち停止を防止
KEEP_WARM = 0  # 通常時は 0（アイドル課金 $0）。デモ本番のみ 1〜3 にする
GVHMR_DIR = "/root/GVHMR"
CKPT_DIR = f"{GVHMR_DIR}/inputs/checkpoints"
HAMER_DIR = "/root/hamer"
HAMER_CKPT_DIR = f"{CKPT_DIR}/hamer"
LOCAL_SMPLX_NPZ = "/Users/apple/mirage-v2/motion/body_models/smplx/SMPLX_NEUTRAL.npz"

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "libgomp1", "build-essential")
    .pip_install(
        "torch==2.3.0",
        "torchvision==0.18.0",
        extra_index_url="https://download.pytorch.org/whl/cu121",
    )
    .pip_install(
        "pytorch3d==0.7.5+pt2.3.0cu121",
        extra_index_url="https://miropsota.github.io/torch_packages_builder",
    )
    .uv_pip_install(
        "numpy==1.26.4",
        "scipy",
        "timm==0.9.12",
        "lightning==2.3.0",
        "hydra-core==1.3.2",
        "hydra-zen",
        "hydra_colorlog",
        "rich",
        "opencv-python-headless",
        "scikit-image",
        "termcolor",
        "einops",
        "imageio==2.34.1",
        "av==13.0.0",
        "joblib",
        "trimesh",
        "smplx",
        "ultralytics==8.2.42",
        "lapx",
        "tqdm",
        "huggingface_hub",
        "fastapi[standard]",
        "python-multipart",
    )
    .run_commands(
        f"git clone --depth 1 https://github.com/zju3dv/GVHMR.git {GVHMR_DIR}",
        f"cd {GVHMR_DIR} && pip install --no-deps -e .",
    )
    .run_commands(
        "python -c \""
        "from huggingface_hub import hf_hub_download; "
        "files = ["
        "'gvhmr/gvhmr_siga24_release.ckpt', "
        "'hmr2/epoch=10-step=25000.ckpt', "
        "'vitpose/vitpose-h-multi-coco.pth', "
        "'yolo/yolov8x.pt'"
        "]; "
        f"[hf_hub_download('ryanrudes/gvhmr', f, local_dir='{CKPT_DIR}') for f in files]"
        "\""
    )
    .uv_pip_install(
        "ffmpeg-python",
        "imageio-ffmpeg",
        "yacs",
        "matplotlib",
        "easydict",
        "pycolmap",
        "loguru",
        "scikit-learn",
        "numpy==1.26.4",
    )
    .add_local_file(
        LOCAL_SMPLX_NPZ,
        f"{CKPT_DIR}/body_models/smplx/SMPLX_NEUTRAL.npz",
        copy=True,
    )
    .run_commands(
        f"sed -i '/^from turtle import forward/d' {GVHMR_DIR}/hmr4d/utils/body_model/body_model.py",
        "python -c \"import site, pathlib; (pathlib.Path(site.getsitepackages()[0]) / 'wis3d.py').write_text('class Wis3D:\\n    pass\\n')\"",
        f"cd {GVHMR_DIR} && python -c \""
        "import hydra; "
        "from hydra import compose, initialize_config_module; "
        "from hmr4d.configs import register_store_gvhmr; "
        "from hmr4d.model.gvhmr.gvhmr_pl_demo import DemoPL; "
        "from hmr4d.utils.preproc import Extractor, Tracker, VitPoseExtractor; "
        "from hmr4d.utils.smplx_utils import make_smplx; "
        "from hmr4d.utils.geo.hmr_cam import estimate_K, get_bbx_xys_from_xyxy; "
        "from hmr4d.utils.geo_transform import compute_cam_angvel; "
        "from hmr4d.utils.net_utils import detach_to_cpu, to_cuda; "
        "from hmr4d.utils.video_io_utils import get_video_lwh; "
        "initialize_config_module(version_base='1.3', config_module='hmr4d.configs').__enter__(); "
        "register_store_gvhmr(); "
        "cfg = compose(config_name='demo', overrides=['video_name=warmup', 'static_cam=True']); "
        "m = hydra.utils.instantiate(cfg.model, _recursive_=False); "
        "smplx = make_smplx('supermotion'); "
        "print('GVHMR FULL INIT OK:', type(m).__name__, type(smplx).__name__)\"",
    )
    .run_commands(
        f"git clone --depth 1 https://github.com/geopavlakos/hamer.git {HAMER_DIR}",
        f"printf '# lightweight inference only\\n' > {HAMER_DIR}/hamer/models/__init__.py",
        f"printf '# lightweight inference only\\n' > {HAMER_DIR}/hamer/utils/__init__.py",
        "python -c \""
        "from huggingface_hub import hf_hub_download; "
        f"hf_hub_download('Leo-TX/hamer', 'hamer.ckpt', local_dir='{HAMER_CKPT_DIR}'); "
        f"hf_hub_download('Leo-TX/hamer', 'mano_mean_params.npz', local_dir='{HAMER_CKPT_DIR}'); "
        f"hf_hub_download('Leo-TX/hamer', 'model_config.yaml', local_dir='{HAMER_CKPT_DIR}'); "
        f"hf_hub_download('rolpotamias/WiLoR', 'pretrained_models/detector.pt', repo_type='space', local_dir='{HAMER_CKPT_DIR}'); "
        "\"",
        f"python -c \""
        f"import sys, torch; sys.path.insert(0, '{HAMER_DIR}'); "
        "from yacs.config import CfgNode; "
        "from ultralytics import YOLO; "
        "from hamer.models.backbones import create_backbone; "
        "from hamer.models.heads import build_mano_head; "
        f"cfg = CfgNode.load_cfg(open('{HAMER_CKPT_DIR}/model_config.yaml')); "
        "cfg.defrost(); "
        f"cfg.MANO.MEAN_PARAMS = '{HAMER_CKPT_DIR}/mano_mean_params.npz'; "
        "cfg.MODEL.BACKBONE.PRETRAINED_WEIGHTS = None; "
        "cfg.freeze(); "
        "bb = create_backbone(cfg); "
        "mh = build_mano_head(cfg); "
        f"sd = torch.load('{HAMER_CKPT_DIR}/hamer.ckpt', map_location='cpu')['state_dict']; "
        "bb.load_state_dict({k[9:]: v for k, v in sd.items() if k.startswith('backbone.')}, strict=True); "
        "mh.load_state_dict({k[10:]: v for k, v in sd.items() if k.startswith('mano_head.')}, strict=True); "
        "bb.eval(); mh.eval(); torch.set_grad_enabled(False); "
        "x = torch.zeros(1, 3, 256, 256); "
        "p, _, _ = mh(bb(x[:, :, :, 32:-32])); "
        "assert tuple(p['hand_pose'].shape) == (1, 15, 3, 3), p['hand_pose'].shape; "
        f"det = YOLO('{HAMER_CKPT_DIR}/pretrained_models/detector.pt'); "
        "print('HAMER + HAND DETECTOR OK:', tuple(p['hand_pose'].shape), det.names)\"",
    )
)

app = modal.App(APP_NAME)

SMPL_TO_VRM = [
    (0, "hips"), (1, "leftUpperLeg"), (2, "rightUpperLeg"), (3, "spine"),
    (4, "leftLowerLeg"), (5, "rightLowerLeg"), (6, "chest"),
    (7, "leftFoot"), (8, "rightFoot"), (9, "upperChest"),
    (10, "leftToes"), (11, "rightToes"), (12, "neck"),
    (13, "leftShoulder"), (14, "rightShoulder"), (15, "head"),
    (16, "leftUpperArm"), (17, "rightUpperArm"),
    (18, "leftLowerArm"), (19, "rightLowerArm"),
    (20, "leftHand"), (21, "rightHand"),
]

# MANO / SMPL-X の 15 指関節順（Pinky=6..8 が Ring=9..11 より前）→ VRM ボーン名サフィックス
MANO_TO_VRM_FINGER = [
    "IndexProximal", "IndexIntermediate", "IndexDistal",       # 0, 1, 2
    "MiddleProximal", "MiddleIntermediate", "MiddleDistal",    # 3, 4, 5
    "LittleProximal", "LittleIntermediate", "LittleDistal",    # 6, 7, 8 (MANO Pinky)
    "RingProximal", "RingIntermediate", "RingDistal",          # 9, 10, 11 (MANO Ring)
    "ThumbMetacarpal", "ThumbProximal", "ThumbDistal",         # 12, 13, 14
]

_HAMER_MEAN_255 = (0.485 * 255.0, 0.456 * 255.0, 0.406 * 255.0)
_HAMER_STD_255 = (0.229 * 255.0, 0.224 * 255.0, 0.225 * 255.0)

# MANO 右手静止骨格における各指の純粋屈曲ヒンジ軸（SMPLX_NEUTRAL.npz から厳密算出）
# Index(0), Middle(1), Pinky(2), Ring(3)
_MANO_FINGER_HINGE_R = (
    (0.095, 0.0, 0.995),
    (-0.131, 0.0, 0.991),
    (-0.613, 0.0, 0.790),
    (-0.184, 0.0, 0.983),
)


def _aa_to_quat(aa):
    import numpy as np

    angle = np.linalg.norm(aa, axis=-1, keepdims=True)
    half = angle * 0.5
    scale = np.where(angle > 1e-8, np.sin(half) / np.maximum(angle, 1e-8), 0.5)
    return np.concatenate([aa * scale, np.cos(half)], axis=-1)


def _quat_mul(q1, q2):
    """[qx, qy, qz, qw] 形式のクォータニオン積。"""
    import numpy as np

    x1, y1, z1, w1 = q1[..., 0], q1[..., 1], q1[..., 2], q1[..., 3]
    x2, y2, z2, w2 = q2[..., 0], q2[..., 1], q2[..., 2], q2[..., 3]
    return np.stack([
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    ], axis=-1)


def _euler_xyz_to_quat(rx, ry, rz):
    import numpy as np

    cx, sx = np.cos(rx * 0.5), np.sin(rx * 0.5)
    cy, sy = np.cos(ry * 0.5), np.sin(ry * 0.5)
    cz, sz = np.cos(rz * 0.5), np.sin(rz * 0.5)
    qx = sx * cy * cz + cx * sy * sz
    qy = cx * sy * cz - sx * cy * sz
    qz = cx * cy * sz + sx * sy * cz
    qw = cx * cy * cz - sx * sy * sz
    q = np.stack([qx, qy, qz, qw], axis=-1)
    return q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-8)


def _make_relaxed_finger_tracks(times, out_n: int) -> dict:
    """手先が棒立ちの硬いパーにならないよう、自然な脱力ダンサーカーブの指 30 トラックを添える。"""
    import numpy as np

    round4 = lambda a: np.round(a, 4).reshape(-1).tolist()
    d = math.radians
    tracks = {}
    for is_left in (True, False):
        side = "left" if is_left else "right"
        z_sign = -1.0 if is_left else 1.0
        y_sign = 1.0 if is_left else -1.0
        z0 = np.zeros(out_n, dtype=np.float64)

        q_t1 = _euler_xyz_to_quat(np.full(out_n, d(10)), np.full(out_n, y_sign * d(12)), np.full(out_n, y_sign * d(6)))
        q_t2 = _euler_xyz_to_quat(np.full(out_n, d(10)), np.full(out_n, y_sign * d(12)), np.full(out_n, y_sign * d(6)))
        q_t3 = _euler_xyz_to_quat(np.full(out_n, d(6)), np.full(out_n, y_sign * d(8)), np.full(out_n, y_sign * d(4)))
        tracks[f"{side}ThumbMetacarpal"] = {"rotation": {"times": times, "values": round4(q_t1)}}
        tracks[f"{side}ThumbProximal"] = {"rotation": {"times": times, "values": round4(q_t2)}}
        tracks[f"{side}ThumbDistal"] = {"rotation": {"times": times, "values": round4(q_t3)}}

        for fname, f1, sp, f2, f3 in (
            ("Index", 24, 3, 38, 20),
            ("Middle", 30, 0, 43, 23),
            ("Ring", 35, -2, 46, 25),
            ("Little", 40, -5, 48, 26),
        ):
            q_p = _euler_xyz_to_quat(z0, np.full(out_n, -y_sign * d(sp)), np.full(out_n, z_sign * d(f1)))
            q_i = _euler_xyz_to_quat(z0, z0, np.full(out_n, z_sign * d(f2)))
            q_d = _euler_xyz_to_quat(z0, z0, np.full(out_n, z_sign * d(f3)))
            tracks[f"{side}{fname}Proximal"] = {"rotation": {"times": times, "values": round4(q_p)}}
            tracks[f"{side}{fname}Intermediate"] = {"rotation": {"times": times, "values": round4(q_i)}}
            tracks[f"{side}{fname}Distal"] = {"rotation": {"times": times, "values": round4(q_d)}}
    return tracks


def _clamp_quat_step(q, max_deg: float = 28.0):
    """ボカシ映像等で起きる 1 フレーム IK 反転スパイクだけを抑え、ダンス本来のキレ（28°/f = 840°/s）は維持する。"""
    import numpy as np

    max_rad = math.radians(max_deg)
    out = q.copy()
    for t in range(1, len(out)):
        q0 = out[t - 1]
        q1 = out[t]
        if np.dot(q0, q1) < 0:
            q1 = -q1
        dot = float(np.clip(np.dot(q0, q1), -1.0, 1.0))
        ang = 2.0 * math.acos(dot)
        if ang > max_rad and ang > 1e-6:
            frac = max_rad / ang
            q1 = q0 * (1.0 - frac) + q1 * frac
            q1 = q1 / max(float(np.linalg.norm(q1)), 1e-8)
        out[t] = q1
    return out


def _stabilize_1d(x, sigma_t: float = 2.8, sigma_r: float = 0.28, radius: int = 5, deadband: float = 0.055):
    """単フレーム推定特有の細かい 5Hz 振動・1フレーム誤検出を完全に消しつつ、
    大きな開閉エッジ（パー⇔グー等）は遅延ゼロでシャープに残すゼロ位相フィルタ。
    """
    import numpy as np
    from scipy.signal import medfilt, savgol_filter

    n = len(x)
    if n < 5:
        return x.copy()
    y = medfilt(x, kernel_size=3)
    r = min(radius, max(1, (n - 1) // 2))
    dt = np.arange(-r, r + 1, dtype=np.float64)
    wt = np.exp(-0.5 * (dt / sigma_t) ** 2)
    for _ in range(2):
        out = np.empty_like(y)
        ypad = np.pad(y, r, mode="edge")
        for i in range(n):
            w_slice = ypad[i : i + 2 * r + 1]
            wr = np.exp(-0.5 * ((w_slice - y[i]) / sigma_r) ** 2)
            w = wt * wr
            out[i] = np.sum(w * w_slice) / max(float(np.sum(w)), 1e-8)
        y = out

    def _pass_lock(arr):
        res = arr.copy()
        for i in range(1, len(res)):
            diff = abs(float(arr[i] - res[i - 1]))
            alpha = min(1.0, max(0.06, (diff - deadband * 0.45) / max(deadband * 2.0, 1e-6)))
            res[i] = res[i - 1] + alpha * (arr[i] - res[i - 1])
        return res

    y = 0.5 * (_pass_lock(y) + _pass_lock(y[::-1])[::-1])
    win = min(7, n if n % 2 == 1 else n - 1)
    if win >= 5:
        y = savgol_filter(y, window_length=win, polyorder=2)
    return y


def _load_hamer_inference_modules():
    """HaMeR の ViT バックボーン＋MANO Transformer Decoder Head のみを厳密ロードする（MANO_RIGHT.pkl 不要）。"""
    import torch
    from yacs.config import CfgNode

    if HAMER_DIR not in sys.path:
        sys.path.insert(0, HAMER_DIR)
    from hamer.models.backbones import create_backbone
    from hamer.models.heads import build_mano_head

    with open(f"{HAMER_CKPT_DIR}/model_config.yaml", "r", encoding="utf-8") as f:
        cfg = CfgNode.load_cfg(f)
    cfg.defrost()
    cfg.MANO.MEAN_PARAMS = f"{HAMER_CKPT_DIR}/mano_mean_params.npz"
    cfg.MODEL.BACKBONE.PRETRAINED_WEIGHTS = None
    cfg.freeze()

    backbone = create_backbone(cfg)
    mano_head = build_mano_head(cfg)
    import gc

    ckpt = torch.load(f"{HAMER_CKPT_DIR}/hamer.ckpt", map_location="cpu")
    sd = ckpt["state_dict"]
    backbone.load_state_dict({k[9:]: v for k, v in sd.items() if k.startswith("backbone.")}, strict=True)
    mano_head.load_state_dict({k[10:]: v for k, v in sd.items() if k.startswith("mano_head.")}, strict=True)
    del ckpt, sd
    backbone.eval()
    backbone.cuda()
    mano_head.eval()
    mano_head.cuda()
    gc.collect()
    return backbone, mano_head


def _crop_hand_patch_rgb(img_rgb, cx: float, cy: float, box_size: float, flip_x: bool, out_size: int = 256):
    """720p RGB フレームから指定中心・正方形サイズの手領域を 256x256 へ切り出し、HaMeR 正規化テンソル (3, H, W) を返す。"""
    import cv2
    import numpy as np

    s = float(out_size) / max(float(box_size), 1.0)
    M = np.array(
        [
            [s, 0.0, out_size * 0.5 - cx * s],
            [0.0, s, out_size * 0.5 - cy * s],
        ],
        dtype=np.float32,
    )
    patch = cv2.warpAffine(
        img_rgb,
        M,
        (out_size, out_size),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0, 0, 0),
    )
    if flip_x:
        patch = patch[:, ::-1, :]
    arr = patch.astype(np.float32)
    mean = np.asarray(_HAMER_MEAN_255, dtype=np.float32).reshape(1, 1, 3)
    std = np.asarray(_HAMER_STD_255, dtype=np.float32).reshape(1, 1, 3)
    arr = (arr - mean) / std
    return np.ascontiguousarray(np.transpose(arr, (2, 0, 1)))


def _extract_hands_hamer(
    hand_detector,
    hamer_backbone,
    hamer_head,
    imgs_full,
    imgs_ds,
    kp2d_np,
    bbx_xyxy_np,
    full_w: int,
    full_h: int,
    stride: int = 3,
    batch_size: int = 64,
) -> dict:
    """720p フレームから ViTPose 手首＋WiLoR 手検出器（左右クラス＆ブラー減衰付き）で両手をクロップし、
    HaMeR FP16 バッチ推論で左右 15 関節の MANO 右手基準 axis-angle 列を抽出する。
    """
    import numpy as np
    import torch
    from scipy.spatial.transform import Rotation

    n_frames = len(imgs_full)
    sample_idx = np.arange(0, n_frames, stride, dtype=np.int64)
    n_s = len(sample_idx)

    # 1. WiLoR の軽量 YOLOv8 手検出器を縮小フレーム上で一括 FP16 実行
    ds_h, ds_w = imgs_ds.shape[1], imgs_ds.shape[2]
    sx_det = float(full_w) / max(float(ds_w), 1.0)
    sy_det = float(full_h) / max(float(ds_h), 1.0)
    bgr_list = [imgs_ds[i, :, :, ::-1] for i in sample_idx]
    det_results = hand_detector.predict(
        bgr_list,
        imgsz=640,
        half=True,
        conf=0.28,
        batch=64,
        device="cuda",
        verbose=False,
    )

    # 2. 各サンプルフレームで左手 (kp2d 9=wrist, 7=elbow) / 右手 (10=wrist, 8=elbow) のクロップ枠を決定
    side_boxes = {
        "left": np.zeros((n_s, 3), dtype=np.float64),
        "right": np.zeros((n_s, 3), dtype=np.float64),
    }
    side_conf = {
        "left": np.zeros(n_s, dtype=np.float64),
        "right": np.zeros(n_s, dtype=np.float64),
    }

    img_h, img_w = imgs_full.shape[1], imgs_full.shape[2]
    fx = float(img_w) / max(float(full_w), 1.0)
    fy = float(img_h) / max(float(full_h), 1.0)
    fs = 0.5 * (fx + fy)

    for si, (fid, res) in enumerate(zip(sample_idx.tolist(), det_results)):
        bx1, by1, bx2, by2 = bbx_xyxy_np[fid]
        body_h = max(float(by2 - by1), 40.0)
        pad = 0.25 * body_h
        roi_x1, roi_y1, roi_x2, roi_y2 = bx1 - pad, by1 - pad, bx2 + pad, by2 + pad

        det_boxes = []
        if res.boxes is not None and len(res.boxes) > 0:
            xyxy = res.boxes.xyxy.detach().cpu().numpy()
            confs = res.boxes.conf.detach().cpu().numpy()
            clss = res.boxes.cls.detach().cpu().numpy() if res.boxes.cls is not None else np.full(len(confs), -1)
            for b, c, cl in zip(xyxy, confs, clss):
                x1, y1, x2, y2 = b[0] * sx_det, b[1] * sy_det, b[2] * sx_det, b[3] * sy_det
                dcx, dcy = 0.5 * (x1 + x2), 0.5 * (y1 + y2)
                if roi_x1 <= dcx <= roi_x2 and roi_y1 <= dcy <= roi_y2:
                    det_boxes.append((dcx, dcy, max(x2 - x1, 1.0), max(y2 - y1, 1.0), float(c), int(round(float(cl)))))

        # 両手首が離れている時は同じ検出枠を左右で奪い合わないよう制御
        w_l = kp2d_np[fid, 9, :2]
        w_r = kp2d_np[fid, 10, :2]
        hands_apart = math.hypot(float(w_l[0] - w_r[0]), float(w_l[1] - w_r[1])) > 0.12 * body_h
        used_det = set()

        for side, w_idx, e_idx, want_cls in (("left", 9, 7, 0), ("right", 10, 8, 1)):
            wx, wy, wc = float(kp2d_np[fid, w_idx, 0]), float(kp2d_np[fid, w_idx, 1]), float(kp2d_np[fid, w_idx, 2])
            ex, ey, ec = float(kp2d_np[fid, e_idx, 0]), float(kp2d_np[fid, e_idx, 1]), float(kp2d_np[fid, e_idx, 2])
            flen = math.hypot(wx - ex, wy - ey)
            if ec >= 0.25 and flen >= 6.0:
                est_cx = wx + 0.36 * (wx - ex)
                est_cy = wy + 0.36 * (wy - ey)
                est_sz = float(np.clip(0.85 * flen, 0.08 * body_h, 0.26 * body_h))
            else:
                est_cx, est_cy = wx, wy
                est_sz = 0.14 * body_h

            # 激しい腕振りによる極端なブラー時のみスキップ
            prev_fid = max(0, fid - 1)
            pwx, pwy, pwc = float(kp2d_np[prev_fid, w_idx, 0]), float(kp2d_np[prev_fid, w_idx, 1]), float(kp2d_np[prev_fid, w_idx, 2])
            blur_w = 1.0
            if fid > 0 and wc >= 0.25 and pwc >= 0.25:
                v_norm = math.hypot(wx - pwx, wy - pwy) / body_h
                blur_w = float(np.clip(1.35 - v_norm * 4.0, 0.0, 1.0))
            if blur_w < 0.25:
                continue

            best_det = None
            best_di = -1
            max_dist = max(1.25 * est_sz, 0.15 * body_h)
            if wc >= 0.20 and det_boxes:
                best_score = 1e9
                for di, (dcx, dcy, dw, dh, dc, dcls) in enumerate(det_boxes):
                    if hands_apart and di in used_det:
                        continue
                    dist = math.hypot(dcx - est_cx, dcy - est_cy)
                    if dist <= max_dist:
                        cls_mul = 0.82 if dcls == want_cls else 1.05
                        score = dist * cls_mul
                        if score < best_score:
                            best_score = score
                            best_det = (dcx, dcy, dw, dh, dc)
                            best_di = di

            if best_det is not None:
                dcx, dcy, dw, dh, dc = best_det
                hand_px = max(dw, dh) * fs
                if hand_px < 10.0:
                    continue
                if best_di >= 0:
                    used_det.add(best_di)
                box_sz = 2.0 * max(dw, dh, 0.65 * est_sz)
                side_boxes[side][si] = (dcx, dcy, box_sz)
                side_conf[side][si] = max(wc, dc) * max(blur_w, 0.48)
            elif wc >= 0.35 and -0.05 * full_w <= est_cx <= 1.05 * full_w and -0.05 * full_h <= est_cy <= 1.05 * full_h:
                hand_px = est_sz * fs
                if hand_px < 11.0:
                    continue
                side_boxes[side][si] = (est_cx, est_cy, 2.2 * est_sz)
                side_conf[side][si] = wc * 0.85 * max(blur_w, 0.45)

    # 3. 有効なクロップ枠を軽く時間平滑化（3フレーム移動平均）して切り出しジッターを防ぐ
    for side in ("left", "right"):
        valid = side_conf[side] > 0.0
        boxes = side_boxes[side].copy()
        for si in range(n_s):
            if not valid[si]:
                continue
            lo, hi = max(0, si - 1), min(n_s, si + 2)
            idx = [k for k in range(lo, hi) if valid[k]]
            side_boxes[side][si] = np.mean(boxes[idx], axis=0)

    # 4. 720p フル解像度フレームから有効な左右パッチを一括切り出し → HaMeR FP16 バッチ推論

    patches = []
    meta = []  # (side, si)
    for side in ("left", "right"):
        flip_x = side == "left"
        for si in range(n_s):
            if side_conf[side][si] <= 0.0:
                continue
            cx, cy, box_sz = side_boxes[side][si]
            fid = int(sample_idx[si])
            patches.append(_crop_hand_patch_rgb(imgs_full[fid], cx * fx, cy * fy, box_sz * fs, flip_x=flip_x))
            meta.append((side, si))

    # 左右とも HaMeR 右手 MANO 基準のまま保持し、_mano_to_vrm_finger_tracks 内で解剖学的ヒンジ射影後に左右変換する
    left_mano_aa = np.zeros((n_s, 15, 3), dtype=np.float64)
    right_mano_aa = np.zeros((n_s, 15, 3), dtype=np.float64)

    if patches:
        crop_tensor = torch.from_numpy(np.stack(patches, axis=0))
        rotmat_parts = []
        with torch.autocast("cuda", dtype=torch.float16):
            for j in range(0, len(crop_tensor), batch_size):
                xb = crop_tensor[j : j + batch_size].cuda(non_blocking=True)
                feats = hamer_backbone(xb[:, :, :, 32:-32])
                pred_mano, _, _ = hamer_head(feats)
                rotmat_parts.append(pred_mano["hand_pose"].float().detach().cpu().numpy())
        all_rotmats = np.concatenate(rotmat_parts, axis=0)  # (M, 15, 3, 3)
        all_aa = Rotation.from_matrix(all_rotmats.reshape(-1, 3, 3)).as_rotvec().reshape(-1, 15, 3)

        for k, (side, si) in enumerate(meta):
            if side == "left":
                left_mano_aa[si] = all_aa[k]
            else:
                right_mano_aa[si] = all_aa[k]

    det_ratio = float(len(meta)) / max(float(2 * n_s), 1.0)
    return {
        "sample_idx": sample_idx,
        "left_mano_aa": left_mano_aa,
        "left_conf": side_conf["left"],
        "right_mano_aa": right_mano_aa,
        "right_conf": side_conf["right"],
        "det_ratio": det_ratio,
    }


def _compute_arm_grip_drive(joints_aligned, hand_times, body_times, is_left: bool):
    """GVHMR の 3D 腕姿勢（肘の屈曲角＋手首パンチ速度）から、遮蔽時や激しい振り抜き時に
    人間のダンサーが自然に手を握り込む度合い grip_drive ∈ [-0.15, 1.0] を算出する。
    """
    import numpy as np

    n_s = len(hand_times)
    if joints_aligned is None or len(joints_aligned) == 0:
        return np.zeros(n_s, dtype=np.float64)

    sh_i, el_i, wr_i = (16, 18, 20) if is_left else (17, 19, 21)
    sh = joints_aligned[:, sh_i, :]
    el = joints_aligned[:, el_i, :]
    wr = joints_aligned[:, wr_i, :]
    pelvis = joints_aligned[:, 0, :]

    u1 = sh - el
    u2 = wr - el
    n1 = np.maximum(np.linalg.norm(u1, axis=-1), 1e-6)
    n2 = np.maximum(np.linalg.norm(u2, axis=-1), 1e-6)
    cos_el = np.clip(np.sum(u1 * u2, axis=-1) / (n1 * n2), -1.0, 1.0)
    elbow_deg = np.degrees(np.arccos(cos_el))

    bend = np.clip((128.0 - elbow_deg) / 60.0, 0.0, 1.0)
    extend = np.clip((elbow_deg - 152.0) / 22.0, 0.0, 1.0)

    rel_wr = wr - pelvis
    dt = max(float(body_times[1] - body_times[0]) if len(body_times) > 1 else (1.0 / 30.0), 1e-3)
    vel = np.linalg.norm(np.diff(rel_wr, axis=0, prepend=rel_wr[:1]), axis=-1) / dt
    energy = np.clip((vel - 0.9) / 2.2, 0.0, 1.0)

    grip_full = np.clip(0.68 * bend + 0.32 * energy - 0.18 * extend, -0.15, 1.0)
    grip_s = np.interp(hand_times, body_times, grip_full)
    if n_s >= 3:
        grip_s = np.convolve(np.pad(grip_s, 1, mode="edge"), np.array([0.25, 0.5, 0.25]), mode="valid")
    return grip_s


def _human_curl_map(arr):
    """全身引き画での HaMeR の L2 回帰『浅めバイアス』を人間らしい自然な丸み・握りへ補正する非対称カーブ。
    - 意図的にピンと伸ばした指 (<= 10.3° = 0.18 rad) は 0° 付近のシャープなパー／指差しを維持
    - 自然な脱力域〜握り域 (> 0.18 rad) はしっかり丸みと握りこぶし (180°〜215°) が出るよう伸張
    """
    import numpy as np

    knee = 0.18
    return np.where(arr <= knee, arr * 0.90, knee * 0.90 + (arr - knee) * 1.42)


def _mano_to_vrm_finger_tracks(hands_data: dict, hand_raw_times, body_raw_times, out_t, times, joints_aligned=None) -> dict:
    """HaMeR 抽出済みの MANO 右手基準 15 関節 axis-angle 列を、
    1) 各指の固有ヒンジ軸へ射影（不自然なねじれ rx と第2・第3関節の横揺れ ry を完全ゼロ化）
    2) 人間の解剖学的な脱力カスケード（82°〜114°）＋肘曲げパンチ連動の自然な握りベースライン
    3) ゼロ位相バイラテラル＋ポーズロック安定化＆非対称カール補正＋握りこぶし時の親指タック連動
    を経て VRM 正規化ボーン 30 トラックへ変換する。
    """
    import numpy as np
    from scipy.signal import medfilt

    sample_idx = hands_data["sample_idx"]
    hand_times = hand_raw_times[sample_idx]
    out_n = len(out_t)
    z0_out = np.zeros(out_n, dtype=np.float64)
    round4 = lambda a: np.round(a, 4).reshape(-1).tolist()
    d = math.radians

    # 人間の実際の自然な脱力指カスケード（SMPL-X hands_meanr 準拠: Index 82° -> Little 114°）
    # finger order in MANO: 0=Index, 1=Middle, 2=Pinky(Little), 3=Ring
    neutral_flex = np.array(
        [
            [d(24), d(38), d(20)],  # Index  (total 82°)
            [d(30), d(43), d(23)],  # Middle (total 96°)
            [d(40), d(48), d(26)],  # Pinky  (total 114°)
            [d(35), d(46), d(25)],  # Ring   (total 106°)
        ],
        dtype=np.float64,
    )
    # 肘曲げパンチ・引き付け時の力強いダンス握り（total ~170°〜188°）
    fist_add_flex = np.array(
        [
            [d(28), d(32), d(16)],
            [d(28), d(32), d(16)],
            [d(25), d(28), d(15)],
            [d(26), d(30), d(16)],
        ],
        dtype=np.float64,
    )
    relaxed_splay = np.array([-d(3), 0.0, d(5), d(2)], dtype=np.float64)
    relaxed_thumb = np.array(
        [
            [0.62, -0.20, 0.08],
            [-0.32, -0.02, 0.06],
            [0.36, -0.03, 0.20],
        ],
        dtype=np.float64,
    )
    fist_add_thumb = np.array(
        [
            [0.24, -0.10, 0.14],
            [-0.10, 0.00, 0.28],
            [0.22, 0.00, 0.24],
        ],
        dtype=np.float64,
    )
    hinges = np.asarray(_MANO_FINGER_HINGE_R, dtype=np.float64)  # (4, 3)

    tracks = {}
    for is_left in (True, False):
        side = "left" if is_left else "right"
        raw_aa = hands_data[f"{side}_mano_aa"].copy()  # (Ns, 15, 3) 右手 MANO 基準
        conf = hands_data[f"{side}_conf"].copy()       # (Ns,)
        n_s = len(conf)
        z_sign = -1.0 if is_left else 1.0
        y_mirror = -1.0 if is_left else 1.0

        # 腕の 3D 姿勢に連動した自然な人間ベースライン（遮蔽時でも開きっぱなしにならず腕の振りに呼応する）
        grip_s = _compute_arm_grip_drive(joints_aligned, hand_times, body_raw_times, is_left)  # (Ns,)
        base_flex = neutral_flex[None, :, :] + grip_s[:, None, None] * fist_add_flex[None, :, :]
        base_thumb = relaxed_thumb[None, :, :] + np.maximum(0.0, grip_s)[:, None, None] * fist_add_thumb[None, :, :]

        # 4本指の純粋屈曲スカラー flex_s (Ns, 4, 3) と第1関節の開き角 splay_s (Ns, 4) を抽出
        flex_s = np.zeros((n_s, 4, 3), dtype=np.float64)
        splay_s = np.zeros((n_s, 4), dtype=np.float64)
        for fi in range(4):
            h = hinges[fi]
            for seg in range(3):
                ji = fi * 3 + seg
                flex_s[:, fi, seg] = np.sum(raw_aa[:, ji, :] * h[None, :], axis=-1)
            splay_s[:, fi] = raw_aa[:, fi * 3, 1]
        thumb_s = raw_aa[:, 12:15, :].copy()  # (Ns, 3, 3)

        valid_idx = np.where(conf > 0.0)[0]
        if len(valid_idx) == 0:
            flex_s[:] = base_flex
            splay_s[:] = relaxed_splay[None, :]
            thumb_s[:] = base_thumb
        else:
            # 短い欠損（<= 4 サンプル ≒ 0.5秒）は前後の有効フレームから滑らかに補間
            for k in range(len(valid_idx) - 1):
                a, b = int(valid_idx[k]), int(valid_idx[k + 1])
                gap = b - a - 1
                if 0 < gap <= 4:
                    for t in range(a + 1, b):
                        alpha = float(t - a) / float(b - a)
                        flex_s[t] = (1.0 - alpha) * flex_s[a] + alpha * flex_s[b]
                        splay_s[t] = (1.0 - alpha) * splay_s[a] + alpha * splay_s[b]
                        thumb_s[t] = (1.0 - alpha) * thumb_s[a] + alpha * thumb_s[b]
                        conf[t] = 0.55 * min(conf[a], conf[b])

            # サンプル列上で先に 3点メディアンをかけて単発外れ値を完全除去
            if n_s >= 5:
                for fi in range(4):
                    splay_s[:, fi] = medfilt(splay_s[:, fi], kernel_size=3)
                    for seg in range(3):
                        flex_s[:, fi, seg] = medfilt(flex_s[:, fi, seg], kernel_size=3)
                for ti in range(3):
                    for c in range(3):
                        thumb_s[:, ti, c] = medfilt(thumb_s[:, ti, c], kernel_size=3)

            # HaMeR に先に非対称カール補正を適用してから、遮蔽区間のみ動的ベースラインへ滑らかにブレンド
            flex_s = _human_curl_map(flex_s)
            w = np.clip((conf - 0.16) / 0.24, 0.0, 1.0)
            if n_s >= 3:
                w = np.convolve(np.pad(w, 1, mode="edge"), np.array([0.25, 0.5, 0.25]), mode="valid")
            flex_s = w[:, None, None] * flex_s + (1.0 - w[:, None, None]) * base_flex
            splay_s = w[:, None] * splay_s + (1.0 - w[:, None]) * relaxed_splay[None, :]
            thumb_s = w[:, None, None] * thumb_s + (1.0 - w[:, None, None]) * base_thumb

        # 腱連動 1: 小指 (fi=2) と薬指 (fi=3) が近い角度の時は軽く協調させて小指単独のバタつきを防ぐ
        diff_rl = np.abs(flex_s[:, 3, :] - flex_s[:, 2, :])
        syn = np.clip(1.0 - diff_rl / 0.55, 0.0, 1.0) * 0.22
        flex_s[:, 2, :] = (1.0 - syn) * flex_s[:, 2, :] + syn * flex_s[:, 3, :]

        # 30fps へ補間 → ゼロ位相バイラテラル＋ポーズロック安定化
        finger_names = ("Index", "Middle", "Little", "Ring")
        curl_sum_30 = np.zeros(out_n, dtype=np.float64)
        for fi, fname in enumerate(finger_names):
            sp_30 = np.interp(out_t, hand_times, splay_s[:, fi])
            sp_30 = _stabilize_1d(sp_30, sigma_t=4.0, sigma_r=0.16, radius=7, deadband=0.055)
            sp_30 = np.clip(sp_30, -0.20, 0.20) * y_mirror

            f_30 = []
            for seg in range(3):
                arr = np.interp(out_t, hand_times, flex_s[:, fi, seg])
                arr = _stabilize_1d(arr, sigma_t=3.2, sigma_r=0.28, radius=6, deadband=0.065)
                f_30.append(arr)

            # 腱連動 2: 第3関節 (Distal) は第2関節 (Intermediate) と解剖学的に連動させる (DIP ≒ 0.68 * PIP)
            f_30[2] = 0.70 * (0.68 * f_30[1]) + 0.30 * f_30[2]

            f_p_raw = np.clip(f_30[0], -0.20, 1.65)
            f_i_raw = np.clip(f_30[1], -0.10, 1.82)
            f_d_raw = np.clip(f_30[2], -0.08, 1.40)
            curl_sum_30 += (f_p_raw + f_i_raw + f_d_raw) * 0.25

            # 深く握った時（グー）は指同士の横開き splay を自然に閉じて綺麗な拳にする
            fist_close = np.clip(((f_p_raw + f_i_raw) - 1.35) / 0.90, 0.0, 0.80)
            sp_30 = sp_30 * (1.0 - fist_close)

            q_p = _euler_xyz_to_quat(z0_out, sp_30, f_p_raw * z_sign)
            q_i = _euler_xyz_to_quat(z0_out, z0_out, f_i_raw * z_sign)
            q_d = _euler_xyz_to_quat(z0_out, z0_out, f_d_raw * z_sign)
            tracks[f"{side}{fname}Proximal"] = {"rotation": {"times": times, "values": round4(q_p)}}
            tracks[f"{side}{fname}Intermediate"] = {"rotation": {"times": times, "values": round4(q_i)}}
            tracks[f"{side}{fname}Distal"] = {"rotation": {"times": times, "values": round4(q_d)}}

        # 親指: 4本指が深く握られた時（グー）は親指も自然に折り畳んで浮きっぱなしを防ぐ
        fist_ratio = np.clip((curl_sum_30 - 2.20) / 1.05, 0.0, 1.0)
        thumb_bounds = (
            ((-0.20, 1.25), (-0.65, 0.45), (-0.45, 0.65)),
            ((-0.75, 0.25), (-0.35, 0.35), (-0.25, 0.85)),
            ((-0.20, 1.05), (-0.25, 0.25), (-0.20, 0.95)),
        )
        for ti, tname in enumerate(("ThumbMetacarpal", "ThumbProximal", "ThumbDistal")):
            aa_30 = np.empty((out_n, 3), dtype=np.float64)
            for c in range(3):
                arr = np.interp(out_t, hand_times, thumb_s[:, ti, c])
                arr = _stabilize_1d(arr, sigma_t=3.2, sigma_r=0.25, radius=6, deadband=0.05)
                arr = arr + fist_ratio * float(fist_add_thumb[ti, c]) * 0.75
                lo, hi = thumb_bounds[ti][c]
                aa_30[:, c] = np.clip(arr, lo, hi)
            if is_left:
                aa_30[:, 1] *= -1.0
                aa_30[:, 2] *= -1.0
            q_t = _aa_to_quat(aa_30).copy()
            for t in range(1, out_n):
                if np.dot(q_t[t - 1], q_t[t]) < 0:
                    q_t[t] = -q_t[t]
            q_t = q_t / np.maximum(np.linalg.norm(q_t, axis=-1, keepdims=True), 1e-8)
            tracks[f"{side}{tname}"] = {"rotation": {"times": times, "values": round4(q_t)}}

    return tracks


def _gvhmr_to_motion_data(
    global_orient,
    body_pose,
    joints_world,
    src_fps: float,
    target_fps: int = 30,
    hands_data=None,
    duration_override=None,
    hand_raw_times=None,
) -> dict:
    """GVHMR の世界座標 SMPL 出力 (global_orient, body_pose, joints_world) を
    VRM 正規化ボーン JSON ({duration, tracks}) へ変換する。
    """
    import numpy as np
    from scipy.signal import savgol_filter

    n_src = len(global_orient)
    if duration_override is not None and n_src > 1:
        duration = float(duration_override)
        raw_times = np.linspace(0.0, duration, n_src)
    else:
        raw_times = np.arange(n_src, dtype=np.float64) / max(src_fps, 1.0)
        duration = float(raw_times[-1]) if n_src > 1 else 0.5
    if hand_raw_times is None:
        hand_raw_times = raw_times
    out_n = max(10, int(round(duration * target_fps)) + 1)
    out_t = np.linspace(0.0, duration, out_n)
    times = [round(i / target_fps, 4) for i in range(out_n)]
    round4 = lambda a: np.round(a, 4).reshape(-1).tolist()

    # 22 関節 (0=global_orient, 1..21=body_pose) を結合
    poses_aa = np.concatenate([global_orient[:, None, :], body_pose.reshape(n_src, 21, 3)], axis=1)

    # GVHMR の ay 座標系 (-X=画面右, +Y=上, -Z=カメラ手前) から
    # Three.js / VRM 座標系 (+X=画面右, +Y=上, +Z=カメラ手前) へは常に固定の Y軸 180° 回転で厳密一致する
    q_y180 = np.array([0.0, 1.0, 0.0, 0.0], dtype=np.float64)
    j_aligned = joints_world.copy()
    j_aligned[..., 0] = -j_aligned[..., 0]
    j_aligned[..., 2] = -j_aligned[..., 2]

    tracks = {}
    win = min(5, out_n if out_n % 2 == 1 else out_n - 1)
    for smpl_i, vrm_bone in SMPL_TO_VRM:
        aa_joint = poses_aa[:, smpl_i, :].copy()
        if smpl_i in (20, 21):
            # 手首 (leftHand / rightHand): COCO-17 に手先キーポイントが無いため生じる
            # 非解剖学的な X軸ねじれ（前腕で既に回外・回内済み）と 4Hz 微振動を除去して手全体をピタッと安定化
            aa_30 = np.empty((out_n, 3), dtype=np.float64)
            for c in range(3):
                arr = np.interp(out_t, raw_times, aa_joint[:, c])
                arr = _stabilize_1d(arr, sigma_t=2.6, sigma_r=0.22, radius=5, deadband=0.045)
                aa_30[:, c] = arr
            aa_30[:, 0] = np.clip(aa_30[:, 0] * 0.20, -0.22, 0.22)
            aa_30[:, 1] = np.clip(aa_30[:, 1], -0.55, 0.55)
            aa_30[:, 2] = np.clip(aa_30[:, 2], -0.75, 0.75)
            q = _aa_to_quat(aa_30).copy()
            for t in range(1, out_n):
                if np.dot(q[t - 1], q[t]) < 0:
                    q[t] = -q[t]
            q = q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-8)
            tracks[vrm_bone] = {"rotation": {"times": times, "values": round4(q)}}
            continue

        q_raw = _aa_to_quat(aa_joint)
        if smpl_i == 0:
            q_raw = _quat_mul(np.broadcast_to(q_y180, q_raw.shape), q_raw)
        # 連続性確保（符号反転防止）
        q_raw = q_raw.copy()
        for t in range(1, n_src):
            if np.dot(q_raw[t - 1], q_raw[t]) < 0:
                q_raw[t] = -q_raw[t]
        q = np.empty((out_n, 4), dtype=np.float64)
        for k in range(4):
            q[:, k] = np.interp(out_t, raw_times, q_raw[:, k])
        q = q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-8)
        q = _clamp_quat_step(q, max_deg=28.0)
        if win >= 5:
            q = savgol_filter(q, window_length=win, polyorder=2, axis=0)
            q = q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-8)
        tracks[vrm_bone] = {"rotation": {"times": times, "values": round4(q)}}

    # HaMeR 3D ハンド抽出結果があれば 30 本指を実データ＋3D腕連動で駆動
    if hands_data is not None:
        tracks.update(_mano_to_vrm_finger_tracks(hands_data, hand_raw_times, raw_times, out_t, times, joints_aligned=j_aligned))
    else:
        tracks.update(_make_relaxed_finger_tracks(times, out_n))

    # 世界座標の腰位置（GVHMR が重力軸＋足接地解決済み！）を hipsHeight 正規化
    j_out = np.empty((out_n, 22, 3), dtype=np.float64)
    for j in range(22):
        for k in range(3):
            j_out[:, j, k] = np.interp(out_t, raw_times, j_aligned[:, j, k])

    foot_min = np.min(j_out[:, [7, 8, 10, 11], 1], axis=1)
    ground_y = float(np.percentile(foot_min, 5))
    j_out[:, :, 1] -= ground_y

    legs = np.linalg.norm(j_out[:, 1] - j_out[:, 4], axis=-1) + np.linalg.norm(j_out[:, 4] - j_out[:, 7], axis=-1)
    pelvis_above = j_out[:, 0, 1] - (j_out[:, 1, 1] + j_out[:, 2, 1]) * 0.5
    hips_height = max(float(np.median(legs + pelvis_above)) + float(np.percentile(j_out[:, 7, 1], 5)), 0.5)
    pos = j_out[:, 0] - j_out[0, 0] * np.array([1.0, 0.0, 1.0])
    tracks["hips"]["position"] = {"times": times, "values": round4(pos / hips_height)}
    return {"duration": times[-1], "tracks": tracks}


def _fast_track_one_person(yolo_model, imgs_ds, full_w: int, full_h: int, stride: int = 1):
    """全フレーム (stride=1) バッチ FP16 YOLO 推論を行い、
    画面中央・最大面積のメインダンサー 1 名のバウンディングボックス列 (F, 4) を高精度・高速抽出する。
    """
    import numpy as np
    import torch
    from hmr4d.utils.net_utils import moving_average_smooth

    n_frames, h_ds, w_ds = imgs_ds.shape[:3]
    sx = float(full_w) / max(float(w_ds), 1.0)
    sy = float(full_h) / max(float(h_ds), 1.0)
    sample_idx = np.arange(0, n_frames, stride, dtype=np.int64)
    bgr_list = [imgs_ds[i, :, :, ::-1] for i in sample_idx]

    results = yolo_model.predict(
        bgr_list,
        imgsz=640,
        half=True,
        conf=0.35,
        classes=0,
        batch=64,
        device="cuda",
        verbose=False,
    )

    def _iou(a, b):
        xx1 = max(a[0], b[0])
        yy1 = max(a[1], b[1])
        xx2 = min(a[2], b[2])
        yy2 = min(a[3], b[3])
        inter = max(0.0, xx2 - xx1) * max(0.0, yy2 - yy1)
        if inter <= 0.0:
            return 0.0
        area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
        area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
        return inter / max(area_a + area_b - inter, 1e-6)

    max_gap = max(5, int(round(12.0 / max(stride, 1))))
    tracks = []  # [{"last_s": int, "fids": [int], "boxes": [np.ndarray], "score_sum": float}]
    for s_i, (fid, res) in enumerate(zip(sample_idx.tolist(), results)):
        boxes = res.boxes.xyxy.detach().cpu().numpy() if (res.boxes is not None and len(res.boxes) > 0) else np.empty((0, 4))
        if len(boxes) == 0:
            continue
        boxes = boxes.copy()
        boxes[:, [0, 2]] *= sx
        boxes[:, [1, 3]] *= sy

        used_det = set()
        active_indices = [ti for ti, tr in enumerate(tracks) if s_i - tr["last_s"] <= max_gap]
        active_indices.sort(key=lambda ti: tracks[ti]["score_sum"], reverse=True)
        for ti in active_indices:
            prev = tracks[ti]["boxes"][-1]
            prev_cx, prev_cy = 0.5 * (prev[0] + prev[2]), 0.5 * (prev[1] + prev[3])
            prev_sz = max(prev[2] - prev[0], prev[3] - prev[1], 1.0)
            best_di, best_score = -1, -1.0
            for di in range(len(boxes)):
                if di in used_det:
                    continue
                b = boxes[di]
                iou = _iou(prev, b)
                cx, cy = 0.5 * (b[0] + b[2]), 0.5 * (b[1] + b[3])
                dist_norm = math.hypot(cx - prev_cx, cy - prev_cy) / prev_sz
                if iou >= 0.20 or dist_norm <= 0.50:
                    score = iou - 0.25 * dist_norm
                    if score > best_score:
                        best_score = score
                        best_di = di
            if best_di >= 0:
                used_det.add(best_di)
                b = boxes[best_di]
                cx = 0.5 * (b[0] + b[2])
                center_w = 1.0 - 0.35 * min(1.0, abs(cx / max(float(full_w), 1.0) - 0.5) * 2.0)
                area = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1]) / max(float(full_w * full_h), 1.0)
                tracks[ti]["last_s"] = s_i
                tracks[ti]["fids"].append(fid)
                tracks[ti]["boxes"].append(b)
                tracks[ti]["score_sum"] += area * center_w

        for di in range(len(boxes)):
            if di not in used_det:
                b = boxes[di]
                cx = 0.5 * (b[0] + b[2])
                center_w = 1.0 - 0.35 * min(1.0, abs(cx / max(float(full_w), 1.0) - 0.5) * 2.0)
                area = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1]) / max(float(full_w * full_h), 1.0)
                tracks.append({"last_s": s_i, "fids": [fid], "boxes": [b], "score_sum": area * center_w})

    if not tracks:
        fallback = np.array([0.2 * full_w, 0.05 * full_h, 0.8 * full_w, 0.95 * full_h], dtype=np.float32)
        return torch.from_numpy(np.broadcast_to(fallback, (n_frames, 4)).copy())

    best = max(tracks, key=lambda tr: tr["score_sum"])
    fids = np.asarray(best["fids"], dtype=np.float64)
    b_arr = np.asarray(best["boxes"], dtype=np.float64)
    all_t = np.arange(n_frames, dtype=np.float64)
    interp = np.stack([np.interp(all_t, fids, b_arr[:, k]) for k in range(4)], axis=-1).astype(np.float32)
    bbx_t = torch.from_numpy(interp)
    bbx_t = moving_average_smooth(bbx_t, window_size=5, dim=0)
    bbx_t = moving_average_smooth(bbx_t, window_size=5, dim=0)
    return bbx_t


web_image = modal.Image.debian_slim(python_version="3.11").uv_pip_install(
    "fastapi[standard]",
    "python-multipart",
)


@app.cls(image=image, gpu=GPU, cpu=4.0, memory=12288, timeout=180, scaledown_window=20, min_containers=KEEP_WARM, max_containers=3)
class GVHMRWorker:
    @modal.enter()
    def load(self) -> None:
        os.chdir(GVHMR_DIR)
        if GVHMR_DIR not in sys.path:
            sys.path.insert(0, GVHMR_DIR)

        import hydra
        import numpy as np
        import torch
        from hydra import compose, initialize_config_module
        from hmr4d.configs import register_store_gvhmr
        from hmr4d.model.gvhmr.gvhmr_pl_demo import DemoPL  # noqa: F401 (MainStore 登録)
        from hmr4d.utils.preproc import Extractor, Tracker, VitPoseExtractor
        from hmr4d.utils.smplx_utils import make_smplx

        t0 = time.time()
        self.gpu_name = torch.cuda.get_device_name(0)
        print(f"[modal-gvhmr] loading models on {self.gpu_name}...", flush=True)

        with initialize_config_module(version_base="1.3", config_module="hmr4d.configs"):
            register_store_gvhmr()
            cfg = compose(config_name="demo", overrides=["video_name=warmup", "static_cam=True"])

        self.tracker = Tracker()
        self.vitpose = VitPoseExtractor()
        self.vitpose.flip_test = False
        self.extractor = Extractor()

        def _fp16_forward(module):
            orig = module.forward

            def fwd(*a, **kw):
                with torch.autocast("cuda", dtype=torch.float16):
                    out = orig(*a, **kw)
                return out.float() if torch.is_tensor(out) else out

            module.forward = fwd

        _fp16_forward(self.vitpose.pose)

        self.model = hydra.utils.instantiate(cfg.model, _recursive_=False)
        self.model.load_pretrained_model(cfg.ckpt_path)
        self.model = self.model.eval().cuda()
        self.smplx = make_smplx("supermotion").cuda()
        self.smplx2smpl = torch.load(f"{GVHMR_DIR}/hmr4d/utils/body_model/smplx2smpl_sparse.pt").cuda()
        self.J_regressor = torch.load(f"{GVHMR_DIR}/hmr4d/utils/body_model/smpl_neutral_J_regressor.pt").cuda()

        # HaMeR + WiLoR 手検出器を VRAM 常駐ロード
        from ultralytics import YOLO

        self.hand_detector = YOLO(f"{HAMER_CKPT_DIR}/pretrained_models/detector.pt")
        self.hamer_backbone, self.hamer_head = _load_hamer_inference_modules()

        # 初回推論時の cuDNN カーネルコンパイル遅延をロード時に済ませる
        with torch.no_grad():
            dummy_bgr = [np.zeros((360, 640, 3), dtype=np.uint8)]
            self.tracker.yolo.predict(dummy_bgr, imgsz=640, half=True, classes=0, device="cuda", verbose=False)
            self.hand_detector.predict(dummy_bgr, imgsz=640, half=True, device="cuda", verbose=False)
            dummy_crop = torch.zeros((4, 3, 256, 256), device="cuda", dtype=torch.float32)
            _ = self.vitpose.pose(dummy_crop[:, :, :, 32:224])
            with torch.autocast("cuda", dtype=torch.float16):
                _ = self.extractor.extractor({"img": dummy_crop})
                _ = self.hamer_head(self.hamer_backbone(dummy_crop[:, :, :, 32:-32]))
            torch.cuda.synchronize()
        import gc

        gc.collect()
        torch.cuda.empty_cache()

        print(f"[modal-gvhmr] all 6 models (GVHMR + HaMeR) loaded & warmed in {time.time() - t0:.1f}s ({self.gpu_name})", flush=True)

    @modal.method()
    def warmup(self, hold_sec: float = 0.0) -> dict:
        if hold_sec > 0.0:
            time.sleep(min(float(hold_sec), 4.0))
        return {
            "ok": True,
            "provider": "gvhmr-hamer-modal-30fps",
            "gpu": self.gpu_name,
        }

    @modal.method()
    def extract(self, video_bytes: bytes, target_fps: int = 30) -> dict:
        os.chdir(GVHMR_DIR)
        import cv2
        import numpy as np
        import torch
        from einops import einsum
        from hmr4d.utils.geo.flip_utils import flip_heatmap_coco17
        from hmr4d.utils.geo.hmr_cam import estimate_K, get_bbx_xys_from_xyxy
        from hmr4d.utils.geo_transform import compute_cam_angvel
        from hmr4d.utils.kpts.kp2d_utils import keypoints_from_heatmaps
        from hmr4d.utils.net_utils import detach_to_cpu, to_cuda
        from hmr4d.utils.preproc.vitfeat_extractor import get_batch
        from hmr4d.utils.video_io_utils import get_video_lwh, read_video_np

        started = time.time()
        with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
            tmp.write(video_bytes)
            video_path = tmp.name

        try:
            cap = cv2.VideoCapture(video_path)
            src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
            cap.release()
            _, width, height = get_video_lwh(video_path)

            with torch.no_grad():
                # 1. 動画デコードは 1 回のみ実行（720p は等倍保持して HaMeR の高解像度クロップに活用し、
                #    体トラッキング・ViTPose・HMR2 用はメモリ上 1/2 間引きで共有して二重デコードを避ける）
                t1 = time.time()
                full_scale = min(1.0, 1280.0 / max(float(width), float(height), 1.0))
                imgs_full = read_video_np(video_path, scale=full_scale)
                actual_len = len(imgs_full)
                if actual_len < 8:
                    raise RuntimeError(f"有効フレーム不足 ({actual_len}f)")
                if max(imgs_full.shape[1], imgs_full.shape[2]) >= 960:
                    imgs_ds = np.ascontiguousarray(imgs_full[:, ::2, ::2, :])
                else:
                    imgs_ds = imgs_full

                yolo_stride = 3 if src_fps >= 18.0 else 2
                bbx_xyxy = _fast_track_one_person(self.tracker.yolo, imgs_ds, width, height, stride=yolo_stride).float()
                bbx_xys = get_bbx_xys_from_xyxy(bbx_xyxy, base_enlarge=1.2).float()
                t_trk = time.time() - t1

                # 2. クロップ＆正規化も 1 回だけ実行して ViTPose / HMR2 の両方に渡す
                t2 = time.time()
                ds_scale = float(imgs_ds.shape[2]) / max(float(width), 1.0)
                imgs_crop, bbx_crop_ds = get_batch(imgs_ds, bbx_xys * ds_scale, img_ds=1.0, path_type="np")
                bbx_crop = (bbx_crop_ds / ds_scale).float()

                # ViTPose: batch_size=64 FP16（flip_test=False のため省メモリ・高速）
                vit_batch = 64
                kp2d_parts = []
                for j in range(0, actual_len, vit_batch):
                    ib = imgs_crop[j : j + vit_batch, :, :, 32:224].cuda(non_blocking=True)
                    heatmap = self.vitpose.pose(ib).detach().cpu().numpy()
                    bb = bbx_crop[j : j + vit_batch]
                    center = bb[:, :2].numpy()
                    scale = (torch.cat((bb[:, [2]] * 24.0 / 32.0, bb[:, [2]]), dim=1) / 200.0).numpy()
                    preds, maxvals = keypoints_from_heatmaps(heatmaps=heatmap, center=center, scale=scale, use_udp=True)
                    kp2d_parts.append(torch.from_numpy(np.concatenate((preds, maxvals), axis=-1)))
                kp2d = torch.cat(kp2d_parts, dim=0).float()
                t_vit = time.time() - t2

                # 2.5 HaMeR 3D ハンド抽出（720p フル解像度クロップ・20fps 時は stride=3 ≈ 6.7fps）
                t_h0 = time.time()
                hand_stride = 3 if src_fps <= 24.0 else 4
                hands_data = _extract_hands_hamer(
                    hand_detector=self.hand_detector,
                    hamer_backbone=self.hamer_backbone,
                    hamer_head=self.hamer_head,
                    imgs_full=imgs_full,
                    imgs_ds=imgs_ds,
                    kp2d_np=kp2d.numpy(),
                    bbx_xyxy_np=bbx_xyxy.numpy(),
                    full_w=width,
                    full_h=height,
                    stride=hand_stride,
                    batch_size=64,
                )
                del imgs_full, imgs_ds
                t_hands = time.time() - t_h0

                # 3. HMR2 Feature: batch_size=64 + FP16
                t3 = time.time()
                hmr_batch = 64
                feat_parts = []
                with torch.autocast("cuda", dtype=torch.float16):
                    for j in range(0, actual_len, hmr_batch):
                        ib = imgs_crop[j : j + hmr_batch].cuda(non_blocking=True)
                        feat_parts.append(self.extractor.extractor({"img": ib}).float().detach().cpu())
                f_imgseq = torch.cat(feat_parts, dim=0)
                del imgs_crop
                t_hmr = time.time() - t3

                # 4. 20fps/24fps で省コスト抽出した特徴列を GVHMR 学習時のネイティブ 30.0fps 時間軸へ線形リサンプルし、
                #    重力・足接地・移動速度の物理精度を 100% 維持する
                t4 = time.time()
                dur_sec = float(actual_len - 1) / max(src_fps, 1.0)
                hand_raw_times = np.arange(actual_len, dtype=np.float64) / max(src_fps, 1.0)
                gvhmr_fps = 30.0
                if abs(src_fps - gvhmr_fps) > 0.5 and actual_len >= 2:
                    import torch.nn.functional as F

                    gvhmr_len = max(8, int(round(dur_sec * gvhmr_fps)) + 1)

                    def _resample_time(t_seq: torch.Tensor, target_len: int) -> torch.Tensor:
                        orig_shape = t_seq.shape[1:]
                        flat = t_seq.reshape(t_seq.shape[0], -1).transpose(0, 1).unsqueeze(0)
                        out = F.interpolate(flat, size=target_len, mode="linear", align_corners=True)
                        return out.squeeze(0).transpose(0, 1).reshape(target_len, *orig_shape).contiguous()

                    bbx_xys_g = _resample_time(bbx_xys, gvhmr_len)
                    kp2d_g = _resample_time(kp2d, gvhmr_len)
                    f_imgseq_g = _resample_time(f_imgseq, gvhmr_len)
                else:
                    gvhmr_fps = src_fps
                    gvhmr_len = actual_len
                    bbx_xys_g = bbx_xys
                    kp2d_g = kp2d
                    f_imgseq_g = f_imgseq

                R_w2c = torch.eye(3).repeat(gvhmr_len, 1, 1)
                K_fullimg = estimate_K(width, height).repeat(gvhmr_len, 1, 1)
                data = {
                    "length": torch.tensor(gvhmr_len),
                    "bbx_xys": bbx_xys_g,
                    "kp2d": kp2d_g,
                    "K_fullimg": K_fullimg,
                    "cam_angvel": compute_cam_angvel(R_w2c),
                    "f_imgseq": f_imgseq_g,
                }
                pred = self.model.predict(data, static_cam=True)
                smpl_g = to_cuda(pred["smpl_params_global"])
                smplx_out = self.smplx(**smpl_g)
                verts_smpl = torch.stack([torch.matmul(self.smplx2smpl, v_) for v_ in smplx_out.vertices])
                joints_world = einsum(self.J_regressor, verts_smpl, "j v, l v i -> l j i")[:, :22, :]
                t_gvhmr = time.time() - t4

                pred_cpu = detach_to_cpu(pred["smpl_params_global"])
                global_orient = pred_cpu["global_orient"].numpy()
                body_pose = pred_cpu["body_pose"].numpy()
                joints_np = joints_world.detach().float().cpu().numpy()
        finally:
            if os.path.exists(video_path):
                os.remove(video_path)

        motion = _gvhmr_to_motion_data(
            global_orient=global_orient,
            body_pose=body_pose,
            joints_world=joints_np,
            src_fps=gvhmr_fps,
            target_fps=target_fps,
            hands_data=hands_data,
            duration_override=dur_sec,
            hand_raw_times=hand_raw_times,
        )
        motion["provider"] = "gvhmr-hamer-modal-30fps"
        motion["fps"] = target_fps
        motion["hands_detected_ratio"] = round(hands_data["det_ratio"], 3)
        motion["timing"] = {
            "yolo": round(t_trk, 2),
            "vitpose": round(t_vit, 2),
            "hands": round(t_hands, 2),
            "hmr2": round(t_hmr, 2),
            "gvhmr": round(t_gvhmr, 2),
        }
        motion["elapsed"] = round(time.time() - started, 2)
        torch.cuda.empty_cache()
        print(
            f"[modal-gvhmr] done: {actual_len}f ({motion['duration']}s) in {motion['elapsed']}s "
            f"(yolo={t_trk:.2f}s, vitpose={t_vit:.2f}s, hands={t_hands:.2f}s [det={hands_data['det_ratio']*100:.0f}%], "
            f"hmr2={t_hmr:.2f}s, gvhmr={t_gvhmr:.2f}s)",
            flush=True,
        )
        return motion


@app.function(image=web_image, scaledown_window=30, min_containers=KEEP_WARM, max_containers=2)
@modal.concurrent(max_inputs=32)
@modal.asgi_app()
def api():
    from fastapi import FastAPI, File, UploadFile
    from fastapi.middleware.cors import CORSMiddleware

    web_app = FastAPI()
    web_app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @web_app.get("/health")
    def health() -> dict:
        return {"ok": True, "provider": "gvhmr-hamer-modal-30fps"}

    @web_app.post("/warmup")
    async def warmup_endpoint(sync: bool = False, count: int = 1) -> dict:
        n = max(1, min(3, count))
        if sync:
            return await GVHMRWorker().warmup.remote.aio(0.0)
        # n > 1 の時は各呼び出しを 2.5s 保持させて 1 台のコンテナに全部吸われるのを防ぎ、確実に最大 3 台並列スケールアウトさせる
        hold = 2.5 if n > 1 else 0.0
        for _ in range(n):
            await GVHMRWorker().warmup.spawn.aio(hold)
        return {"ok": True, "warming": True, "count": n}

    @web_app.post("/extract_pose")
    async def extract_pose_endpoint(file: UploadFile = File(...)) -> dict:
        data = await file.read()
        return await GVHMRWorker().extract.remote.aio(data)

    return web_app
