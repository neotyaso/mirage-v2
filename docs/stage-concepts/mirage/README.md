# MIRAGE / ステージ比較

Codex 内蔵の GPT Image で生成した美術案。実機で描画した画像とは顔立ちや体形、衣装の細部が異なる場合がある。

## VOID

![void](void.png)

## TIDE

![tide](tide.png)

## VEIL

![veil](veil.png)

[34秒のライブ演出](veil/concert.mp4) ・ [逆光と床](veil/spotlight.jpg) ・ [ウインク](veil/wink.jpg)

ブラウザで描画した無音の映像です。17秒から左右の光が中央に集まり、32秒付近で片目を閉じます。

[実機と原案を比較する](veil/index.html) ・ [開演の実画面](veil/opening.jpg) ・ [旧版の約22秒の無音動画](veil/stage.mp4) ・ [縦画面](veil/portrait.jpg)

![WebGL で描画した VEIL の開演シーン](veil/opening.jpg)

開演の約1秒間は原案のポーズを保ち、音楽に合わせてダンスへ移ります。頭部は3DGS、身体はGLB、幕はThree.jsのメッシュです。Blenderで事前計算した布の揺れを8枚の幕に使っています。[仕組みと検証結果](../../../wiki/dev/veil.md)に実装の詳細をまとめました。

比較ページはブラウザでローカルファイルを開くと操作できます。開発サーバーで動かす場合は [WATCH VEIL](http://localhost:3000/dance?bg=veil) を選んでください。

## GROVE

![grove](grove.png)

## PRISM

![prism](prism.png)

## 共通の生成手順

各ステージの旧案（VOID は [void.png](../../void-concepts/void.png)、他は親フォルダの同名画像）、[全身原案](../../../mirage_concept_clean.png)、[顔](../../demo/view_000_front.png)の順に入力した。

Edit reference 1, a 16:9 landscape music video still. Preserve the entire stage design, palette, camera, light, reflections and atmosphere. Completely replace the original dancer and outfit with the single adult virtual artist MIRAGE from reference 2 (full body) and 3 (precise face). Match her facial proportions, eyes, lips, glossy chin length asymmetrical black bob with side swept bangs and one ear tucked, small earrings. Faithfully match the exact short fitted black ribbed high-neck dress, asymmetric sheer insert on her left collarbone, black leather cap sleeves, long sheer sleeves, fingerless gloves, wide black waist cincher with TWO silver front buckles, sheer black tights, tall black leather over-knee boots. Preserve reference 2 body proportions. No extra garments or trailing fabric on her. Looking towards camera with subtle confident expression. Dynamic contemporary dance mid-motion with a graceful diagonal arm gesture, one foot planted, face and bodice clearly readable. Full body centered about 54 percent frame height, both boots visible with appropriate contact shadows and reflection. High-end cinematic realistic 3D character, realistic stage lighting on skin. Single frame, no inset, no text.
