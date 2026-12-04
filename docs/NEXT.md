# 再開メモ（mirage-v2 / AI DJ）

> 最終更新: 2026-11-19
> ブランチ: `ai-dj`
> 現在の本線: **AI DJ / 3Dパフォーマー**（D-023）。レセプションは退役し、旧要件は `docs/legacy/` にアーカイブ。

## 今どこにいるか

- `/` が **Gemini Live と話せる会話ページ**。`/dance` が **ダンスステージ**（`/dance.html` は rewrite）。いまは別ページ。
- 身体は **自作キャラクター＋Mixamo のダンスクリップ**。`character/build_human.py` が MPFB2 の人体ベースに Michelle の mixamorig 骨格（65本）を載せて `studio/public/models/mirage/mirage.glb` を生成する。骨格が Mixamo 互換なのでクリップは変換なしで刺さる。`src/dance/mixamo.ts` が読み込み・BPM 追従・クロスフェード・接地正規化を持つ。
- `ShowAction` / `ShowState`、Pixabay の無料楽曲「Dance Electro 120 bpm」1曲、停止フェード、ダッキング、拍位相、BPM 同期、歩行が動く。
- ダンスクリップは `Robot_Hip_Hop_Dance`（hype）/ `Twist_Dance`（cool）/ `Macarena_Dance`（cute）/ `House_Dancing`（chill）。`Breakdance_Uprock`（2.25秒で背を向ける短いループ）と `Jazz_Dancing`（Tポーズのまま同じキックを繰り返す壊れたクリップ）は 2026-11-12 に差し替えた。`src/dance/dance.ts` の手続きサンプラーは未使用で、style/moves の型と `mergeDanceCue` だけ MC ツール用に残している。
- ビートグリッドは **120 BPM / 先頭ダウンビート 0.987s / 60小節**。`show.ts` の `sectionAtBar` が intro / build / drop / break / outro を返し、`DanceStage` が小節頭でセクションのクリップへ切り替える。`playTrack` / `stopMusic` / `dance` は次の小節頭に量子化する。
- ヘッダーに **STOP MUSIC / PLAY MUSIC** ボタン、開始前に黒背景・白文字の **PLEASE TURN UP THE VOLUME.** オーバーレイを置いた。
- **生成モーション**: Modal の GPU で **FloodDiffusion（フル, 113M）** を動かしている。`motion/flooddiffusion_modal.py` がテキストから22関節を生成し、`studio/src/dance/generated.ts` が Mixamo のローカル回転へ変換する。ヘッダーの **GENERATE** と、ステージ下部の**テキスト入力（チャット）**から呼べる。エンドポイントは `NEXT_PUBLIC_MOTION_URL`。
- **PartLock-CMU は退役**（2026-11-19 に削除）。CMU に無い動きが出せず、FloodDiffusion で足りるため。
- `scripts/test-mixamo.mjs` で GLB、`scripts/test-audio.mjs` で音源、`scripts/test-sections.mjs` でビートグリッドとセクション割りを確認。`scripts/test-dance.mjs` は旧手続き核のテストとして残っている。
- **会話ページ**: `src/talk/TalkStage.tsx` が `useGeminiLive` を `capture: true` で使い、START で Gemini Live に接続する。字幕・テロップは出さない。Studio（:3000）と `GEMINI_API_KEY` が必要。ヘッドレス Chrome で `listening` まで確認済み。
- ダンスステージの MC は現在**接続していない**。`useGeminiLive` とツールは残しているが、`startSession` から `connect()` しない。ステージはダンスのみ。
- レセプションの会話 UI・2D キャラ・会話フローは削除済み。カメラ／表情／トラッキング／Studio 基盤は再利用資産として残している。
- 生成 special、観客入力、任意曲の自動ビート解析、オンセット連動のアクセント、表情・リップシンクは未着手。

## 次にやること

0. **会話とダンスの接続** — 会話ページの Gemini に `dance` / `stop_dance` ツールを渡し、次の小節頭でダンスへ切り替える。まずは `/` の中で身体を出すのか、`/dance` へ遷移するのかを決める。50/50 の対話型パフォーマーを目指すなら、同じ身体（VRM）で会話とダンスを通す方向を検討する。
0.5. **生成モーションの本番接続** — `GENERATE` ボタンを MC の `generate_motion` ツールから呼べるようにする。Modal のエンドポイントに認証（トークンかプロキシ）を足し、`seconds` を小節に合わせて丸める。CMU にない動きが必要なら FloodDiffusion / Kimodo を比較する。
1. **DJ-8 残り** — キック／スネア／オンセットに合わせた首・腕・ライト・カメラのアクセントを足す。任意曲を入れる段階で自動ビート解析も検討する。
2. **DJ-9 残り** — `ShowState` / `ShowAction` / BPM 同期 / キュー計算を純関数に切り出してテストする。CI、30分稼働、latency、MC の発話回数を計測する。
3. **DJ-7 観客入力** — `useFaceDetection` の人数・表情を Director のプロンプトへ渡す。カメラなしでも動くようにする。
4. **DJ-6 MotionSource＋生成 special** — `ClipMotionSource` / `ProceduralMotionSource` を切り、生成モデルを1つ選んでサビだけ A/B する。
5. **DJ-10 表情・リップシンク** — Mixamo Michelle は導入済み。表情・視線・Retargeter を入れる。

## 読む順（AI エージェント向け）

| 目的 | 読むファイル |
| --- | --- |
| 今の仕様 | [requirements.md](requirements.md) |
| なぜそう決めたか | [decisions.md](decisions.md) |
| 何を次にやるか | [roadmap.md](roadmap.md) |
| AI DJ の設計 | [ai-dj-architecture.md](ai-dj-architecture.md) |
| コードの構造 | `src/dance/` と [requirements.md](requirements.md) §5 |
| 過去の経緯 | [history.md](../records/history.md) |
| レセプション時代 | [legacy/](legacy/) |

## 指示解釈上の注意

- `records/history.md` は過去の記録。現在の仕様として読まない。正本は `requirements.md` / `decisions.md` / `roadmap.md`。
- レセプション時代の P 番号・要件は現在の完了判定に使わない。`DJ-*` を使う。
- `docs/legacy/` は当時の資料。現在の仕様ではない。
- LLM に 60fps の関節を出させない。判断は 1〜2小節、身体は 60fps、音楽は拍。
- 生成モデルを入れるときも、失敗時は atom に落として公演を止めない。
- API キーをブラウザに置かない。Studio の短命トークンを使う（D-018）。
- `silence` ツールを復活させない。沈黙は「ツールを呼ばず、音声も出さない」で表現する。
- 変更する前に `decisions.md` と `requirements.md` を更新し、そのあとコードを書く。

## 直近の作業ログ

- 2026-11-19: **アバターを3種類から選べるようにした**。既定は元の Michelle（`/dance`）、`?avatar=robot` で自作ロボット（`mirage.glb`）、`?avatar=vrm` で先生の VRM。Mixamo 系はダンスクリップも Mixamo の GLB、生成モーションは Modal が返す `positions` から変換する。
- 2026-11-19: **生成終了時の固まりを修正、元の Michelle に戻せるようにした**。`clampWhenFinished` のまま次の小節まで待っていたので、最後のポーズで数秒止まって見えていた。`finished` で即座にセクションのダンスへクロスフェードする。あわせて `?avatar=mixamo` で元の Michelle（Mixamo リグ）に切り替えられるようにし、Modal は `tracks`（VRM）と `positions`（Mixamo）の両方を返す。
- 2026-11-19: **生成が「ほぼ動かない」問題に対処**。同じ英語プロンプトでも出力の動きの大きさが3倍ばらつく（腰の回転変化 0.037〜0.099）ことがあり、そのまま再生すると「その場でぐだぐだ」に見えていた。`torch.manual_seed` で固定し、腰の回転の変化量が 0.05 未満なら別シードで最大3回作り直して、一番動くものを返すようにした（応答に `attempts` / `energy`）。あわせて `/dance` の読み込み時に温めの生成リクエストを投げ、85秒のコールドスタートを来場者の操作前に済ませる。日本語→英語の翻訳ルートは不要との指示で削除。
- 2026-11-19: **Mixamo の6クリップを先生の形式へ焼き直し**。`scripts/glb2motion.mjs` が GLB を直接読み、`fbx2motion.mjs` と同じ式（`parentRest * qLocal * restWorld^-1`）で VRM 正規化ボーンの JSON を出力する。`walking` / `robot_hip_hop_dance` / `twist_dance` / `macarena_dance` / `house_dancing` を `studio/public/motions/` に追加し、style 4種と歩行を復活。`scripts/test-motions.mjs` を追加。
- 2026-11-19: **先生の live3d の身体パイプラインを移植**。`frontend/public/character.vrm` と `/motions/*.json`（idle/dance/wave/nod/bow/thinking/talking1/2）をコピーし、`frontend/lib/motion-clips.ts` の `toClip` / `takeRootMotion` を `studio/src/dance/motion-clips.ts` に、`server/retarget.py` を `motion/retarget.py` に持ってきた。ステージの身体を Mixamo から VRM（`@pixiv/three-vrm`）へ差し替え、Modal は `{duration, tracks}` を返す。`a person doing a handstand` が VRM で床に手を着けて成立するのを確認。残: style 4種と歩行は dance で代用中（クリップ未焼き）。
- 2026-11-19: **FloodDiffusion をフルモデルへ切替、生成モーションの変換を修正、PartLock を削除**。先生の `live3d/server/` と比較して、うちは Tiny（9M）＋`smoothing_alpha=0.5`＋「1フレーム目との差分」で変換していた。フル（113M）＋`smoothing=1.0` にし、`generated.ts` は**全身回転ではなくヨーだけを基準**に変更（逆立ちのような絶対姿勢が差分で消えていた）。`a person doing a handstand` が全フレーム反転するのを確認。クライアントのタイムアウトはコールドスタート95秒に合わせて180秒へ。PartLock はファイル・Modalアプリ・サンプルJSON・参照をすべて削除。
- 2026-11-19: **テキストで動きを指定する入力を追加**。`/dance` 下部の入力欄から英語の指示を送ると、`generateMotion(text)` が FloodDiffusion に投げ、返ってきた 20fps / 22関節を1回再生して次の小節でダンスへ戻る。既定モデルはロボット（`mirage.glb`）に戻し、人体版は `mirage-human.glb` に退避した（`build_human.py` の出力先も変更）。
- 2026-11-19: **自作キャラクターへ差し替え**。`character/build_human.py` が MPFB2 の人体ベースを作り、Michelle.glb の mixamorig 骨格（65本）へ Data Transfer でウェイトを載せ、`studio/public/models/mirage/mirage.glb` に書き出す。`studio/src/dance/mixamo.ts` の `CHARACTER` でモデルを差し替え可能にし、クリップ1本欠けても続行するようにした。`scripts/test-character.mjs` を追加。`/dance` で自作モデルが Mixamo のダンスを踊るのをヘッドレス Chrome で確認。
- 2026-11-19: **FloodDiffusionTiny を Modal にデプロイ**（`motion/flooddiffusion_modal.py`）。`ShandaAI/FloodDiffusionTiny`（Apache-2.0 / 22関節 / 20fps）を A10G で動かし、PartLock と同じ `{fps, positions}` を返す。flash-attn は torch2.6 用のビルド済みホイール、torch 2.5 では transformers が pickle 重みを拒否する（CVE-2025-32434）。`NEXT_PUBLIC_MOTION_URL` を新エンドポイントへ切り替え、GENERATE が 2.5秒（ウォーム時）で再生されるのを確認。コールドスタートは約35秒。

- 2026-11-18: **Next.js に統合**。`studio/` を `mirage` アプリ本体にし、`app/(stage)/page.tsx` = 会話、`app/(stage)/dance/page.tsx` = ダンス、`app/studio/` = 管理ダッシュボード、`app/api/` = トークン・検索・天気・Vision に整理した。Vite / ルート `src` / ルート `public` / `index.html` / `dance.html` は削除し、`/dance.html` は `/dance` に rewrite。`useGeminiLive` は `/api/live/token` を直接叩き、`NEXT_PUBLIC_MOTION_URL` で Modal の PartLock に接続する。ヘッドレス Chrome で会話の `listening`、ダンスの `GENERATE` まで確認。
- 2026-11-15: **PartLock-CMU を Modal（A10G）にデプロイ**。`motion/partlock_modal.py` が `joints` / `vrm` を返し、CORS を許可、`scaledown_window=60`・`min_containers` なしでアイドル時は停止する。`src/dance/generated.ts` で22関節を Mixamo のローカル回転に変換（Idle 立ち姿を rest、フレーム0との差分を適用）。`DanceStage` の **GENERATE** ボタンで生成 walk を1回再生し、次の小節でダンスへ戻す。ヘッドレス Chrome で実エンドポイント経由の再生を確認。エンドポイントは未認証なので公開前に認証を追加する。
- 2026-11-12: ダンスの見た目バグを修正。`Breakdance_Uprock`（2.25秒・胸元を指すジェスチャ・背を向ける短いループ）を `Twist_Dance` に、`Jazz_Dancing`（Tポーズのまま同じキックを繰り返す）を `Macarena_Dance` に差し替えた。`timeScaleForClip` を「クリップ1周が整数小節になる速度」に変更し、ループの継ぎ目を小節頭へ戻した。ヘッダーに STOP MUSIC / PLAY MUSIC、開始前に黒背景・白文字の音量オーバーレイを追加。ヘッドレス Chrome で intro / drop / break / build / outro の各クリップと停止ボタンを確認。
- 2026-11-12: 曲の解析から **先頭ダウンビート 0.987s / 120 BPM / 60小節** のビートグリッドを `show.ts` に持たせ、`DanceAudio` の拍・小節をこの頭出しに合わせた。`sectionAtBar` で intro / drop / break / build / outro を引き、`DanceStage` が小節頭でセクションのクリップへ切り替える。`playTrack` / `stopMusic` / `dance` は次の小節頭まで待って実行。ヘッドレス Chrome で 8/16/24小節の切替と、停止が小節線に乗ることを確認。`scripts/test-sections.mjs` を追加。
- 2026-11-12: 音楽を Web Audio シンセ2曲から **Pixabay の無料楽曲「Dance Electro 120 bpm - Full」（120 BPM）** に差し替え。`DanceAudio` は MP3 を `AudioBufferSourceNode` でループ再生し、BPM から拍位相を作る。出典・ライセンスは `public/audio/README.md`、`scripts/test-audio.mjs` を追加。
- 2026-11-12: ステージの身体を **Mixamo の Michelle＋モーションキャプチャのダンス**へ置き換え。`RobotExpressive.glb` と手続きダンス層をステージから外し、`src/dance/mixamo.ts` で BPM 追従・クロスフェード・接地正規化・横方向ルートモーション除去を実装。`public/models/mixamo/` に出典を記録し、`scripts/test-mixamo.mjs` を追加。ヘッドレス Chrome でダンス中の見た目と JS エラーなしを確認。
- 2026-11-08: ダンス核を実装。`src/dance/dance.ts` に base groove＋8 atom＋4 style の純関数を置き、`DanceStage.tsx` から GLTF の sanitize 済みボーンへ加算。Gemini の `dance` ツールに style / moves を追加。`scripts/test-dance.mjs` と `pnpm test` を追加し、ヘッドレス Chrome で腕・腰・spin の反映を確認。
- 2026-11-08: `ai-dj` ブランチを作成。`/` を AI DJ ステージへ切り替え。README / requirements / roadmap / NEXT を AI DJ 本線に書き換え、旧 requirements / roadmap を `docs/legacy/` にアーカイブ。レセプションの会話 UI・2D キャラ・会話フローを削除し、カメラ／表情／トラッキング／Studio 基盤を再利用資産として残した。D-022 を本線化し、D-023 を追加。
- 2026-11-06: AI DJ スパイク。ShowAction、MusicTransport、歩行、プロシージャル身体、Gemini Live MC/Director を接続。8小節 MC、6ツール、ミュート、モバイル UI を実装。

> 以下はロボット＋手続き層だった頃の改善メモ。2026-11-12 に Mixamo のモーションキャプチャへ置き換え済み。現在のダンスはクリップ主体で、このメモの「二重駆動をやめる」「足を固定する」は解消済み。
