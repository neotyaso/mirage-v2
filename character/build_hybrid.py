"""TRELLIS.2 の神ボディ（mirage_trellis2.glb）＋ MPFB2 の本物のリアル人間ヘッド
（リアル肌 PBR・眼球・眉毛・まつ毛・漆黒ショートボブ）をタートルネック襟元で合体し、
Mixamo 65 ボーンを載せて mirage_final.blend / mirage_final.glb を書き出す。

実行:
  blender -b -P character/build_hybrid.py
"""

import os
import shutil

import bmesh
import bpy
import numpy as np
from mathutils import Vector

ROOT = "/Users/apple/mirage-v2"
TRELLIS_GLB = f"{ROOT}/mirage_trellis2.glb"
MICHELLE_GLB = f"{ROOT}/studio/public/models/mixamo/Michelle.glb"
OUT_BLEND_ROOT = f"{ROOT}/mirage_final.blend"
OUT_GLB_ROOT = f"{ROOT}/mirage_final.glb"
OUT_GLB_STAGE = f"{ROOT}/studio/public/models/mirage/mirage_final.glb"
ART_DIR = "/Users/apple/.gemini/antigravity-cli/brain/c18c75af-c59a-47bb-b594-bd5d4c502454"

bpy.ops.preferences.addon_enable(module="bl_ext.user_default.mpfb")
from bl_ext.user_default.mpfb.services.assetservice import AssetService  # noqa: E402
from bl_ext.user_default.mpfb.services.humanservice import HumanService  # noqa: E402
from bl_ext.user_default.mpfb.services.locationservice import LocationService  # noqa: E402
from bl_ext.user_default.mpfb.services.targetservice import TargetService  # noqa: E402

CONCEPT_HEAD_IMG = f"{ROOT}/mirage_head_input.png"


def find_asset(category: str, keyword: str) -> str:
    items = AssetService.list_mhmat_assets(category) if category == "skins" else AssetService.list_mhclo_assets(category)
    paths = list(items.values()) if isinstance(items, dict) else list(items)
    for p in sorted(paths):
        if keyword.lower() in os.path.basename(p).lower():
            return p
    raise FileNotFoundError(f"Asset not found: {category}/{keyword}")


def world_bounds(objs):
    pts = [o.matrix_world @ v.co for o in objs if o.type == "MESH" for v in o.data.vertices]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx


def bake_evaluated_mesh(obj, name: str):
    """モディファイア・シェイプキーを評価済みのクリーンなワールド座標メッシュに焼き込む。"""
    deps = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(deps)
    mesh = bpy.data.meshes.new_from_object(eval_obj, preserve_all_data_layers=True, depsgraph=deps)
    mesh.name = name
    # ワールド変換を頂点に焼き込む
    mesh.transform(obj.matrix_world)
    new_obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(new_obj)
    for p in new_obj.data.polygons:
        p.use_smooth = True
    return new_obj


def bake_tinted_image(src_img, new_name: str, sat_scale: float = 0.15, val_scale: float = 0.08):
    """元画像の RGB ピクセル自体に彩度・明度補正を焼き込んだ glTF 互換パック画像を生成する。"""
    w, h = src_img.size
    if w == 0 or h == 0:
        return src_img
    buf = np.empty(w * h * 4, dtype=np.float32)
    src_img.pixels.foreach_get(buf)
    arr = buf.reshape((-1, 4))
    rgb = arr[:, :3]
    lum = (rgb[:, 0] * 0.2126 + rgb[:, 1] * 0.7152 + rgb[:, 2] * 0.0722)[:, None]
    rgb = lum + (rgb - lum) * sat_scale
    rgb = np.clip(rgb * val_scale, 0.0, 1.0)
    arr[:, :3] = rgb
    dst = bpy.data.images.new(new_name, width=w, height=h, alpha=True)
    dst.colorspace_settings.name = src_img.colorspace_settings.name
    dst.pixels.foreach_set(arr.ravel())
    dst.pack()
    return dst


def find_first_image(nt):
    for n in nt.nodes:
        if n.type == "TEX_IMAGE" and n.image is not None:
            return n.image
    return None


def rebuild_clean_pbr(mat, img, rough: float = 0.5, metal: float = 0.0, use_alpha: bool = False, fallback_rgba=(0.02, 0.02, 0.025, 1.0)):
    """glTF 2.0 書き出しで 100% そのまま再現される最小限の Principled BSDF 構成に組み直す。"""
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.25
    if img is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if use_alpha:
            nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
    else:
        bsdf.inputs["Base Color"].default_value = fallback_rgba
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])


def darken_hair_mat(obj, tint=(0.012, 0.012, 0.016), rough=0.45, coat=0.0, value_scale=0.06):
    """髪・眉・まつ毛をテクスチャピクセル自体から自然な漆黒〜ダークブラウンに焼き込み、glTF でも完全一致させる。"""
    for idx, mat in enumerate(obj.data.materials):
        if not mat or not mat.use_nodes:
            continue
        src_img = find_first_image(mat.node_tree)
        tinted = bake_tinted_image(src_img, f"{obj.name}_tinted_{idx}", sat_scale=0.15, val_scale=value_scale) if src_img else None
        rebuild_clean_pbr(mat, tinted, rough=rough, metal=0.0, use_alpha=True, fallback_rgba=(*tint, 1.0))


def apply_beauty_targets(raw_human):
    """MPFB2 の顔シェイプターゲットで輪郭・目・鼻・口をコンセプト画寄りの美形に造形する。"""
    tdir = LocationService.get_mpfb_data("targets")
    targets = [
        ("head/head-oval.target.gz", 0.45),
        ("chin/chin-width-decr.target.gz", 0.55),
        ("chin/chin-triangle.target.gz", 0.35),
        ("cheek/l-cheek-volume-decr.target.gz", 0.30),
        ("cheek/r-cheek-volume-decr.target.gz", 0.30),
        ("eyes/l-eye-scale-incr.target.gz", 0.22),
        ("eyes/r-eye-scale-incr.target.gz", 0.22),
        ("eyes/l-eye-height2-decr.target.gz", 0.20),
        ("eyes/r-eye-height2-decr.target.gz", 0.20),
        ("nose/nose-scale-horiz-decr.target.gz", 0.42),
        ("nose/nose-nostrils-width-decr.target.gz", 0.38),
        ("nose/nose-point-width-decr.target.gz", 0.35),
        ("mouth/mouth-lowerlip-height-decr.target.gz", 0.40),
        ("mouth/mouth-lowerlip-volume-decr.target.gz", 0.35),
        ("mouth/mouth-angles-up.target.gz", 0.18),
    ]
    applied = 0
    for rel, weight in targets:
        full = os.path.join(tdir, rel)
        if os.path.exists(full):
            TargetService.load_target(raw_human, full, weight=weight)
            applied += 1
    print(f"Applied {applied}/{len(targets)} beauty face targets")


def tint_eyes_dark_brown(eye_obj):
    """眼球テクスチャの白目は白く保ちつつ、虹彩部分だけを深いダークブラウンに焼き込む（角膜透過は維持）。"""
    for idx, mat in enumerate(eye_obj.data.materials):
        if not mat or not mat.use_nodes:
            continue
        src_img = find_first_image(mat.node_tree)
        tinted = None
        if src_img:
            w, h = src_img.size
            buf = np.empty(w * h * 4, dtype=np.float32)
            src_img.pixels.foreach_get(buf)
            arr = buf.reshape((-1, 4))
            rgb = arr[:, :3]
            lum = rgb[:, 0] * 0.2126 + rgb[:, 1] * 0.7152 + rgb[:, 2] * 0.0722
            chroma = np.max(rgb, axis=1) - np.min(rgb, axis=1)
            # 白目（高輝度＆低彩度）はそのまま残し、虹彩（赤茶〜茶色）だけを深いダークブラウンへ
            iris_mask = ((chroma > 0.06) | (lum < 0.55))[:, None]
            dark_rgb = lum[:, None] + (rgb - lum[:, None]) * 0.45
            dark_rgb = np.clip(dark_rgb * 0.38, 0.0, 1.0)
            arr[:, :3] = np.where(iris_mask, dark_rgb, rgb)
            tinted = bpy.data.images.new(f"Mirage_eyes_tinted_{idx}", width=w, height=h, alpha=True)
            tinted.colorspace_settings.name = src_img.colorspace_settings.name
            tinted.pixels.foreach_set(arr.ravel())
            tinted.pack()
        rebuild_clean_pbr(mat, tinted, rough=0.06, metal=0.0, use_alpha=True)


def project_concept_face_texture(head_obj, eye_obj):
    """コンセプト画 (mirage_head_input.png) の顔正面を Mirage_Head の UV テクスチャへ
    両目・唇の3D位置合わせでソフトブレンド投影ベイクする（Cycles EMIT ベイク）。"""
    if not os.path.exists(CONCEPT_HEAD_IMG) or eye_obj is None:
        return

    # 3D 眼球の左右中心と唇中心を計測
    e_pts = [v.co for v in eye_obj.data.vertices]
    left_pts = [p for p in e_pts if p.x > 0]
    right_pts = [p for p in e_pts if p.x < 0]
    if not left_pts or not right_pts:
        return
    eye_lx = sum(p.x for p in left_pts) / len(left_pts)
    eye_rx = sum(p.x for p in right_pts) / len(right_pts)
    eye_mid_x = (eye_lx + eye_rx) * 0.5
    eye_dist = max(abs(eye_lx - eye_rx), 0.02)
    eye_mid_z = sum(p.z for p in e_pts) / len(e_pts)

    # 唇マテリアルの中心 Z を計測
    lip_idx = next((i for i, m in enumerate(head_obj.data.materials) if m and "lip" in m.name.lower()), None)
    lip_zs = []
    if lip_idx is not None:
        for poly in head_obj.data.polygons:
            if poly.material_index == lip_idx:
                lip_zs.append(poly.center.z)
    lip_mid_z = sum(lip_zs) / len(lip_zs) if lip_zs else (eye_mid_z - eye_dist * 0.92)
    eye_lip_dz = max(eye_mid_z - lip_mid_z, 0.02)
    print(f"Face align: eye_mid=({eye_mid_x:.4f},{eye_mid_z:.4f}), eye_dist={eye_dist:.4f}, lip_z={lip_mid_z:.4f}")

    # コンセプト画 (1024x1024) の基準座標 (Blender UV: 原点左下)
    c_eye_u_mid = 0.500
    c_eye_u_dist = 0.196
    c_eye_v = 0.525
    c_lip_v = 0.315
    c_eye_lip_dv = c_eye_v - c_lip_v  # 0.210

    concept_img = bpy.data.images.load(CONCEPT_HEAD_IMG, check_existing=True)
    baked_img = bpy.data.images.new("Mirage_Face_Baked", width=2048, height=2048, alpha=False)

    # 元のマテリアル（body / lips 等）の Base Color に正面投影を合成する一時ベイク用マテリアルを作成
    orig_mats = list(head_obj.data.materials)
    bake_mats = []
    for mat in orig_mats:
        bm_mat = mat.copy()
        bm_mat.name = f"__bake_{mat.name}"
        nt = bm_mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        out_node = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if not bsdf or not out_node:
            bake_mats.append(bm_mat)
            continue

        # 既存の Base Color ソケットを取得し、コンセプト肌トーンに近づけておく
        orig_color_sock = bsdf.inputs["Base Color"].links[0].from_socket if bsdf.inputs["Base Color"].is_linked else None
        if orig_color_sock is None:
            rgb_node = nt.nodes.new("ShaderNodeRGB")
            rgb_node.outputs["Color"].default_value = tuple(bsdf.inputs["Base Color"].default_value)
            orig_color_sock = rgb_node.outputs["Color"]
        base_hsv = nt.nodes.new("ShaderNodeHueSaturation")
        base_hsv.inputs["Hue"].default_value = 0.50
        base_hsv.inputs["Saturation"].default_value = 0.86
        base_hsv.inputs["Value"].default_value = 1.14
        nt.links.new(orig_color_sock, base_hsv.inputs["Color"])
        orig_color_sock = base_hsv.outputs["Color"]

        # Geometry (Position & Normal) からコンセプト画の UV (u, v) と楕円ブレンドマスクを計算
        geom = nt.nodes.new("ShaderNodeNewGeometry")
        sep_p = nt.nodes.new("ShaderNodeSeparateXYZ")
        sep_n = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(geom.outputs["Position"], sep_p.inputs["Vector"])
        nt.links.new(geom.outputs["Normal"], sep_n.inputs["Vector"])

        # u = c_eye_u_mid + (x - eye_mid_x) * (c_eye_u_dist / eye_dist)
        sub_x = nt.nodes.new("ShaderNodeMath")
        sub_x.operation = "SUBTRACT"
        sub_x.inputs[1].default_value = eye_mid_x
        nt.links.new(sep_p.outputs["X"], sub_x.inputs[0])

        mul_x = nt.nodes.new("ShaderNodeMath")
        mul_x.operation = "MULTIPLY"
        mul_x.inputs[1].default_value = c_eye_u_dist / eye_dist
        nt.links.new(sub_x.outputs["Value"], mul_x.inputs[0])

        add_u = nt.nodes.new("ShaderNodeMath")
        add_u.operation = "ADD"
        add_u.inputs[1].default_value = c_eye_u_mid
        nt.links.new(mul_x.outputs["Value"], add_u.inputs[0])

        # v = c_eye_v + (z - eye_mid_z) * (c_eye_lip_dv / eye_lip_dz)
        sub_z = nt.nodes.new("ShaderNodeMath")
        sub_z.operation = "SUBTRACT"
        sub_z.inputs[1].default_value = eye_mid_z
        nt.links.new(sep_p.outputs["Z"], sub_z.inputs[0])

        mul_z = nt.nodes.new("ShaderNodeMath")
        mul_z.operation = "MULTIPLY"
        mul_z.inputs[1].default_value = c_eye_lip_dv / eye_lip_dz
        nt.links.new(sub_z.outputs["Value"], mul_z.inputs[0])

        add_v = nt.nodes.new("ShaderNodeMath")
        add_v.operation = "ADD"
        add_v.inputs[1].default_value = c_eye_v
        nt.links.new(mul_z.outputs["Value"], add_v.inputs[0])

        comb_uv = nt.nodes.new("ShaderNodeCombineXYZ")
        nt.links.new(add_u.outputs["Value"], comb_uv.inputs["X"])
        nt.links.new(add_v.outputs["Value"], comb_uv.inputs["Y"])

        tex_c = nt.nodes.new("ShaderNodeTexImage")
        tex_c.image = concept_img
        tex_c.extension = "EXTEND"
        nt.links.new(comb_uv.outputs["Vector"], tex_c.inputs["Vector"])

        # 正面向きマスク: smoothstep(-0.10, -0.48, normal.y)
        map_ny = nt.nodes.new("ShaderNodeMapRange")
        map_ny.clamp = True
        map_ny.inputs["From Min"].default_value = -0.10
        map_ny.inputs["From Max"].default_value = -0.48
        map_ny.inputs["To Min"].default_value = 0.0
        map_ny.inputs["To Max"].default_value = 1.0
        nt.links.new(sep_n.outputs["Y"], map_ny.inputs["Value"])

        # 顔楕円マスク (u中心=0.50, rx=0.25; v中心=0.44, ry=0.26)
        du = nt.nodes.new("ShaderNodeMath")
        du.operation = "SUBTRACT"
        du.inputs[1].default_value = 0.50
        nt.links.new(add_u.outputs["Value"], du.inputs[0])
        du_n = nt.nodes.new("ShaderNodeMath")
        du_n.operation = "DIVIDE"
        du_n.inputs[1].default_value = 0.25
        nt.links.new(du.outputs["Value"], du_n.inputs[0])
        du_sq = nt.nodes.new("ShaderNodeMath")
        du_sq.operation = "MULTIPLY"
        nt.links.new(du_n.outputs["Value"], du_sq.inputs[0])
        nt.links.new(du_n.outputs["Value"], du_sq.inputs[1])

        dv = nt.nodes.new("ShaderNodeMath")
        dv.operation = "SUBTRACT"
        dv.inputs[1].default_value = 0.44
        nt.links.new(add_v.outputs["Value"], dv.inputs[0])
        dv_n = nt.nodes.new("ShaderNodeMath")
        dv_n.operation = "DIVIDE"
        dv_n.inputs[1].default_value = 0.26
        nt.links.new(dv.outputs["Value"], dv_n.inputs[0])
        dv_sq = nt.nodes.new("ShaderNodeMath")
        dv_sq.operation = "MULTIPLY"
        nt.links.new(dv_n.outputs["Value"], dv_sq.inputs[0])
        nt.links.new(dv_n.outputs["Value"], dv_sq.inputs[1])

        r2 = nt.nodes.new("ShaderNodeMath")
        r2.operation = "ADD"
        nt.links.new(du_sq.outputs["Value"], r2.inputs[0])
        nt.links.new(dv_sq.outputs["Value"], r2.inputs[1])

        mask_rad = nt.nodes.new("ShaderNodeMapRange")
        mask_rad.clamp = True
        mask_rad.inputs["From Min"].default_value = 0.55
        mask_rad.inputs["From Max"].default_value = 1.05
        mask_rad.inputs["To Min"].default_value = 1.0
        mask_rad.inputs["To Max"].default_value = 0.0
        nt.links.new(r2.outputs["Value"], mask_rad.inputs["Value"])

        # 額の前髪影が焼き込まれないように v=0.585..0.615 で上端をソフトにカットオフ
        mask_top = nt.nodes.new("ShaderNodeMapRange")
        mask_top.clamp = True
        mask_top.inputs["From Min"].default_value = 0.585
        mask_top.inputs["From Max"].default_value = 0.615
        mask_top.inputs["To Min"].default_value = 1.0
        mask_top.inputs["To Max"].default_value = 0.0
        nt.links.new(add_v.outputs["Value"], mask_top.inputs["Value"])

        mask_rad_top = nt.nodes.new("ShaderNodeMath")
        mask_rad_top.operation = "MULTIPLY"
        nt.links.new(mask_rad.outputs["Result"], mask_rad_top.inputs[0])
        nt.links.new(mask_top.outputs["Result"], mask_rad_top.inputs[1])

        mask_final = nt.nodes.new("ShaderNodeMath")
        mask_final.operation = "MULTIPLY"
        nt.links.new(map_ny.outputs["Result"], mask_final.inputs[0])
        nt.links.new(mask_rad_top.outputs["Value"], mask_final.inputs[1])

        # 最大 0.88 でブレンドして元の肌ディテールとも自然に馴染ませる
        mask_soft = nt.nodes.new("ShaderNodeMath")
        mask_soft.operation = "MULTIPLY"
        mask_soft.inputs[1].default_value = 0.88
        nt.links.new(mask_final.outputs["Value"], mask_soft.inputs[0])

        mix_c = nt.nodes.new("ShaderNodeMix")
        mix_c.data_type = "RGBA"
        nt.links.new(mask_soft.outputs["Value"], mix_c.inputs[0])
        nt.links.new(orig_color_sock, mix_c.inputs[6])
        nt.links.new(tex_c.outputs["Color"], mix_c.inputs[7])

        emit = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(mix_c.outputs[2], emit.inputs["Color"])
        nt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])

        # ベイク先 Image Texture ノードをアクティブにする
        bake_node = nt.nodes.new("ShaderNodeTexImage")
        bake_node.image = baked_img
        nt.nodes.active = bake_node
        bake_mats.append(bm_mat)

    for i, bm_mat in enumerate(bake_mats):
        head_obj.data.materials[i] = bm_mat

    scene = bpy.context.scene
    prev_engine = scene.render.engine
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 1
    bpy.ops.object.select_all(action="DESELECT")
    head_obj.select_set(True)
    bpy.context.view_layer.objects.active = head_obj
    bpy.ops.object.bake(type="EMIT", margin=8)
    scene.render.engine = prev_engine
    baked_img.pack()
    print("Baked projected concept face texture (2048x2048)")

    # 元のマテリアルへ戻し、余計なノードと Alpha をすべて外したクリーンな不透明 glTF PBR へ差し替え
    for i, mat in enumerate(orig_mats):
        head_obj.data.materials[i] = mat
        if not mat or not mat.use_nodes:
            continue
        is_lip = "lip" in mat.name.lower()
        rebuild_clean_pbr(
            mat,
            baked_img,
            rough=0.42 if is_lip else 0.54,
            metal=0.0,
            use_alpha=False,
        )
    for bm_mat in bake_mats:
        bpy.data.materials.remove(bm_mat)


def style_lips_mat(obj):
    """唇マテリアルの粗さのみ軽く整える（色味は投影ベイクに任せる）。"""
    for mat in obj.data.materials:
        if not mat or not mat.use_nodes:
            continue
        if "lip" in mat.name.lower():
            bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf and "Roughness" in bsdf.inputs and not bsdf.inputs["Roughness"].is_linked:
                bsdf.inputs["Roughness"].default_value = 0.42


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # ============================================================
    # 1. TRELLIS.2 の神ボディを読み込み、身長 1.70m・足元 z=0 に正規化
    # ============================================================
    bpy.ops.import_scene.gltf(filepath=TRELLIS_GLB)
    trellis_meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    mn, mx = world_bounds(trellis_meshes)
    src_h = max(mx.z - mn.z, 1e-4)
    target_h = 1.70
    scale_f = target_h / src_h
    cx = (mn.x + mx.x) * 0.5
    cy = (mn.y + mx.y) * 0.5

    # 変換を焼き込んでクリーンなボディオブジェクトにする
    body_obj = trellis_meshes[0]
    body_obj.name = "Mirage_Body"
    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for v in body_obj.data.vertices:
        v.co = Vector(((v.co.x - cx) * scale_f, (v.co.y - cy) * scale_f, (v.co.z - mn.z) * scale_f))
    body_obj.data.update()

    b_mn, b_mx = world_bounds([body_obj])
    print(f"Normalized TRELLIS body: z=[{b_mn.z:.3f}, {b_mx.z:.3f}], x=[{b_mn.x:.3f}, {b_mx.x:.3f}]")

    # 旧髪の下端も含めて完全に除去する位置（身長の ~84.5% = 1.437m）で旧ヘッドを切り落とす
    neck_cut_z = b_mn.z + (b_mx.z - b_mn.z) * 0.845
    # 切り落とす前に、首元の中心 (x, y) を計測
    neck_ring_pts = [v.co for v in body_obj.data.vertices if abs(v.co.z - neck_cut_z) < 0.025 and abs(v.co.x) < 0.12]
    neck_cx = sum(p.x for p in neck_ring_pts) / max(len(neck_ring_pts), 1)
    neck_cy = sum(p.y for p in neck_ring_pts) / max(len(neck_ring_pts), 1)
    print(f"TRELLIS neck center at z={neck_cut_z:.3f}: ({neck_cx:.3f}, {neck_cy:.3f})")

    bm = bmesh.new()
    bm.from_mesh(body_obj.data)
    bm.faces.ensure_lookup_table()
    head_faces = [f for f in bm.faces if f.calc_center_median().z > neck_cut_z]
    bmesh.ops.delete(bm, geom=head_faces, context="FACES")
    bm.to_mesh(body_obj.data)
    bm.free()
    body_obj.data.update()

    # ============================================================
    # 2. MPFB2 でアジア系20代女性のリアルヘッド＋眼球＋眉＋まつ毛＋黒髪ボブを生成
    # ============================================================
    macro = {
        "gender": 0.0,
        "age": 0.22,
        "muscle": 0.40,
        "weight": 0.32,
        "proportions": 0.72,
        "height": 0.56,
        "cupsize": 0.50,
        "firmness": 0.65,
        "race": {"african": 0.0, "asian": 0.88, "caucasian": 0.12},
    }
    raw_human = HumanService.create_human(
        mask_helpers=True,
        detailed_helpers=True,
        extra_vertex_groups=True,
        feet_on_ground=True,
        scale=0.1,
        macro_detail_dict=macro,
    )
    apply_beauty_targets(raw_human)
    HumanService.set_character_skin(find_asset("skins", "young_asian_female.mhmat"), raw_human, skin_type="MAKESKIN")
    style_lips_mat(raw_human)
    for mat in raw_human.data.materials:
        if mat and mat.use_nodes and "body" in mat.name.lower():
            bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf and "Roughness" in bsdf.inputs and not bsdf.inputs["Roughness"].is_linked:
                bsdf.inputs["Roughness"].default_value = 0.44

    raw_attachments = []
    for cat, kw, atype in [
        ("eyes", "high-poly.mhclo", "Eyes"),
        ("eyebrows", "eyebrow002.mhclo", "Eyebrows"),
        ("eyelashes", "eyelashes02.mhclo", "Eyelashes"),
        ("hair", "toigo_inverted_bob.mhclo", "Hair"),
    ]:
        obj = HumanService.add_mhclo_asset(
            find_asset(cat, kw),
            raw_human,
            asset_type=atype,
            subdiv_levels=1 if cat == "hair" else 0,
            material_type="MAKESKIN",
            set_up_rigging=False,
            interpolate_weights=False,
            import_subrig=False,
            import_weights=False,
        )
        if obj:
            if cat in ("eyebrows", "eyelashes", "hair"):
                darken_hair_mat(
                    obj,
                    tint=(0.012, 0.012, 0.016),
                    rough=0.44 if cat == "hair" else 0.65,
                    coat=0.0,
                    value_scale=0.10 if cat == "hair" else (0.18 if cat == "eyebrows" else 0.06),
                )
            elif cat == "eyes":
                tint_eyes_dark_brown(obj)
            raw_attachments.append((cat, obj))

    # 全オブジェクトを depsgraph で評価済みワールド座標に焼き込む（ズレ 0mm を保証！）
    bpy.context.view_layer.update()
    baked_head = bake_evaluated_mesh(raw_human, "Mirage_Head")
    baked_atts = []
    for cat, obj in raw_attachments:
        b = bake_evaluated_mesh(obj, f"Mirage_{cat}")
        baked_atts.append((cat, b))

    # 元の MPFB オブジェクトを削除
    for _, obj in raw_attachments:
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.objects.remove(raw_human, do_unlink=True)

    # 焼き込んだ MPFB 素体と目・髪の座標をログ確認
    h_mn, h_mx = world_bounds([baked_head])
    mpfb_h = h_mx.z - h_mn.z
    for cat, b in baked_atts:
        amn, amx = world_bounds([b])
        print(f"Baked {cat:10s}: z=[{amn.z:.3f}, {amx.z:.3f}] (head top={h_mx.z:.3f})")

    # もし目・髪が素体より下にズレていたら、眼球中心と素体の眼窩高さの差分で自動補正する
    eye_obj = next((b for cat, b in baked_atts if cat == "eyes"), None)
    if eye_obj:
        emn, emx = world_bounds([eye_obj])
        eye_mid_z = (emn.z + emx.z) * 0.5
        expected_eye_z = h_mn.z + mpfb_h * 0.935  # 成人女性の目の高さは身長の約 93.5%
        dz_fix = expected_eye_z - eye_mid_z
        if abs(dz_fix) > 0.05:
            print(f"Fixing MPFB attachment Z offset: dz={dz_fix:+.3f}m")
            for _, b in baked_atts:
                for v in b.data.vertices:
                    v.co.z += dz_fix
                b.data.update()

    # MPFB 素体の首より下（身長の 82.5% 未満）を削除し、頭＋首だけを残す
    mpfb_neck_cut = h_mn.z + mpfb_h * 0.825
    bm = bmesh.new()
    bm.from_mesh(baked_head.data)
    bm.faces.ensure_lookup_table()
    below = [f for f in bm.faces if f.calc_center_median().z < mpfb_neck_cut]
    bmesh.ops.delete(bm, geom=below, context="FACES")
    bm.to_mesh(baked_head.data)
    bm.free()
    baked_head.data.update()

    # コンセプト画の美人顔テクスチャを正面投影ベイクで 3D 顔メッシュへ焼き込む
    project_concept_face_texture(baked_head, eye_obj)

    # ============================================================
    # 3. MPFB ヘッドユニットを TRELLIS ボディのタートルネック襟元に精密フィット
    # ============================================================
    head_parts = [baked_head] + [b for _, b in baked_atts]
    # MPFB 首切り口の中心を計算
    m_neck_pts = [v.co for v in baked_head.data.vertices if v.co.z < mpfb_neck_cut + 0.025]
    m_nx = sum(p.x for p in m_neck_pts) / max(len(m_neck_pts), 1)
    m_ny = sum(p.y for p in m_neck_pts) / max(len(m_neck_pts), 1)
    m_nz = min(p.z for p in m_neck_pts) if m_neck_pts else mpfb_neck_cut

    # 頭サイズを小顔バランス（0.90倍）に調整し、タートルネック襟の中にしっかり差し込む
    head_scale = (target_h / mpfb_h) * 0.90
    target_neck_z = neck_cut_z - 0.025
    for part in head_parts:
        for v in part.data.vertices:
            p = v.co
            v.co = Vector((
                (p.x - m_nx) * head_scale + neck_cx,
                (p.y - m_ny) * head_scale + neck_cy - 0.004,
                (p.z - m_nz) * head_scale + target_neck_z,
            ))
        part.data.update()

    # 首元の継ぎ目を完全に隠す黒リブ・タートルネック襟（カラー）を追加
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=48,
        radius=0.062,
        depth=0.075,
        location=(neck_cx, neck_cy, neck_cut_z + 0.022),
    )
    collar = bpy.context.active_object
    collar.name = "Mirage_Collar"
    bm = bmesh.new()
    bm.from_mesh(collar.data)
    caps = [f for f in bm.faces if abs(f.normal.z) > 0.8]
    bmesh.ops.delete(bm, geom=caps, context="FACES")
    bm.to_mesh(collar.data)
    bm.free()
    # 上端をわずかに細くして首にフィットさせる
    for v in collar.data.vertices:
        if v.co.z > 0:
            v.co.x *= 0.86
            v.co.y *= 0.88
        else:
            v.co.x *= 1.15
            v.co.y *= 1.10
    collar.data.update()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    sol = collar.modifiers.new("Solidify", "SOLIDIFY")
    sol.thickness = 0.004
    sol.offset = 1.0
    bpy.context.view_layer.objects.active = collar
    bpy.ops.object.modifier_apply(modifier=sol.name)
    for p in collar.data.polygons:
        p.use_smooth = True
    cmat = bpy.data.materials.new("Mirage_Collar_Mat")
    cmat.use_nodes = True
    cbsdf = cmat.node_tree.nodes["Principled BSDF"]
    cbsdf.inputs["Base Color"].default_value = (0.022, 0.022, 0.025, 1.0)
    cbsdf.inputs["Roughness"].default_value = 0.78
    collar.data.materials.append(cmat)
    head_parts.append(collar)

    # ============================================================
    # 4. Michelle.glb の Mixamo 65 ボーンを Aポーズ→Tポーズ変換付きで精密移植
    # ============================================================
    bpy.ops.import_scene.gltf(filepath=MICHELLE_GLB)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    src = next(o for o in bpy.data.objects if o.type == "MESH" and o not in ([body_obj] + head_parts))

    arm.animation_data_clear()
    for pb in arm.pose.bones:
        pb.matrix_basis.identity()
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)
    bpy.context.view_layer.update()

    # Michelle の実身長に合わせて Mirage 全体を均一スケール（肩・腰・膝・足首をミリ単位で一致させる）
    s_mn, s_mx = world_bounds([src])
    michelle_h = s_mx.z - s_mn.z
    m_scale = michelle_h / target_h
    for part in [body_obj] + head_parts:
        for v in part.data.vertices:
            v.co = v.co * m_scale
        part.data.update()
    print(f"Matched Mirage height to Michelle: {target_h:.3f}m -> {michelle_h:.3f}m (scale={m_scale:.4f})")

    # Mirage_Body の実際の Aポーズ腕角度を肩ボーン位置と手先頂点から自動計測
    def measure_arm_quat(bone_name: str, sign_x: float):
        b = arm.data.bones[bone_name]
        sh = arm.matrix_world @ b.head_local
        # 手首〜前腕付近の頂点群（x の絶対値が大きい領域）の重心から腕ベクトルを算出
        arm_pts = [v.co for v in body_obj.data.vertices if v.co.x * sign_x > 0.22 * m_scale]
        if not arm_pts:
            return Vector((sign_x, 0.0, 0.0)).rotation_difference(Vector((sign_x, 0.0, -1.0)).normalized())
        # 上位 25% の遠位頂点（手首〜手）の平均方向を使う
        arm_pts.sort(key=lambda p: p.x * sign_x, reverse=True)
        tip_pts = arm_pts[: max(len(arm_pts) // 4, 10)]
        tip = sum(tip_pts, Vector((0, 0, 0))) / len(tip_pts)
        actual_dir = (tip - sh)
        actual_dir.y = 0.0  # XZ 平面の下げ角度に限定してねじれを防ぐ
        actual_dir.normalize()
        rest_dir = Vector((sign_x, 0.0, 0.0))
        q = rest_dir.rotation_difference(actual_dir)
        print(f"Measured {bone_name}: angle={q.angle * 57.2958:.1f} deg, dir=({actual_dir.x:+.3f},{actual_dir.z:+.3f})")
        return q

    def apply_world_rot_to_pose_bone(arm_obj, bone_name: str, world_quat):
        pb = arm_obj.pose.bones[bone_name]
        pb.rotation_mode = "QUATERNION"
        # ワールド空間の回転をボーンローカル空間の rotation_quaternion に変換
        bone_world_rot = (arm_obj.matrix_world @ pb.bone.matrix_local).to_quaternion()
        local_q = bone_world_rot.inverted() @ world_quat @ bone_world_rot
        pb.rotation_quaternion = local_q

    q_down_l = measure_arm_quat("mixamorig:LeftArm", +1.0)
    q_down_r = measure_arm_quat("mixamorig:RightArm", -1.0)

    # 一時アーマチュアを複製して Aポーズへ下げ、Aポーズ状態の Michelle メッシュを焼き出す
    arm_apose = arm.copy()
    arm_apose.data = arm.data.copy()
    arm_apose.name = "__arm_apose"
    bpy.context.scene.collection.objects.link(arm_apose)
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:LeftArm", q_down_l)
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:RightArm", q_down_r)
    bpy.context.view_layer.update()

    # src を一時的に arm_apose へ差し替えて評価済み Aポーズ Michelle を生成
    src_arm_mod = next((m for m in src.modifiers if m.type == "ARMATURE"), None)
    if src_arm_mod:
        src_arm_mod.object = arm_apose
    bpy.context.view_layer.update()
    src_apose = bake_evaluated_mesh(src, "__michelle_apose")
    # 頂点グループを src から src_apose へ確実に保持（new_from_object で引き継がれる）
    if src_arm_mod:
        src_arm_mod.object = arm

    # Aポーズ同士で重なった src_apose から Mirage_Body へ精密ウェイト転送
    for vg in list(body_obj.vertex_groups):
        body_obj.vertex_groups.remove(vg)
    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    dt = body_obj.modifiers.new("WeightTransfer", "DATA_TRANSFER")
    dt.object = src_apose
    dt.use_vert_data = True
    dt.data_types_verts = {"VGROUP_WEIGHTS"}
    dt.vert_mapping = "POLYINTERP_NEAREST"
    dt.layers_vgroup_select_src = "ALL"
    bpy.ops.object.datalayout_transfer(modifier=dt.name)
    bpy.ops.object.modifier_apply(modifier=dt.name)

    # 胴体（脇の下より下のコルセット・肋骨領域）に腕ウェイトが漏れないよう除去して Spine2 へ寄せる
    arm_vg_indices = {
        vg.index for vg in body_obj.vertex_groups
        if any(k in vg.name for k in ("Arm", "Hand", "Shoulder"))
    }
    spine2_vg = body_obj.vertex_groups.get("mixamorig:Spine2") or body_obj.vertex_groups.get("mixamorig:Spine1")
    if spine2_vg is not None:
        for v in body_obj.data.vertices:
            if abs(v.co.x) < 0.165 * m_scale and v.co.z < 1.24 * m_scale:
                removed_w = 0.0
                for g in list(v.groups):
                    if g.group in arm_vg_indices:
                        removed_w += g.weight
                        body_obj.vertex_groups[g.group].remove([v.index])
                if removed_w > 0.0:
                    spine2_vg.add([v.index], removed_w, "ADD")

    # arm_apose の Aポーズをレストポーズに焼き込み、そこから逆回転で Tポーズへ起こして Mirage_Body を Tポーズ化
    bpy.ops.object.select_all(action="DESELECT")
    arm_apose.select_set(True)
    bpy.context.view_layer.objects.active = arm_apose
    bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.pose.armature_apply(selected=False)
    bpy.ops.object.mode_set(mode="OBJECT")

    am_tmp = body_obj.modifiers.new("LiftToTPose", "ARMATURE")
    am_tmp.object = arm_apose
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:LeftArm", q_down_l.inverted())
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:RightArm", q_down_r.inverted())
    bpy.context.view_layer.update()

    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    bpy.ops.object.modifier_apply(modifier=am_tmp.name)

    # 一時オブジェクトを削除し、無加工のオリジナル Tポーズ Michelle アーマチュアへバインド
    bpy.data.objects.remove(src_apose, do_unlink=True)
    bpy.data.objects.remove(arm_apose, do_unlink=True)
    bpy.data.objects.remove(src, do_unlink=True)

    body_obj.parent = arm
    body_obj.matrix_parent_inverse = arm.matrix_world.inverted()
    am = body_obj.modifiers.new("Armature", "ARMATURE")
    am.object = arm

    # ヘッドユニットは Head ボーンに 1.0 固定（顔・目・眉・まつ毛・髪が一体で破綻ゼロ）
    head_bone = next((b.name for b in arm.data.bones if b.name.endswith("Head")), "mixamorig:Head")
    for part in head_parts:
        for vg in list(part.vertex_groups):
            part.vertex_groups.remove(vg)
        vg = part.vertex_groups.new(name=head_bone)
        vg.add(list(range(len(part.data.vertices))), 1.0, "REPLACE")
        part.parent = arm
        part.matrix_parent_inverse = arm.matrix_world.inverted()
        am = part.modifiers.new("Armature", "ARMATURE")
        am.object = arm

    # ============================================================
    # 5. .blend と .glb を書き出し（リポジトリ直下＋ステージ用）
    # ============================================================
    try:
        bpy.ops.file.pack_all()
    except Exception as exc:
        print("pack_all warning:", exc)

    os.makedirs(os.path.dirname(OUT_GLB_STAGE), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND_ROOT)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in [arm, body_obj] + head_parts:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB_ROOT,
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_skins=True,
        export_animations=False,
        export_image_format="WEBP",
    )
    shutil.copy2(OUT_GLB_ROOT, OUT_GLB_STAGE)
    print(f"Saved: {OUT_BLEND_ROOT}")
    print(f"Saved: {OUT_GLB_ROOT} ({os.path.getsize(OUT_GLB_ROOT) / 1024 / 1024:.2f} MB)")
    print(f"Saved: {OUT_GLB_STAGE}")

    # ============================================================
    # 6. 4アングルプレビューレンダリング
    # ============================================================
    scene = bpy.context.scene
    scene.render.resolution_x = 800
    scene.render.resolution_y = 1000
    scene.world = bpy.data.worlds.new("W") if scene.world is None else scene.world
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.04, 0.04, 0.05, 1)
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = 0.65
    scene.render.engine = "BLENDER_EEVEE"

    for i, (x, y, z, e) in enumerate([(2.2, -2.8, 2.4, 420), (-2.4, -2.0, 1.7, 200), (0.0, 2.6, 2.2, 320)]):
        ld = bpy.data.lights.new(f"L{i}", "AREA")
        ld.energy = e
        ld.size = 2.4
        lo = bpy.data.objects.new(f"L{i}", ld)
        lo.location = Vector((x, y, z))
        lo.rotation_euler = (Vector((0, 0, 1.0)) - lo.location).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)

    cd = bpy.data.cameras.new("Cam")
    cam = bpy.data.objects.new("Cam", cd)
    scene.collection.objects.link(cam)
    scene.camera = cam

    def shoot(loc, tgt, path, lens=55):
        cd.lens = lens
        cam.location = Vector(loc)
        cam.rotation_euler = (Vector(tgt) - cam.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)

    f_mn, f_mx = world_bounds([body_obj] + head_parts)
    mid_z = (f_mn.z + f_mx.z) * 0.5
    face_z = f_mx.z - 0.13
    shoot((0.0, -3.0, mid_z + 0.05), (0.0, 0.0, mid_z), f"{ART_DIR}/hybrid_front.png", 55)
    shoot((0.0, -0.72, face_z), (0.0, 0.0, face_z), f"{ART_DIR}/hybrid_face.png", 85)
    shoot((1.9, -2.2, mid_z + 0.15), (0.0, 0.0, mid_z), f"{ART_DIR}/hybrid_angle.png", 55)
    print("HYBRID PREVIEWS DONE")


if __name__ == "__main__":
    build()
