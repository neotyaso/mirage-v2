#!/usr/bin/env python3
"""YouTube からダンス動画を検索し、フル MP3 ＋ 30 秒チャンクごとの 3D モーション JSON を生成する。

使い方:
    # 初回（動画・フル MP3 取得 ＋ チャンク 0 を生成）
    motion/.venv/bin/python motion/learn_dance.py "iKON LOVE SCENARIO" --chunk-sec 30

    # バックグラウンド先読み（チャンク k を生成）
    motion/.venv/bin/python motion/learn_dance.py --id <slug> --chunk 1 --chunk-sec 30
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MOTION_DIR = ROOT / "motion"
PUBLIC_MOTIONS = ROOT / "studio" / "public" / "motions" / "learned"
PUBLIC_AUDIO = ROOT / "studio" / "public" / "audio" / "learned"
MODEL_PATH = MOTION_DIR / "pose_landmarker_heavy.task"
MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
    "pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task"
)
TARGET_FPS = 30
OVERLAP_SEC = 0.5

if str(MOTION_DIR) not in sys.path:
    sys.path.insert(0, str(MOTION_DIR))


def log(msg: str) -> None:
    print(f"[learn_dance] {msg}", file=sys.stderr, flush=True)


def extract_youtube_id(url: str) -> str:
    """YouTube の各種 URL 形式から 11 文字の動画 ID を抽出する。"""
    s = url.strip()
    patterns = [
        r"(?:v=|/v/|/embed/|/shorts/|youtu\.be/)([A-Za-z0-9_-]{11})",
    ]
    for pat in patterns:
        m = re.search(pat, s)
        if m:
            return m.group(1)
    return ""


def normalize_query(raw: str) -> str:
    """キャッシュ一致用のクエリ正規化（表記ゆれ・ダンス/踊って等の語尾を吸収）。"""
    s = raw.strip().lower()
    yt_id = extract_youtube_id(s)
    if yt_id:
        return f"yt:{yt_id}"
    s = re.sub(r"[\s　]+", " ", s)
    # 末尾や単独の「ダンス」「踊って欲しい」「dance」「cover」などを除去
    s = re.sub(r"(を|で)?(踊って|ダンスして)(ほしい|欲しい|ください|ね|くれ|みて)?$", "", s).strip()
    s = re.sub(r"(の)?ダンス$", "", s).strip()
    s = re.sub(r"\b(dance|cover|solo|mirrored|choreo|choreography|practice)\b", "", s)
    s = re.sub(r"[\s　]+", " ", s).strip()
    return s or raw.strip().lower()


def find_existing_cache(query: str = "", video_url: str = "") -> tuple[str, dict] | None:
    """既存の learned キャッシュから同じ曲・同じ動画IDのものを探して (slug, meta) を返す。"""
    if not PUBLIC_MOTIONS.exists():
        return None
    target_vid = extract_youtube_id(video_url) or extract_youtube_id(query)
    target_norm = normalize_query(query) if query and not target_vid else ""

    for meta_file in sorted(PUBLIC_MOTIONS.glob("*.meta.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
        except Exception:
            continue
        slug = meta.get("id") or meta_file.stem.replace(".meta", "")
        raw_video = PUBLIC_AUDIO / f"{slug}.raw.mp4"
        audio_file = PUBLIC_AUDIO / f"{slug}.mp3"
        if not (raw_video.exists() and audio_file.exists()):
            continue

        cached_vid = meta.get("videoId") or extract_youtube_id(meta.get("sourceUrl", ""))
        if target_vid and cached_vid and target_vid == cached_vid:
            return slug, meta

        if target_norm:
            candidates = {
                meta.get("normalizedQuery", ""),
                normalize_query(meta.get("rawQuery", "")) if meta.get("rawQuery") else "",
                normalize_query(meta.get("query", "")) if meta.get("query") else "",
            }
            if target_norm in candidates:
                return slug, meta
    return None


def make_slug(query: str) -> str:
    norm = normalize_query(query)
    ascii_part = re.sub(r"[^a-z0-9]+", "-", norm).strip("-")[:32]
    digest = hashlib.sha1(norm.encode("utf-8")).hexdigest()[:8]
    return f"{ascii_part}-{digest}" if ascii_part else f"dance-{digest}"


def ensure_model() -> Path:
    if not MODEL_PATH.exists():
        log(f"downloading {MODEL_PATH.name}...")
        urllib.request.urlretrieve(MODEL_URL, MODEL_PATH)
    return MODEL_PATH


def clean_search_base(raw: str) -> str:
    q = raw.strip()
    # 《本人映像》【MV】などの装飾タグを除去して検索ヒット率を上げる
    q = re.sub(r"[《【\[](?:[^》】\]]*)[》】\]]", " ", q)
    # 「〜踊って欲しい」「〜のダンス」などの依頼語尾を落としてからソロ動画を優先検索する
    q = re.sub(r"(を|で)?(踊って|ダンスして)(ほしい|欲しい|ください|ね|くれ|みて)?$", "", q).strip()
    q = re.sub(r"(の)?ダンス$", "", q).strip()
    q = re.sub(r"[\s　]+", " ", q).strip()
    return q or raw.strip()


def build_search_query(raw: str) -> str:
    q = clean_search_base(raw)
    if not re.search(r"\bsolo\b|ソロ|1人|ひとり", q, re.IGNORECASE):
        q = f"{q} dance cover solo"
    return q


def extract_search_entries(info: dict) -> list[dict]:
    """yt-dlp の検索結果 JSON から有効な動画エントリのみ抽出する（0件時に ytsearch:... を誤混入させない）。"""
    raw_entries = info.get("entries")
    if isinstance(raw_entries, list):
        items = raw_entries
    elif info.get("_type") != "playlist":
        items = [info]
    else:
        items = []
    out: list[dict] = []
    for e in items:
        if not isinstance(e, dict):
            continue
        cand = str(e.get("webpage_url") or e.get("url") or e.get("id") or "")
        if not cand or cand.startswith("ytsearch"):
            continue
        out.append(e)
    return out


def run_yt_dlp(args: list[str]) -> subprocess.CompletedProcess:
    yt_dlp = Path(sys.executable).parent / "yt-dlp"
    cmd = [str(yt_dlp)] if yt_dlp.exists() else [sys.executable, "-m", "yt_dlp"]
    return subprocess.run(
        cmd
        + [
            "--js-runtimes",
            "node",
            "--remote-components",
            "ejs:github",
        ]
        + args,
        capture_output=True,
        text=True,
    )


def _normalize_extract_url(raw: str) -> str:
    u = raw.strip().rstrip("/")
    if not u:
        return ""
    if u.endswith("/extract_pose"):
        return u
    if u.endswith("/generate"):
        return re.sub(r"/generate$", "/extract_pose", u)
    return f"{u}/extract_pose"


def get_colab_extract_urls() -> list[str]:
    """COLAB_EXTRACT_URLS（カンマ区切り）優先、未設定時は NEXT_PUBLIC_MOTION_URL から抽出 URL 一覧を返す。"""
    raw = os.environ.get("COLAB_EXTRACT_URLS", "").strip()
    fallback = os.environ.get("NEXT_PUBLIC_MOTION_URL", "").strip()
    env_local = ROOT / "studio" / ".env.local"
    if env_local.exists():
        for line in env_local.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            if not raw and s.startswith("COLAB_EXTRACT_URLS="):
                raw = s.split("=", 1)[1].strip()
            elif not fallback and s.startswith("NEXT_PUBLIC_MOTION_URL="):
                fallback = s.split("=", 1)[1].strip()
    source = raw or fallback
    if not source:
        return []
    urls: list[str] = []
    for part in source.split(","):
        norm = _normalize_extract_url(part)
        if norm and norm not in urls:
            urls.append(norm)
    return urls


def prewarm_modal_workers(urls: list[str], count: int = 4) -> None:
    """YouTube ダウンロード中に裏で Modal GPU コンテナを複数台先行起動しておく。"""
    for u in urls:
        if ".modal.run" not in u:
            continue
        warm_url = re.sub(r"/extract_pose$", f"/warmup?count={count}", u)
        try:
            subprocess.Popen(
                ["curl", "-fsSL", "-m", "15", "-X", "POST", warm_url],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except Exception:
            pass


def extract_motion_colab(video_path: Path, extract_url: str) -> dict:
    # -F は自動で POST になり、-L 併用時に Modal の 303 リダイレクトを正しく GET 追跡できる（-X POST を付けない）
    res = subprocess.run(
        ["curl", "-fsSL", "-m", "240", "-F", f"file=@{video_path}", extract_url],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        raise RuntimeError(f"curl failed: {res.stderr.strip()[:240]}")
    data = json.loads(res.stdout)
    if not data.get("tracks") or not data.get("duration"):
        raise RuntimeError(f"invalid colab response: {res.stdout[:200]}")
    return data


def probe_duration(media_path: Path) -> float:
    res = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(media_path),
        ],
        capture_output=True,
        text=True,
    )
    if res.returncode == 0 and res.stdout.strip():
        return float(res.stdout.strip())
    return 0.0


def trim_motion(motion: dict, lead_sec: float, keep_sec: float) -> dict:
    """前後オーバーラップ付きで解析したモーションから [lead_sec, lead_sec + keep_sec] だけを切り出す。"""
    if lead_sec <= 1e-4 and float(motion.get("duration", 0)) <= keep_sec + 0.1:
        return motion
    tracks = motion.get("tracks", {})
    hips_rot = tracks.get("hips", {}).get("rotation", {})
    orig_times = hips_rot.get("times", [])
    if not orig_times:
        return motion
    end_t = lead_sec + keep_sec
    indices = [i for i, t in enumerate(orig_times) if lead_sec - 1e-3 <= t <= end_t + 1e-3]
    if len(indices) < 2:
        return motion
    t0 = orig_times[indices[0]]
    new_times = [round(orig_times[i] - t0, 4) for i in indices]
    new_tracks = {}
    for bone, tr in tracks.items():
        entry = {}
        if "rotation" in tr:
            vals = tr["rotation"]["values"]
            sliced = []
            for i in indices:
                sliced.extend(vals[i * 4 : i * 4 + 4])
            entry["rotation"] = {"times": new_times, "values": sliced}
        if "position" in tr:
            vals = tr["position"]["values"]
            sliced = []
            for i in indices:
                sliced.extend(vals[i * 3 : i * 3 + 3])
            entry["position"] = {"times": new_times, "values": sliced}
        new_tracks[bone] = entry
    out = dict(motion)
    out["duration"] = new_times[-1]
    out["tracks"] = new_tracks
    return out


def extract_motion_local(video_path: Path, target_fps: int = TARGET_FPS) -> dict:
    import cv2
    import mediapipe as mp
    import numpy as np
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision
    from scipy.signal import savgol_filter

    from retarget import to_motion_data

    def mp33_to_smpl22(lm) -> np.ndarray:
        p = np.array([[pt.x, -pt.y, -pt.z] for pt in lm], dtype=np.float64)
        l_hip, r_hip = p[23], p[24]
        pelvis = (l_hip + r_hip) * 0.5
        l_sh, r_sh = p[11], p[12]
        sh_mid = (l_sh + r_sh) * 0.5
        spine1 = pelvis + (sh_mid - pelvis) * 0.30
        spine2 = pelvis + (sh_mid - pelvis) * 0.58
        spine3 = pelvis + (sh_mid - pelvis) * 0.85
        neck = sh_mid + (p[0] - sh_mid) * 0.35
        head = p[0]
        l_collar = sh_mid + (l_sh - sh_mid) * 0.45
        r_collar = sh_mid + (r_sh - sh_mid) * 0.45
        return np.stack(
            [
                pelvis, l_hip, r_hip, spine1,
                p[25], p[26], spine2,
                p[27], p[28], spine3,
                p[31], p[32], neck,
                l_collar, r_collar, head,
                l_sh, r_sh, p[13], p[14], p[15], p[16],
            ],
            axis=0,
        )

    options = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(ensure_model())),
        running_mode=vision.RunningMode.VIDEO,
        num_poses=3,
    )

    cap = cv2.VideoCapture(str(video_path))
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    step = max(1, int(round(src_fps / target_fps)))
    raw_joints = []
    raw_times = []
    last_valid = None
    track_center = (0.5, 0.5)
    frame_idx = 0

    with vision.PoseLandmarker.create_from_options(options) as detector:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if frame_idx % step == 0:
                ts_ms = int(frame_idx * 1000 / src_fps)
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                res = detector.detect_for_video(mp_image, ts_ms)
                if res.pose_world_landmarks and res.pose_landmarks:
                    best_i = 0
                    best_dist = 1e9
                    for idx, img_lm in enumerate(res.pose_landmarks):
                        cx = (img_lm[23].x + img_lm[24].x) * 0.5
                        cy = (img_lm[23].y + img_lm[24].y) * 0.5
                        d = (cx - track_center[0]) ** 2 + (cy - track_center[1]) ** 2
                        if d < best_dist:
                            best_dist = d
                            best_i = idx
                    if last_valid is None or best_dist < 0.0625:
                        img_lm = res.pose_landmarks[best_i]
                        track_center = ((img_lm[23].x + img_lm[24].x) * 0.5, (img_lm[23].y + img_lm[24].y) * 0.5)
                        last_valid = mp33_to_smpl22(res.pose_world_landmarks[best_i])
                if last_valid is not None:
                    raw_joints.append(last_valid)
                    raw_times.append(frame_idx / src_fps)
            frame_idx += 1
    cap.release()

    if len(raw_joints) < 10:
        raise RuntimeError("動画から人物の全身を検出できませんでした")

    arr = np.asarray(raw_joints, dtype=np.float64)
    times_arr = np.asarray(raw_times, dtype=np.float64)
    duration = float(times_arr[-1] - times_arr[0])
    out_n = max(10, int(round(duration * target_fps)) + 1)
    out_t = np.linspace(times_arr[0], times_arr[-1], out_n)
    resampled = np.empty((out_n, 22, 3), dtype=np.float64)
    for j in range(22):
        for k in range(3):
            resampled[:, j, k] = np.interp(out_t, times_arr, arr[:, j, k])

    win = min(9, out_n if out_n % 2 == 1 else out_n - 1)
    if win >= 5:
        resampled = savgol_filter(resampled, window_length=win, polyorder=2, axis=0)
    win_z = min(13, out_n if out_n % 2 == 1 else out_n - 1)
    if win_z >= 5:
        resampled[:, :, 2] = savgol_filter(resampled[:, :, 2], window_length=win_z, polyorder=2, axis=0)

    floor_y = np.percentile(np.minimum(resampled[:, 7, 1], resampled[:, 8, 1]), 5)
    resampled[:, :, 1] -= floor_y
    return to_motion_data(resampled)


DEFAULT_HEAD_CHUNKS = [8.0, 7.5, 10.0]


def chunk_bounds(chunk_idx: int, head_chunks: list[float], chunk_sec: float) -> tuple[float, float]:
    """段階チャンク（先頭 head_chunks、以降 chunk_sec）の (開始秒, 長さ秒) を返す。"""
    if chunk_idx < len(head_chunks):
        start = sum(head_chunks[:chunk_idx])
        return float(start), float(head_chunks[chunk_idx])
    head_sum = sum(head_chunks)
    return float(head_sum + (chunk_idx - len(head_chunks)) * chunk_sec), float(chunk_sec)


def calc_num_chunks(total_dur: float, head_chunks: list[float], chunk_sec: float) -> int:
    if total_dur <= 0:
        return 1
    acc = 0.0
    for i, h in enumerate(head_chunks):
        acc += h
        if total_dur <= acc:
            return i + 1
    return len(head_chunks) + math.ceil((total_dur - acc) / chunk_sec)


def _is_pid_alive(pid_text: str) -> bool:
    try:
        pid = int(pid_text.strip())
        if pid <= 0:
            return False
        os.kill(pid, 0)
        return True
    except (ValueError, ProcessLookupError):
        return False
    except PermissionError:
        return True


def process_chunk(
    slug: str,
    raw_video: Path,
    chunk_idx: int,
    head_chunks: list[float],
    chunk_sec: float,
    total_dur: float,
    force: bool,
    worker_idx: int | None = None,
    bypass_lock: bool = False,
) -> dict:
    start_sec, target_len = chunk_bounds(chunk_idx, head_chunks, chunk_sec)
    chunk_file = PUBLIC_MOTIONS / f"{slug}_c{chunk_idx}.json"
    lock_file = PUBLIC_MOTIONS / f"{slug}_c{chunk_idx}.lock"
    batch_lock_file = PUBLIC_MOTIONS / f"{slug}.batch.lock"

    # バックグラウンドの FIFO バッチプロセスが稼働中なら、ブラウザからの個別リクエストは勝手に Modal へ投げず完了を待つ
    if not force and not bypass_lock and chunk_idx >= 1 and not chunk_file.exists() and batch_lock_file.exists():
        try:
            bpid_txt = batch_lock_file.read_text(encoding="utf-8").strip()
        except OSError:
            bpid_txt = ""
        if bpid_txt and bpid_txt != str(os.getpid()) and _is_pid_alive(bpid_txt):
            wait_start = time.time()
            while not chunk_file.exists() and (time.time() - wait_start) < 240:
                try:
                    cur_txt = batch_lock_file.read_text(encoding="utf-8").strip()
                    if not cur_txt or not _is_pid_alive(cur_txt):
                        break
                except OSError:
                    break
                time.sleep(0.20)

    # 先行起動された別プロセスが同じチャンクを生成中なら、二重計算せず完了を待つ（Straggler 救済時は bypass_lock=True で即並走）
    if not force and not bypass_lock and not chunk_file.exists() and lock_file.exists():
        wait_start = time.time()
        while lock_file.exists() and not chunk_file.exists() and (time.time() - wait_start) < 240:
            try:
                if not _is_pid_alive(lock_file.read_text(encoding="utf-8")):
                    lock_file.unlink(missing_ok=True)
                    break
            except OSError:
                break
            time.sleep(0.25)

    if not force and chunk_file.exists():
        data = json.loads(chunk_file.read_text(encoding="utf-8"))
        return {
            "chunk": chunk_idx,
            "startSec": round(start_sec, 3),
            "motionUrl": f"/motions/learned/{slug}_c{chunk_idx}.json",
            "duration": data.get("duration", target_len),
            "cached": True,
        }

    if total_dur > 0 and start_sec >= total_dur - 0.5:
        raise RuntimeError(f"chunk {chunk_idx} exceeds video duration ({total_dur:.1f}s)")
    ov = 0.5 if chunk_idx <= 2 else OVERLAP_SEC
    keep_sec = min(target_len, total_dur - start_sec) if total_dur > 0 else target_len
    lead_sec = ov if start_sec >= ov else 0.0
    cut_start = start_sec - lead_sec
    cut_len = keep_sec + lead_sec + ov

    wrote_lock = not bypass_lock
    if wrote_lock:
        lock_file.write_text(str(os.getpid()), encoding="utf-8")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            cut_video = Path(tmp) / f"c{chunk_idx}.mp4"
            log(f"cutting chunk {chunk_idx} ({cut_start:.1f}s + {cut_len:.1f}s)...")
            ff = subprocess.run(
                [
                    "ffmpeg", "-y", "-ss", f"{cut_start:.2f}", "-t", f"{cut_len:.2f}",
                    "-i", str(raw_video), "-vf", "fps=20", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-an", str(cut_video),
                ],
                capture_output=True,
                text=True,
            )
            if ff.returncode != 0:
                raise RuntimeError(f"ffmpeg cut failed: {ff.stderr.strip()[:300]}")

            colab_urls = get_colab_extract_urls()
            motion = None
            if colab_urls:
                # 指定された worker_idx（未指定なら chunk_idx）の Colab を最優先し、失敗時は別 URL へフェイルオーバー
                n_urls = len(colab_urls)
                base_idx = worker_idx if worker_idx is not None else chunk_idx
                ordered = [colab_urls[(base_idx + offset) % n_urls] for offset in range(n_urls)]
                for idx_u, url in enumerate(ordered):
                    try:
                        log(f"chunk {chunk_idx}: Colab NLF [{(base_idx + idx_u) % n_urls + 1}/{n_urls}] ({url})...")
                        motion = extract_motion_colab(cut_video, url)
                        break
                    except Exception as exc:
                        log(f"Colab NLF failed on {url} ({exc})")
                if motion is None:
                    log("all Colab endpoints failed; falling back to local MediaPipe...")
                    motion = extract_motion_local(cut_video, target_fps=TARGET_FPS)
            else:
                log(f"chunk {chunk_idx}: local MediaPipe...")
                motion = extract_motion_local(cut_video, target_fps=TARGET_FPS)

        motion = trim_motion(motion, lead_sec, keep_sec)
        if not chunk_file.exists() or force:
            tmp_json = PUBLIC_MOTIONS / f".{slug}_c{chunk_idx}.{os.getpid()}.tmp"
            tmp_json.write_text(json.dumps(motion), encoding="utf-8")
            tmp_json.replace(chunk_file)
    finally:
        if wrote_lock:
            lock_file.unlink(missing_ok=True)

    return {
        "chunk": chunk_idx,
        "startSec": round(start_sec, 3),
        "motionUrl": f"/motions/learned/{slug}_c{chunk_idx}.json",
        "duration": motion["duration"],
        "provider": motion.get("provider", "local"),
        "cached": False,
    }


def score_candidate(entry: dict) -> int:
    title = (entry.get("title") or "").lower()
    dur = float(entry.get("duration") or 0)
    score = 0
    if any(k in title for k in ("solo", "1人", "ひとり", "one person")):
        score += 14
    if "dance cover" in title or "踊ってみた" in title:
        score += 10
    if any(k in title for k in ("full body", "mirrored", "mirror")):
        score += 6
    # スロー再生・倍速変更・解説チュートリアル・初心者向け簡単アレンジはもっさりするので強く除外
    if any(
        k in title
        for k in ("slow", "slowed", "0.5x", "0.7x", "0.75x", "0.8x", "0.85x", "0.9x", "スロー", "ゆっくり", "倍速")
    ):
        score -= 40
    if any(
        k in title
        for k in ("tutorial", "explanation", "how to", "lesson", "easy", "beginner", "쉬운", "解説", "講座", "レクチャー")
    ):
        score -= 22
    # 複数人（グループ）動画は誤追跡が増えるため減点
    if re.search(r"\bot[2-9]\b|\bot1[0-9]\b", title) or any(
        k in title for k in ("group", "crew", "members", "relay", "random play", "dance practice", "contest", "全員")
    ):
        score -= 18
    if any(
        k in title
        for k in ("official m/v", "official mv", "music video", "reaction", "lyrics", "karaoke", "1 hour", "fancam", "live", "concert", "in public")
    ):
        score -= 22
    if 60 <= dur <= 290:
        score += 6
    elif dur > 330:
        score -= 15
    return score


def _load_audio_envelope(path: Path, max_sec: float = 90.0, env_hz: int = 50):
    import numpy as np

    sr = 8000
    res = subprocess.run(
        ["ffmpeg", "-v", "error", "-t", str(max_sec), "-i", str(path), "-f", "f32le", "-ac", "1", "-ar", str(sr), "-"],
        capture_output=True,
    )
    if res.returncode != 0 or not res.stdout:
        return None
    pcm = np.frombuffer(res.stdout, dtype=np.float32)
    hop = sr // env_hz
    n_frames = len(pcm) // hop
    if n_frames < env_hz * 5:
        return None
    frames = pcm[: n_frames * hop].reshape(n_frames, hop)
    env = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    # オンセット強調（音の立ち上がり差分）でビート合わせの精度を上げる
    diff = np.maximum(0.0, np.diff(env, prepend=env[0]))
    diff = diff - np.mean(diff)
    std = float(np.std(diff))
    return diff / std if std > 1e-6 else None


def sync_official_audio(query: str, cover_audio: Path, out_audio: Path, target_dur: float) -> str:
    """本家音源（official audio）を YouTube から取得し、カバー動画の音声と波形相互相関で同期して out_audio へ書き出す。"""
    import numpy as np
    from scipy.signal import correlate

    if re.match(r"^https?://", query.strip()):
        return ""
    clean_q = re.sub(r"\b(dance|cover|solo|mirrored|practice|choreography|tutorial|full body)\b", "", clean_search_base(query), flags=re.IGNORECASE).strip()
    if not clean_q:
        return ""
    audio_q = f"{clean_q} official audio"
    log(f"searching official audio: {audio_q}")
    info_res = run_yt_dlp(["--dump-single-json", "--flat-playlist", f"ytsearch3:{audio_q}"])
    if info_res.returncode != 0:
        return ""
    info = json.loads(info_res.stdout)
    entries = extract_search_entries(info)
    if not entries:
        return ""

    cover_env = _load_audio_envelope(cover_audio)
    if cover_env is None:
        return ""

    env_hz = 50
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        for entry in entries[:2]:
            url = entry.get("webpage_url") or entry.get("url") or f"https://www.youtube.com/watch?v={entry['id']}"
            if not url.startswith("http"):
                url = f"https://www.youtube.com/watch?v={url}"
            raw_tpl = str(tmp_dir / "orig.%(ext)s")
            dl = run_yt_dlp(["--no-playlist", "-f", "bestaudio/best", "-o", raw_tpl, url])
            if dl.returncode != 0:
                continue
            files = [p for p in tmp_dir.iterdir() if p.is_file() and p.name.startswith("orig.")]
            if not files:
                continue
            orig_file = files[0]
            orig_env = _load_audio_envelope(orig_file)
            if orig_env is None:
                continue
            # 相互相関でカバー音声と本家音源のズレ（秒）を検出
            corr = correlate(orig_env, cover_env, mode="full", method="fft")
            lags = np.arange(-(len(cover_env) - 1), len(orig_env))
            # ±20秒以内のラグのみ探索
            max_lag = 20 * env_hz
            valid = (lags >= -max_lag) & (lags <= max_lag)
            if not np.any(valid):
                continue
            v_corr = corr[valid]
            v_lags = lags[valid]
            best_idx = int(np.argmax(v_corr))
            peak_score = float(v_corr[best_idx]) / float(min(len(cover_env), len(orig_env)))
            offset_sec = float(v_lags[best_idx]) / float(env_hz)
            log(f"official audio match: score={peak_score:.3f}, offset={offset_sec:+.2f}s ({entry.get('title', '')})")
            if peak_score < 0.18:
                continue
            # offset_sec > 0: 本家音源が後ろにずれているので本家の先頭を offset_sec 削る
            # offset_sec < 0: 本家音源が早いので先頭に無音を -offset_sec 入れる
            if offset_sec >= 0:
                cmd = [
                    "ffmpeg", "-y", "-ss", f"{offset_sec:.3f}", "-i", str(orig_file),
                    "-t", f"{target_dur:.2f}", "-vn", "-acodec", "libmp3lame", "-q:a", "2", str(out_audio),
                ]
            else:
                delay_ms = int(round(-offset_sec * 1000))
                cmd = [
                    "ffmpeg", "-y", "-i", str(orig_file),
                    "-af", f"adelay={delay_ms}|{delay_ms}",
                    "-t", f"{target_dur:.2f}", "-vn", "-acodec", "libmp3lame", "-q:a", "2", str(out_audio),
                ]
            ff = subprocess.run(cmd, capture_output=True, text=True)
            if ff.returncode == 0 and out_audio.exists():
                log(f"replaced with official audio (offset={offset_sec:+.2f}s)")
                return url
    return ""


def prepare_video(
    query: str, slug: str, force: bool, first_chunk_sec: float, chunk_sec: float
) -> tuple[str, Path, Path, dict, bool]:
    if not force:
        hit = find_existing_cache(query=query)
        if hit:
            hit_slug, hit_meta = hit
            log(f"cache hit (query): {hit_slug} ({hit_meta.get('title', '')})")
            return hit_slug, PUBLIC_AUDIO / f"{hit_slug}.raw.mp4", PUBLIC_AUDIO / f"{hit_slug}.mp3", hit_meta, False

    raw_video = PUBLIC_AUDIO / f"{slug}.raw.mp4"
    audio_file = PUBLIC_AUDIO / f"{slug}.mp3"
    meta_file = PUBLIC_MOTIONS / f"{slug}.meta.json"

    if not force and raw_video.exists() and audio_file.exists() and meta_file.exists():
        return slug, raw_video, audio_file, json.loads(meta_file.read_text(encoding="utf-8")), False

    # 新規ダウンロードが必要な時だけ、YouTube 検索・取得（約7〜10秒）の裏で 4 台の GPU を並列起動開始
    dl_urls = get_colab_extract_urls()
    prewarm_modal_workers(dl_urls, count=get_worker_concurrency(dl_urls))

    search_q = build_search_query(query)
    if re.match(r"^https?://", query.strip()):
        direct_url = query.strip()
        log(f"using direct URL: {direct_url}")
        info_res = run_yt_dlp(["--dump-single-json", "--no-playlist", direct_url])
        if info_res.returncode == 0:
            info = json.loads(info_res.stdout)
            entries = [{"webpage_url": direct_url, "title": info.get("title", direct_url), "duration": info.get("duration")}]
        else:
            entries = [{"webpage_url": direct_url, "title": direct_url}]
    else:
        base_q = clean_search_base(query)
        search_candidates: list[str] = []
        for cand_q in [search_q, f"{base_q} 踊ってみた", f"{base_q} dance", base_q]:
            if cand_q and cand_q not in search_candidates:
                search_candidates.append(cand_q)
        entries = []
        last_search_err = ""
        for cand_q in search_candidates:
            log(f"searching YouTube: {cand_q}")
            info_res = run_yt_dlp(["--dump-single-json", "--flat-playlist", f"ytsearch6:{cand_q}"])
            if info_res.returncode != 0:
                last_search_err = info_res.stderr.strip()[:300]
                continue
            info = json.loads(info_res.stdout)
            entries = extract_search_entries(info)
            if entries:
                search_q = cand_q
                break
        if not entries and last_search_err:
            raise RuntimeError(f"yt-dlp search failed: {last_search_err}")
        entries.sort(key=score_candidate, reverse=True)
        entries = entries[:3]
    if not entries:
        raise RuntimeError("動画URLが見つかりませんでした")

    # 検索結果のトップ候補がすでに別クエリでキャッシュ済みならダウンロードせず再利用
    if not force:
        for entry in entries[:1]:
            cand_url = entry.get("webpage_url") or entry.get("url") or f"https://www.youtube.com/watch?v={entry['id']}"
            if not cand_url.startswith("http"):
                cand_url = f"https://www.youtube.com/watch?v={cand_url}"
            hit = find_existing_cache(video_url=cand_url)
            if hit:
                hit_slug, hit_meta = hit
                log(f"cache hit (videoId): {hit_slug} ({hit_meta.get('title', '')})")
                return hit_slug, PUBLIC_AUDIO / f"{hit_slug}.raw.mp4", PUBLIC_AUDIO / f"{hit_slug}.mp3", hit_meta, False

    last_err = "download failed"
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        for idx, entry in enumerate(entries):
            video_url = entry.get("webpage_url") or entry.get("url") or f"https://www.youtube.com/watch?v={entry['id']}"
            if not video_url.startswith("http"):
                video_url = f"https://www.youtube.com/watch?v={video_url}"
            title = entry.get("title", query)
            for old in tmp_dir.iterdir():
                if old.is_file():
                    old.unlink()
            raw_tpl = str(tmp_dir / "raw.%(ext)s")
            log(f"downloading 720p video [{idx + 1}/{len(entries)}] '{title}' (score={score_candidate(entry)})")
            dl_res = run_yt_dlp(
                [
                    "--no-playlist",
                    "--concurrent-fragments",
                    "8",
                    "-f",
                    "bestvideo[height<=720][vcodec^=avc1]+bestaudio[ext=m4a]/bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720]/best",
                    "--merge-output-format",
                    "mp4",
                    "-o",
                    raw_tpl,
                    video_url,
                ]
            )
            if dl_res.returncode != 0:
                last_err = f"yt-dlp download failed: {dl_res.stderr.strip()[:300]}"
                log(last_err)
                continue
            files = [p for p in tmp_dir.iterdir() if p.is_file() and p.name.startswith("raw.")]
            if not files:
                last_err = "動画ファイルの保存に失敗しました"
                continue
            src = files[0]
            # 新規動画で上書きする場合は古いチャンク JSON を掃除して混在を防ぐ
            for stale_chunk in PUBLIC_MOTIONS.glob(f"{slug}_c*.json"):
                stale_chunk.unlink(missing_ok=True)
            src.replace(raw_video)
            total_dur = round(float(entry.get("duration") or 0) or probe_duration(raw_video), 2)
            meta = {
                "id": slug,
                "title": title,
                "rawQuery": query.strip(),
                "normalizedQuery": normalize_query(query),
                "query": search_q,
                "videoId": extract_youtube_id(video_url),
                "sourceUrl": video_url,
                "audioSourceUrl": video_url,
                "totalDuration": total_dur,
                "firstChunkSec": DEFAULT_HEAD_CHUNKS[0],
                "headChunks": list(DEFAULT_HEAD_CHUNKS),
                "chunkSec": chunk_sec,
            }
            meta_file.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
            return slug, raw_video, audio_file, meta, True

    raise RuntimeError(last_err)


def _sync_official_audio_safe(query: str, audio_file: Path, total_dur: float) -> str:
    """本家音源の同期を一時ファイル経由で安全に行い、成功したら audio_file を差し替える。"""
    try:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            cover_tmp = tmp_dir / "cover_audio.mp3"
            official_tmp = tmp_dir / "official_audio.mp3"
            cover_tmp.write_bytes(audio_file.read_bytes())
            url = sync_official_audio(query, cover_tmp, official_tmp, total_dur)
            if url and official_tmp.exists():
                official_tmp.replace(audio_file)
                return url
    except Exception as exc:
        log(f"official audio sync skipped ({exc}); using dance video audio")
    return ""


def _resolve_chunk_plan(slug: str, meta: dict, req_first: float, req_chunk: float) -> tuple[list[float], float]:
    """既存キャッシュと矛盾しない (head_chunks, chunk_sec) を返す。"""
    if isinstance(meta.get("headChunks"), list) and meta["headChunks"]:
        return [float(x) for x in meta["headChunks"]], float(meta.get("chunkSec", req_chunk))
    if "firstChunkSec" in meta and "chunkSec" in meta:
        return [float(meta["firstChunkSec"])], float(meta["chunkSec"])
    if (PUBLIC_MOTIONS / f"{slug}_c0.json").exists():
        c = float(meta.get("chunkSec", 30.0))
        return [c], c
    return list(DEFAULT_HEAD_CHUNKS), req_chunk


def get_worker_concurrency(urls: list[str]) -> int:
    """並列実行するワーカー数。Modal (.modal.run) ならコスト効率最良の既定 3 並列。"""
    env_val = os.environ.get("EXTRACT_CONCURRENCY", "").strip()
    if not env_val:
        env_local = ROOT / "studio" / ".env.local"
        if env_local.exists():
            for line in env_local.read_text(encoding="utf-8").splitlines():
                s = line.strip()
                if s.startswith("EXTRACT_CONCURRENCY="):
                    env_val = s.split("=", 1)[1].strip()
                    break
    if env_val.isdigit():
        return max(1, min(5, int(env_val)))
    if any(".modal.run" in u for u in urls):
        return max(3, len(urls))
    return max(1, len(urls))


def extract_audio_mp3(raw_video: Path, audio_file: Path) -> None:
    log("extracting full audio mp3...")
    ff_aud = subprocess.run(
        ["ffmpeg", "-y", "-i", str(raw_video), "-vn", "-acodec", "libmp3lame", "-q:a", "3", str(audio_file)],
        capture_output=True,
        text=True,
    )
    if ff_aud.returncode != 0:
        raise RuntimeError(f"ffmpeg audio failed: {ff_aud.stderr.strip()[:300]}")


def run_batch_chunks(
    slug: str,
    raw_video: Path,
    start_chunk: int,
    end_chunk: int,
    head_chunks: list[float],
    chunk_sec: float,
    total_dur: float,
    worker_count: int,
) -> None:
    """Modal の FIFO キューに必ず c1 -> c2 -> c3... の厳密な順番で入るよう 0.35s 間隔で投入し、Straggler も救済する。"""
    batch_lock = PUBLIC_MOTIONS / f"{slug}.batch.lock"
    my_pid = str(os.getpid())
    batch_lock.write_text(my_pid, encoding="utf-8")
    try:
        indices = [k for k in range(start_chunk, end_chunk) if not (PUBLIC_MOTIONS / f"{slug}_c{k}.json").exists()]
        if not indices:
            return
        log(f"batch-extracting {len(indices)} chunks (c{start_chunk}..c{end_chunk - 1}) in strict FIFO order (workers={worker_count})...")
        with ThreadPoolExecutor(max_workers=worker_count + 2) as pool:
            futs: dict[int, object] = {}
            start_times: dict[int, float] = {}
            next_pos = 0

            initial_n = min(worker_count, len(indices))
            for _ in range(initial_n):
                k = indices[next_pos]
                next_pos += 1
                start_times[k] = time.time()
                futs[k] = pool.submit(process_chunk, slug, raw_video, k, head_chunks, chunk_sec, total_dur, False, k)
                time.sleep(0.35)

            rescued: set[int] = set()
            while futs:
                done_keys = [k for k, f in futs.items() if f.done()]
                for k in done_keys:
                    f = futs.pop(k)
                    try:
                        f.result()
                    except Exception as exc:
                        log(f"batch chunk c{k} failed: {exc}")
                    if next_pos < len(indices) and len(futs) < worker_count:
                        nk = indices[next_pos]
                        next_pos += 1
                        start_times[nk] = time.time()
                        futs[nk] = pool.submit(process_chunk, slug, raw_video, nk, head_chunks, chunk_sec, total_dur, False, nk)

                # 再生で次に必要な最小チャンク k_min がコールド起動コンテナに捕まって長時間未完了なら、
                # すでに温まっている空きコンテナへ救済ジョブを並走（16s 大判チャンクで無駄な二重実行しないよう閾値を調整）
                if futs:
                    now = time.time()
                    k_min = min(futs.keys())
                    rescue_sec = 11.0 if k_min <= 2 else 17.0
                    if (
                        k_min not in rescued
                        and (now - start_times[k_min]) > rescue_sec
                        and not (PUBLIC_MOTIONS / f"{slug}_c{k_min}.json").exists()
                    ):
                        c0_done = (PUBLIC_MOTIONS / f"{slug}_c0.json").exists()
                        later_done = any((PUBLIC_MOTIONS / f"{slug}_c{m}.json").exists() for m in range(k_min + 1, end_chunk))
                        if c0_done or later_done:
                            rescued.add(k_min)
                            log(f"rescuing next-needed chunk c{k_min} on warm container...")
                            pool.submit(process_chunk, slug, raw_video, k_min, head_chunks, chunk_sec, total_dur, False, 0, True)
                    time.sleep(0.15)
    finally:
        try:
            if batch_lock.exists() and batch_lock.read_text(encoding="utf-8").strip() == my_pid:
                batch_lock.unlink(missing_ok=True)
        except OSError:
            pass


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("query", nargs="?", help="曲名やダンス検索クエリ（初回）")
    parser.add_argument("--id", dest="song_id", help="既存キャッシュの曲ID（チャンク先読み時）")
    parser.add_argument("--chunk", type=int, default=0, help="生成するチャンク番号（0始まり）")
    parser.add_argument("--batch-from", type=int, default=None, help="指定チャンク以降を一斉抽出")
    parser.add_argument("--batch-to", type=int, default=None, help="一斉抽出の終了チャンク（排他）")
    parser.add_argument("--batch-workers", type=int, default=None, help="バッチ抽出スレッド数")
    parser.add_argument("--warmup", action="store_true", help="Modal GPU コンテナ群を先行ウォームアップして即終了")
    parser.add_argument("--first-chunk-sec", type=float, default=8.0, help="初回チャンクの秒数（既定 8.0秒）")
    parser.add_argument("--chunk-sec", type=float, default=16.0, help="後半チャンク秒数（既定 16.0秒）")
    parser.add_argument("--worker", type=int, default=None, help="優先使用する Colab ワーカー番号（0始まり）")
    parser.add_argument("--force", action="store_true", help="キャッシュを無視して再取得")
    args = parser.parse_args()

    started = time.time()
    PUBLIC_MOTIONS.mkdir(parents=True, exist_ok=True)
    PUBLIC_AUDIO.mkdir(parents=True, exist_ok=True)
    req_first_sec = max(5.0, min(60.0, float(args.first_chunk_sec)))
    req_chunk_sec = max(8.0, min(60.0, float(args.chunk_sec)))
    urls = get_colab_extract_urls()
    worker_count = get_worker_concurrency(urls)

    # ページ表示時の事前ウォームアップは c0 用の 1 台だけに抑えてアイドル課金を最小化
    if args.warmup:
        prewarm_modal_workers(urls, count=1)
        print(json.dumps({"ok": True, "warming": True, "workerCount": 1}))
        return

    if args.song_id:
        slug = args.song_id
        raw_video = PUBLIC_AUDIO / f"{slug}.raw.mp4"
        meta_file = PUBLIC_MOTIONS / f"{slug}.meta.json"
        if not raw_video.exists() or not meta_file.exists():
            raise RuntimeError(f"song id not prepared: {slug}")
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        total_dur = float(meta.get("totalDuration") or 0)
        head_chunks, chunk_sec = _resolve_chunk_plan(slug, meta, req_first_sec, req_chunk_sec)
        num_chunks = calc_num_chunks(total_dur, head_chunks, chunk_sec) if total_dur > 0 else args.chunk + 1
        if args.batch_from is not None:
            end_c = min(num_chunks, args.batch_to) if args.batch_to is not None else num_chunks
            bw = max(1, int(args.batch_workers)) if args.batch_workers is not None else worker_count
            run_batch_chunks(slug, raw_video, args.batch_from, end_c, head_chunks, chunk_sec, total_dur, bw)
            print(json.dumps({"ok": True, "id": slug, "batchDone": True}))
            return
        c_res = process_chunk(slug, raw_video, args.chunk, head_chunks, chunk_sec, total_dur, args.force, args.worker)
        print(
            json.dumps(
                {
                    "ok": True,
                    "id": slug,
                    "title": meta.get("title", slug),
                    "sourceUrl": meta.get("sourceUrl", ""),
                    "audioUrl": f"/audio/learned/{slug}.mp3",
                    "totalDuration": total_dur,
                    "firstChunkSec": head_chunks[0],
                    "headChunks": head_chunks,
                    "chunkSec": chunk_sec,
                    "numChunks": num_chunks,
                    "workerCount": worker_count,
                    **c_res,
                    "elapsed": round(time.time() - started, 2),
                },
                ensure_ascii=False,
            )
        )
        return

    if not args.query:
        raise RuntimeError("query or --id is required")

    slug = f"{make_slug(args.query)}-full"
    slug, raw_video, audio_file, meta, needs_audio_extract = prepare_video(
        args.query, slug, args.force, req_first_sec, req_chunk_sec
    )
    total_dur = float(meta.get("totalDuration") or 0)
    head_chunks, chunk_sec = _resolve_chunk_plan(slug, meta, req_first_sec, req_chunk_sec)
    num_chunks = calc_num_chunks(total_dur, head_chunks, chunk_sec)

    # c0 が最優先で温まった 1 台目を掴んだ直後（0.8s 後）に 4 ワーカーで c1 -> c2 -> c3... を厳密な先着順で投入
    if args.chunk == 0 and num_chunks >= 2:
        (PUBLIC_MOTIONS / f"{slug}.batch.lock").write_text(str(os.getpid()), encoding="utf-8")

        def _delayed_batch_launch() -> None:
            time.sleep(0.8)
            subprocess.Popen(
                [
                    sys.executable,
                    str(Path(__file__).resolve()),
                    "--id",
                    slug,
                    "--batch-from",
                    "1",
                    "--batch-workers",
                    str(worker_count),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )

        threading.Thread(target=_delayed_batch_launch, daemon=True).start()

    # ウォーム済みの 1 台目で c0（7.5秒）を最速処理（MP3 抽出と並列）
    if needs_audio_extract or not audio_file.exists():
        with ThreadPoolExecutor(max_workers=2) as pool:
            aud_fut = pool.submit(extract_audio_mp3, raw_video, audio_file)
            c0_fut = pool.submit(
                process_chunk, slug, raw_video, args.chunk, head_chunks, chunk_sec, total_dur, args.force, 0
            )
            aud_fut.result()
            c_res = c0_fut.result()
    else:
        c_res = process_chunk(slug, raw_video, args.chunk, head_chunks, chunk_sec, total_dur, args.force, 0)

    elapsed = round(time.time() - started, 2)
    log(f"chunk {args.chunk}/{num_chunks} ready in {elapsed}s (head={head_chunks}, next={chunk_sec}s, workers={worker_count})")
    print(
        json.dumps(
            {
                "ok": True,
                "id": slug,
                "title": meta.get("title", args.query),
                "sourceUrl": meta.get("sourceUrl", ""),
                "audioUrl": f"/audio/learned/{slug}.mp3",
                "totalDuration": total_dur,
                "firstChunkSec": head_chunks[0],
                "headChunks": head_chunks,
                "chunkSec": chunk_sec,
                "numChunks": num_chunks,
                "workerCount": worker_count,
                **c_res,
                "elapsed": elapsed,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        sys.exit(1)
