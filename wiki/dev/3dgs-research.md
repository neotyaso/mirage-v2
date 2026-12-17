# 3D Gaussian Splatting (3DGS) 実践リサーチ（MIRAGE 導入向け）

最終更新: 2026-12-16

MIRAGE の現行構成（Next.js 16 + Three.js `0.185.0` + `mirage_final.glb` + GVHMR/HaMeR 30本指ダンス + 60fps MediaPipe 表情/視線追従）の見た目を 3DGS で引き上げるための実践調査まとめ。

## 1. Web / Three.js での 3DGS レンダリング（2025–2026）
- **`@sparkjsdev/spark`（World Labs 公式 OSS）— 現行 MIRAGE との相性最良**
  - 今の `THREE.WebGLRenderer` のまま `SparkRenderer` + `SplatMesh` を数行で組み込める。
  - 既存の通常メッシュ（`mirage_final.glb`）と **深度バッファ共有・前後合成** が可能。環境マップ（IBL）・影受けメッシュ・ポストプロセスとも併用できる。
  - Spark 2.0+ は Rust/WASM の階層 LoD ＋ `.spz` / `.rad` ストリーミング対応。さらに GPU デュアルクォータニオン変形（**`SplatSkinning`**）も備える。
- **Three.js ネイティブ 3DGS（`r186+` / `WebGPURenderer`）**
  - `GaussianSplat` + `SPZLoader` を公式内蔵（GPU 基数ソート・SH 対応）。`three` を `0.185` → `0.186+` かつ WebGPU 化すると外部依存なしで使える。
- **標準化・圧縮エコシステム**
  - Khronos `KHR_gaussian_splatting`（glTF 拡張）、OpenUSD 3DGS スキーマ、PlayCanvas **SuperSplat**（ブラウザ編集＆SOGS 最大20倍圧縮）、`.spz` 圧縮フォーマット。

## 2. 動かせる 3DGS アバター（全身・手・顔）
- **`aigc3d/LHM` / `LHM++`（ICCV 2025 / Alibaba Tongyi Lab）— 最短プロトタイプ本命**
  - **1枚（`LHM`）または複数枚（`LHM++`）の人物画像から数秒で SMPL-X 駆動の全身 3DGS アバターを生成**（OSS・ComfyUI 対応）。
  - MIRAGE の GVHMR + HaMeR（SMPL-X / MANO 骨格）とそのまま骨格が一致する。
  - **注意点**: 実写・フォトリアル人物に特化（アニメ調・誇張比率の2D絵は SMPL-X テンプレートとのドメインギャップで崩れやすい）。単一画像からの推論では指の融合や口内・リップシンクの精度に限界があり、複数枚入力（`LHM++`）や外部表情制御が鍵になる。
- **`Visionary-Laboratory/visionary`（WebGPU + ONNX Runtime + Three.js プラグイン）— ブラウザ駆動本命**
  - `LHM` の SMPL-X FK ＋ Gaussian LBS 変形を `visionary/onnx-export/` で `.onnx` に変換し、Web ブラウザ（Chrome WebGPU fp16）上の Three.js シーンでリアルタイム駆動＆通常メッシュと深度合成できる公式基盤。
- **`ExAvatar`（`mks0601/ExAvatar_RELEASE` / ECCV 2024）— 動画素材がある場合の最高精度**
  - 実在人物のスマホ単眼動画から SMPL-X メッシュ連結 3DGS を学習（数時間）。背面・口開閉・指曲げの破綻が少なくデジタルツイン精度が最も高い。
- **`GUAVA`（ICCV 2025） / `aigc3d/LAM` ＋ `gsplat-flame-avatar-renderer`**
  - 単一画像から 0.1秒級で生成できる上半身/頭部特化 3DGS アバター。`GUAVA` は EHM（Expressive Human Model）、`LAM` は 52 ARKit ブレンドシェイプで表情・口パクに強い（全身の足元ダンスには非対応）。
- **`@sparkjsdev/spark` の `SplatSkinning`**
  - Three.js WebGL2 上で GPU デュアルクォータニオン・スキニングを動かす選択肢。

## 3. MIRAGE アバター 3DGS 化の推奨検証ロードマップ（ユーザー方針: アバター優先）
1. **Step 1（完了・2026-12-10 実機検証済み）: `character/lhm_avatar_modal.py` による `LHM-1B-HF` プレビュー生成**
   - コンセプト画像 `mirage_concept_clean.png`（バイオ RE:4 系フォトリアル・全身 A ポーズ）を入力し、Modal（CPU `aria2c` 16並列キャッシュ ＋ A10G/L4 推論）で `character/lhm_preview/mirage_LHM-1B-HF_mimo1.mp4` を生成成功。
   - **目視評価**: 顔立ち・黒髪ボブ・レザーボレロ・胸元シアー・コルセットベルト・シアー袖＆タイツ・ニーハイブーツ・指ぬきグローブの質感すべてがコンセプト画像そのままに再現され、ダイナミックなポーズでも破綻なく5本指まで分離して動作。
   - **運用知見**:
     - `LHM_prior_model.tar`（18.8 GB）＋ `motion_video.tar`（3.48 GB）＋ `3DAIGC/LHM-1B-HF` は Modal Volume `mirage-lhm-cache` に永久キャッシュ済み（次回以降アセット準備 0 秒）。
     - Modal 1.7+ は Python 3.11 以上必須のため、`numpy==1.26.4`・`matplotlib==3.8.4` へ置換し、実行時に `sitecustomize.py` で `chumpy` 用の `inspect.getargspec` / `np.*` 互換シムを注入して解決。
   - **Step 1.5（完了・2026-12-10 実機検証済み）: `character/lhmpp_avatar_modal.py` による `LHM++`（6 視点・160,000 点）高精度 `.ply` 生成**
     - 正面全身・左斜め45°全身・右斜め45°全身・背面全身・正面顔アップ・斜め35°顔アップの **6 視点画像セット**（`character/lhmpp_views/`）を `LHMPP-700M-PixelShuffle` に投入し、`character/lhmpp_preview/mirage_LHMPP-700M-PixelShuffle_6v.ply`（**160,000 ガウシアン / 約 10.6 MB**、LHM v1 の 4 倍密度）を出力成功。
     - **実機評価と真因**: `LHM-1B-HF`（40k点）より品質低下。原因は①全身4枚と顔ドアップ2枚のスケール混在による視点統合ズレ、②`LHMPP-700M-PixelShuffle` は後段ニューラルデコーダ（`neural_render`）前提で素の `.ply` 単体画質が甘くなりやすいため。
     - ModelScope 単線 SDK は約 700 KB/s で遅いため、ModelScope repo API のバイナリ直リンクを `aria2c -x 16 -s 16`（CPU コンテナ）で 16 並列取得する方式で 4.98 GB を数分でキャッシュ化。追加必要ファイルは `dense_sample_points/1_160000.ply` と `voxel_grid/cano_1_volume.npz`、および `rembg` 用の `onnxruntime`。

## 4. 案 C 深掘り：`video`（`gane.wav` × Remotion MV）連動の超高精細アバター戦略（2026-12-11）
`/Users/apple/video/wiki/`（`gane.wav` 5層構造・Remotion 8大演出・SNS IP 戦略）と統合する前提では、**顔ドアップ・目玉マスク・ウインク・口パク・完全透過切り抜き** に耐える品質が必須となる。

### 候補技術の比較（架空キャラ MIRAGE 基準）
| ルート | 技術 | 必要素材 | 顔ドアップ品質 | 全身ダンス | Web 60fps | 備考・最大の罠 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **C-1（最速・顔ドアップ本命）** | **`aigc3d/LAM`** ＋ `LAM_WebRender` ＋ `LAM_Audio2Expression` | 静止画 1 枚（`mirage_head_input.png`） | **◎**（頭部専用に全ガウシアン集中＋52 ARKit ブレンドシェイプ） | ×（首上のみ） | **◎**（公式 WebGL でスマホ含め 60fps） | 学習 0 分。MV の顔ドアップ・目玉窓・ウインク・音声口パクに即戦力。透過 RGBA 出力も容易。 |
| **C-2（顔個別最適化）** | **`FlashAvatar`**（CVPR 2024） | 1〜3 分の顔動画（約 2,000 フレーム） | **◎◎**（300 FPS・歯/唇/肌を個別最適化） | ×（頭部のみ） | △（基本 CUDA 推論） | 架空キャラで 1〜3 分間ドリフトなしの I2V 動画を作るのが最大の壁（実写撮影向き）。 |
| **C-3（全身個別最適化本命）** | **`ExAvatar`**（`mks0601/ExAvatar_RELEASE`） | **約 10 秒（80〜120 フレーム）の単眼回転動画 1 本** | **○〜◎**（SMPL-X メッシュ連結＋Laplacian 正則化で口/指破綻を抑制） | **◎**（体＋指＋顔一体） | △〜○（学習 1.5〜3h / Modal 約 300〜600 円） | **10 秒で済むため Google Flow（Veo 3.1）1 本で作れる**。開始＆終了フレーム固定・均等スタジオ光・無地背景・ゆっくり一定回転が必須条件。 |

### 推奨2段階ロードマップ（MIRAGE × Remotion MV 統合）
1. **Stage 1（完了・2026-12-12 実機検証済み）: `character/lam_head_modal.py` による `LAM-20K` 顔ドアップ 3DGS 生成**
   - `mirage_head_input.png` を Modal L4 上の `aigc3d/LAM`（`3DAIGC/LAM-20K`）に投入し、519 フレームの表情動画 `character/lam_preview/mirage_LAM20K_Look_In_My_Eyes.mp4` を推論 7.15 秒で生成成功。
   - **目視評価**: 歯の見える笑顔・口パク・眉・視線・首傾げ・前髪の透け感まで RE:4 カットシーン級の品質で破綻なし。
   - **運用知見**: `requirements.txt` の無指定 `accelerate` / `diffusers` が `torch` を CUDA 13.2 へ上げてしまうため constraints で `torch==2.3.0` を固定し、SciPy 1.14+ での `scipy.integrate.simps` 廃止を `sitecustomize.py` で `simpson` へエイリアスして解決。
2. **Stage 2（素材取得完了・2026-12-12）: Google Flow（`Omni 1.2 Flash`）による 1080p 360° ターンアラウンド動画生成**
   - `/browser` サブエージェント経由で Flow（`素材` モード・全 6 視点投入・`9:16` 縦長・`Omni 1.2 Flash`・`10秒`・30 クレジット）で生成し、追加クレジットなしで `1080p アップスケール済み`（`1080×1920`, 24fps, 240フレーム）を `character/exavatar_input/mirage_omni12_1080p.mp4` へ回収完了。
   - 0°→60°→135°→180°→270°→360° 全周で顔・左耳ピアス・レザー・シアー・背面シームのブレほぼゼロを確認。
   - あわせて同 1080p 動画から均等 8 視点（`character/lhmpp_views_1080p_8v/`）を抽出し、`LHM++` 160,000 点 `.ply`（`character/lhmpp_preview_1080p_8v/mirage_LHMPP-700M-PixelShuffle_8v.ply`）も出力済み。次は同 1080p 動画からの `ExAvatar` 個別学習または `LAM_WebRender` / Remotion 組み込みへ進む。

2. **Step 2（次フェーズ）: Web リアルタイム化（`Visionary` ONNX + WebGPU + Three.js）＆近距離ダンス・背面確認**
   - 必要に応じて別モーション（`girl` / `girl2` / 360° 回転や既存 GVHMR ダンス）で近距離・背面品質を確認した上で、`Visionary-Laboratory/visionary`（`onnx-export` → Three.js + WebGPU）で `/dance` 画面へ組み込み、リアルタイムダンス・表情/口パク・視線追従と接続する。
3. **Step 3（背景 3DGS 化はアバター納得後）**: アバターの品質が固まった後に、`@sparkjsdev/spark` 等でライブステージ背景を 3DGS 化する。

## 5. Track A / Track B 実機完了まとめ（2026-12-13）
- **Track A（完了・実機 60fps 稼働）: `LAM-20K` リアルタイム WebGL 頭部アバター（`/head`）**
  - `character/build_lam_zip.py` で `mirage_LAM20K_canonical.ply - offset.ply` から細分化済み 20,018 頂点を算出し、`template_file.fbx` へ注入→ローカル Blender 5.3（`export_animations=False`, `export_vertex_color='NONE'`）で `studio/public/models/mirage/mirage_lam_head.zip`（3.99 MB / 20,018 頂点 / 51 ARKit モーフターゲット / `hip` ボーン保持）を生成。
  - `studio/` に `pnpm add gaussian-splat-renderer-for-lam` を導入し、`studio/src/head/LamHeadStage.tsx` + `studio/app/(stage)/head/page.tsx` を実装（`npx tsc --noEmit` エラー 0）。
  - **実機確認**: Chrome `http://localhost:3000/head` で JS エラー 0・60fps LIVE 描画、笑顔・リップシンク・自動まばたき・Gemini 4 Live 音声対話＋LLM Wiki 記憶連携・MediaPipe 視線追従・透過背景（MV合成用）を稼働確認。
  - **落とし穴知見**: ①ZIP 内に明示的なディレクトリエントリ（`mirage_lam_head/`）必須、②`skin.glb` は `animations=0` 必須、③`backgroundColor` は `"0xRRGGBB"` 形式必須（`#` だと内部 `parseInt(str, 16)` が `NaN`）、④トップレベルで `document.createElement('canvas')` が走るため Next.js ではクライアント側動的 `import()` 必須。
- **Track B（完了・Modal L40S 学習済）: `ExAvatar` 全身個別 3DGS 最適化**
  - `character/exavatar_modal.py` を構築。チェックポイント一式は `yc4ny/SVAD-models`（HuggingFace）から CPU コンテナで `mirage-exavatar-cache` へキャッシュ（`FLAME_texture.npz`・`SMPLX_*.npz` は `mirage-lhm-cache` 再利用）。
  - 1080p 360° 動画（120 フレーム抽出 / 60 フレーム学習）に対し、Stage 1（仮想カメラ・DECA・Hand4Whole・MMPose・SMPL-X fitting・unwrap・SAM・Depth-Anything-V2）を各ステップ Volume コミット＋レジューム対応で完走後、Stage 2（3 epoch = 2,700 itr）＋Stage 3（1024×1024 360° 動画 & 直立 A ポーズ `.ply`）を完了。
  - **成果物**: `character/exavatar_preview/mirage_exavatar_360.mp4`、`frame_01..04.png`、`mirage_exavatar_neutral.ply`（**167,390 ガウシアン / 11.1 MB**）。
  - **目視評価**: 衣装・網タイツの編み目・レザーブーツ・シースルー袖・背面シルエットまで全周 360° 破綻なく最高密度で再現。一方、全身動画内の顔解像度（約 120px）の制約から顔ドアップ精細度は `LAM-20K` が圧倒的優位。
  - **GPU コスト・速度実測**: `batch_size=1` FP32 3DGS 学習では **Modal L40S (`0.55秒/itr`, 約 8.4分/epoch)** が **A10G (`0.91秒/itr`, 約 13.8分/epoch)** より 1.65 倍高速（3 epoch 約 28 分・約 $0.90）。FP32 単精度性能重視のため A100 より L40S が最適。
  - **互換知見**: Modal ランタイムが `sitecustomize.py` を上書きするため `.pth` フックで `chumpy` / NumPy 互換を注入。`DECA` は `LandmarksType._2D → TWO_D`、`torchgeometry==0.1.2` は PyTorch 2.x の bool マスク減算禁止へ `.float()` パッチ、PyTorch 2.1 ビルド時は `setuptools<81`（`pkg_resources` 維持）が必要。

## 6. 最終採用アーキテクチャ：PBR 5本指ボディ × `FlexAvatar` 360° 3DGS 頭部（2026-12-16 実機完了）
- **最終決定構成**:
  - **ボディ＋5本指ハンド＋衣装**: 既存 PBR 3D メッシュ（`studio/public/models/mirage/mirage_final.glb`, 65ボーン Mixamo, GVHMR+HaMeR 30本指ダンス完全対応）。
  - **頭部・顔・髪（360°完全一体）**: **`FlexAvatar`（CVPR 2026 / `tobias-kirschstein/flexavatar`, `FLEX-1`）** を Modal L40S で 8アングル 360° 暗背景ダイレクト最適化（560 ステップ）し、単一 `.ply`（`studio/public/models/mirage/mirage_3dgs_head.ply`, **53,692 ガウシアン / 3.48 MB**）として `@sparkjsdev/spark 2.4.0` で `mixamorig:Head` へリアルタイムマウント。
  - **専用ビューア & ダンス統合**: `/model`（360° ズーム・モデル比較・表情テスト・微調整スライダー）および `/dance` ステージへ統合（`studio/src/dance/hybrid3dgsHead.ts`）。
- **突破した 4 つの重要技術知見（再発防止メモ）**:
  1. **Spark 鮮明化（`/head` と同等のキレ再現）**: `SparkRenderer` 既定の `blurAmount: 0.3` は `rgba.a *= sqrt(detOrig / det)` で極小スプラット（まつ毛・毛先・シルバーピアス）の不透明度を大幅に減衰させてボケさせる。**`preBlurAmount: 0.22, blurAmount: 0.0`** を指定することで `gaussian-splat-renderer-for-lam`（`antialiased=false`）とシェーダー数式が完全一致し、キレが劇的に向上する。
  2. **`FlexAvatar` PLY エンコーディング差**: `FlexAvatar` の `gm.save_ply()` は標準 3DGS の `logit(opacity)` / `log(scale)` ではなく **線形値（`opacity ∈ [0..1]`, `scale ∈ [0..0.01m]`）** を書き出す。`character/build_flexavatar_head_ply.py` で必ず `logit()`・`log()` へ変換してから Spark へ渡す。
  3. **暗背景ダイレクト最適化（髪の白モヤ完全撲滅）**: `example_data.py` の `MODNet`＋白背景 `(255,255,255)` 合成は「暗背景×黒髪」の毛先を白くボカしてしまう。初期化だけ標準白背景 `batch` を使い、最適化ループは **元画像の暗スタジオ背景色そのまま（`render_bg_color=[studio_bg]`）** で回すことで、横髪・毛先まで前髪と同一の1本1本サラサラ艶黒毛束を直接生成できた。
  4. **背面 180° の 0px 精密教師データ化（継ぎ目ゼロ化）**: `Pixel3DMM` は背面をトラッキングできないため、5アングル最適化の 360° 回転動画（`circle_around_axis(120)`）から厳密ポーズの3フレーム（`105=135°`, `0=180°`, `15=225°`）をガイド抽出し、シルエット無改変で高精細化した背面3枚を同一の解析カメラポーズで同時最適化（計8アングル）。これにより `ExAvatar` 後頭部パッチ不要の完全1本化を実現。
- **環境・重みキャッシュ知見**:
  - Modal Volume `mirage-flexavatar-cache` に `FLEX-1/ckpt-900k.pt`（696 MB）・Pixel3DMM（`SimonGiebenhain/Pixel3dmm` / `alexnasa/pixel3dmm`）・MODNet（`DavG25/modnet-pretrained-models`）・`mirage_5v` トラッキング＆`avatar_code_darkbg_back3_steps560.pt` を永久キャッシュ（Google Drive 制限を HuggingFace 直リンクで完全回避）。FLAME は `mirage-exavatar-cache` の `FLAME2020/generic_model.pkl` を再利用。
  - Modal Python 3.11 での C/CUDA 拡張ビルドは `clang -> gcc` / `clang++ -> g++` リンクおよび `scipy.integrate.simps = simpson` の `.pth` 互換フックで解決。
- **v2 リアルタイム 60fps 髪揺れ物理 ＋ FLAME 12表情エンジン（2026-12-16 完了・実機検証済）**:
  - **FLAME 12表情モーフ（`dxyz + drgb + dop`）**: `character/flexavatar_modal.py --export-morphs-only` でキャッシュ済み `avatar_code_darkbg_back3_steps560.pt` から `exp[0:30]` 自動スキャンを含めて10種（`jawOpen` / `mouthFunnel` / `mouthPucker` / `smile` / `eyeBlinkLeft` / `eyeBlinkRight` / `eyeWide` / `browInnerUp (+5.41mm)` / `browFurrow (-3.93mm)` / `browSad (+4.84mm)`）を書き出し。`jaw[120:126]` は PyTorch3D 公式の row-major 6D 回転（`rotation_6d_to_matrix` / `matrix_to_rotation_6d`）が必須。
  - **自動発見した FLAME 眉次元**: `PC 9, 6, 4, 11, 7` の最適結合により、従来の `+0.51 mm` から 10倍の `+5.41 mm` 眉上げ・`-3.93 mm` 眉ひそめ（眉間陰影付き）・`+4.84 mm` 困り眉を実現。さらに `build_flexavatar_head_ply.py` で滑らかな左右マスク分離により `browRaiseLeft` / `browRaiseRight`（片眉クイッ）を自動生成。
  - **v2 統合バイナリ（`mirage_3dgs_head_morphs.{json,bin}`, 3.77 MB）**: ボブ髪揺れ対象 `10,737` スプラット（根元 `0.0` → 毛先 `1.0` の二次カーブ・顔/耳/ピアス/首は 100% 固定）と 12表情モーフ（`113,153` エントリ・稼働 `40,550` スロット）を統合。
  - **60fps 物理＆表情ランタイム（`studio/src/dance/hybrid3dgsHead.ts`）**: `mixamorig:Head` のワールド加速度・速度ドラッグ・Yaw 回転速度から 3軸スプリングダンパー（最大 ±3.2cm）＋ターン接線遅れ＋遠心広がりを毎フレーム算出し、FLAME 表情差分と単一 GC ゼロループで `PackedSplats` へ一括反映。`/model` の「ダンス」ボタンは `House_Dancing` 再生へ修正済み。
  - **再発防止（口元の歯黒ずみ・多重加算防止）**:
    - FLAME PCA の `v[1]` 成分は「目見開き＋眉上げ＋口開き（口内暗色 `drgb`）」を連動して動かすため、`eyeWide`＋`browInnerUp`＋`jawOpen` を同時に加算すると口元の負の `drgb` が3重引き算されて歯が真っ黒に潰れる。
    - 対策として `browInnerUp`・`browFurrow`・`browSad`・`eyeBlinkLeft`・`eyeBlinkRight` に上顔面マスク（`y = 0.095〜0.115` フェード）を適用し、`surprised` は `eyeWide` 主体＋上顔面 `browInnerUp`（`jawOpen` 重ねなし）に分離して完全に解消。
- **ボディ 3DGS 化検証と最終方針確定（2026-12-17）**:
  - `ExAvatar` ボディ（66,925点）を `@sparkjsdev/spark` の GPU Dual-Quaternion `SplatSkinning`（20ボーン）で Mixamo 骨格駆動する実機検証を実施。技術知見として Three.js `skeleton.pose()` は親 `Character(scale=0.01)` を無視してルートが 1/100 縮小する罠があり、`mesh.matrixWorld * bindMatrixInverse * inv(boneInverses)` からの算出＋`rest=(Identity,0)` での剛体ピボット変換が必要と判明。
  - 一方で、激しいダンス時の肘・腕の曲げ伸ばしでトポロジーのない 3DGS ボディは関節がゴムホース状に歪みやすく、**ボディは PBR メッシュ（正確な関節・5本指・リアルタイム陰影）＋頭部のみ 360° FlexAvatar 3DGS（12表情＋髪揺れ）** のハイブリッド構成を最終確定とした（3DGS ボディ実験コードはリバート済み）。今後は PBR ボディ自体のメッシュ品質・質感向上へ注力する。
- **RE:4 級 4K フル PBR ボディ刷新・メッシュ＆指リグ完治（2026-12-17 完了・実機検証済）**:
  - **生成モデル実機比較**: `Hunyuan3D-2.1`（L40S 8視点 768px）は Paint 内部で 4万面へ自動リメッシュされ衣装エッジ・ベルトバックルが丸く溶け、暗背景では `u2net` 切り抜きがブーツ下端に床板を誤生成。対して **`TRELLIS.2-4B` 最大解像度（`1536_cascade` / H200 / 143,347面 / 4K 4096px）** が革ボレロの皺・ダブルバックル・ブーツ造形で圧倒的優位と実証（`character/trellis2_modal.py`）。
  - **4K PBR 質感＆法線化**: `character/build_mirage_hy3d.py` に `upgrade_body_pbr_material()` を追加し、4K Roughness のプラスチック光沢を物理校正（マット布 `0.76..0.94`・革 `0.42..0.62`・金属バックル維持）＋ 2K Tangent-Space Normal Map（Sobel＋革シボ）を生成接続。あわせて `Mirage_HandSkin_Mat` を 3DGS 顔と馴染む暖色肌（`0.36, 0.22, 0.175`）へ調整し、`ModelViewerStage.tsx` の `environmentIntensity=0.36` で陰影を引き締めた。
  - **ダンス中の背中・脇腹裂け根治（重要知見）**: `TRELLIS.2` の `xatlas` UV 展開は UV シームごとに頂点を分断するため `Mirage_Body` が **4,421 個の独立破片** になっており、ダンス変形時に UV 切れ目が裂けていた。`bmesh.ops.remove_doubles(dist=2e-4)`（UV ループ保持）＋微小浮遊シェル除去＋`recalc_face_normals` により **`Bone Heat unweighted_verts=0`** を達成し、背中・脇腹の裂けが完全消滅。
  - **5本指のねじれ変形根治（重要知見）**: `build_mpfb_hands_and_fit_fingers` で MPFB2 の丸まった指先へ `b.tail` を向けると `Michelle.glb` 基準から 30°〜55° ローカル軸がズレて Mixamo ダンス時に指がねじれる。全 30 指ボーンで `Michelle.glb` 元の方向ベクトル・ロール（`orig_dir`, `orig_roll`）を厳密維持したまま関節位置だけスナップすることで全 5 本指の自然な曲がりを実現。
  - **純粋な首元一体化**: `bmesh.ops.bisect_plane` による水平首カット＋`Neck` 襟ブレンドに加え、`hybrid3dgsHead.ts` から旧円錐 `occluderCore` を完全削除し GLB 側 `Mirage_Collar_Mat` も非表示化。3DGS 頭部側の首下黒裾のみ滑らかフェード（`52,045`点）し、実機調整済みの基準オフセット **`BASE_HEAD_DY = -0.022`（`-2.2cm`）・`BASE_HEAD_DZ = -0.014`（`-1.4cm`）** を適用して `/model`・`/dance` 双方でシームレス接続を完了。
