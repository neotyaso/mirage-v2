# MIRAGE Project LLM Wiki — Index

開発AI（Antigravity）とステージ上のキャラクターAI（MIRAGE）が共有・育成する知識ベース。

## Dev（開発アーキテクチャ・計測・技術知見）
- [auto-direction.md](dev/auto-direction.md) — [学習曲11曲の暗転調整](dev/auto-direction.md#学習曲で暗転が続く問題)・拍・打音時刻・低域と高域のアクセント・反復区間と骨格からカメラ、照明、視線を決める仕組み、[1曲での終了](dev/auto-direction.md#1曲でダンスを終了)・曲切替と操作表示、精度の限界と検証
- [veil.md](dev/veil.md) — VEIL の[視線・表情・照明の比較手順](dev/veil.md#2027-01-02-演出の比較)、曲別カメラ・[12灯のライブ照明](dev/veil.md#12灯のライブ照明)・[衣装と機材を映さない照明](dev/veil.md#衣装と機材を映さない照明)・[煙と逆光の比較](dev/veil.md#煙と逆光の調整)・床の反射・5つの演技・指と衣装の動き、開演ポーズ、Blenderの布を8枚の幕に使う仕組み、透過光・学習曲の接地と横滑り補正・画質制御、[原案と実画面の比較・動画](../docs/stage-concepts/mirage/veil/index.html)、動的3DGS実験
- [dance-pipeline.md](dev/dance-pipeline.md) — GVHMR + HaMeR 30本指ダンスパイプライン、レベル2 Modal コスト最適化（3分曲 約14.6円）、重要バグ解決知見
- [dialogue-vision-memory.md](dev/dialogue-vision-memory.md) — `gemini-4-live` ボイス切替・試聴機構（日本語拡張115種＋全3,000種対応）、1FPS視覚×MediaPipe連携、LLM Wiki記憶設計
- [face-morphs.md](dev/face-morphs.md) — 3DGSの眉・目・口角を動かす12表情の生成と実演、VEILの伏し目・流し目・片目の閉眼補正、髪の層別の風と頭部照明
- [3dgs-research.md](dev/3dgs-research.md) — 3DGS 実践リサーチ＆実機検証（最終採用：`FlexAvatar CVPR 2026` 360° 52.0k点 × 60fps 髪揺れ 10.7k点 × FLAME 12表情 × `TRELLIS.2 1536³` 4K PBR+2K法線・UV結合済み 5本指ボディ）
- [database.md](dev/database.md) — ローカル PostgreSQL 17 + Drizzle ORM 5テーブル設計（`users`/`sessions`/`messages`/`memories`/`dance_plays`）、LLM Wiki デュアルライト、`/studio/sessions` ライブUI
 
## Mirage（キャラクター世界観・声・記憶 — 対話システム共用）
- [memory-index.md](mirage/memory-index.md) — MIRAGE 対話システム用の記憶目次（接続時 Hot Memory 入口）
- [persona-and-voice.md](mirage/persona-and-voice.md) — MIRAGE のキャラクター設定・採用ボイス（`ja-jp-podcaster-2`）と最終候補3種（`concierge-3` / `storyteller-1`）
- [owner-profile.md](mirage/owner-profile.md) — オーナーの呼び方・好み・会話の記憶（対話から自動コンパイル更新）
- [stage-memories.md](mirage/stage-memories.md) — ステージで一緒に踊った曲・印象的なエピソードの記録
