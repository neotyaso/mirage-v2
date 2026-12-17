# PostgreSQL 17 + Drizzle ORM データベース設計

最終更新: 2026-12-16

MIRAGE の対話セッション・発話ログ・記憶（LLM Wiki とデュアルライト）・ダンス再生履歴を永続化するローカル RDB 基盤。

## 1. 技術スタック
- **DB**: ローカル Homebrew `postgresql@17`（DB 名 `mirage`、`DATABASE_URL=postgresql://apple@localhost:5432/mirage`）
- **ORM / Migration**: `drizzle-orm@0.45.4` + `pg@8.23.1` + `drizzle-kit@0.31.11`（`studio/drizzle.config.ts`, `studio/drizzle/0000_eager_korg.sql`）
- **pnpm 運用知見**: `drizzle-kit` 実行時に `esbuild` のビルドスクリプト許可が必要なため `studio/pnpm-workspace.yaml` に `esbuild` を許可設定。

## 2. 正規化 5 テーブル構成（`studio/src/db/schema.ts`）
1. `users`: オーナー／ユーザー情報（UUID PK・表示名・好みメタデータ）
2. `sessions`: 対話セッション単位（`user_id` FK・開始/終了時刻・使用モード・要約）
3. `messages`: 発話ログ（`session_id` FK・`role`・本文・タイムスタンプ）
4. `memories`: 構造化記憶（`user_id` FK・`category`・事実テキスト・重要度・検索用インデックス）
5. `dance_plays`: ステージ再生ログ（`session_id` FK・曲名・モーション種別・再生日時）

## 3. API・UI 連携
- `studio/src/db/mirageRepo.ts`: リポジトリ層（セッション記録・記憶 CRUD・全文検索・統計取得）。
- `studio/app/api/mirage/memory/route.ts`: 既存の LLM Wiki（`wiki/mirage/`）読み書きと PostgreSQL へのデュアルライト＋DB 検索を統合。
- `studio/app/api/mirage/db/route.ts`: セッション・記憶・統計の REST API。
- `studio/app/studio/sessions/page.tsx`: PostgreSQL ライブ閲覧・記憶追加/削除 UI。
