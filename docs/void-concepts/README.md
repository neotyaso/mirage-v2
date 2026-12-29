# MIRAGE / VOID

![列柱と天窓を統合したステージの美術案](void.png)

天窓と足元の波紋で、踊り手を上下二つの光の輪で囲む。イントロは足元の輪だけを見せ、最初の引きで天窓まで見せる。人物は構図確認用の代役。画像はすべて生成した美術資料で、実機のスクリーンショットではない。

## 3Dでの確認ポイント

- 正面の引きでは天窓の縁を画面に収め、足元に反射の余白を残す。全身を大きく映すカットでは天窓を画面外に出してよい。
- 斜めから見たときは手前の柱が顔を横切らないか確認する。奥の柱ほど霧でコントラストを下げ、黒い衣装の輪郭を残す。
- [既存の配置](../../studio/src/dance/voidLayout.ts)では天井は一枚の板で、梁が中央を通る。天窓を作る際は開口の内壁に厚みを持たせ、梁を縁で受ける。柱頭の広がりと水際の汚れは B の Nano Banana 版を参照する。
- 床の光の輪は波紋で途切れさせる。足が着いた位置から小さな波を出し、常時発光する線に見えないようにする。
- 柱、天井、床は Three.js のメッシュで構成する。3DGS は同じ場所の実写多視点素材が得られた場合に奥の区画で比較する。この画像群は構造が異なるため、一緒に学習に使わない。

## 比較

| 構図 | GPT Image（Codex 内蔵） | Nano Banana（agy） |
| --- | --- | --- |
| A 斜めの光 | ![A](a.png) | ![A](a-nano.jpg) |
| B 列柱 | ![B](b.png) | ![B](b-nano.jpg) |
| C 円形ホール | ![C](c.png) | ![C](c-nano.jpg) |

## 生成プロンプト

両ツールとも共通文に各案の英文を続けた。

16:9 single cinematic photograph for MIRAGE VOID, an underground contemporary dance performance in a monumental cast-in-place concrete reservoir. Front centered camera 1m above floor, 24mm rectilinear lens. A single adult dancer in black sculptural couture, expressive asymmetric pose, full body centered at 28% of frame height for scale. Completely clear flat dark dance floor with a thin film of water and broken reflections. Quiet luminous mist behind the silhouette for separation. Silver-blue light, deep graphite shadows with retained detail, precise formwork joints and tie holes, traces of mineral runoff. Refined high fashion film still, physically plausible buildable space. No typography, crowds, truss, equipment, neon or graphic overlays.

A: Two colossal angular concrete fins frame a razor thin diagonal cut of daylight on the rear wall. Severe, sculptural, asymmetric.

B: Parallel ranks of massive rectangular piers recede into a flooded black vanishing point. A huge circular skylight just visible overhead pours a soft shaft of daylight behind the dancer. Two narrow grazing lights skim the outer columns.

C: Minimal cylindrical rotunda with a single oversized elliptical-in-perspective oculus, a thin horizontal slit of white light around the perimeter, sweeping curved concrete. No pillars.

### 統合案

Codex 内蔵の画像編集に b.png、c.png の順で入力した。

Create one new wide 16:9 production still. Use the first image as the master including the concrete colonnades receding deep into darkness, the black-clad adult dancer and wet floor. Take ONLY the complete circular skylight from the second image. Frame its entire elliptical rim within the top third of frame with a sliver of ceiling above, supported between the two uninterrupted column rows. A single distinctive detail: a second broken ellipse of pale silvery light reflected in the rippling water around the feet. Keep the central negative space and soft luminous mist directly behind the dancer. Change the choreography to an upright dynamic turn, black fabric flaring and a few droplets suspended, feet firmly on the ground, body 34% of image height. Spare, cinematic, true photographic texture, desaturated blue shadows, warm skin. No typography.
