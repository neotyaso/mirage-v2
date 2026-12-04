# MIRAGE キャラクター

ステージの身体。**骨格は Mixamo 互換（mixamorig 65本）** なので、
`/models/mixamo/*.glb` のクリップがリターゲットなしでそのまま刺さる。

| ファイル | 中身 | 生成 |
| --- | --- | --- |
| `mirage.glb` | **既定**。プリミティブで組んだロボット。剛体ウェイトなので破綻しない | `blender -b -P character/build_robot.py` |
| `mirage-human.glb` | 人体ベース（MPFB2）。見た目は人間だが顔・髪は簡易 | `blender -b -P character/build_human.py` |

差し替えは `studio/src/dance/mixamo.ts` の `CHARACTER.file` を変えるだけ。

## 共通の仕組み

- 骨格は Three.js examples の `Michelle.glb`（Mixamo）から借用
  - ボーン名・レスト姿勢・スケールをそのまま使うことで、Mixamo クリップとの互換を保つ
- 出典: `Michelle.glb`（Mixamo / Adobe の範囲で利用）、MPFB2 の生成物は CC0
- 確認用レンダー: `blender -b -P character/render_preview.py` → `/tmp/preview-*.png`

## ロボット（既定）

体・スーツ・発光パーツをプリミティブで構成し、各パーツを1本のボーンへウェイト1で割り当てる。
関節は球で埋めるので、Mixamo の激しい動きでもメッシュが破綻しない。

## 人体（`mirage-human.glb`）

MPFB2 のベースメッシュ。helper 形状（髪・スカート状の殻）を削除し、
Michelle のメッシュから Data Transfer でウェイトを転送している。

- 顔は目（発光球）だけ、髪なし。寄りのカットには弱い
- 4本以上の influence は glTF 書き出し時に上位4本へ正規化される

## 注意

- ボーン名を変えないこと（変えると Mixamo クリップが刺さらない）
- `Michelle.glb` には SambaDance のアクションが入っている。インポート直後はそのポーズなので、
  ビルドスクリプトでアクションを消してレストに戻してからウェイトを扱う
- Blender のボーン名は `mixamorig:Hips`（コロン付き）。頂点グループ名を間違えると
  ウェイトが全部無効になり、Tポーズのまま固まる

---

## 2026-11-19: ステージの身体は VRM に移行した

`/dance` が使うのは `studio/public/models/character.vrm`（先生の live3d から）と
`studio/public/motions/*.json`。`mirage.glb` / `mirage-human.glb` は現在ステージでは未使用。

## ステージでの選び方

- `/dance` … 元の Michelle（`studio/public/models/mixamo/Michelle.glb`）
- `/dance?avatar=robot` … このフォルダの `mirage.glb`
- `/dance?avatar=vrm` … 先生の `character.vrm`

Mixamo 互換の骨格（mixamorig）なら、GLB を置いて `studio/src/dance/mixamo.ts` の
`ROBOT` のような定義を1つ足すだけで増やせる。
