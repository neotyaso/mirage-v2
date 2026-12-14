# MIRAGE Project LLM Wiki — Log

- 2026-12-09 [Init]: `mirage-v2/wiki/` を初期化。GVHMR+HaMeR ダンス＆レベル2コスト最適化知見、および `gemini-4-live` 音声・カメラ視覚・LLM Wiki 記憶設計を初回コンパイル。
- 2026-12-09 [Feature/Verify]: `/api/live/voices`・`useGeminiLive.setVoice`・`VoiceSelector.tsx` を実装し、`v1beta/voices` の日本語ネイティブ拡張ボイス全115種（および全言語3,000種超）が `gemini-4-live` でリアルタイム発話可能なことを実機確認。
- 2026-12-09 [Decision]: MIRAGE の既定ボイスを `ja-jp-podcaster-2`（Podcaster 2）へ変更し、最終候補3種（`ja-jp-podcaster-2` / `ja-jp-concierge-3` / `ja-jp-storyteller-1`）を `wiki/mirage/persona-and-voice.md` と厳選先頭リストに記録。
- 2026-12-10 [Feature/Verify]: リアルタイムカメラ視覚（`gemini-4-live` 1FPS `sendRealtimeInput({ video })` × MediaPipe 60fps アイコンタクト・笑顔反射・人感ゲート）を実装。実機テストで `video` 形式による画像文字・色の認識成功と旧 `media` 形式の不適合を確認。
- 2026-12-10 [Feature/Verify]: MIRAGE 記憶システム（LLM Wiki 2段構成）を実装。`/api/mirage/memory`（Hot Memory 注入・Deep Memory 検索・`gemini-3.5-flash` 記憶コンパイラ）、`recall_memory` / `remember_memory` ツール、セッション終了時自動学習、および右上 `MEMORY` ビューア UI を接続。
- 2026-12-10 [Research]: 3DGS の標準化・Web配信・アバター技術を調査し `wiki/dev/3dgs-research.md` に記録。
- 2026-12-10 [Update/Fix]: MIRAGE 記憶コンパイラ（`/api/mirage/memory`）を OpenRouter `meta/muse-ember-1.1:free` メイン ＋ Gemini `gemini-3.5-flash-lite` フォールバック構成へ整備。連続文字起こしチャンク結合とコンパイル失敗時のログ保持ガードを追加。
- 2026-12-10 [Feature]: `DanceStage.tsx` に完全自動記憶整理トリガー（30秒アイドル自動コンパイル、切断時自動整理、`pagehide` 時の `keepalive` 自動送信、二重実行防止）を追加。
- 2026-12-10 [Research]: MIRAGE 向け 3DGS 実践リサーチを実施。`@sparkjsdev/spark`（WebGL2 深度合成・`SplatSkinning`）・Three.js r186 ネイティブ 3DGS・`LHM`/`ExAvatar`/`LAM` を比較し、`wiki/dev/3dgs-research.md` へ2段階導入案を統合。
- 2026-12-10 [Research/Decision]: アバター本体 3DGS 化を優先方針に確定。`aigc3d/LHM`/`LHM++`＋`Visionary-Laboratory/visionary`（ONNX+WebGPU+Three.js）・`ExAvatar`・`GUAVA` の実力と制約（実写特化・指/口パク課題）を調査し `wiki/dev/3dgs-research.md` を更新。
- 2026-12-10 [Verify]: `character/lhm_avatar_modal.py`（CPU `aria2c` 16並列キャッシュ＋Modal L4/A10G＋Python 3.11 `chumpy` 互換シム）で `mirage_concept_clean.png` から `LHM-1B-HF` 3DGS アバター動画（`character/lhm_preview/mirage_LHM-1B-HF_mimo1.mp4`）を生成成功。RE:4 系コンセプトの顔・髪・シアー・レザー・指の再現を実機確認。
- 2026-12-10 [Verify]: `character/lhmpp_avatar_modal.py`（ModelScope `aria2c` 16並列キャッシュ＋Modal A10/L4）で 6 視点画像セット（`character/lhmpp_views/`）から `LHMPP-700M-PixelShuffle` 160,000 点 3DGS `.ply`（`character/lhmpp_preview/mirage_LHMPP-700M-PixelShuffle_6v.ply` / 10.6 MB）を生成成功。
- 2026-12-11 [Research/Strategy]: `/Users/apple/video/wiki/`（`gane.wav` × Remotion MV 戦略）を踏まえ案 C を深掘り。`aigc3d/LAM`（顔ドアップ＋52 ARKit＋WebGL 60fps）と `ExAvatar`（10秒 I2V 回転動画→全身 SMPL-X 個別最適化）の2段階パイプラインを `wiki/dev/3dgs-research.md` に統合。
- 2026-12-12 [Verify]: Google Flow（`Omni 1.2 Flash`・`9:16` 縦長・全6視点素材・1080p アップスケール）で完全一貫の 360° 回転動画（`character/exavatar_input/mirage_omni12_1080p.mp4`）を自動取得。並行して `character/lam_head_modal.py`（`LAM-20K`）で RE:4 級の顔ドアップ 3DGS 動画（`character/lam_preview/mirage_LAM20K_Look_In_My_Eyes.mp4`）と、1080p 均等 8 視点の `LHM++` 160,000 点 `.ply` を生成完了。
- 2026-12-13 [Feature/Verify]: Track A（`LAM-20K` → Blender 5.3 → `mirage_lam_head.zip` → Next.js `/head` 60fps WebGL リアルタイム対話＋視線追従＋透過背景）と Track B（`ExAvatar` Modal L40S 全身 3DGS 個別学習・167,390 点 `.ply` & 360° 動画）の両トラックを完了・検証し `wiki/dev/3dgs-research.md` を更新。
