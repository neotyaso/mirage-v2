# MIRAGE Project LLM Wiki — Log

- 2026-12-09 [Init]: `mirage-v2/wiki/` を初期化。GVHMR+HaMeR ダンス＆レベル2コスト最適化知見、および `gemini-4-live` 音声・カメラ視覚・LLM Wiki 記憶設計を初回コンパイル。
- 2026-12-09 [Feature/Verify]: `/api/live/voices`・`useGeminiLive.setVoice`・`VoiceSelector.tsx` を実装し、`v1beta/voices` の日本語ネイティブ拡張ボイス全115種（および全言語3,000種超）が `gemini-4-live` でリアルタイム発話可能なことを実機確認。
- 2026-12-09 [Decision]: MIRAGE の既定ボイスを `ja-jp-podcaster-2`（Podcaster 2）へ変更し、最終候補3種（`ja-jp-podcaster-2` / `ja-jp-concierge-3` / `ja-jp-storyteller-1`）を `wiki/mirage/persona-and-voice.md` と厳選先頭リストに記録。
