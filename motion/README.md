# FloodDiffusion モーションサーバー（Modal）

テキストから 22関節のモーションを生成し、`{format, fps, duration, positions}` で返す。
ステージの GENERATE ボタンと、下部のテキスト入力（チャット）がこれを叩く。

- モデル: [AlayaLab/FloodDiffusion](https://huggingface.co/AlayaLab/FloodDiffusion)（Apache-2.0、113M + UMT5-XXL）
  - `ShandaAI/FloodDiffusion` は `AlayaLab/` へリダイレクトされる（組織名変更）
  - 速度優先なら `HF_REPO` を `AlayaLab/FloodDiffusionTiny`（9M）にする。品質は落ちる
- 出力: 22関節 × 3、20fps
- 学習データ: HumanML3D / BABEL。コードと重みは Apache-2.0 だが、商用利用はデータ側の条項も確認する

## デプロイ

```bash
uvx --with pydantic modal deploy motion/flooddiffusion_modal.py
```

表示された URL の末尾に `/generate` を付けて `studio/.env.local` に置く:

```env
NEXT_PUBLIC_MOTION_URL=https://<workspace>--mirage-flooddiffusion-api.<region>.modal.run/generate
```

`NEXT_PUBLIC_` はビルド時に埋め込まれるので、変更したら dev サーバーを再起動する。

## API

```bash
curl -X POST "$NEXT_PUBLIC_MOTION_URL" \
  -H 'Content-Type: application/json' \
  -d '{"text":"a person doing a cartwheel","seconds":5,"smoothing":1.0}'
```

| フィールド | 既定 | 意味 |
| --- | --- | --- |
| `text` | — | HumanML3D 風の英語（`a person ...`） |
| `seconds` | 2.0 | 生成する長さ。`length`（潜在トークン）に変換される |
| `smoothing` | 1.0 | EMA 平滑化。小さいほど滑らかだが動きが死ぬ |

- `seconds=5` で約97フレーム（5秒弱）。上限は 10 秒相当
- 返り値の `fps` を見て再生する（クライアント側で 20fps 対応済み）

## 運用

| 設定 | 意味 |
| --- | --- |
| `KEEP_WARM` | `1` にすると `min_containers=1` で常時起動。コールドスタート（約35秒）が消える。GPU代は動いている間ずっと |
| `GPU` | 既定 `A10G`。フルモデル（UMT5-XXL 込み）で 16GB+ 必要 |
| 認証 | **未認証**。公開展示の前にトークンかプロキシを入れる |

## 既知の制限

- 生成モーションは拍に同期しない。MIRAGE では1回再生し、次の小節でダンスへ戻る
- 指・表情は出ない（22関節）
- 接地は保証されない。腰高さはクライアントの `generated.ts` で正規化している
- 極端な動き（逆立ちなど）は Tiny では出ない。フルモデルでもプロンプト次第（`cartwheel` は出る）

## モーションの焼き方（Mixamo GLB → VRM トラック）

```bash
node scripts/glb2motion.mjs studio/public/models/mixamo studio/public/motions
```

`scripts/fbx2motion.mjs`（先生の版）と同じ変換式で、GLB を直接読む。
出力は `{duration, tracks}`。`house_dancing.json` などがそれ。

## 返すデータ

- `tracks`: VRM の正規化ボーン（`?avatar=vrm`、既定）
- `positions`: 22関節 × 3（`?avatar=mixamo` のときにクライアントが使う）
- `attempts` / `energy`: 動きが小さい結果を引き直した回数と、腰の回転の変化量
