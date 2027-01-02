# VEIL — 朱の絹

[原案](../../docs/stage-concepts/mirage/veil.png)・[開演](../../docs/stage-concepts/mirage/veil/opening.jpg)・[寄り](../../docs/stage-concepts/mirage/veil/closeup.jpg)・[斜め](../../docs/stage-concepts/mirage/veil/side.jpg)・[縦画面](../../docs/stage-concepts/mirage/veil/portrait.jpg)・[旧版の無音動画](../../docs/stage-concepts/mirage/veil/stage.mp4)・[比較ページ](../../docs/stage-concepts/mirage/veil/index.html)

開発サーバーの [VEIL](http://localhost:3000/dance?bg=veil) で WATCH VEIL を選択する。マイクは不要。通常の `/dance` は VOID を維持。比較ページはローカルのブラウザで開く。

## 12灯のライブ照明

[通常版](http://localhost:3000/dance?bg=veil) は自動演出中に12灯を使用。[従来の6灯](http://localhost:3000/dance?bg=veil&live=0) と比較できる。減動設定時・停止時には追加演出を解除する。Encore は従来の6灯の動きを変える独立したオプション。

- [liveScore.ts](../../studio/src/dance/liveScore.ts) は標準曲を拍指定で演出。0拍から深紅の逆光、8拍で顔を照らし、32拍と160拍の直前に暗転。64拍で交差、96拍で青紫、160拍で全面開放、224拍から終幕。[学習曲の推定](auto-direction.md) は再生時刻と小節を使う。
- [liveRig.ts](../../studio/src/dance/liveRig.ts) で奥6本の着地点、強さ、色を個別に設定。既存の背景と床のシェーダーを使い、煙、光粒、光源のフレアを近似。追加の描画パスなし。GLBの環境光と3DGS頭部の焼き込まれた明るさを同時に落とす。
- Chromeでの[通常版](../../docs/stage-concepts/mirage/veil/live/opening.jpg)。以下はEncore・視線・表情を有効化し、音声時計を指定拍に固定した比較。3拍目の[旧版](../../docs/stage-concepts/mirage/veil/live/before.jpg)・[新版](../../docs/stage-concepts/mirage/veil/live/after.jpg)・[縦画面](../../docs/stage-concepts/mirage/veil/live/vertical.jpg)、[寄り](../../docs/stage-concepts/mirage/veil/live/portrait.jpg)、[サビ](../../docs/stage-concepts/mirage/veil/live/drop.jpg)、[ラスサビ](../../docs/stage-concepts/mirage/veil/live/finale.jpg)。
- 2027-01-02 に開発版Chromeで896×504と390×844の表示を確認。サビ付近の45回のrequestAnimationFrameは約60Hz。GPU描画時間・スマホ実機・通し再生時の同期精度は未測定。

### 衣装と機材を映さない照明

[veilCostume.ts](../../studio/src/dance/veilCostume.ts) は元のGLBと衣装の揺れを維持し、変形前の座標でサテン、ニット、薄手の袖、革の肩とブーツの反射を分ける。縫い目には深紅の細い縁取りを入れ、金具の反射を抑えた。照明機材とトラスの3Dモデル、機材を映す専用のカメラ補正は撤去。12灯の光の筋、幕の透過光と床の反射は継続する。

幕の密度を書き込む時と影を読む時に共通の投影角度を使う。光量と拍に応じて投影方向を動かし、薄い折り目には透過光を加える。奥の光の筋は視線と光軸の最近点および視線方向の前後2点で煙の濃度を近似する。[veilGrade.ts](../../studio/src/dance/veilGrade.ts) は背景・床の明部を緩やかに圧縮し、暗部をわずかに寒色へ寄せる。顔の色は直接変えない。

開発版ChromeでEncore・視線・表情を有効にして指定拍で撮影。[衣装](../../docs/stage-concepts/mirage/veil/live/costume.jpg)・[縦画面](../../docs/stage-concepts/mirage/veil/live/costume-phone.jpg)・[ラスサビ](../../docs/stage-concepts/mirage/veil/live/lights.jpg)・[寄り](../../docs/stage-concepts/mirage/veil/live/costume-close.jpg)。縦画面は390×844のブラウザ表示。

### 煙と逆光の調整

奥6灯は、視線と光軸が最も近い位置の煙を使って光の芯と外周の散乱を変える。光が重なる部分は明るさを圧縮する。カメラに固定した霧や多段のレイマーチは使わない。青紫の区間では、幕と床に同じ色補正を使う。衣装に当たる左右の逆光を3DGSにも渡し、髪の縁を中心に反映する。

開発版ChromeでEncore・視線・表情を有効化し、音声時計を固定して撮影。105拍目の[変更前](../../docs/stage-concepts/mirage/veil/live/bridge-before.jpg)・[変更後](../../docs/stage-concepts/mirage/veil/live/bridge.jpg)・[縦画面](../../docs/stage-concepts/mirage/veil/live/bridge-phone.jpg)、[170拍目の光の筋](../../docs/stage-concepts/mirage/veil/live/haze.jpg)。サビ付近の45回の描画コールバックは横縦とも約60Hz。スマートフォン実機の性能は未検証。

## 2027-01-02 演出の比較

[3機能を有効にしたVEIL](http://localhost:3000/dance?bg=veil&artistFollow=1&portraitDynamics=1&encore=1) で WATCH VEIL を選ぶ。通常の VEIL では3機能とも無効。個別に比較するときは対象のパラメータだけを bg=veil に追加する。

- `artistFollow=1` で視線と衣装の追従を追加する。
- `portraitDynamics=1` で3DGS頭部の眉・笑顔の変化と髪の揺れを滑らかにする。
- `encore=1` で照明の開き方と色の遷移を変更する。

`pnpm --dir studio test:veil` に上記3件、`pnpm --dir studio test:stage` に[拍解析](auto-direction.md)の信頼度とモーション取得の中断・再試行のテストを追加。計18本が通過。実際の映像の比較は別途必要。


| URL | 表示内容 |
|---|---|
| `/dance?bg=veil` | 新版。正面15枚と左右各3枚の半透明メッシュを使う |
| `/dance?bg=veil&cloth=classic` | 旧版の17枚。横長の帯を主体にした構成 |
| `/dance?bg=veil&cloth=mesh` | 旧版の右手前1枚に3姿勢の補間を適用 |
| `/dance?bg=veil&cloth=gs` / `&cloth=dense` | 同じ1枚を動的3DGSに置き換える比較用モード |

## 2026-12-30 照明の動きと5つの演技

[本番ビルドの無音動画](../../docs/stage-concepts/mirage/veil/concert.mp4) ・ [19秒の逆光](../../docs/stage-concepts/mirage/veil/spotlight.jpg) ・ [32秒のウインク](../../docs/stage-concepts/mirage/veil/wink.jpg)

- [lightingPatterns.ts](../../studio/src/dance/lightingPatterns.ts) と [veilConcert.ts](../../studio/src/dance/veilConcert.ts) は従来の6本の着地点を個別に制御し、扇・交差・収束・ウェーブを切り替える。空気と床は同じ座標を参照し、中央2灯は実スポットとも同期する。暗転終盤に輪郭を残し、ドロップで開く。顔の寄りでは光の筋を抑え、減動設定で追加照明をリセットする。
- [veilAtmosphere.ts](../../studio/src/dance/veilAtmosphere.ts) は既存の背景描画で光の散乱と距離減衰を近似する。中央の頭部付近と光の重なりを抑える。人物の移動には追従しない。Chromeの映像比較で芯の広がりを0.036から0.031、霞の強度を0.34から0.27に調整。暗転時は背景を最大32%追加減光した。
- 2027-01-01 本番版のChromeで標準曲の横画面（1600×900）と学習曲の縦画面（720×1280）を確認。縦画面はデスクトップでの再現。実機のGPU時間・発熱は未計測。上の動画は変更前の記録。
- 顔に寄る5カットの acting は、伏し目から笑顔になる reveal、片眉を上げる wink、流し目と困り眉の wistful、笑みを引く resolve、最後に目を伏せる farewell。目を先に動かして首と肩を遅らせ、カメラ目線の最中は自動瞬きを弱める。[両目が閉じた原因と対策](face-morphs.md)も参照。
- 30、60、120Hz相当の時間刻みで光の開閉とリセットを、実モデルで5種の演技をテスト。Chrome本番版の冒頭34秒で微笑み、光の交差、ウインクを確認した。

## 2026-12-30 曲ごとのカメラと照明

[演出表](../../studio/src/dance/direction.ts) の scores に [楽曲](../../studio/src/dance/show.ts) のIDをキーとしてカットを拍順に並べる。beat は最初のダウンビートを0とする。次のカットまたは曲末までが1カット。標準の DANCE ELECTRO は120 BPM、最初の拍は0.987秒。全60小節に26カット、顔の寄りは5回。

- 第8拍から顔に寄り、[伏し目](../../docs/stage-concepts/mirage/veil/down.jpg)から[レンズへ視線を移して微笑む](../../docs/stage-concepts/mirage/veil/lens.jpg)。指定例は `{ beat: 8, shot: "portrait", light: "pearl", look: "down", smile: .56 }`。look は down、side、lens の3種。顔の高さはHeadボーンから計算し、縦画面では横幅を優先する。
- 第32拍で全身に戻し、[奥の幕に金色の光を走らせる](../../docs/stage-concepts/mirage/veil/drop.jpg)。[舞台照明](../../studio/src/dance/stageScene.ts)の silk、pearl、rouge、gold、dusk で幕の明るさと人物の光を変える。[光の筋](../../studio/src/dance/veilFocus.ts)は奥の幕の描画時に視線と光軸の距離から近似する。新しい床の照明は上記の着地点を参照。
- [出演者の動き](../../studio/src/dance/veilArtist.ts)は毎フレーム、前回の補正を戻して元の振付を再生してから加える。左右の人差し指から小指までに位相をずらした曲げを加える。腰と両手首の移動と風を3つのばねに入力し、[衣装](../../studio/src/dance/veilCostume.ts)の裾と袖だけを最大19mm以内で変形する。衣装の衝突は計算しない。[顔と髪](face-morphs.md)も参照。
- 標準VEILの登録曲に適用。正面固定ではカメラを固定し、減動設定では演出表を使わない。学習曲と演出表のない登録曲には[自動演出](auto-direction.md)を使う。単発の生成モーションには演出表を適用しない。冒頭の22秒の無音動画は変更前の記録。
- ローカルChromeで横1600×900の本番版を約22秒録画。縦390×844はブラウザで終盤まで確認。テストは `pnpm --dir studio test:veil` で拍境界、BPM変更、縦横の画角、骨の復元、服の変位も検証する。

## 描画と判断

- [旧版](../../docs/stage-concepts/mirage/veil/classic.jpg)では、太い赤い帯が同じ方向に曲がり、反射とつながって液体のように見えた。新版では、上から垂れる幕、裾が風に持ち上がる幕、裏返って光を受ける幕に役割を分ける。原案は構図の参考に使い、実行時は読み込まない。
- [veilCurtains.ts](../../studio/src/dance/veilCurtains.ts) は正面16:9の構図に合わせ、幕の両端を別々の3次ベジェ曲線で指定する。初期化時に奥行きのあるメッシュを作り、横からのカットと床の反射でも同じ形を使う。ほつれた糸5本は1メッシュにまとめた。
- [veilWeave.ts](../../studio/src/dance/veilWeave.ts) は256×256の2枚に、法線のXY、粗さ、厚み、染め色、糸の主方向を格納する。約3,800本の短い繊維を含む。[veilSilk.ts](../../studio/src/dance/veilSilk.ts) では [organza.webp](../../studio/public/textures/veil/organza.webp) の濃淡を重ねる。奥の幕は色ごとに透過光を減衰させ、手前の2枚にはワールド空間の細長い光と視線に応じた異方性の光沢を足す。
- [veilLight.ts](../../studio/src/dance/veilLight.ts) は光源側から見た幕の密度を奥行き4層、384×208に集約して透過影を近似する。[veilFocus.ts](../../studio/src/dance/veilFocus.ts) は奥の幕だけを別に描き、画角に応じた5点のぼかしと光の筋を加える。顔・前景の糸・鏡面にはぼかした背景を使わない。
- [veilStage.ts](../../studio/src/dance/veilStage.ts) はドロップで幕を開く。減動設定では布の時計を止めて拍の強調を抑える。[camera.ts](../../studio/src/dance/camera.ts) は標準曲の冒頭約5秒を正面の全身から始め、ゆっくり近づく。縦画面の全身カットでは腕のために横幅1.69m以上を確保する。
- [veilLacquer.ts](../../studio/src/dance/veilLacquer.ts) は奥行き2.7mの位置に舞台の後縁を置き、その奥を42cm下げた。768×432の平面反射で靴の周りを鮮明にし、離れると縦にぼかし、横方向の擦れを加える。描画順の競合を避けるため、3DGS頭部は反射の対象外。
- [veilResolution.ts](../../studio/src/dance/veilResolution.ts) はモデル読み込み後に0.65秒待ち、描画間隔を1.5秒ずつ測る。毎秒48回未満で内部の総画素数を1920×1200、1600×1000、1280×800相当へ段階的に下げる。間隔の95%以上が33.3±1msで毎秒28回以上なら安定した30Hzとみなし、画質を保つ。等倍未満への変更や2段目以降は原則2区間連続の低速を条件とし、毎秒28回未満なら1区間で下げる。等倍未満で毎秒57回以上または安定した30Hzが4区間続いたら、一度だけ等倍を上限に1段戻す。画面サイズ変更で再評価する。

## 布の動きを再現する

リポジトリ直下で次のコマンドを実行すると [sail.vat](../../studio/public/textures/veil/sail.vat) を上書きする。通常の閲覧とビルドでは同梱データを使う。試走だけなら末尾に `-- --probe` を付ける。

```sh
blender -b --factory-startup --python-exit-code 1 -P studio/scripts/bakeVeilCloth.py
```

1. [bakeVeilCloth.py](../../studio/scripts/bakeVeilCloth.py) で48×80頂点のひだ付きの布1枚を上辺で固定し、重力、風、曲げ、床との衝突、自己衝突を計算する。24fpsで300フレーム。最初の72フレームを捨て、36フレームを5次曲線で重ねて192フレーム、8秒のループにする。
2. 行ごとの平均的な傾きを引き、各頂点の変位XYZをRGB、横糸の圧縮量をAに量子化する。頂点アニメーションテクスチャ（VAT）はVSL1形式で28バイトのヘッダーと768×960のRGBA8、計2,949,148バイト。
3. [veilMotion.ts](../../studio/src/dance/veilMotion.ts) は読み込み時にサイズと変位範囲を検査する。GPUで隣接フレームを線形補間し、約0.67秒かけて動きを混ぜる。取得失敗や不正データでは数式による揺れを続ける。減動時は即座に静止姿勢を採用する。
4. 右手前の Right sail、上部の Turnover、左の Left sweep など正面8枚で同じデータを共有し、角度・遅延・強さを変える。ほかの幕と裾の接地はシェーダーで補う。幕全体の相互衝突は未計算。透明な幕は奥行き順を固定しているので、極端な斜め視点では交差が見える場合がある。

## 衣装と接地

- [veilOpening.ts](../../studio/src/dance/veilOpening.ts) は原案の開演ポーズを関節の回転に置き換え、既存のMixamo変換で再生する。標準MIRAGEの読み込みが間に合えば、開演から1.03秒まで保ち、1.88秒で曲と同期したアクションに移る。ダンスの再生時計は止めない。
- [veilCostume.ts](../../studio/src/dance/veilCostume.ts) はGLBを読み込んだ後、左右の腕が反対側の袖を引く影響を除いて腰・裾の重みを整える。リブ、革、二つのバックルを描き、手袋と袖の継ぎ目を同じ骨格に追従するカフスで覆う。元のGLB、PLY、ダンスデータは維持する。
- [3DGS頭部](face-morphs.md) はVEILで襟を残し、首の下端を最大12mm延長する。標準の幕では顔と衣装で照明の向きをそろえ、布の動きに連動した風を毛先に加える。学習済みの表情差分とステージの風・照明は別の処理。
- [veilContact.ts](../../studio/src/dance/veilContact.ts) は左右のかかと・つま先付近から靴底の最低点を求め、接地影を別々に描く。MIRAGEの親ボーンの縮尺とクリップの腰の単位が異なるため、腰の高さと脚の伸びから浮き上がり量を残す。補正は身体全体の上下移動で、両脚を別々に解くIKは使わない。単発の生成モーションは対象外。学習曲はVEILとVOIDで靴底を床に合わせる。

<a id="学習曲の接地と水面"></a>

### 学習曲の接地

- [曲で踊る](auto-direction.md)では腰の基準が途中でずれるため、毎フレーム低い方の靴底から全身の高さを補正する。前後約0.38秒の両側より腰が6cm以上高いとき、上昇量に応じてジャンプの高さを残す。32cm以上の急変は除外。チャンク境界や深い屈伸では推定が外れることがある。両足の同時固定は未対応。
- VEILは従来の反射床、VOIDはコンクリート床を使う。水面と着地の波紋は削除した。
- 2026-12-31 保存済み4曲の先頭3チャンクずつ、3,060姿勢でGLBの靴底候補2,934頂点を確認。腰の上下を平滑化せず再現した単体計測で、最低点が床から±5mm以内の姿勢は補正前139、補正後3,011。ジャンプも母数に含む。
- [軸足の水平補正](../../studio/src/dance/footPlant.ts)は `/dance?bg=veil&footPlant=1` で有効。既定はオフ。学習曲で靴底の高さ・速度・向きから接地を推定し、全身の水平位置と接地影を最大6cm動かす。跳躍や旋回中は効きを弱める。意図的な滑りも補正する可能性がある。
- 2027-01-01 保存済み11曲の先頭3チャンクずつを個別に再生する簡易計測（8,415姿勢、各チャンクで補正を初期化）。かかと・つま先の連続2点がともに床から12mm以内で、補正前の水平速度が0.16m/s未満の6,988区間は水平移動の総和が14.02mから9.25mへ、0.36m/s超の2,985区間は79.50mから78.97mへ変化。移動距離は接地誤差の正解値ではない。

## ステージ統合検証 2027-01-01

- `pnpm --dir studio test:stage` で音声・振付・リソース解放・解像度・照明・操作表示・軸足の7項目を検証。`pnpm --dir studio test:veil` と併用する。
- [照明](../../studio/src/dance/lightingPatterns.ts)の作業領域を再利用。Nodeのヒープサンプリングで wide_pull の混合中、1更新あたり約2,440→294バイト。模擬リサイズ6条件で setPixelRatio 呼び出しが103→9回。ステージ終了時は[描画リソース](../../studio/src/dance/stageResources.ts)を所有者ごとに解放する。
- ローカルChromeの本番版、正面固定、1280×720、保存済み学習曲の冒頭12秒を各1回録画。requestAnimationFrame 間隔の95パーセンタイルは統合前・統合後・水平補正ありでいずれも16.8ms。実機スマホのGPU時間と長時間のメモリ消費は未測定。

## 検証 2026-12-29

- [開演](../../docs/stage-concepts/mirage/veil/opening.jpg)は再生約0.81秒、[縦画面](../../docs/stage-concepts/mirage/veil/portrait.jpg)は約0.83秒。横画面は3342×1882、縦画面は780×1688。どちらもDPR 2で撮影し、描画キャンバスと画像の寸法が一致することを確認した。
- ローカルChromeの空タブで90フレーム測定したところ、毎秒30.00回だった。開発版の自動カメラ、1440×900、DPR 2で、改修前は6.5秒後に1280×800まで画質が下がった。改修後は21.5秒後も2880×1800を維持した。改修前後ともに描画を発行したコールバックは約30回/秒、間隔の95パーセンタイルは33.4ms。計測にはスクリーンショット取得を含む。GPUの完了時間とスマホ実機の性能は未測定。
- [画質制御のテスト](../../studio/scripts/testVeilStage.ts) は30Hzで等間隔の入力と、約16.7msと50msを交互に繰り返す入力を比較する。同じ平均30回/秒でも後者では解像度を落とし、回復後の余分な低下を防ぐ。30Hzの判定はフレーム間隔からの推定で、端末側の制限と描画負荷による均一な30Hzは区別できない。
- [比較ページ](../../docs/stage-concepts/mirage/veil/index.html) は幅320・390・768・1280pxで原案、前の幕、初期版、今回の実装のみの表示、矢印キー、画像リンク、動画再生、横へのはみ出しを確認した。境界線の初期位置を28%に移し、指先を隠さないようにした。

## 検証 2026-12-28

- `pnpm --dir studio test:veil` で旧版の33姿勢、幕の配置、縦3比率と6カット、画質制御、リソース解放、データ破損・取得失敗・中断、実モデルの衣装と接地を確認した。
- [布のテスト](../../studio/scripts/testVeilMotion.ts) で固定端と全192フレームを検査。ループの継ぎ目の頂点移動量の二乗平均平方根は12.45mm、通常のフレーム間で最大13.12mm。各幕への変形を加える前の布1枚の値。
- [人物のテスト](../../studio/scripts/testVeilArtist.mjs) はGLBの衣装76,374頂点の重みと、靴底2,669頂点を検査。4種類のダンスクリップから20Hzで計1,090姿勢を抽出した。低い方の靴底が床から±5mm以内の姿勢は補正を無効にすると12、補正後は1,084。全体の範囲は−1.52〜+35.14mm。開演姿勢の左かかとは+0.78mm、左つま先は+0.00mm、右足は+136.83mm。
- ローカルChromeで本番ビルドの正面、自動、390×844の縦画面、布データ遮断、減動設定の切り替え、3DGS頭部のオン・オフ、VOIDを確認。鑑賞時のカメラ・マイク取得要求は0回。GPU転送を監視する際は `texImage2D` と `texSubImage2D` の両方を調べる。後者を見落とすと正常に再生されていても未転送と誤判定する。
- 正面固定の[前の幕](../../docs/stage-concepts/mirage/veil/procedural.jpg)と[今回の幕](../../docs/stage-concepts/mirage/veil/curtains.jpg)は再生約2.05秒、[寄り](../../docs/stage-concepts/mirage/veil/closeup.jpg)と[斜め](../../docs/stage-concepts/mirage/veil/side.jpg)は自動カメラの約9.75秒、約19.2秒。いずれも1671×941、DPR 1。自動カメラの6カットでは各撮影区間の requestAnimationFrame が約58〜60回/秒だった。
- [旧版の無音動画](../../docs/stage-concepts/mirage/veil/stage.mp4)はWebGLキャンバスを1600×900、30fpsで録画した約22秒間（H.264、667フレーム）。開演から寄りへ進み、約13秒で正面固定を選択した。音声トラックは含まない。

## 検証 2026-12-26

### 12月26日時点の幕

- ローカル Chrome の自動カメラで横画面の6カットと縦画面を確認。比較画像は新旧それぞれ正面固定、1671×941、DPR 1、再生約2.05秒で撮影。別々に再生したため、ポーズと布の揺れにはわずかな差がある。
- 最終撮影では 1280×720 の自動カメラ、1671×941 の正面固定、390×844 の縦画面で requestAnimationFrame が各区間約60回/秒。調整中の 1671×941 ではドロップ中の短い区間（約0.6秒）で約46回/秒まで低下した。これはブラウザのコールバック頻度で、GPU の完了フレーム数やスマホ実機の性能は未計測。開発・本番ビルドともに favicon.ico の404が残る。
- 比較ページは幅1280pxと390pxで原案への切り替え、境界線、新版の全幅表示と動画再生を検証。動画は WebGL キャンバスを曲の開始約13秒後から撮った約11秒間。1600×900、30fps、映像のみ。
- `studio` から `node --import tsx scripts/testVeilStage.ts` を実行する。[テスト](../../studio/scripts/testVeilStage.ts)は頂点の有限性、中央の光と左右の重なり、冒頭の全身構図、減動時のカメラを確認する。光線の交差判定は風を加える前の形状で行う。
- 型チェック、変更対象の ESLint、`npm test`、布の2テスト、`npm run build` が成功。本番ビルドをローカルで起動し、新旧の正面画像と新版の縦画面を撮影した。今回はサンドボックスで発生した CSS 処理用ポートの権限エラーが通常環境でも再現し、`studio/.next/cache/turbopack` を退避して再ビルドすると解消した。

### 旧版

[初版](../../docs/stage-concepts/mirage/veil-webgl.jpg)・[1080p](../../docs/stage-concepts/mirage/veil-webgl-v2.jpg)・[縦画面](../../docs/stage-concepts/mirage/veil-webgl-portrait.jpg)

Chrome ヘッドレスのローカル開発環境。正面固定で 1920×1080（イントロ）と 390×844（ドロップ）、DPR 1。各約3秒の requestAnimationFrame は平均約60回/秒。ブラウザのコールバック頻度であり、GPU の描画完了数やスマホ実機の性能は未計測。自動カメラの斜め視点も途中版で確認。型チェック、変更対象の ESLint、npm test を実施。

## 素材生成

Codex 内蔵 GPT Image で生地のみ生成し、cwebp -q 92 で変換。生成プロンプトを以下に記す。

Create a production texture map for a translucent silk stage drape. One very wide landscape 16:9 full bleed macro photographic textile scan, orthographic. Entire frame is covered in rich crimson vermilion translucent silk organza, viewed straight on against even backlight, revealing the irregular fine interwoven threads and long slubs. Flowing organic shallow creases along the horizontal warp from left to right, subtly twisting, fanning out and converging into narrow pinches, scattered micro wrinkles, with a few exquisite deep garnet folds and delicate orange glints. Mostly midtone scarlet, soft light transmission, visible grain. No edge of cloth, no background, no silhouettes, no objects, no words, no white highlights, no vertical drapery, no plastic, no regular stripes.

## 右手前の布を動かす比較実験（2026-12-26）

[顔の表情](face-morphs.md)と同様に同じ要素の対応を保つ。メッシュ、標準3DGS、高密度3DGSを同じ曲面で比較する。顔は学習済みモデルから差分を抽出した。布は風と距離制約を使った独自の簡易シミュレーションから3姿勢を計算し、各点を規則的に配置した。実写学習、ニューラル4DGS、自己衝突は使っていない。

- [比較スライダー](../../docs/stage-concepts/mirage/cloth/index.html) はローカルで開く。旧版を使う比較用の3モードでは `&pose=0`、`&pose=0.5`、`&pose=1` で布の開き具合を固定できる。省略時は曲のドロップに追従。
- リポジトリ直下で `node studio/scripts/bakeVeil.mjs` を実行すると 97×21 頂点×3姿勢の [poses.bin](../../studio/public/textures/veil/poses.bin) を再生成する。97,776バイト。[GPU の曲面計算](../../studio/src/dance/veilSurface.ts) は3姿勢を通る二次補間のあと細かい揺れと裾の処理を加える。床は全モードで同じメッシュを反射する。
- [SplattingAvatar](https://openaccess.thecvf.com/content/CVPR2024/papers/Shao_SplattingAvatar_Realistic_Real-Time_Human_Avatars_with_Mesh-Embedded_Gaussian_Splatting_CVPR_2024_paper.pdf) と [Mesh-Driven 3D Gaussian Splat Manipulation](https://media.idlab.ugent.be/tethered-splatting-i3d) の表面との対応、[GradRig プレプリント](https://arxiv.org/abs/2609.05127) の伸縮時の穴の問題を参考にした。[CLOTH-HUGS プレプリント](https://arxiv.org/abs/2604.15875) は人物と衣服の分離を扱う。各手法の再現実験ではない。
- [Spark Dyno](https://sparkjs.dev/docs/dyno-overview/) の objectModifier を使った[実装](../../studio/src/dance/veilSplats.ts)。各点のUVを固定し、局所的な二方向の差分から楕円体の向きと広がりを計算。Spark に渡す前に線形RGBをsRGBに変換し、折り目の黒つぶれを軽減した。
- ローカル Chrome、1280×720、DPR 1、正面固定、イントロで別々に撮影。WebGL のインスタンス描画数はメッシュ版の頭部52,045、標準版88,909、高密度版199,501。布はそれぞれ0、36,864、147,456点。各3秒の requestAnimationFrame は約60回/秒。GPU時間、スマホ実機、長時間の性能は未測定。favicon.ico は404。
- `node studio/scripts/testVeil.mjs` は固定端、移動端、数値、サイズ、縦横の隣接点の距離を33姿勢で確認。元の3姿勢の制約の最大伸び11.9%、補間した縦横辺の最大伸び14.5%。GPU側の微細な揺れと裾処理はこの値に含まない。
- 高密度版は標準版より縁が滑らかだが、織り目はメッシュ版が明瞭。Spark は顔と布をまとめて描画するため、他の半透明メッシュとの前後関係は厳密に解決していない。全布への適用は保留。
