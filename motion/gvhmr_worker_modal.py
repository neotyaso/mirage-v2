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
KEEP_WARM = 0  # 通常時は 0（アイドル課金 $0）。デモ本番のみ 3 にする
GVHMR_DIR = "/root/GVHMR"
CKPT_DIR = f"{GVHMR_DIR}/inputs/checkpoints"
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
            ("Index", 12, 3, 18, 10),
            ("Middle", 16, 0, 22, 12),
            ("Ring", 20, -2, 26, 14),
            ("Little", 24, -5, 30, 16),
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


def _gvhmr_to_motion_data(
    global_orient,
    body_pose,
    joints_world,
    src_fps: float,
    target_fps: int = 30,
) -> dict:
    """GVHMR の世界座標 SMPL 出力 (global_orient, body_pose, joints_world) を
    VRM 正規化ボーン JSON ({duration, tracks}) へ変換する。
    """
    import numpy as np
    from scipy.signal import savgol_filter

    n_src = len(global_orient)
    raw_times = np.arange(n_src, dtype=np.float64) / max(src_fps, 1.0)
    duration = float(raw_times[-1]) if n_src > 1 else 0.5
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
        q_raw = _aa_to_quat(poses_aa[:, smpl_i, :])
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

    # 自然な脱力ダンサー指ポーズを付与（後の SMPLest-X ハイブリッドではここを実抽出に差し替え）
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


@app.cls(image=image, gpu=GPU, cpu=8.0, memory=16384, timeout=180, scaledown_window=90, min_containers=KEEP_WARM, max_containers=5)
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

        # 初回推論時の cuDNN カーネルコンパイル遅延をロード時に済ませる
        with torch.no_grad():
            dummy_bgr = [np.zeros((360, 640, 3), dtype=np.uint8)]
            self.tracker.yolo.predict(dummy_bgr, imgsz=640, half=True, classes=0, device="cuda", verbose=False)
            dummy_crop = torch.zeros((4, 3, 256, 256), device="cuda", dtype=torch.float32)
            _ = self.vitpose.pose(dummy_crop[:, :, :, 32:224])
            with torch.autocast("cuda", dtype=torch.float16):
                _ = self.extractor.extractor({"img": dummy_crop})
            torch.cuda.synchronize()

        print(f"[modal-gvhmr] all 4 models loaded & warmed in {time.time() - t0:.1f}s ({self.gpu_name})", flush=True)

    @modal.method()
    def warmup(self) -> dict:
        return {
            "ok": True,
            "provider": "gvhmr-modal-30fps",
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
                # 1. 動画デコードは 1 回のみ実行し、全フレーム YOLO・ViTPose・HMR2 すべてで共有
                # 720p 動画の場合は 0.5x (=640x360)、480p 以下なら等倍に保って解像度劣化を防ぐ
                t1 = time.time()
                decode_scale = 0.5 if max(width, height) >= 960 else 1.0
                imgs_ds = read_video_np(video_path, scale=decode_scale)
                actual_len = len(imgs_ds)
                if actual_len < 8:
                    raise RuntimeError(f"有効フレーム不足 ({actual_len}f)")

                bbx_xyxy = _fast_track_one_person(self.tracker.yolo, imgs_ds, width, height, stride=2).float()
                bbx_xys = get_bbx_xys_from_xyxy(bbx_xyxy, base_enlarge=1.2).float()
                t_trk = time.time() - t1

                # 2. クロップ＆正規化も 1 回だけ実行して ViTPose / HMR2 の両方に渡す
                t2 = time.time()
                ds_scale = float(imgs_ds.shape[2]) / max(float(width), 1.0)
                imgs_crop, bbx_crop_ds = get_batch(imgs_ds, bbx_xys * ds_scale, img_ds=1.0, path_type="np")
                bbx_crop = (bbx_crop_ds / ds_scale).float()
                del imgs_ds

                # ViTPose: batch_size=32 FP16（OOM なし・7.0s -> 約 3.3s に短縮）
                vit_batch = 32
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

                # 3. HMR2 Feature: batch_size=32 + FP16
                t3 = time.time()
                hmr_batch = 32
                feat_parts = []
                with torch.autocast("cuda", dtype=torch.float16):
                    for j in range(0, actual_len, hmr_batch):
                        ib = imgs_crop[j : j + hmr_batch].cuda(non_blocking=True)
                        feat_parts.append(self.extractor.extractor({"img": ib}).float().detach().cpu())
                f_imgseq = torch.cat(feat_parts, dim=0)
                del imgs_crop
                t_hmr = time.time() - t3

                t4 = time.time()
                R_w2c = torch.eye(3).repeat(actual_len, 1, 1)
                K_fullimg = estimate_K(width, height).repeat(actual_len, 1, 1)
                data = {
                    "length": torch.tensor(actual_len),
                    "bbx_xys": bbx_xys,
                    "kp2d": kp2d,
                    "K_fullimg": K_fullimg,
                    "cam_angvel": compute_cam_angvel(R_w2c),
                    "f_imgseq": f_imgseq,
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
            src_fps=src_fps,
            target_fps=target_fps,
        )
        motion["provider"] = "gvhmr-modal-30fps"
        motion["fps"] = target_fps
        motion["timing"] = {
            "yolo": round(t_trk, 2),
            "vitpose": round(t_vit, 2),
            "hmr2": round(t_hmr, 2),
            "gvhmr": round(t_gvhmr, 2),
        }
        motion["elapsed"] = round(time.time() - started, 2)
        torch.cuda.empty_cache()
        print(
            f"[modal-gvhmr] done: {actual_len}f ({motion['duration']}s) in {motion['elapsed']}s "
            f"(yolo={t_trk:.2f}s, vitpose={t_vit:.2f}s, hmr2={t_hmr:.2f}s, gvhmr={t_gvhmr:.2f}s)",
            flush=True,
        )
        return motion


@app.function(image=web_image, scaledown_window=90, min_containers=KEEP_WARM, max_containers=2)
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
        return {"ok": True, "provider": "gvhmr-modal-30fps"}

    @web_app.post("/warmup")
    async def warmup_endpoint(sync: bool = False, count: int = 1) -> dict:
        n = max(1, min(4, count))
        if sync:
            return await GVHMRWorker().warmup.remote.aio()
        for _ in range(n):
            await GVHMRWorker().warmup.spawn.aio()
        return {"ok": True, "warming": True, "count": n}

    @web_app.post("/extract_pose")
    async def extract_pose_endpoint(file: UploadFile = File(...)) -> dict:
        data = await file.read()
        return await GVHMRWorker().extract.remote.aio(data)

    return web_app
