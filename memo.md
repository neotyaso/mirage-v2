全体像
ブラウザ (Next.js)
  ├─ LiveKit で音声/映像を送受信
  ├─ character.vrm を three.js + @pixiv/three-vrm で描画
  ├─ 音声を wLipSync で解析 → 口パク
  ├─ topic "avatar" で 表情/身振り/生成モーション を受信
  └─ MediaPipe でカメラの顔・手を解析（cvci2027）

LiveKit Agent (Python / main.py)
  ├─ Gemini Live (gemini-3.8-live) が会話
  ├─ ツール: search_documents / set_expression / play_gesture / generate_motion / face_front
  └─ RAG (rag.py) は PDF を埋め込み検索

モーション生成サーバー (server/, GPU必須)
  ├─ FastAPI
  ├─ FloodDiffusion: テキスト → 22関節の位置
  └─ retarget.py: 22関節 → VRM のボーン回転 JSON
ダンス/アクションの仕組み（ここが本題）
先生の実装は 3層 に分かれています。
1. 既製ダンス（いま動くやつ）
- frontend/public/motions/dance.json を AnimationMixer で再生するだけ。
- 元は Mixamo の FBX。scripts/fbx2motion.mjs で VRM 用の JSON に変換。
- character-avatar.tsx で:
- DANCE_TIME_SCALE = 1.1（ダンスの周期 1.07秒を曲の124BPMの2拍に合わせる）
- MUSIC_START_SECONDS = 15.5（サビ頭から dance.mp3 を再生）
- Gemini が「踊って」と頼まれたら play_gesture("dance") を呼ぶ。生成ではなく既製クリップ。
2. テキストからのアクション生成（generate_motion）
- Gemini が generate_motion("a person walks forward and waves", seconds=3) を呼ぶ。
- main.py が GPU サーバー POST /generate に投げる。
- server/app.py が FloodDiffusion でテキスト→22関節の時系列を生成。
- server/retarget.py が 22関節を VRM の正規化ボーン回転に変換。
- {duration, tracks} の JSON を LiveKit の topic avatar でブラウザへ送る。
- frontend/lib/motion-clips.ts の toClip() が AnimationClip にして1回再生。
- ダンスもこれで生成できるが、実際の dance は既製クリップ。生成は「歩く・跳ぶ・指さす」など汎用アクション用。
3. カメラに反応する（cvci2027 のみ）
- frontend/hooks/useFastLoop.ts が MediaPipe Face Landmarker + Gesture Recognizer をブラウザで実行。
- 顔の向き・表情・頷き・手の形を毎フレーム解析。
- frontend/lib/fast-loop.ts がイベント化（nod / wave / thumbs_up / smile など）。
- アバターが Gemini を待たずに即反応（手を振り返す、頷く、表情を変える）。
- 同時に topic "user_event" で Gemini にも文脈として渡す。
主要ファイル早見表
ファイル	役割	読む価値
README.md (3d)	全体像・環境変数・起動方法	★★★
PLAN.md	なぜVRMにしたか、口パク/モーションの設計	★★★
realtime_action.md	リアルタイム生成の方式比較・GPU要件	★★★
main.py	Gemini Live のツール定義と送信	★★★
frontend/.../character-avatar.tsx	VRM描画・モーション再生・口パク・表情	★★★
frontend/lib/motion-clips.ts	JSON→AnimationClip 変換	★★★
frontend/hooks/useLipSync.ts	wLipSync で口パク	★★
frontend/hooks/useAvatarControl.ts	topic avatar の受信	★★
server/retarget.py	22関節→VRMボーン変換	★★★
server/app.py	FloodDiffusion サーバー	★★
scripts/fbx2motion.mjs	Mixamo FBX→VRM用JSON	★★★
scripts/glb2vrm.py	GLB→VRM＋表情生成	★（Remy専用）
frontend/lib/fast-loop.ts	顔/手→イベント変換	★★（cvci2027）
動かすのに必要なもの
- LiveKit の URL / API Key / Secret
- Google API Key（Gemini Live + 埋め込み）
- frontend/public/character.vrm（3d ブランチに入っています）
- frontend/public/motions/*.json（3d ブランチに入っています）
- frontend/public/music/dance.mp3（3d ブランチに入っています）
- 生成まで試すなら: NVIDIA GPU / Linux / CUDA 12.8 / Python 3.10 / flash-attn のマシン
- Mac や Intel Iris Xe では FloodDiffusion は現実的ではありません。
起動:
# エージェント
uv run main.py dev

# フロント
cd frontend && pnpm install && pnpm dev
MIRAGE に活かすなら
持ってくる価値が高いもの
- scripts/fbx2motion.mjs の Mixamo→VRM 変換（クリップを増やすときそのまま使える）
- server/retarget.py の 22関節→VRM 変換（生成モーションを載せるとき）
- motion-clips.ts の toClip()（VRM 0.x の flip、腰高さ正規化）
- useLipSync.ts + viseme.ts（口パク）
- useAvatarControl.ts の topic 契約（表情・身振り・生成モーション）
- fast-loop.ts（カメラ反応。MIRAGE の観客入力に近い）
持ってこなくてよいもの
- LiveKit / RAG / 研究用 /study（MIRAGE のステージとは別物）
- FloodDiffusion サーバー（ダンスだけなら既製クリップで十分。生成はGPU前提）
- glb2vrm.py（Remy 専用の顔生成。Michelle には不要）
先生の実装より MIRAGE が進んでいる点
- ビートグリッド（120BPM / 先頭拍0.987s / 60小節）
- 小節頭のセクション切替（intro/drop/break/build/outro）
- クリップ1周を整数小節にフィットさせるループ処理
- 先生のダンスは「1曲・1クリップ・固定オフセット」なので、曲に合わせた振付の切り替えはありません。

音楽番組とかのカメラみたいに寄ったり離れたりのカメラワークをしたいあと背景とセットも