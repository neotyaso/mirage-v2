# 対話・視覚・記憶アーキテクチャ（`gemini-4-live`）

最終更新: 2026-12-10

## 1. 音声対話基盤とリアルタイムボイス切替
- **モデル**: `gemini-4-live`（短命トークン `/api/live/token` 経由の `v1alpha` WebSocket 直結、送信 16kHz PCM16 / 受信 24kHz PCM16）。
- **Voices API カタログ連携（`studio/app/api/live/voices/route.ts`）**:
  - `GET https://generativelanguage.googleapis.com/v1beta/voices` が現行 API キーで稼働確認済み（全言語 約3,000種、うち `language_code=ja-JP` は全115種）。
  - 初回取得時に `ja-JP` 2ページ分を自動結合＆5分間メモリキャッシュし、ステージMC向きの `podcaster` / `commercial` / `assistant` / `concierge` を上位ソートして厳選HD 18種と統合返却する（計133種 + `?lang=all` で全言語検索）。
- **動的ボイス切替＆試聴（`useGeminiLive.ts` / `VoiceSelector.tsx`）**:
  - `prebuiltVoiceConfig: { voiceName }`（標準HDおよび `ja-jp-...` 拡張カタログ）と `voiceConfig: { voice }`（カスタム `voice_...` / `voicekey_...`）の両方で `gemini-4-live` の音声ストリーム応答を実機検証済み。
  - `setVoice(nextVoice, { reconnect, auditionText })` と `micActive` 分離により、マイク OFF 状態でもマイク権限を要求せず出力専用セッションでワンクリック試聴が可能。

## 2. リアルタイムカメラ視覚 × MediaPipe の役割分担（実装・検証済み）
- **意味理解（1 FPS → `gemini-4-live`）**:
  - `useGeminiLive.sendVideoFrame` から `session.sendRealtimeInput({ video: { data, mimeType: "image/jpeg" } })` で 1秒1枚の 512px JPEG（`studio/src/vision/capture.ts`）を送信。
  - **実機検証知見**: `gemini-4-live` では **`video` フィールド**が必須（旧 `media` / `mediaChunks` 形式では映像が認識されず「映像を確認できない」と返答する）。テスト画像上の文字 `"HELLO"` と背景色を `video` 経由で正確に音声回答できることを確認済み。
- **身体反射＆省エネ制御（60fps → ローカル MediaPipe）**:
  - `studio/src/hooks/useFaceDetection.ts`（`face_landmarker.task`）を `/dance` の `VISION: ON/OFF` ボタンに接続。
  - ① `expression.ts`（`ViewerGaze`）で 60fps のアイコンタクト（相手の目位置への瞳追従）と笑顔ミラーリングを `$0`・`0ms` で駆動。
  - ② **人感ゲート（`presentRef.current`）**：前に人がいない間は `STANDBY` 状態にして 1FPS 送信を自動停止し、映像トークン消費を `$0` に抑える（検出器未準備・失敗時はそのまま送信する安全フォールバック付き）。
  - 左下に折りたたみ可能なミニカメラ小窓（`.dj-vision-hud`）を配置し、`LIVE 1FPS · PERSON` / `STANDBY · NO PERSON` / `EYE TRACK · MIC OFF` をリアルタイム表示。

## 3. 記憶システム（LLM Wiki 2段構成 — 実装・検証済み）
- **記憶API（`studio/app/api/mirage/memory/route.ts`）**:
  - `GET /api/mirage/memory`: 接続時の Hot Memory（`owner-profile` + `stage-memories` + `memory-index`）と UI 閲覧用ページ一覧を返却。`?page=` / `?query=` で Deep Memory 検索に対応。
  - `POST /api/mirage/memory`: `action: "remember"`（会話中の即時統合保存）と `action: "compile_session"`（`MIC OFF` / 手動整理時の会話ログ自動コンパイル、同一話者の連続文字起こしチャンク結合あり）を **OpenRouter `meta/muse-ember-1.1:free`**（環境変数 `MIRAGE_MEMORY_MODEL` で上書き可）メイン、失敗時は **Google AI Studio `gemini-3.5-flash-lite`**（`MIRAGE_FALLBACK_GEMINI_MODEL`）へフォールバックして JSON 出力で実行し、矛盾する古い記述を上書き統合して `wiki/log.md` に履歴追記（両方失敗時は `remember` は決定論的フォールバック追記、`compile_session` は会話ログを消さず保持）。
- **対話接続＆可視化（`mc.ts` / `useGeminiLive.ts` / `DanceStage.tsx` / `MemoryPanel.tsx`）**:
  - セッション開始・再接続時に Hot Memory を `systemInstruction` へ自動注入（`lastContextRef` でボイス切替時も記憶を保持）。
  - 会話中ツール `recall_memory` / `remember_memory` を実装し、右上 `MEMORY` ボタンから MIRAGE の記憶ファイルの中身をリアルタイム確認・手動整理可能。
  - **完全自動整理トリガー（`DanceStage.tsx`）**: ①会話・曲リクエスト後の30秒アイドル自動整理、②`MIC OFF` およびエラー/タイムアウト切断時の自動整理、③タブ閉じ・リロード時（`pagehide`）の `keepalive` 自動送信（`memoryCompilingRef` 排他制御付き）。
