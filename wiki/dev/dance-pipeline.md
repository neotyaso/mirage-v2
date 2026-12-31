# ダンス学習パイプライン（GVHMR + HaMeR + Modal L4）

最終更新: 2026-12-31（詳細実測レポート: [../../docs/dance-hands-and-cost.md](../../docs/dance-hands-and-cost.md)）

音源と振付の取得後は、ブラウザで[曲と振付に合わせた自動演出](auto-direction.md)を計算する。

## 現在の構成（Production）
- **Modal ワーカー**（`motion/gvhmr_worker_modal.py`）
  - エンドポイント: `https://nakakou0123456789--mirage-gvhmr-worker-api.us-east.modal.run`
  - リソース: `gpu=["L4", "A10G"]`, `cpu=4.0`, `memory=12288` (`$1.085/h`), `scaledown_window=20`, `min_containers=0`, `max_containers=3`
  - モデル構成（全6モデル VRAM 常駐）: `YOLOv8x` (`stride=3`) + `ViTPose-H` (`flip_test=False`, FP16 `batch=64`) + `HMR2` (FP16 `batch=64`) + `GVHMR DemoPL` (`static_cam=True`) + `WiLoR detector.pt` + `HaMeR` (`MANO_RIGHT.pkl` 不要で `hand_pose` 直抽出)
- **20fps → 30fps ハイブリッド推論**
  - `motion/learn_dance.py` でチャンクを `1280×720 / fps=20` で切り出し、画像系認識（GPU時間の92%）を省フレーム実行した直後に `(bbx_xys, kp2d, f_imgseq)` を `30.0fps` へ線形リサンプルして GVHMR に通す（実時間比 **`0.97倍`**）。
- **チャンク＆配信制御**
  - 先頭 `DEFAULT_HEAD_CHUNKS = [8.0, 7.5, 10.0]` ＋ 後半 `16.0s` 大判チャンク（`OVERLAP_SEC = 0.5`、3並列、`batch.lock` で順番抜かし防止）。
  - オンデマンド1台ウォームアップ（`START SESSION` / マイクON / 曲名入力欄 `onFocus` 時のみ）。
  - **実測コスト**: ショート81秒曲 **約 9.9円 (`$0.064`)**、フル3分曲 **約 14.6円 (`$0.094`)**、既習曲キャッシュ **`0円`**。

## 再発防止のための重要ハマりどころ
1. **YouTube 720p 取得罠**: `yt-dlp` で一体型 `best[height<=720][ext=mp4]` や `android` クライアントを先に置くと `itag 18`（360p）しか返らない。必ず分離ストリーム `bestvideo[height<=720]+bestaudio` を先頭にする。
2. **`mirage_final.glb` 指の初期丸まり**: MPFB2 由来でバインドポーズの指が約35°・親指が約43°下向きに曲がっているため、`studio/src/dance/mixamo.ts` の `computeFlatHandRestWorld` で水平フラット（0°）へ自動補正してから VRM/MANO 回転を適用する。
3. **指・手首の微振動対策**: 単フレーム推論の5Hz振動と非解剖学的ねじれを防ぐため、MANO 固有ヒンジ軸射影（`rx=0`）＋3点メディアン＋ゼロ位相バイラテラル＆ポーズロック＋非対称カール補正＋手首 `rx` 減衰を常時適用する。
