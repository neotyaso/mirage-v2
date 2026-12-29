# MIRAGE

**話しかけると返事をして、曲をかけると踊る。** MIRAGE は、ブラウザで動くオリジナルの 3D パフォーマーです。顔に寄ったときの表情と、全身でターンしたときの動きを両立するため、頭部には 3D Gaussian Splatting（3DGS）、身体には骨格で動く PBR メッシュを使っています。

[360° 回転デモを開く（MP4・4秒）](docs/demo/mirage_flexavatar_360.mp4) · [表情の比較画像](docs/demo/morphs_preview.png) · [ローカルで動かす](#クイックスタート) · [開発 Wiki](wiki/index.md)

| 正面 | 斜め 60° | 背面 180° |
| :---: | :---: | :---: |
| ![MIRAGE の顔と前髪](docs/demo/view_000_front.png) | ![横顔と耳まわり](docs/demo/view_060_left60.png) | ![後頭部とボブの輪郭](docs/demo/view_180_back.png) |

動画と画像は FlexAvatar で再構成した頭部のプレビューです。髪の揺れやダンス中の表情は、下のモデルビューアで試せます。

## クイックスタート

Node.js と pnpm を用意し、リポジトリのルートで実行します。標準モデル・楽曲・モーションは [studio/public](studio/public/) に同梱しています。

```bash
pnpm install
pnpm --dir studio install
pnpm dev:app
```

### まずは顔とダンスを試す

1. [モデルビューアを開く](http://localhost:3000/model)。API キーやマイクなしで試せます。既定の「ハイブリッド」で「口パク」「ウィンク」「片眉クイッ」を切り替えます。
2. 「通常」に戻して「ダンス」を選びます。頭が向きを変えた直後の毛先や、腕を曲げたときの肘と指に注目してください。**3DGS HEAD** を切り替えると、同じ身体で GLB の顔と比較できます。
3. [メインステージを開く](http://localhost:3000/dance)。**START SESSION** → **PLAY MUSIC** で [120 BPM の内蔵曲](studio/public/audio/README.md) を再生します。セッション開始時には音声接続とダンス処理用 GPU のウォームアップも試みます。音声対話には Gemini の設定とマイク許可が必要です。

`/` と `/dance` は同じ [DanceStage](studio/src/dance/DanceStage.tsx) です。[/head](http://localhost:3000/head) では初期に試した LAM 頭部を単独で確認できます。`/model` の ExAvatar 単体・全身 3DGS 比較用の PLY は Git 管理外です。

## なぜ頭と身体を分けたのか

[展示用の呼び込み AI](records/portfolio.md) から、音楽に合わせて全身で演じるキャラクターへ発展する中で、カメラとの距離が課題になりました。全身を収めた動画では顔の幅が約 120 px しかなく、寄ると顔の細部が足りません。逆に、顔の正面だけをきれいに作っても、ターンすると後頭部が見えます。

LHM / LHM++、LAM、ExAvatar を試し、全身の 3DGS を Mixamo の骨格で動かすところまで検証しました。激しく踊らせると肘や腕がホースのように伸びて見えたため、関節の変形を制御しやすいメッシュを身体に残しました。比較の経緯は [3DGS の実験記録](wiki/dev/3dgs-research.md) にあります。

### 頭部を一周作り、表情と髪を動かす

1. **後頭部を補う。** 顔の追跡ができる 5 視点から仮の頭部を作り、回転レンダーの 135°・180°・225° を背面画像のガイドにしました。カメラの位置と輪郭を合わせた 3 枚を加え、[FlexAvatar](character/flexavatar_modal.py) で再度最適化しました。
2. **表情を差分にする。** FLAME のパラメータを動かし、笑顔、左右のまばたき、口の開閉などで変わる点だけを [PLY と表情データに書き出します](character/build_flexavatar_head_ply.py)。配布版は **52,045 点、12 種の表情差分** です。
3. **毛先を遅らせる。** [Three.js と Spark の描画処理](studio/src/dance/hybrid3dgsHead.ts) で頭の加速度や回転から髪の揺れを計算します。対象は [配布データ](studio/public/models/mirage/mirage_3dgs_head_morphs.json) のうち **10,732 点**。根元を固定し、毛先ほど大きく動かします。

### 身体を作り、踊らせて直す

[TRELLIS.2](character/trellis2_modal.py) で衣装と身体を生成し、[Blender の処理](character/build_mirage_hy3d.py) で布・革・金属の光沢を調整。4K の素材に 2K の法線マップを加え、両手の指を含む骨格に合わせました。制作・比較には Nano Banana 3 や Google Flow（Omni 1.2 Flash）も使っています。

| 動かしてわかった問題 | 原因と修正 |
| --- | --- |
| 腕を上げると背中や脇腹が裂ける | UV の切れ目で頂点が分かれ、身体が 4,421 個の断片になっていました。UV を保ったまま近接頂点を結合し、法線と骨の影響範囲を計算し直しました。 |
| ポーズを移すと指がねじれる | 丸まった指先に骨を向けると、元の骨格から軸が 30〜55° ずれました。両手の指の骨 30 本は元の方向とロールを保ち、関節位置だけを合わせました。 |
| 驚いた顔で歯が黒くなる | 目を見開く表情にも口内を暗くする差分が含まれ、眉や顎の操作と重複していました。眉の変化を上顔面に限定し、驚きの表情で顎を二重に開かないようにしました。 |

## 音楽と振り付けを合わせる

通常のステージでは、楽曲の拍と小節に合わせて [Mixamo クリップ](studio/public/models/mixamo/README.md) を切り替えます。たとえば歩いて目的地に着いたら、次の小節の頭から踊りに戻ります。会話モデルが曲や動作を選び、ブラウザが音楽の再生時刻を基準に毎フレームの姿勢を決めます。

曲ごとに振り付けを取り込む経路もあります。ここでの「学習」は、動画から姿勢を推定し、MIRAGE の骨格で再生できるデータに変換する処理です。

```text
ダンス動画 → 区間ごとに切り出し → GVHMR（全身）＋ HaMeR（両手）
          → 骨格に合わせて回転を変換 → モーション JSON → 音源に同期して再生
```

- **最初の待ち時間を短くする。** [learn_dance.py](motion/learn_dance.py) で先頭を 8 秒、7.5 秒、10 秒に分割。境界を 0.5 秒重ねて、再生中に次の区間を準備します。
- **推論の負荷を下げる。** [Modal ワーカー](motion/gvhmr_worker_modal.py) では重い画像認識を 20 fps で行い、特徴量を 30 fps に補間してから姿勢を推定します。[開発時の計測](docs/dance-hands-and-cost.md) では 3 分曲で約 14.6 円。既存キャッシュを使えば再推論を省けます。料金は当時の構成での参考値です。
- **指の震えを抑える。** 関節が曲がる軸を制限し、前後フレームで外れ値を除去します。さらに [再生側](studio/src/dance/mixamo.ts) でモデルごとの指の初期角度を補正します。

## 会話・視線・記憶

**目線はすぐに、会話には状況を。** カメラを有効にすると [MediaPipe](studio/src/hooks/useFaceDetection.ts) がブラウザ内で顔を追跡します。Live 接続中は毎秒 1 枚の JPEG を [Gemini Live](studio/src/hooks/useGeminiLive.ts) に送り、映っている物について話せるようにしています。初期実装では映像を送っても認識されず、送信先フィールドを `video` に変更し、画像内の文字と背景色を答えられることを確認しました。

**前の会話を次のセッションへ。** [記憶 API](studio/app/api/mirage/memory/route.ts) が接続時に呼び方や過去のステージの要点を読み込みます。詳しい内容は会話中に検索し、マイクを切ったときなどに会話を整理します。ステージの **MEMORY** から記憶を確認できます。

| 保存先 | 役割 |
| --- | --- |
| [wiki/dev](wiki/dev/) | 開発者向けの実験結果、失敗の原因、設計判断 |
| [wiki/mirage](wiki/mirage/) | キャラクターが読むプロフィール、話し方、ステージの思い出 |
| [PostgreSQL / Drizzle](studio/src/db/schema.ts) | ユーザー、セッション、発話、記憶、ダンス再生履歴の 5 テーブル |

> 音声やカメラ画像は有効にした機能に応じて外部 API に送信されます。会話から生成された記憶は Git 管理下の Markdown にも残るため、共有前に `wiki/mirage/` と `wiki/log.md` の差分を確認してください。

## 追加機能のセットアップ

Web アプリは Next.js 16、React 19、TypeScript、Tailwind CSS、Three.js で構成しています。以下は使いたい機能に合わせて設定します。

### 音声と外部サービス

`studio/.env.local` に必要な値を設定します。Live の既定モデルは `gemini-4-live`、ボイスは `ja-jp-podcaster-2` です。

| 変数 | 用途 | 備考 |
| --- | --- | --- |
| `GEMINI_API_KEY` | Gemini Live、Vision API | Gemini 機能に必要 |
| `DATABASE_URL` | PostgreSQL 接続 | 既定値 `postgresql://apple@localhost:5432/mirage` |
| `OPENROUTER_API_KEY` | 記憶コンパイラ | Gemini フォールバックも利用 |
| `MIRAGE_MEMORY_MODEL` | 記憶コンパイラのモデル指定 | 既定 `meta/muse-ember-1.1:free` |
| `MIRAGE_FALLBACK_GEMINI_MODEL` | 記憶コンパイラのフォールバック | 既定 `gemini-3.5-flash-lite` |
| `NEXT_PUBLIC_MOTION_URL` | ブラウザから接続するモーション生成サービス | 未設定なら外部生成モーションは利用不可 |
| `TAVILY_API_KEY` | Web 検索 | 未設定時は DDGS サービスを使用 |
| `DDGS_API_URL` | DDGS URL | 既定 `http://127.0.0.1:4479` |
| `CRAWL4AI_URL` | crawl4ai URL | 既定 `http://127.0.0.1:11235` |
| `FACILITY_LAT`, `FACILITY_LON`, `FACILITY_PLACE` | 天気情報の地点 | 既定値あり |

API キーは公開リポジトリへコミットしないでください。`NEXT_PUBLIC_MOTION_URL` はクライアントから参照される URL なので、秘密情報を設定しないでください。

### 会話履歴と管理画面

PostgreSQL に空の開発用 DB を作り、`studio/.env.local` と [Drizzle CLI](studio/drizzle.config.ts) に同じ接続先を設定します。次はローカルに `mirage` を作成済みの場合です。

```bash
DATABASE_URL=postgresql://localhost:5432/mirage pnpm --dir studio db:push
```

[/studio/sessions](http://localhost:3000/studio/sessions) で履歴を確認できます。[/studio/vision](http://localhost:3000/studio/vision) は映像管理、[/studio/settings](http://localhost:3000/studio/settings) は設定画面です。管理トップにはモック表示が含まれます。

### 検索と動画処理

検索とページ取得も使う場合は Python 3.12、uv、Chromium を用意し、`pnpm dev:app` の代わりに統合起動します。

```bash
uv run --python 3.12 --with crawl4ai playwright install chromium
pnpm dev
```

Next.js（3000）、DDGS（4479）、crawl4ai（11235）が起動します。[動画からのダンス取り込み API](studio/app/api/dance/learn/route.ts) は別途 `motion/.venv/bin/python`、動画取得・変換ツール、推論環境に依存します。[ダンス処理の構成](wiki/dev/dance-pipeline.md) も参照してください。

### 動作確認

```bash
pnpm test    # トラッキング、モデル、モーション、音源、拍、ダンスなどの自己テスト
pnpm test:all # pnpm test の成功後に VEIL の4つのテストとセッション開始テストを順に実行
pnpm build   # Next.js の本番ビルド
```

音声の実接続、カメラ、DB、GPU 推論、描画品質は別途確認が必要です。

## 次に改善したいこと

- **見た目の退行を見つける。** 横顔、背面、肘を曲げた瞬間、驚いたときの口元を固定カメラで記録し、モデル更新前後で比較する。
- **端末ごとの負荷を測る。** 同じ曲・解像度で 3DGS のオンとオフを比較し、フレーム時間や読み込み時間を記録する。
- **曲の待ち時間を見えるようにする。** リクエストから再生開始までの秒数と、途中で次の区間を待った回数をキャッシュの有無ごとに計測する。

## 開発資料

- [LLM Wiki 目次](wiki/index.md) ・ [実験と変更のログ](wiki/log.md) ・ [音声・視覚・記憶](wiki/dev/dialogue-vision-memory.md) ・ [DB 設計](wiki/dev/database.md)
- [AI DJ の設計](docs/ai-dj-architecture.md) ・ [要件](docs/requirements.md) ・ [判断記録](docs/decisions.md) ・ [ロードマップ](docs/roadmap.md)
- [キャラクター制作計画](docs/character-plan.md) ・ [初期の開発記録](records/history.md) ・ [旧レセプション資料](docs/legacy/)
