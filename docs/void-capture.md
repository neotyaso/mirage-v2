# VOID の実写背景を試す

通常の [/dance](http://localhost:3000/dance) はメッシュ版。頭部・床・LED・ライブ照明は背景と独立している。実写素材の準備中も通常版はそのまま使える。

## 最初の撮影

まずは背面の壁、柱が重なる場所、奥の通路を一つの連続した空間として撮る。前回の数式で生成した背景と比べたいのは、コンクリートの質感と、横移動で柱の奥が見えるときの自然さ。

- 撮影・公開してよい場所を使い、人、車のナンバー、掲示物などの映り込みを確認する。
- スマホの背面カメラを横向き・等倍に固定。ズームやレンズ切り替えを避け、可能なら露出とホワイトバランスを固定する。
- 正面を一枚撮り、左斜めから右斜めへ弧を描いて歩く。同じ柱や壁の特徴が隣り合う写真に大きく重なるようにする。定位置で首だけ回すと奥行きの手掛かりが足りない。
- 目の高さ、腰の高さ、少し上向きの順で往復し、柱の側面・根元・梁と壁の接合部も入れる。最初の目安は写真80〜150枚、またはゆっくり移動した連続動画1〜2分。枚数よりブレの少なさと視点の重なりを優先。
- 柱の幅や間隔など実寸を一つ記録する。可能なら学習に使わない確認用の横移動動画も撮る。

写真は `captures/void/images/`、動画なら `captures/void/walk.mp4` に置く。素材はGit管理外で、Webの公開ディレクトリには置かない。

## カメラ推定と学習

以下は [Nerfstudioのデータ作成手順](https://docs.nerf.studio/quickstart/custom_dataset.html) と [Splatfactoの手順](https://docs.nerf.studio/nerfology/methods/splat.html) に沿った作業例。FFmpeg、COLMAP、Nerfstudioを導入したGPU環境を想定。プロジェクトルートから実行する。写真と動画のどちらか一方を使い、再試行時には別の出力先を指定する。

```bash
ns-process-data images --data captures/void/images --output-dir captures/void/processed
# 動画の場合は上のコマンドの代わりに以下を使う
# ns-process-data video --data captures/void/walk.mp4 --output-dir captures/void/processed
```

学習前にカメラの推定位置と疎な点群を確認する。左右の経路が別々の空間になったり、柱が二重に見えたりする場合は、途切れた区間の素材を撮り足す。

```bash
ns-train splatfacto --data captures/void/processed --output-dir captures/void/runs
# CONFIG は今回の学習で出力された config.yml のパス
ns-export gaussian-splat --load-config "${CONFIG:?config.yml のパスを指定}" --output-dir captures/void/export
```

## ステージで比較

1. 出力した3DGSのPLYから不要な床・浮遊点・人物の立ち位置の手前にある物体を取り除く。COLMAPの疎な点群だけでは表示用のGaussian情報が足りない。
2. 確認済みのPLYだけを `studio/public/models/void/capture.ply` に置く。Git管理外でも開発サーバーから配信される。公開ビルドには未確認のファイルを含めない。
3. [実写プレビュー](http://localhost:3000/dance?bg=capture) を開く。読み込みに失敗するとメッシュを維持する。開発者ツールのNetworkで capture.ply を確認する。
4. 実測値を基に [配置を調整](http://localhost:3000/dance?bg=capture&scale=1&x=0&y=0&z=0&yaw=0&pitch=-90) する。scale は倍率、x・y・z はステージ床基準のメートル、yaw・pitch は度。初期 pitch はZ上向きの素材用。Y上向きに変換済みなら0にする。
5. メッシュ版と同じカットで顔の輪郭、足元、柱の端、天井、横移動時の穴、描画負荷を比べる。旧 [合成版](http://localhost:3000/dance?bg=synthetic) も比較できる。

## 公開写真を使ったローカル検証

最初の候補は [ETH3D High-res Multi-view の Delivery Area](https://www.eth3d.net/datasets)。[サンプル写真](https://www.eth3d.net/img/dslr_delivery_area.jpg) ではコンクリートの天井、搬入口、設備が映っている。倉庫の奥行きや視点移動の検証に使い、VOIDの本番背景には採用しない。

- [歪み補正済みの実写44視点とカメラ情報](https://www.eth3d.net/data/delivery_area_dslr_undistorted.7z) を `captures/void/` 配下に保管する。[公式の形式説明](https://www.eth3d.net/documentation) に従い、同梱のPINHOLEカメラ、各画像の姿勢、疎な点群を一緒に扱う。このデータでは新規のカメラ推定は省略できる。
- 出典は T. Schöps et al., *A Multi-View Stereo Benchmark with High-Resolution Images and Multi-Camera Videos*, CVPR 2017, ETH3D, Delivery Area。
- [ETH3Dの配布条件](https://www.eth3d.net/) は [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.ja)。非営利に限り、共有時は出典・ライセンスと変更内容を明記し、翻案物の共有には継承条件がある。この検証の素材と出力はローカルだけで扱い、公開フォルダや配信ビルドに入れない。
- 将来の商用利用も想定した別候補は Matthew Guertin の [Drone Building Scans](https://github.com/Matt1Up/drone-building-scans-dataset)（CC BY 4.0）。屋外の商業建築なので、屋内VOIDの代わりに屋外ステージを検討するときの候補とする。
