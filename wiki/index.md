# MIRAGE Project LLM Wiki — Index

開発AI（Antigravity）とステージ上のキャラクターAI（MIRAGE）が共有・育成する知識ベース。

## Dev（開発アーキテクチャ・計測・技術知見）
- [dance-pipeline.md](dev/dance-pipeline.md) — GVHMR + HaMeR 30本指ダンスパイプライン、レベル2 Modal コスト最適化（3分曲 約14.6円）、重要バグ解決知見
- [dialogue-vision-memory.md](dev/dialogue-vision-memory.md) — `gemini-4-live` ボイス切替・試聴機構（日本語拡張115種＋全3,000種対応）、1FPS視覚×MediaPipe連携、LLM Wiki記憶設計
- [3dgs-research.md](dev/3dgs-research.md) — 3DGS 実践リサーチ＆実機検証（最終採用：`FlexAvatar CVPR 2026` 8アングル 360° 暗背景最適化 53.7k点 × PBR 5本指ボディ × Spark 2.4 `blurAmount=0`、`/model`・`/head`・`ExAvatar`・`LHM` 比較知見）
- [database.md](dev/database.md) — ローカル PostgreSQL 17 + Drizzle ORM 5テーブル設計（`users`/`sessions`/`messages`/`memories`/`dance_plays`）、LLM Wiki デュアルライト、`/studio/sessions` ライブUI
 
## Mirage（キャラクター世界観・声・記憶 — 対話システム共用）
- [memory-index.md](mirage/memory-index.md) — MIRAGE 対話システム用の記憶目次（接続時 Hot Memory 入口）
- [persona-and-voice.md](mirage/persona-and-voice.md) — MIRAGE のキャラクター設定・採用ボイス（`ja-jp-podcaster-2`）と最終候補3種（`concierge-3` / `storyteller-1`）
- [owner-profile.md](mirage/owner-profile.md) — オーナーの呼び方・好み・会話の記憶（対話から自動コンパイル更新）
- [stage-memories.md](mirage/stage-memories.md) — ステージで一緒に踊った曲・印象的なエピソードの記録
