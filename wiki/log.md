# MIRAGE Project LLM Wiki — Log

- 2026-12-09 [Init]: `mirage-v2/wiki/` を初期化。GVHMR+HaMeR ダンス＆レベル2コスト最適化知見、および `gemini-4-live` 音声・カメラ視覚・LLM Wiki 記憶設計を初回コンパイル。
- 2026-12-09 [Feature/Verify]: `/api/live/voices`・`useGeminiLive.setVoice`・`VoiceSelector.tsx` を実装し、`v1beta/voices` の日本語ネイティブ拡張ボイス全115種（および全言語3,000種超）が `gemini-4-live` でリアルタイム発話可能なことを実機確認。
- 2026-12-09 [Decision]: MIRAGE の既定ボイスを `ja-jp-podcaster-2`（Podcaster 2）へ変更し、最終候補3種（`ja-jp-podcaster-2` / `ja-jp-concierge-3` / `ja-jp-storyteller-1`）を `wiki/mirage/persona-and-voice.md` と厳選先頭リストに記録。
- 2026-12-10 [Feature/Verify]: リアルタイムカメラ視覚（`gemini-4-live` 1FPS `sendRealtimeInput({ video })` × MediaPipe 60fps アイコンタクト・笑顔反射・人感ゲート）を実装。実機テストで `video` 形式による画像文字・色の認識成功と旧 `media` 形式の不適合を確認。
- 2026-12-10 [Feature/Verify]: MIRAGE 記憶システム（LLM Wiki 2段構成）を実装。`/api/mirage/memory`（Hot Memory 注入・Deep Memory 検索・`gemini-3.5-flash` 記憶コンパイラ）、`recall_memory` / `remember_memory` ツール、セッション終了時自動学習、および右上 `MEMORY` ビューア UI を接続。
- 2026-12-10 [Research]: 3DGS の標準化・Web配信・アバター技術を調査し `wiki/dev/3dgs-research.md` に記録。
- 2026-12-10 [Update/Fix]: MIRAGE 記憶コンパイラ（`/api/mirage/memory`）を OpenRouter `meta/muse-ember-1.1:free` メイン ＋ Gemini `gemini-3.5-flash-lite` フォールバック構成へ整備。連続文字起こしチャンク結合とコンパイル失敗時のログ保持ガードを追加。
- 2026-12-10 [Feature]: `DanceStage.tsx` に完全自動記憶整理トリガー（30秒アイドル自動コンパイル、切断時自動整理、`pagehide` 時の `keepalive` 自動送信、二重実行防止）を追加。
- 2026-12-10 [Research]: MIRAGE 向け 3DGS 実践リサーチを実施。`@sparkjsdev/spark`（WebGL2 深度合成・`SplatSkinning`）・Three.js r186 ネイティブ 3DGS・`LHM`/`ExAvatar`/`LAM` を比較し、`wiki/dev/3dgs-research.md` へ2段階導入案を統合。
- 2026-12-10 [Research/Decision]: アバター本体 3DGS 化を優先方針に確定。`aigc3d/LHM`/`LHM++`＋`Visionary-Laboratory/visionary`（ONNX+WebGPU+Three.js）・`ExAvatar`・`GUAVA` の実力と制約（実写特化・指/口パク課題）を調査し `wiki/dev/3dgs-research.md` を更新。
- 2026-12-10 [Verify]: `character/lhm_avatar_modal.py`（CPU `aria2c` 16並列キャッシュ＋Modal L4/A10G＋Python 3.11 `chumpy` 互換シム）で `mirage_concept_clean.png` から `LHM-1B-HF` 3DGS アバター動画（`character/lhm_preview/mirage_LHM-1B-HF_mimo1.mp4`）を生成成功。RE:4 系コンセプトの顔・髪・シアー・レザー・指の再現を実機確認。
- 2026-12-10 [Verify]: `character/lhmpp_avatar_modal.py`（ModelScope `aria2c` 16並列キャッシュ＋Modal A10/L4）で 6 視点画像セット（`character/lhmpp_views/`）から `LHMPP-700M-PixelShuffle` 160,000 点 3DGS `.ply`（`character/lhmpp_preview/mirage_LHMPP-700M-PixelShuffle_6v.ply` / 10.6 MB）を生成成功。
- 2026-12-11 [Research/Strategy]: `/Users/apple/video/wiki/`（`gane.wav` × Remotion MV 戦略）を踏まえ案 C を深掘り。`aigc3d/LAM`（顔ドアップ＋52 ARKit＋WebGL 60fps）と `ExAvatar`（10秒 I2V 回転動画→全身 SMPL-X 個別最適化）の2段階パイプラインを `wiki/dev/3dgs-research.md` に統合。
- 2026-12-12 [Verify]: Google Flow（`Omni 1.2 Flash`・`9:16` 縦長・全6視点素材・1080p アップスケール）で完全一貫の 360° 回転動画（`character/exavatar_input/mirage_omni12_1080p.mp4`）を自動取得。並行して `character/lam_head_modal.py`（`LAM-20K`）で RE:4 級の顔ドアップ 3DGS 動画（`character/lam_preview/mirage_LAM20K_Look_In_My_Eyes.mp4`）と、1080p 均等 8 視点の `LHM++` 160,000 点 `.ply` を生成完了。
- 2026-12-13 [Feature/Verify]: Track A（`LAM-20K` → Blender 5.3 → `mirage_lam_head.zip` → Next.js `/head` 60fps WebGL リアルタイム対話＋視線追従＋透過背景）と Track B（`ExAvatar` Modal L40S 全身 3DGS 個別学習・167,390 点 `.ply` & 360° 動画）の両トラックを完了・検証し `wiki/dev/3dgs-research.md` を更新。
- 2026-12-16 [Feature/Verify]: PostgreSQL 17 + Drizzle ORM（正規化5テーブル・LLM Wiki デュアルライト・`/api/mirage/db`・`/studio/sessions`）を構築。さらに 3DGS 頭部を `FlexAvatar (CVPR 2026 / FLEX-1)` の8アングル 360° 暗背景ダイレクト最適化（53,692点 / 3.48 MB・継ぎ目ゼロ）へ刷新し、`@sparkjsdev/spark 2.4`（`preBlurAmount=0.22, blurAmount=0`）で PBR 5本指ボディと統合した `/model` ビューア＆`/dance` を実機検証完了。`wiki/dev/3dgs-research.md`・`wiki/dev/database.md`・`wiki/index.md` を更新。
- 2026-12-16 [Feature/Verify]: `FlexAvatar` 360° 3DGS 頭部へ v2 統合ランタイム（60fps スプリング髪揺れ物理 `10,737` 点 ＋ FLAME 8表情 `dxyz+drgb+dop` モーフ `2.52 MB`）を実装し、`/model` の「ダンス」再生修正・上顔面マスクによる「驚き」歯黒ずみ解消を含め実機検証完了。`wiki/dev/3dgs-research.md`・`wiki/index.md` を更新。
- 2026-12-16 [Feature/Verify]: Modal L40S で FLAME `exp[0:30]` 自動スキャンを実施し、眉上げ（`+5.41mm`）・キリッ眉（`-3.93mm`）・困り眉（`+4.84mm`）＋左右独立「片眉クイッ」を含む全12表情モーフ（`3.77 MB`）へ拡充。`/model` 顔アップ実機検証（エラー 0 件）完了。
- 2026-12-17 [Decision/Verify]: `ExAvatar` 3DGS ボディの GPU Dual-Quaternion `SplatSkinning` 実機検証を実施した結果、ダンス時の肘・腕関節の自然な曲がり・陰影で PBR メッシュが明確に優位と判断。実験コードをリバートし、**「PBR ボディ（今後高品質化）× 360° FlexAvatar 3DGS 頭部」** 方針を最終確定（`wiki/dev/3dgs-research.md` 記録）。
- 2026-12-17 [Feature/Verify]: PBR ボディを `TRELLIS.2-4B (1536_cascade / 14.3万面 / 4K PBR)`＋2K Normal Map 合成へ刷新。さらに `xatlas` 4,421 分断破片の UV 保持結合（`Bone Heat unweighted_verts=0`）・全30指ボーンの Michelle 基準軸統一・`occluderCore`/`Mirage_Collar_Mat` 撤去による純粋首接続（`Y=-2.2cm / Z=-1.4cm`）を実施し `/model` 全身・背面・手元・ダンス実機検証完了。`wiki/dev/3dgs-research.md`・`wiki/index.md` 更新。
- 2026-12-16 [MirageMemory]: owner-profile.md に「사용자의 이름은 가온이입니다.」を記録
- 2026-12-16 [MirageMemory]: ユーザー（カオン）からのiKON「LOVE SCENARIO」ダンスリクエストに対応した履歴を追加しました。
- 2026-12-17 [MirageMemory]: カオンからのiKON「LOVE SCENARIO」のダンスリクエストに対応し、ステージの思い出とプロフィールを更新した。
- 2026-12-26 [Feature/Verify]: VEIL の透過、反射、接地と首元を調整。横・縦画面を検証。[検証条件と画像](dev/veil.md)
- 2026-12-26 [Research]: 頭部 PLY と12表情の JSON・BIN を照合し、配布時の件数を訂正。[教授向けの説明と実演手順](dev/face-morphs.md)
- 2026-12-26 [Research]: [VEIL](dev/veil.md) に顔の表情差分を布へ応用する案を記録。未実装。
- 2026-12-26 [Feature/Verify]: [VEIL](dev/veil.md) の右手前1枚でメッシュと動的3DGSの2密度を実装し、Chromeで比較。33姿勢の補間テストと画像比較ページを追加。
- 2026-12-26 [Feature/Verify]: [VEIL](dev/veil.md) の幕と反射床を刷新。冒頭の全身構図、横画面の6カット、縦画面、旧版の3DGS比較を確認。[新旧と原案の比較ページ](../docs/stage-concepts/mirage/veil/index.html)を追加。
- 2026-12-28 [Feature/Verify]: [VEIL](dev/veil.md) の幕8枚にBlenderの布シミュレーションを適用。開演ポーズ、絹の透過光、[3DGS頭部の照明と風](dev/face-morphs.md)、衣装と足元の接地を調整し、本番版で撮影。
- 2026-12-29 [Verify]: [VEIL](dev/veil.md) の30Hzでの画質維持と[比較ページ](../docs/stage-concepts/mirage/veil/index.html)の4つの画面幅を確認。横・縦の開演カットを高解像度版に更新。
- 2026-12-30 [Feature/Verify]: [VEIL](dev/veil.md)の標準曲に26カットと5種類の照明を設定。[視線と微笑み](dev/face-morphs.md)、髪・指・衣装の動きを追加し、横画面と縦画面で確認。
- 2026-12-30 [Feature/Verify]: [VEIL](dev/veil.md)で幕・6本の光・床を連動。顔の寄り5回に演技を指定し、[ウインクで両目が閉じる現象](dev/face-morphs.md)を補正。34秒の本番映像で確認。
- 2026-12-31 [Feature/Verify]: [学習曲の自動演出](dev/auto-direction.md)を導入。保存済み11曲で解析し、Chrome本番版で2曲の再生を確認。
- 2026-12-31 [Feature/Verify]: [学習曲](dev/auto-direction.md)の接地を補正し、[VEILとVOIDの床](dev/veil.md#学習曲の接地と水面)に着地の波紋を追加。4曲3,060姿勢とChromeの両ステージで確認。
- 2026-12-31 [変更]: 希望に合わせてVEILとVOIDの水面・波紋を削除し、従来の床に戻した。[学習曲の接地補正](dev/veil.md#学習曲の接地)は維持。
- 2027-01-01 [Feature/Verify]: [VEILの6灯と散乱](dev/veil.md)に[楽曲解析](dev/auto-direction.md)を接続。11曲で反復判定のメモリ削減を検証し、Chrome本番版の横・縦画面で調整。
- 2027-01-01 [Feature/Verify]: [ステージの性能と軸足補正](dev/veil.md)・[曲切替と操作表示](dev/auto-direction.md)の7件を統合。Chromeと保存済み11曲で検証。水平補正は選択式。

- 2027-01-02 [Integration]: agyの5件を統合。[VEIL](dev/veil.md)の視線・衣装、表情・髪、照明は選択式を維持。拍解析・モーション取得も含め一括テスト18本が通過。

- 2027-01-02 [Feature/Verify]: [VEIL](dev/veil.md#12灯のライブ照明)の12灯・暗転・煙と[学習曲の打音同期](dev/auto-direction.md)を追加。横縦のChrome画像を保存。test:stage、test:veil 計20本と本番ビルドが通過。

- 2027-01-02 [Feature/Verify]: [VEILの煙と逆光](dev/veil.md#煙と逆光の調整)を調整し、[スネア直後の低音漏れ](dev/auto-direction.md)に対する検出閾値を修正。横縦の画面確認、20本のテスト、本番ビルドが通過。

- 2027-01-02 [Feature/Verify]: [吊り照明・幕の動的な影・煙・色調整](dev/veil.md#吊り照明と透過光)を追加。[学習曲の暗転](dev/auto-direction.md#学習曲で暗転が続く問題)を11曲で検証し、横縦の画面確認、全21本のテスト、本番ビルドが通過。

- 2027-01-02 [Feature/Verify]: [衣装の素材分けと吊り機材撤去](dev/veil.md#衣装と機材を映さない照明)、[標準曲・学習曲の1回再生](dev/auto-direction.md#1曲でダンスを終了)。Chromeで無音の終了・再開を確認。機材専用テストを除いた20本と本番ビルドが通過。
