"""NLF 3D 姿勢抽出（体 22 関節・30fps）＋ 高解像度手元クロップ × MediaPipe 3D HandLandmarker（左右指 30 関節）を
Modal (L4 GPU) で動かし、VRM 正規化 52 ボーン JSON を高速に返す専用ワーカー。

デプロイ:
    uvx --with pydantic modal deploy motion/pose_worker_modal.py

特徴:
- モデル（NLF 300MB + MediaPipe HandLandmarker 7.5MB）をイメージに焼き込み済みなのでコールドスタートが高速
- 体は NLF SMPL (22関節) でキレと速度を 100% 維持しつつ、元解像度フレームから手首周囲だけ高解像度クロップして指 30 関節を並列抽出
- 30fps 抽出＋タイトな平滑化（win=5）＋接地重視の床ロックで、キレのあるダンスと自然な足接地を実現
- 普段は min_containers=0（アイドル時 $0）、展示当日だけ KEEP_WARM = 1 にすれば常駐ホットスタンバイ可能
"""

import math
import os
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import modal

APP_NAME = "mirage-pose-worker"
GPU = ["L4", "A10G"]  # L4 優先、混んでいるときは A10G を確保（遅い T4 は除外）
KEEP_WARM = 0  # 展示・発表当日だけ 1 にすると 1台が完全ホットスタンバイ
NLF_PATH = "/root/nlf_l_multi_0.3.2.torchscript"
NLF_URL = "https://github.com/isarandi/nlf/releases/download/v0.3.2/nlf_l_multi_0.3.2.torchscript"
HAND_TASK_PATH = "/root/hand_landmarker.task"
HAND_TASK_URL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("libgl1", "libglib2.0-0")
    .pip_install(
        "torch==2.6.0",
        "torchvision==0.21.0", 
        "numpy",
        "scipy",
        "opencv-python-headless",
        "fastapi[standard]",
        "python-multipart",
    )
    .run_commands(
        f'python -c "import urllib.request; urllib.request.urlretrieve(\'{NLF_URL}\', \'{NLF_PATH}\')"'
    )
    .uv_pip_install("mediapipe==0.10.21", "numpy<2")
    .run_commands(
        f'python -c "import urllib.request; urllib.request.urlretrieve(\'{HAND_TASK_URL}\', \'{HAND_TASK_PATH}\')"'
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


def _despike_quat(q_raw, times, max_deg_from_med: float):
    import numpy as np

    n = len(q_raw)
    if n < 7:
        return q_raw, times
    q_aligned = q_raw.copy()
    for i in range(1, n):
        if np.dot(q_aligned[i - 1], q_aligned[i]) < 0:
            q_aligned[i] = -q_aligned[i]
    cos_thresh = np.cos(np.deg2rad(max_deg_from_med) * 0.5)
    keep = []
    half_w = 4
    for i in range(n):
        lo, hi = max(0, i - half_w), min(n, i + half_w + 1)
        med = np.median(q_aligned[lo:hi], axis=0)
        med_norm = np.linalg.norm(med)
        if med_norm < 1e-6:
            keep.append(i)
            continue
        med = med / med_norm
        if abs(float(np.dot(q_aligned[i], med))) >= cos_thresh:
            keep.append(i)
    if len(keep) < max(5, n // 2):
        return q_aligned, times
    idx = np.asarray(keep, dtype=np.int64)
    return q_aligned[idx], times[idx]


def _clamp_angular_velocity(q, max_deg_per_frame: float):
    import numpy as np

    max_rad = np.deg2rad(max_deg_per_frame)
    out = q.copy()
    for i in range(1, len(out)):
        prev = out[i - 1]
        cur = out[i]
        dot = float(np.dot(prev, cur))
        if dot < 0:
            cur = -cur
            dot = -dot
        dot = min(1.0, max(-1.0, dot))
        ang = 2.0 * np.arccos(dot)
        if ang > max_rad:
            t = max_rad / ang
            blended = prev * (1.0 - t) + cur * t
            out[i] = blended / max(float(np.linalg.norm(blended)), 1e-8)
        else:
            out[i] = cur
    return out


def _euler_xyz_to_quat(rx, ry, rz):
    """配列対応の XYZ オイラー角 (rad) → VRM クォータニオン [qx, qy, qz, qw]。"""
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


def _landmarks_to_finger_angles(lm_xyz, is_left: bool):
    """MediaPipe 21点 3D world landmarks -> 解剖学的クランプ済み 19 角度配列 (rad)。
    順序:
      [0..3]  Thumb:  cmc_x, cmc_y, mcp_flex, ip_flex
      [4..7]  Index:  mcp_flex, mcp_splay, pip_flex, dip_flex
      [8..11] Middle: mcp_flex, mcp_splay, pip_flex, dip_flex
      [12..15] Ring:  mcp_flex, mcp_splay, pip_flex, dip_flex
      [16..18] Little: mcp_flex, mcp_splay, pip_flex, (dip は pip*0.65 に連動して安定化 → 19要素: Little dip 含む計20要素)
    """
    import numpy as np

    pts = np.asarray(lm_xyz, dtype=np.float64)  # (21, 3)

    def unit(v):
        n = float(np.linalg.norm(v))
        return v / n if n > 1e-6 else np.array([1.0, 0.0, 0.0])

    # 手のひらローカル基底: e_fwd(手首→中指付け根), e_across(小指→人差し指=親指側), e_palm(手のひら側法線)
    e_fwd = unit(pts[9] - pts[0])
    v_idx = pts[5] - pts[0]
    v_pnk = pts[17] - pts[0]
    e_across = v_idx - v_pnk
    e_across = unit(e_across - e_fwd * float(np.dot(e_across, e_fwd)))
    e_palm = unit(np.cross(e_fwd, e_across))
    # 左手・右手で手のひら法線向きを統一（親指先端方向または指の平均曲がり方向と整合させる）
    # MediaPipe world coords (+X=右, +Y=下, +Z=奥):
    # 右手手のひらを手前に向けたとき e_fwd=(0,-1,0), e_across=(-1,0,0) -> e_fwd x e_across = (0,0,-1) = 手のひら側
    # 左手手のひらを手前に向けたとき e_fwd=(0,-1,0), e_across=(+1,0,0) -> e_fwd x e_across = (0,0,+1) = 甲側なので反転
    if is_left:
        e_palm = -e_palm

    out = np.zeros(20, dtype=np.float64)

    # 1. 親指 (1=CMC, 2=MCP, 3=IP, 4=TIP)
    t1 = unit(pts[2] - pts[1])
    t2 = unit(pts[3] - pts[2])
    t3 = unit(pts[4] - pts[3])
    # 親指の対立（手のひら側への倒れ）と開き
    t_palm = float(np.dot(t1, e_palm))
    t_across = float(np.dot(t1, e_across))
    t_fwd = float(np.dot(t1, e_fwd))
    cmc_flex = math.atan2(t_palm, max(math.hypot(t_fwd, t_across), 1e-4))
    cmc_opp = math.atan2(t_fwd, max(t_across, 0.15)) - 0.55
    mcp_t = math.acos(max(-1.0, min(1.0, float(np.dot(t1, t2)))))
    ip_t = math.acos(max(-1.0, min(1.0, float(np.dot(t2, t3)))))
    out[0] = np.clip(cmc_flex, math.radians(-10.0), math.radians(42.0))
    out[1] = np.clip(cmc_opp, math.radians(-22.0), math.radians(42.0))
    out[2] = np.clip(mcp_t, 0.0, math.radians(58.0))
    out[3] = np.clip(ip_t, 0.0, math.radians(68.0))

    # 2. 4本指 (Index, Middle, Ring, Little)
    fingers = [(5, 6, 7, 8), (9, 10, 11, 12), (13, 14, 15, 16), (17, 18, 19, 20)]
    for fi, (i0, i1, i2, i3) in enumerate(fingers):
        v1 = unit(pts[i1] - pts[i0])
        v2 = unit(pts[i2] - pts[i1])
        v3 = unit(pts[i3] - pts[i2])

        # MCP 屈曲（e_fwd -> e_palm 平面での符号付き角度）＆ 開き（splay）
        flex1 = math.atan2(float(np.dot(v1, e_palm)), max(float(np.dot(v1, e_fwd)), -0.35))
        splay1 = math.atan2(float(np.dot(v1, e_across)), max(math.hypot(float(np.dot(v1, e_fwd)), float(np.dot(v1, e_palm))), 1e-4))
        # PIP / DIP は純粋な蝶番関節屈曲（0..100° / 0..75°）
        flex2 = math.acos(max(-1.0, min(1.0, float(np.dot(v1, v2)))))
        flex3 = math.acos(max(-1.0, min(1.0, float(np.dot(v2, v3)))))
        # 反り返り方向だった場合は 0 へクリップ
        if float(np.dot(v2 - v1, e_palm)) < -0.15 and flex2 < math.radians(25.0):
            flex2 = 0.0
        if float(np.dot(v3 - v2, e_palm)) < -0.15 and flex3 < math.radians(25.0):
            flex3 = 0.0

        base = 4 + fi * 4
        out[base + 0] = np.clip(flex1, math.radians(-12.0), math.radians(88.0))
        out[base + 1] = np.clip(splay1, math.radians(-16.0), math.radians(16.0))
        out[base + 2] = np.clip(flex2, 0.0, math.radians(102.0))
        out[base + 3] = np.clip(flex3, 0.0, math.radians(74.0))
    return out


def _relaxed_dancer_finger_angles():
    """手が隠れた・ブレたフレームで使う自然な脱力ダンサーカーブ（棒立ちパーゼロ）。"""
    import numpy as np

    d = math.radians
    return np.array([
        # Thumb: cmc_flex, cmc_opp, mcp, ip
        d(12), d(12), d(16), d(10),
        # Index: mcp_flex, splay, pip, dip
        d(14), d(4), d(20), d(12),
        # Middle
        d(18), d(0), d(24), d(14),
        # Ring
        d(22), d(-3), d(28), d(16),
        # Little
        d(26), d(-6), d(32), d(18),
    ], dtype=np.float64)


def _finger_angles_to_vrm_tracks(angles_seq, detected_mask, raw_times, out_t, times, win, is_left: bool) -> dict:
    """検出済み 20 角度列を欠損補間・脱力フォールバック・平滑化し、VRM 15 指ボーンの回転トラックへ変換する。
    idle.json / dance.json で検証済みの正確な符号:
      左手屈曲 = -Z / 右手屈曲 = +Z、親指 = +X, ±Y, ±Z
    """
    import numpy as np
    from scipy.signal import savgol_filter

    n_raw = len(raw_times)
    out_n = len(out_t)
    relaxed = _relaxed_dancer_finger_angles()
    filled = np.tile(relaxed, (n_raw, 1))
    det_idx = np.where(detected_mask)[0]

    if len(det_idx) >= 2:
        # 短い欠損（<= 10 フレーム ≈ 0.33秒）は線形補間、長い欠損は自然な脱力カーブへ滑らかにフェード
        for i in range(n_raw):
            if detected_mask[i]:
                filled[i] = angles_seq[i]
            else:
                pos = int(np.searchsorted(det_idx, i))
                prev_i = det_idx[pos - 1] if pos > 0 else None
                next_i = det_idx[pos] if pos < len(det_idx) else None
                if prev_i is not None and next_i is not None and (next_i - prev_i) <= 10:
                    u = (i - prev_i) / (next_i - prev_i)
                    filled[i] = angles_seq[prev_i] * (1.0 - u) + angles_seq[next_i] * u
                else:
                    dist = min(
                        (i - prev_i) if prev_i is not None else 999,
                        (next_i - i) if next_i is not None else 999,
                    )
                    blend = max(0.0, 1.0 - dist / 8.0)
                    ref_i = prev_i if (prev_i is not None and (next_i is None or (i - prev_i) <= (next_i - i))) else next_i
                    filled[i] = angles_seq[ref_i] * blend + relaxed * (1.0 - blend)
    elif len(det_idx) == 1:
        filled[:] = angles_seq[det_idx[0]] * 0.5 + relaxed * 0.5

    # 出力タイムスタンプへリサンプリング＆タイト平滑化（指ブルブルを除去しつつキレを保持）
    ang_out = np.empty((out_n, 20), dtype=np.float64)
    for k in range(20):
        ang_out[:, k] = np.interp(out_t, raw_times, filled[:, k])
    if win >= 5:
        ang_out = savgol_filter(ang_out, window_length=win, polyorder=2, axis=0)

    round4 = lambda a: np.round(a, 4).reshape(-1).tolist()
    side = "left" if is_left else "right"
    z_sign = -1.0 if is_left else 1.0   # 左手=-Z で屈曲、右手=+Z で屈曲
    y_sign = 1.0 if is_left else -1.0   # 親指対立・開き方向の左右対称符号
    tracks = {}

    # 親指 3 ボーン
    q_t1 = _euler_xyz_to_quat(ang_out[:, 0] * 0.75, y_sign * ang_out[:, 1] * 0.75, y_sign * ang_out[:, 0] * 0.45)
    q_t2 = _euler_xyz_to_quat(ang_out[:, 2] * 0.55, y_sign * ang_out[:, 2] * 0.70, y_sign * ang_out[:, 2] * 0.35)
    q_t3 = _euler_xyz_to_quat(ang_out[:, 3] * 0.45, y_sign * ang_out[:, 3] * 0.65, y_sign * ang_out[:, 3] * 0.30)
    tracks[f"{side}ThumbMetacarpal"] = {"rotation": {"times": times, "values": round4(q_t1)}}
    tracks[f"{side}ThumbProximal"] = {"rotation": {"times": times, "values": round4(q_t2)}}
    tracks[f"{side}ThumbDistal"] = {"rotation": {"times": times, "values": round4(q_t3)}}

    # 4本指 × 3 ボーン
    zero = np.zeros(out_n, dtype=np.float64)
    for fi, fname in enumerate(("Index", "Middle", "Ring", "Little")):
        base = 4 + fi * 4
        flex1 = ang_out[:, base + 0]
        splay1 = ang_out[:, base + 1]
        flex2 = ang_out[:, base + 2]
        flex3 = ang_out[:, base + 3]
        q_p = _euler_xyz_to_quat(zero, -y_sign * splay1, z_sign * flex1)
        q_i = _euler_xyz_to_quat(zero, zero, z_sign * flex2)
        q_d = _euler_xyz_to_quat(zero, zero, z_sign * flex3)
        tracks[f"{side}{fname}Proximal"] = {"rotation": {"times": times, "values": round4(q_p)}}
        tracks[f"{side}{fname}Intermediate"] = {"rotation": {"times": times, "values": round4(q_i)}}
        tracks[f"{side}{fname}Distal"] = {"rotation": {"times": times, "values": round4(q_d)}}

    return tracks


def _poses_to_motion_data(
    raw_poses,
    raw_joints,
    raw_times,
    target_fps: int = 30,
    total_duration: float | None = None,
    left_hand_angles=None,
    left_hand_mask=None,
    right_hand_angles=None,
    right_hand_mask=None,
) -> dict:
    import numpy as np
    from scipy.ndimage import percentile_filter
    from scipy.signal import savgol_filter

    end_time = float(total_duration) if (total_duration and total_duration > raw_times[-1]) else float(raw_times[-1])
    duration = max(end_time, float(raw_times[-1] - raw_times[0]))
    out_n = max(10, int(round(duration * target_fps)) + 1)
    out_t = np.linspace(0.0, duration, out_n)
    # 30fps + 3次 Savitzky-Golay (win=9, polyorder=3 = 0.30秒):
    # ダンスの鋭いヒット（加速度ピーク）を残しつつ、NLF 特有のフレーム間ガタつきだけを滑らかに除去する
    win = min(9, out_n if out_n % 2 == 1 else out_n - 1)
    poly_ord = 3 if win >= 7 else 2
    times = [round(i / target_fps, 4) for i in range(out_n)]
    round4 = lambda a: np.round(a, 4).reshape(-1).tolist()
    tracks = {}

    torso_bones = {"hips", "spine", "chest", "upperChest", "neck", "head"}
    shoulder_bones = {"leftShoulder", "rightShoulder"}
    hand_foot_bones = {"leftHand", "rightHand", "leftFoot", "rightFoot", "leftToes", "rightToes"}

    for smpl_i, vrm_bone in SMPL_TO_VRM:
        if smpl_i >= raw_poses.shape[1]:
            continue
        q_raw = _aa_to_quat(raw_poses[:, smpl_i, :])
        if smpl_i == 0:
            q_raw = np.stack([q_raw[:, 3], -q_raw[:, 2], q_raw[:, 1], -q_raw[:, 0]], axis=-1)

        # 関節の役割に応じた現実的なスパイク除去＆角速度上限（30fps 基準：53°/frame の異常フリップを完全遮断）
        if vrm_bone in shoulder_bones:
            med_deg, vel_deg = 32.0, 14.0
        elif vrm_bone in torso_bones:
            med_deg, vel_deg = 42.0, 16.0
        elif vrm_bone in hand_foot_bones:
            med_deg, vel_deg = 48.0, 24.0
        else:
            med_deg, vel_deg = 55.0, 26.0

        q_clean, t_clean = _despike_quat(q_raw, raw_times, med_deg)
        q_clean = q_clean.copy()
        for t in range(1, len(q_clean)):
            if np.dot(q_clean[t - 1], q_clean[t]) < 0:
                q_clean[t] = -q_clean[t]
        q = np.empty((out_n, 4), dtype=np.float64)
        for k in range(4):
            q[:, k] = np.interp(out_t, t_clean, q_clean[:, k])
        q = q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-8)
        q = _clamp_angular_velocity(q, vel_deg)
        if win >= 5:
            q = savgol_filter(q, window_length=win, polyorder=poly_ord, axis=0)
            q = q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-8)
        # 鎖骨（Shoulder）の過剰な上下ブレだけ軽く抑えて肩ラインを自然にする
        if vrm_bone in shoulder_bones:
            ident = np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)
            q = np.where(q[:, 3:4] < 0, -q, q)
            q = q * 0.72 + ident * 0.28
            q = q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-8)
        tracks[vrm_bone] = {"rotation": {"times": times, "values": round4(q)}}

    # 左右 30 本の指トラックをマージ
    if left_hand_angles is not None and left_hand_mask is not None:
        tracks.update(_finger_angles_to_vrm_tracks(left_hand_angles, left_hand_mask, raw_times, out_t, times, win, is_left=True))
    if right_hand_angles is not None and right_hand_mask is not None:
        tracks.update(_finger_angles_to_vrm_tracks(right_hand_angles, right_hand_mask, raw_times, out_t, times, win, is_left=False))

    joints = np.empty((out_n, 22, 3), dtype=np.float64)
    for j in range(22):
        for k in range(3):
            joints[:, j, k] = np.interp(out_t, raw_times, raw_joints[:, j, k])
    if win >= 5:
        joints = savgol_filter(joints, window_length=win, polyorder=poly_ord, axis=0)

    # 接地重視の床ロック: 1.2 秒窓の下位 15% 分位で接地足を捉え、ジャンプはしっかり浮かせつつ歩行・ステップの浮き沈みを軽減
    foot_min = np.min(joints[:, [7, 8, 10, 11], 1], axis=1)
    p_win = max(5, min(int(round(target_fps * 1.2)), out_n))
    floor_base = percentile_filter(foot_min, percentile=15, size=p_win, mode="nearest")
    s_win = min(31, out_n if out_n % 2 == 1 else out_n - 1)
    floor_curve = (
        savgol_filter(floor_base, window_length=s_win, polyorder=1)
        if s_win >= 5
        else floor_base
    )
    joints[:, :, 1] -= floor_curve[:, None]

    legs = np.linalg.norm(joints[:, 1] - joints[:, 4], axis=-1) + np.linalg.norm(joints[:, 4] - joints[:, 7], axis=-1)
    pelvis_above = joints[:, 0, 1] - (joints[:, 1, 1] + joints[:, 2, 1]) * 0.5
    hips_height = max(float(np.median(legs + pelvis_above)) + float(np.percentile(joints[:, 7, 1], 5)), 0.5)
    pos = joints[:, 0] - joints[0, 0] * np.array([1, 0, 1])
    tracks["hips"]["position"] = {"times": times, "values": round4(pos / hips_height)}
    return {"duration": times[-1], "tracks": tracks}


@app.cls(image=image, gpu=GPU, timeout=120, scaledown_window=120, min_containers=KEEP_WARM, max_containers=3)
class PoseWorker:
    @modal.enter()
    def load(self) -> None:
        import torch
        import torchvision  # noqa: F401  # torchvision::nms を TorchScript に登録するため必須

        t0 = time.time()
        vram_gb = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)
        self.gpu_name = torch.cuda.get_device_name(0)
        # 固定バッチサイズ 16 で load() と extract() のテンソル形状を完全一致させ、初回 40〜55 秒の TorchScript 再コンパイルを根絶！
        self.default_batch_size = 16
        self.model = torch.jit.load(NLF_PATH).cuda().eval()
        self.use_smplx = False  # 引き動画では SMPL (22関節) の方がキレ・速度とも圧倒的に高い
        self.use_max_det = True
        with torch.inference_mode():
            dummy = torch.zeros((self.default_batch_size, 3, 360, 640), dtype=torch.uint8, device="cuda")
            try:
                self.model.detect_smpl_batched(dummy, max_detections=3)
            except (TypeError, RuntimeError):
                self.use_max_det = False
                self.model.detect_smpl_batched(dummy)
        # MediaPipe TFLite ランタイムも起動時に 1 回初期化しておく
        if os.path.exists(HAND_TASK_PATH):
            try:
                import mediapipe as mp
                from mediapipe.tasks import python as mp_python
                from mediapipe.tasks.python import vision as mp_vision
                opts = mp_vision.HandLandmarkerOptions(
                    base_options=mp_python.BaseOptions(model_asset_path=HAND_TASK_PATH),
                    running_mode=mp_vision.RunningMode.IMAGE,
                    num_hands=1,
                )
                det = mp_vision.HandLandmarker.create_from_options(opts)
                det.close()
            except Exception as exc:
                print(f"[modal-nlf] mediapipe warmup note: {exc}", flush=True)
        print(
            f"[modal-nlf] loaded & warmed (batch={self.default_batch_size}, 360x640) in {time.time() - t0:.1f}s "
            f"(gpu={self.gpu_name}, max_det={self.use_max_det})",
            flush=True,
        )

    @modal.method()
    def warmup(self) -> dict:
        return {
            "ok": True,
            "provider": "nlf-modal-hands-30fps",
            "gpu": self.gpu_name,
            "smplx": self.use_smplx,
            "max_det": self.use_max_det,
            "hands": os.path.exists(HAND_TASK_PATH),
        }

    def _extract_hands_from_crops(self, frames_hi, hand_boxes_l, hand_boxes_r):
        """元解像度フレームからクロップした左右の手へ MediaPipe HandLandmarker を 4 スレッド並列で実行し、
        各フレームの 20 角度配列と検出マスクを返す。"""
        import cv2
        import mediapipe as mp
        import numpy as np
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision as mp_vision

        n = len(frames_hi)
        ang_l = np.zeros((n, 20), dtype=np.float64)
        ang_r = np.zeros((n, 20), dtype=np.float64)
        mask_l = np.zeros(n, dtype=bool)
        mask_r = np.zeros(n, dtype=bool)
        if not os.path.exists(HAND_TASK_PATH) or n == 0:
            return ang_l, mask_l, ang_r, mask_r

        tls = threading.local()

        def get_detector():
            det = getattr(tls, "det", None)
            if det is None:
                opts = mp_vision.HandLandmarkerOptions(
                    base_options=mp_python.BaseOptions(model_asset_path=HAND_TASK_PATH),
                    running_mode=mp_vision.RunningMode.IMAGE,
                    num_hands=1,
                    min_hand_detection_confidence=0.20,
                    min_hand_presence_confidence=0.20,
                    min_tracking_confidence=0.20,
                )
                det = mp_vision.HandLandmarker.create_from_options(opts)
                tls.det = det
            return det

        def run_one(args):
            idx, box, is_left = args
            if box is None:
                return idx, is_left, None
            x0, y0, x1, y1 = box
            img = frames_hi[idx]
            h, w = img.shape[:2]
            x0, y0 = max(0, int(x0)), max(0, int(y0))
            x1, y1 = min(w, int(x1)), min(h, int(y1))
            if x1 - x0 < 24 or y1 - y0 < 24:
                return idx, is_left, None
            crop = cv2.resize(img[y0:y1, x0:x1], (256, 256), interpolation=cv2.INTER_LINEAR)
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(crop))
            res = get_detector().detect(mp_img)
            if not res.hand_world_landmarks:
                return idx, is_left, None
            lm = [(p.x, p.y, p.z) for p in res.hand_world_landmarks[0]]
            return idx, is_left, _landmarks_to_finger_angles(lm, is_left=is_left)

        # 指は 2 フレームおき（約 15fps）で並列推論し 30fps へ滑らか補間 → 速度 2 倍＆滑らかさ維持
        jobs = []
        for i in range(0, n, 2):
            if hand_boxes_l[i] is not None:
                jobs.append((i, hand_boxes_l[i], True))
            if hand_boxes_r[i] is not None:
                jobs.append((i, hand_boxes_r[i], False))

        with ThreadPoolExecutor(max_workers=4) as ex:
            for idx, is_left, angles in ex.map(run_one, jobs):
                if angles is None:
                    continue
                if is_left:
                    ang_l[idx] = angles
                    mask_l[idx] = True
                else:
                    ang_r[idx] = angles
                    mask_r[idx] = True

        return ang_l, mask_l, ang_r, mask_r

    @modal.method()
    def extract(self, video_bytes: bytes, target_fps: int = 30, batch_size: int | None = None) -> dict:
        import cv2
        import numpy as np
        import torch

        started = time.time()
        if batch_size is None:
            batch_size = self.default_batch_size
        with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
            tmp.write(video_bytes)
            video_path = tmp.name

        try:
            cap = cv2.VideoCapture(video_path)
            src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
            step = max(1, int(round(src_fps / target_fps)))
            frames_nlf, frames_hi, frame_times = [], [], []
            idx = 0
            while True:
                ok, frame = cap.read()
                if not ok:
                    break
                if idx % step == 0:
                    rgb_orig = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                    h0, w0 = rgb_orig.shape[:2]
                    # 手元クロップ用に高解像度 (最大 960px) を保持し、NLF 用には高速な 640px を用意
                    if max(h0, w0) > 960:
                        sh = 960 / max(h0, w0)
                        hi = cv2.resize(rgb_orig, (int(w0 * sh), int(h0 * sh)))
                    else:
                        hi = rgb_orig
                    frames_hi.append(hi)
                    if max(h0, w0) > 640:
                        sn = 640 / max(h0, w0)
                        nlf_f = cv2.resize(rgb_orig, (int(w0 * sn), int(h0 * sn)))
                    else:
                        nlf_f = rgb_orig
                    frames_nlf.append(nlf_f)
                    frame_times.append(idx / src_fps)
                idx += 1
            cap.release()
        finally:
            if os.path.exists(video_path):
                os.remove(video_path)

        if len(frames_nlf) < 10:
            raise RuntimeError("動画フレームが不足しています")

        hi_h, hi_w = frames_hi[0].shape[:2]
        nlf_h, nlf_w = frames_nlf[0].shape[:2]
        sx_hi = hi_w / max(nlf_w, 1)
        sy_hi = hi_h / max(nlf_h, 1)

        raw_joints, raw_poses, raw_times = [], [], []
        kept_frames_hi = []
        hand_boxes_l, hand_boxes_r = [], []
        track_pelvis = None
        miss_streak = 0
        video_duration = float(frame_times[-1]) if frame_times else 0.0

        def make_hand_box(j2d_frame, wrist_i: int, elbow_i: int):
            if j2d_frame is None or len(j2d_frame) <= max(wrist_i, elbow_i):
                return None
            wx, wy = float(j2d_frame[wrist_i, 0]) * sx_hi, float(j2d_frame[wrist_i, 1]) * sy_hi
            ex, ey = float(j2d_frame[elbow_i, 0]) * sx_hi, float(j2d_frame[elbow_i, 1]) * sy_hi
            if not (math.isfinite(wx) and math.isfinite(wy) and math.isfinite(ex) and math.isfinite(ey)):
                return None
            # 手のひら中心は手首から前腕延長方向へ 30% 先、BlazePalm が検出しやすい周囲コンテキスト込みの広め枠
            cx = wx + (wx - ex) * 0.30
            cy = wy + (wy - ey) * 0.30
            forearm_px = math.hypot(wx - ex, wy - ey)
            rad = max(forearm_px * 1.15, hi_h * 0.14, 100.0)
            rad = min(rad, hi_h * 0.30)
            return (cx - rad, cy - rad, cx + rad, cy + rad)

        def project_3d_to_2d_fallback(pts_cam):
            # NLF デフォルト 55° FOV（長辺基準）での透視投影フォールバック
            f = max(nlf_w, nlf_h) / (2.0 * math.tan(math.radians(55.0) * 0.5))
            z = np.maximum(pts_cam[:, 2], 0.2)
            u = pts_cam[:, 0] / z * f + nlf_w * 0.5
            v = pts_cam[:, 1] / z * f + nlf_h * 0.5
            return np.stack([u, v], axis=-1)

        pred_keys_logged = False
        t_nlf0 = time.time()
        with torch.inference_mode():
            for start in range(0, len(frames_nlf), batch_size):
                chunk = frames_nlf[start : start + batch_size]
                real_n = len(chunk)
                # 端数バッチは最後のフレームで batch_size までパディングし、TorchScript 再コンパイルを 100% 回避
                if real_n < batch_size:
                    chunk = list(chunk) + [chunk[-1]] * (batch_size - real_n)
                batch = torch.from_numpy(np.stack(chunk)).permute(0, 3, 1, 2).cuda()
                if self.use_smplx and self.use_max_det:
                    pred = self.model.detect_smpl_batched(batch, model_name="smplx", max_detections=3)
                elif self.use_smplx:
                    pred = self.model.detect_smpl_batched(batch, model_name="smplx")
                elif self.use_max_det:
                    pred = self.model.detect_smpl_batched(batch, max_detections=3)
                else:
                    pred = self.model.detect_smpl_batched(batch)
                if not pred_keys_logged:
                    print(f"[modal-nlf] pred keys={list(pred.keys())}", flush=True)
                    pred_keys_logged = True
                j_list = pred["joints3d"][:real_n]
                j2d_raw = pred.get("joints2d") or pred.get("joints2d_nonparam")
                j2d_list = j2d_raw[:real_n] if j2d_raw is not None else None
                p_raw = pred.get("pose")
                p_list = p_raw[:real_n] if p_raw is not None else None
                for bi, j_tensor in enumerate(j_list):
                    if j_tensor is None or len(j_tensor) == 0:
                        miss_streak += 1
                        continue
                    pts = j_tensor.detach().float().cpu().numpy()[:, :22, :]
                    if np.linalg.norm(pts[0, 15] - pts[0, 0]) > 10.0:
                        pts = pts / 1000.0
                    pts_smpl = np.stack([pts[:, :, 0], -pts[:, :, 1], -pts[:, :, 2]], axis=-1)
                    if track_pelvis is None or miss_streak >= 15:
                        best_i = int(np.argmin(np.abs(pts_smpl[:, 0, 0])))
                    else:
                        dists = np.linalg.norm(pts_smpl[:, 0, :] - track_pelvis, axis=-1)
                        best_i = int(np.argmin(dists))
                    cand = pts_smpl[best_i]
                    if track_pelvis is not None and miss_streak < 15 and np.linalg.norm(cand[0] - track_pelvis) >= 0.75:
                        miss_streak += 1
                        continue
                    miss_streak = 0
                    track_pelvis = cand[0].copy()
                    raw_joints.append(cand)
                    raw_times.append(frame_times[start + bi])
                    kept_frames_hi.append(frames_hi[start + bi])

                    j2d_best = None
                    if j2d_list is not None and j2d_list[bi] is not None and len(j2d_list[bi]) > best_i:
                        j2d_best = j2d_list[bi][best_i].detach().float().cpu().numpy()[:22, :2]
                    else:
                        j2d_best = project_3d_to_2d_fallback(pts[best_i])
                    hand_boxes_l.append(make_hand_box(j2d_best, wrist_i=20, elbow_i=18))
                    hand_boxes_r.append(make_hand_box(j2d_best, wrist_i=21, elbow_i=19))

                    if p_list is not None and p_list[bi] is not None and len(p_list[bi]) > best_i:
                        pose_dim = 55 if self.use_smplx else 24
                        raw_poses.append(p_list[bi][best_i].detach().float().cpu().numpy().reshape(-1, 3)[:pose_dim])

        nlf_sec = time.time() - t_nlf0
        if len(raw_joints) < 10:
            raise RuntimeError("NLF で人物を検出できませんでした")

        t_hand0 = time.time()
        ang_l, mask_l, ang_r, mask_r = self._extract_hands_from_crops(kept_frames_hi, hand_boxes_l, hand_boxes_r)
        hand_sec = time.time() - t_hand0
        l_ratio = round(float(mask_l[::2].mean()), 3) if len(mask_l) else 0.0
        r_ratio = round(float(mask_r[::2].mean()), 3) if len(mask_r) else 0.0

        motion = _poses_to_motion_data(
            np.asarray(raw_poses, dtype=np.float64),
            np.asarray(raw_joints, dtype=np.float64),
            np.asarray(raw_times, dtype=np.float64),
            target_fps=target_fps,
            total_duration=video_duration,
            left_hand_angles=ang_l,
            left_hand_mask=mask_l,
            right_hand_angles=ang_r,
            right_hand_mask=mask_r,
        )
        motion["provider"] = "nlf-modal-hands-30fps"
        motion["fps"] = target_fps
        motion["hands_detected_ratio"] = {"left": l_ratio, "right": r_ratio}
        motion["timing"] = {"nlf": round(nlf_sec, 2), "hands": round(hand_sec, 2)}
        motion["elapsed"] = round(time.time() - started, 2)
        torch.cuda.empty_cache()
        print(
            f"[modal-nlf+hands] done: duration={motion['duration']}s @ {target_fps}fps in {motion['elapsed']}s "
            f"(nlf={nlf_sec:.2f}s, hands={hand_sec:.2f}s, det L={l_ratio:.0%}/R={r_ratio:.0%}, tracks={len(motion['tracks'])})",
            flush=True,
        )
        return motion


@app.function(image=image, scaledown_window=120, min_containers=KEEP_WARM, max_containers=2)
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
        return {"ok": True, "provider": "nlf-modal-hands-30fps"}

    @web_app.post("/warmup")
    async def warmup_endpoint(sync: bool = False) -> dict:
        if sync:
            return await PoseWorker().warmup.remote.aio()
        await PoseWorker().warmup.spawn.aio()
        return {"ok": True, "warming": True}

    @web_app.post("/extract_pose")
    async def extract_pose_endpoint(file: UploadFile = File(...)) -> dict:
        data = await file.read()
        return await PoseWorker().extract.remote.aio(data)

    return web_app
