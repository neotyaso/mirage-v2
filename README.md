# MIRAGE

MIRAGE は、音声で会話し、カメラ映像を理解し、音楽に合わせて踊る 3D キャラクターの Web ステージです。現在の中心は Next.js 上のダンスステージで、LLM が毎フレームの動きを作るのではなく、音声・会話・ステージ操作と、リアルタイムの身体アニメーションを組み合わせます。

> README は実装を基準にしています。`docs/` は設計・過去の判断、`wiki/` は実装知見やキャラクター記憶を含む開発用 Wiki です。Wiki に記録された実機検証は外部サービス・特定環境での結果であり、すべての環境での性能保証ではありません。

## 現在の機能

- Three.js ステージで VRM キャラクターを表示し、内蔵ダンスクリップ、歩行、音楽再生を統合。`/` と `/dance` は同じ `DanceStage` です。
- Gemini Live による音声対話（既定モデル `gemini-4-live`、既定ボイス `ja-jp-podcaster-2`）。マイク・音声応答・ツール呼び出しを利用します。
- カメラのフレームを Live セッションへ送信する視覚入力と、MediaPipe による顔検出・視線／表情のローカル処理。
- 音楽の BPM・拍位相に合わせたステージ動作。標準ダンスは内蔵クリップを使用し、外部生成モーションは設定時に利用できます。
- MIRAGE の長期記憶（Wiki Markdown）と PostgreSQL のセッション／メッセージ／記憶／ダンス履歴。
- `/head` の LAM 頭部ビューア、`/model` のモデル比較・表情確認ビューア。

## ページ

| URL | 内容 |
| --- | --- |
| `/` | メインステージ（`DanceStage`） |
| `/dance` | メインステージ（`DanceStage`）。`/dance.html` もここへ rewrite |
| `/head` | LAM 3DGS 頭部ステージ |
| `/model` | モデル比較・調整ビューア |
| `/studio` | 管理画面トップ（現状、一部表示にモックデータを使用） |
| `/studio/sessions` | DB のセッション・記憶・履歴 |
| `/studio/vision` | Vision 管理画面 |
| `/studio/settings` | 設定画面 |

`TalkStage` コンポーネントはありますが、現在の `/` には割り当てられていません。

## 性能・モデルについて

コード上のモデル指定は用途ごとに異なります。主な指定は Gemini Live の `gemini-4-live`、Vision コメント API の `gemini-3.5-flash`、記憶コンパイラの既定 `meta/muse-ember-1.1:free`（失敗時の既定フォールバック `gemini-3.5-flash-lite`）です。これらの名前だけでは実際の応答品質・遅延・利用可能性は判断できません。アカウント、API 側のモデル提供状況、ネットワーク、プロンプト、タスクで変わります。

このリポジトリには、モデル間の統一ベンチマークや比較結果はありません。Wiki の音声・ダンス処理にある数値は特定構成での実測メモであり、LLM の総合性能指標ではありません。実利用時は対象タスクで応答品質、初回音声までの時間、切断・失敗率、API 使用量を記録して比較してください。

## 技術・構成

- アプリ: Next.js 16、React 19、TypeScript
- 3D・描画: Three.js、`@pixiv/three-vrm`、`@sparkjsdev/spark`
- 音声・AI: `@google/genai`、Gemini Live
- 視覚: MediaPipe Tasks Vision
- DB: PostgreSQL、Drizzle ORM
- ダンス学習／モーション処理: `motion/` の Python パイプライン、Modal ワーカー連携

```text
studio/       Next.js アプリ、ページ、API、3D・音声・DB 実装
motion/       ダンス学習、リターゲット、ワーカー
character/    アバター生成・処理の実験と成果物
wiki/         開発 Wiki と MIRAGE の記憶 Markdown
 docs/        要件、設計、判断、ロードマップ、旧資料
scripts/      開発起動、ヘルスチェック、自己テスト
```

`character/` や `motion/` にある生成・学習スクリプトすべてが Web アプリの実行時に必要なわけではありません。メインステージで使うモデル等は `studio/public/` に配置されています。

## 起動

必要なもの: Node.js、pnpm。ルートの統合起動では Python 3.12、`uv`、Chromium も必要です。

```bash
pnpm install
pnpm --dir studio install
```

アプリだけ起動する場合:

```bash
pnpm dev:app
# http://localhost:3000
```

統合起動は Next.js に加えて検索 API と crawl4ai を起動します。初回は Chromium を用意してください。

```bash
uv run --python 3.12 --with crawl4ai playwright install chromium
pnpm dev
```

`pnpm dev` は Next.js (`:3000`)、DDGS 検索 (`:4479`)、crawl4ai (`:11235`) を起動します。Ollama (`:11434`) は任意です。アプリだけ起動する `pnpm dev:app` では補助サービスは起動しません。

### 環境変数

環境変数ファイルのサンプルはリポジトリにありません。必要なものを `studio/.env.local` に設定してください。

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

### PostgreSQL

DB を使う機能には PostgreSQL が必要です。`DATABASE_URL` を環境に合わせて設定し、スキーマを反映します。

```bash
pnpm --dir studio db:push
```

`/studio/sessions` や記憶・履歴 API は DB 接続に依存します。LLM Wiki の記憶は `wiki/mirage/` の Markdown にも保存され、PostgreSQL のデータと保存先が異なります。

## テスト・ビルド

```bash
pnpm test
pnpm build
```

`pnpm test` はルートの Node 自己テスト群を実行し、`pnpm build` は Next.js アプリをビルドします。Gemini、DB、カメラ、外部モーションサービスの実接続テストを代替するものではありません。

## Wiki と資料

- [LLM Wiki 目次](wiki/index.md) — 開発知見とキャラクター記憶
- [音声・視覚・記憶の実装メモ](wiki/dev/dialogue-vision-memory.md)
- [ダンス学習パイプライン](wiki/dev/dance-pipeline.md)
- [3DGS・アバター調査と実装記録](wiki/dev/3dgs-research.md)
- [DB 設計](wiki/dev/database.md)
- [AI DJ アーキテクチャ](docs/ai-dj-architecture.md)
- [要件](docs/requirements.md) / [判断記録](docs/decisions.md) / [ロードマップ](docs/roadmap.md)
- [旧レセプション資料](docs/legacy/)

## 現状の制約

- Live 音声・視覚、検索、天気、記憶コンパイル、DB、外部モーション生成は API キーや DB・補助サービスの状態に依存します。
- `/studio` のトップはモック表示を含みます。管理画面内すべてが実データ連携済みとは限りません。
- Wiki・設計資料には実験結果や将来案も記録されています。そこに記載された候補技術やロードマップを、現行アプリに統合済みの機能と混同しないでください。
- 表示性能は GPU、ブラウザ、解像度、カメラ、モデル資産に依存します。README では特定端末の FPS を保証しません。
