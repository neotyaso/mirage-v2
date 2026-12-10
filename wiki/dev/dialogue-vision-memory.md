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

## 3. 記憶システム方針（LLM Wiki 2段構成）
- **Hot Memory（0ms）**: 接続時に `wiki/index.md` と [persona-and-voice.md](../mirage/persona-and-voice.md) 等を `systemInstruction` に初期注入。
- **Deep Memory（Function Call）**: 過去のエピソードや楽曲履歴を聞かれた際のみローカル `wiki/mirage/*.md` を読んで即答し、セッション終了後に会話ログから `wiki/mirage/` を非同期更新する。
