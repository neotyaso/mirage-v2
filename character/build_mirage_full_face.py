"""フル表情（独立回転眼球・3D歯・3D舌・3Dまつ毛・3D眉・11種 BlendShapes）＋
独立ボブウィッグ（物理揺れ付き）＋ TRELLIS.2 ボディ（Bone Heat 精密リギング）を統合し、
mirage_final.blend / mirage_final.glb / studio/public/models/mirage/mirage_final.glb を生成する。

実行:
  /opt/homebrew/bin/blender -b -P character/build_mirage_full_face.py
"""

import math
import os
import shutil

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Vector

ROOT = "/Users/apple/mirage-v2"
TRELLIS_GLB = f"{ROOT}/mirage_trellis2.glb"
HY3D_HEAD_GLB = f"{ROOT}/mirage_head_hy3d.glb"
CONCEPT_HEAD_IMG = f"{ROOT}/mirage_head_input.png"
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


def find_asset(category: str, keyword: str) -> str:
    items = AssetService.list_mhclo_assets(category) if category != "skins" else AssetService.list_mhmat_assets("skins")
    entries = items.items() if isinstance(items, dict) else enumerate(items)
    for k, v in entries:
        path = v.get("full_path", "") if isinstance(v, dict) else str(v)
        if keyword.lower() in str(k).lower() or keyword.lower() in path.lower():
            return path
    raise FileNotFoundError(f"MPFB2 asset not found: {category}/{keyword}")


def world_bounds(objs):
    pts = [o.matrix_world @ v.co for o in objs for v in o.data.vertices]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx


def find_first_image(nt):
    for n in nt.nodes:
        if n.type == "TEX_IMAGE" and n.image is not None:
            return n.image
    return None


def bake_tinted_image(src_img, new_name: str, sat_scale=0.15, val_scale=0.08):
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


def rebuild_clean_pbr(mat, img, rough=0.65, metal=0.0, use_alpha=False, fallback_rgba=(0.02, 0.02, 0.025, 1.0)):
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if img is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if use_alpha:
            nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
    else:
        bsdf.inputs["Base Color"].default_value = fallback_rgba
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])


def bake_hair_jet_black(src_img, new_name: str):
    """茶色い縁ゴミを完全除去し、コンセプト画の艶やかなクール漆黒ボブへピクセル直接ベイク。"""
    w, h = src_img.size
    if w == 0 or h == 0:
        return src_img
    buf = np.empty(w * h * 4, dtype=np.float32)
    src_img.pixels.foreach_get(buf)
    arr = buf.reshape((-1, 4))
    rgb = arr[:, :3]
    lum = rgb[:, 0] * 0.2126 + rgb[:, 1] * 0.7152 + rgb[:, 2] * 0.0722
    # 色の赤み・茶色みをゼロにして、明暗の筋（髪の毛流れ）だけをクールな漆黒〜藍黒へ写像
    arr[:, 0] = np.clip(0.010 + lum * 0.055, 0.0, 0.09)
    arr[:, 1] = np.clip(0.012 + lum * 0.060, 0.0, 0.10)
    arr[:, 2] = np.clip(0.016 + lum * 0.074, 0.0, 0.12)
    dst = bpy.data.images.new(new_name, width=w, height=h, alpha=True)
    dst.colorspace_settings.name = src_img.colorspace_settings.name
    dst.pixels.foreach_set(arr.ravel())
    dst.pack()
    return dst


def tint_eyes_dark_brown(eye_obj):
    """白目は自然な柔らかアイボリー白、虹彩はコンセプト画の温かみあるダークチェスナットブラウンへ焼き込む。"""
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
            iris_mask = ((chroma > 0.05) | (lum < 0.58))
            pupil_mask = lum < 0.13
            # 温かみのあるチェスナットダークブラウン虹彩（真っ黒の塗りつぶしにせず自然な明暗を残す）
            iris_r = np.clip(0.065 + lum * 0.42, 0.0, 0.45)
            iris_g = np.clip(0.036 + lum * 0.26, 0.0, 0.30)
            iris_b = np.clip(0.024 + lum * 0.18, 0.0, 0.22)
            iris_rgb = np.stack([iris_r, iris_g, iris_b], axis=1)
            # 瞳孔中心は深い黒茶
            pupil_rgb = np.clip(rgb * 0.18, 0.0, 0.04)
            # 白目は眩しすぎない自然なオフホワイト（上まぶたの馴染みを良くする）
            sclera_rgb = np.stack([
                np.clip(rgb[:, 0] * 0.86, 0.0, 0.90),
                np.clip(rgb[:, 1] * 0.84, 0.0, 0.88),
                np.clip(rgb[:, 2] * 0.83, 0.0, 0.87),
            ], axis=1)
            out_rgb = np.where(iris_mask[:, None], iris_rgb, sclera_rgb)
            out_rgb = np.where(pupil_mask[:, None], pupil_rgb, out_rgb)
            arr[:, :3] = out_rgb
            tinted = bpy.data.images.new(f"Mirage_eyes_tinted_{idx}", width=w, height=h, alpha=True)
            tinted.colorspace_settings.name = src_img.colorspace_settings.name
            tinted.pixels.foreach_set(arr.ravel())
            tinted.pack()
        rebuild_clean_pbr(mat, tinted, rough=0.10, metal=0.0, use_alpha=True)


def darken_card_mat(obj, val_scale=0.10, rough=0.65, sat_scale=0.12, jet_black_hair=False):
    for idx, mat in enumerate(obj.data.materials):
        if not mat or not mat.use_nodes:
            continue
        src_img = find_first_image(mat.node_tree)
        if src_img:
            if jet_black_hair:
                tinted = bake_hair_jet_black(src_img, f"{obj.name}_jet_{idx}")
            else:
                tinted = bake_tinted_image(src_img, f"{obj.name}_tinted_{idx}", sat_scale=sat_scale, val_scale=val_scale)
        else:
            tinted = None
        rebuild_clean_pbr(mat, tinted, rough=rough, metal=0.0, use_alpha=True)


def style_teeth_tongue_mat(obj, is_teeth=True):
    """歯の暗い隙間による銀色・牙見えを防ぎ、自然で清潔感のある柔らかアイボリー歯＆ピンク舌へ整える。"""
    for idx, mat in enumerate(obj.data.materials):
        if not mat or not mat.use_nodes:
            continue
        src_img = find_first_image(mat.node_tree)
        if is_teeth and src_img:
            w, h = src_img.size
            buf = np.empty(w * h * 4, dtype=np.float32)
            src_img.pixels.foreach_get(buf)
            arr = buf.reshape((-1, 4))
            # 暗い隙間やグレーノイズを 72% 自然な暖色アイボリーへ持ち上げて牙見えを根絶
            ivory = np.array([0.85, 0.81, 0.75], dtype=np.float32)
            arr[:, :3] = np.clip(arr[:, :3] * 0.28 + ivory * 0.72, 0.0, 0.92)
            soft_img = bpy.data.images.new(f"Mirage_teeth_soft_{idx}", width=w, height=h, alpha=True)
            soft_img.colorspace_settings.name = src_img.colorspace_settings.name
            soft_img.pixels.foreach_set(arr.ravel())
            soft_img.pack()
            rebuild_clean_pbr(mat, soft_img, rough=0.48, metal=0.0, use_alpha=False)
        else:
            rgba = (0.85, 0.81, 0.75, 1.0) if is_teeth else (0.58, 0.24, 0.26, 1.0)
            rebuild_clean_pbr(mat, None, rough=0.48 if is_teeth else 0.62, metal=0.0, use_alpha=False, fallback_rgba=rgba)


def apply_beauty_targets(raw_human):
    """mirage_head_input.png（クール＆キュートな東アジア系美形）に輪郭・目元・鼻・唇を精密に合わせる。"""
    tdir = LocationService.get_mpfb_data("targets")
    targets = [
        # 輪郭：細すぎ・尖りすぎを避け、柔らかい卵型〜ハート型小顔（final_face.png 準拠）
        ("head/head-oval.target.gz", 0.38),
        ("head/head-scale-vert-decr.target.gz", 0.28),
        ("head/head-scale-horiz-incr.target.gz", 0.10),
        ("chin/chin-width-decr.target.gz", 0.32),
        ("chin/chin-height-decr.target.gz", 0.36),
        ("chin/chin-jaw-drop-decr.target.gz", 0.20),
        ("cheek/l-cheek-bones-incr.target.gz", 0.14),
        ("cheek/r-cheek-bones-incr.target.gz", 0.14),
        ("cheek/l-cheek-volume-incr.target.gz", 0.08),
        ("cheek/r-cheek-volume-incr.target.gz", 0.08),
        # 目元：見開きすぎを完全に抑え、少し切れ長＆クールで可愛いアーモンドアイへ
        ("eyes/l-eye-scale-incr.target.gz", 0.12),
        ("eyes/r-eye-scale-incr.target.gz", 0.12),
        ("eyes/l-eye-height1-decr.target.gz", 0.24),
        ("eyes/r-eye-height1-decr.target.gz", 0.24),
        ("eyes/l-eye-height2-decr.target.gz", 0.30),
        ("eyes/r-eye-height2-decr.target.gz", 0.30),
        ("eyes/l-eye-height3-decr.target.gz", 0.22),
        ("eyes/r-eye-height3-decr.target.gz", 0.22),
        ("eyes/l-eye-corner2-up.target.gz", 0.28),
        ("eyes/r-eye-corner2-up.target.gz", 0.28),
        ("eyes/l-eye-epicanthus-in.target.gz", 0.24),
        ("eyes/r-eye-epicanthus-in.target.gz", 0.24),
        ("eyes/l-eye-bag-incr.target.gz", 0.16),
        ("eyes/r-eye-bag-incr.target.gz", 0.16),
        # 鼻：上品で華奢な鼻筋と小鼻
        ("nose/nose-scale-horiz-decr.target.gz", 0.38),
        ("nose/nose-nostrils-width-decr.target.gz", 0.34),
        ("nose/nose-point-width-decr.target.gz", 0.34),
        ("nose/nose-scale-vert-decr.target.gz", 0.20),
        # 唇：柔らかくて立体感のある自然な唇＋ほんのり上がった口角
        ("mouth/mouth-cupidsbow-incr.target.gz", 0.24),
        ("mouth/mouth-upperlip-volume-incr.target.gz", 0.14),
        ("mouth/mouth-lowerlip-height-decr.target.gz", 0.18),
        ("mouth/mouth-angles-up.target.gz", 0.18),
    ]
    applied = 0
    for rel, weight in targets:
        full = os.path.join(tdir, rel)
        if os.path.exists(full):
            TargetService.load_target(raw_human, full, weight=weight)
            applied += 1
    print(f"Applied {applied}/{len(targets)} refined beauty targets")


def project_concept_face_texture(head_obj, eye_obj):
    """コンセプト画 (mirage_head_input.png) を額の影を完全カットして 2K UV へクリーン投影ベイク。"""
    if not os.path.exists(CONCEPT_HEAD_IMG) or eye_obj is None:
        return
    e_pts = [eye_obj.matrix_world @ v.co for v in eye_obj.data.vertices]
    left_pts = [p for p in e_pts if p.x > 0]
    right_pts = [p for p in e_pts if p.x < 0]
    eye_lx = sum(p.x for p in left_pts) / len(left_pts)
    eye_rx = sum(p.x for p in right_pts) / len(right_pts)
    eye_mid_x = (eye_lx + eye_rx) * 0.5
    eye_dist = max(abs(eye_lx - eye_rx), 0.02)
    eye_mid_z = sum(p.z for p in e_pts) / len(e_pts)

    lip_idx = next((i for i, m in enumerate(head_obj.data.materials) if m and "lip" in m.name.lower()), None)
    lip_zs = [
        (head_obj.matrix_world @ poly.center).z
        for poly in head_obj.data.polygons
        if lip_idx is not None and poly.material_index == lip_idx
    ]
    lip_mid_z = sum(lip_zs) / len(lip_zs) if lip_zs else (eye_mid_z - eye_dist * 0.92)
    eye_lip_dz = max(eye_mid_z - lip_mid_z, 0.02)
    print(f"Face align: eye_mid=({eye_mid_x:.4f},{eye_mid_z:.4f}), eye_dist={eye_dist:.4f}, lip_z={lip_mid_z:.4f}")

    # concept_grid.png で実測した mirage_head_input.png の厳密なランドマーク座標
    c_eye_u_mid, c_eye_u_dist = 0.510, 0.220
    c_eye_v, c_lip_v = 0.525, 0.312
    c_eye_lip_dv = c_eye_v - c_lip_v

    concept_img = bpy.data.images.load(CONCEPT_HEAD_IMG, check_existing=True)
    baked_img = bpy.data.images.new("Mirage_Face_Baked", width=2048, height=2048, alpha=False)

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

        orig_sock = bsdf.inputs["Base Color"].links[0].from_socket if bsdf.inputs["Base Color"].is_linked else None
        if orig_sock is None:
            rgb_n = nt.nodes.new("ShaderNodeRGB")
            rgb_n.outputs["Color"].default_value = tuple(bsdf.inputs["Base Color"].default_value)
            orig_sock = rgb_n.outputs["Color"]
        base_hsv = nt.nodes.new("ShaderNodeHueSaturation")
        base_hsv.inputs["Hue"].default_value = 0.50
        base_hsv.inputs["Saturation"].default_value = 0.94
        base_hsv.inputs["Value"].default_value = 0.98
        nt.links.new(orig_sock, base_hsv.inputs["Color"])
        orig_sock = base_hsv.outputs["Color"]

        geom = nt.nodes.new("ShaderNodeNewGeometry")
        sep_p = nt.nodes.new("ShaderNodeSeparateXYZ")
        sep_n = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(geom.outputs["Position"], sep_p.inputs["Vector"])
        nt.links.new(geom.outputs["Normal"], sep_n.inputs["Vector"])

        sub_x = nt.nodes.new("ShaderNodeMath"); sub_x.operation = "SUBTRACT"; sub_x.inputs[1].default_value = eye_mid_x
        nt.links.new(sep_p.outputs["X"], sub_x.inputs[0])
        mul_x = nt.nodes.new("ShaderNodeMath"); mul_x.operation = "MULTIPLY"; mul_x.inputs[1].default_value = c_eye_u_dist / eye_dist
        nt.links.new(sub_x.outputs["Value"], mul_x.inputs[0])
        add_u = nt.nodes.new("ShaderNodeMath"); add_u.operation = "ADD"; add_u.inputs[1].default_value = c_eye_u_mid
        nt.links.new(mul_x.outputs["Value"], add_u.inputs[0])

        sub_z = nt.nodes.new("ShaderNodeMath"); sub_z.operation = "SUBTRACT"; sub_z.inputs[1].default_value = eye_mid_z
        nt.links.new(sep_p.outputs["Z"], sub_z.inputs[0])
        mul_z = nt.nodes.new("ShaderNodeMath"); mul_z.operation = "MULTIPLY"; mul_z.inputs[1].default_value = c_eye_lip_dv / eye_lip_dz
        nt.links.new(sub_z.outputs["Value"], mul_z.inputs[0])
        add_v = nt.nodes.new("ShaderNodeMath"); add_v.operation = "ADD"; add_v.inputs[1].default_value = c_eye_v
        nt.links.new(mul_z.outputs["Value"], add_v.inputs[0])

        comb_uv = nt.nodes.new("ShaderNodeCombineXYZ")
        nt.links.new(add_u.outputs["Value"], comb_uv.inputs["X"])
        nt.links.new(add_v.outputs["Value"], comb_uv.inputs["Y"])

        tex_c = nt.nodes.new("ShaderNodeTexImage")
        tex_c.image = concept_img
        tex_c.extension = "EXTEND"
        nt.links.new(comb_uv.outputs["Vector"], tex_c.inputs["Vector"])

        map_ny = nt.nodes.new("ShaderNodeMapRange"); map_ny.clamp = True
        map_ny.inputs["From Min"].default_value = -0.10; map_ny.inputs["From Max"].default_value = -0.45
        map_ny.inputs["To Min"].default_value = 0.0; map_ny.inputs["To Max"].default_value = 1.0
        nt.links.new(sep_n.outputs["Y"], map_ny.inputs["Value"])

        du = nt.nodes.new("ShaderNodeMath"); du.operation = "SUBTRACT"; du.inputs[1].default_value = 0.510
        nt.links.new(add_u.outputs["Value"], du.inputs[0])
        du_n = nt.nodes.new("ShaderNodeMath"); du_n.operation = "DIVIDE"; du_n.inputs[1].default_value = 0.215
        nt.links.new(du.outputs["Value"], du_n.inputs[0])
        du_sq = nt.nodes.new("ShaderNodeMath"); du_sq.operation = "MULTIPLY"
        nt.links.new(du_n.outputs["Value"], du_sq.inputs[0]); nt.links.new(du_n.outputs["Value"], du_sq.inputs[1])

        dv = nt.nodes.new("ShaderNodeMath"); dv.operation = "SUBTRACT"; dv.inputs[1].default_value = 0.42
        nt.links.new(add_v.outputs["Value"], dv.inputs[0])
        dv_n = nt.nodes.new("ShaderNodeMath"); dv_n.operation = "DIVIDE"; dv_n.inputs[1].default_value = 0.24
        nt.links.new(dv.outputs["Value"], dv_n.inputs[0])
        dv_sq = nt.nodes.new("ShaderNodeMath"); dv_sq.operation = "MULTIPLY"
        nt.links.new(dv_n.outputs["Value"], dv_sq.inputs[0]); nt.links.new(dv_n.outputs["Value"], dv_sq.inputs[1])

        r2 = nt.nodes.new("ShaderNodeMath"); r2.operation = "ADD"
        nt.links.new(du_sq.outputs["Value"], r2.inputs[0]); nt.links.new(dv_sq.outputs["Value"], r2.inputs[1])

        mask_rad = nt.nodes.new("ShaderNodeMapRange"); mask_rad.clamp = True
        mask_rad.inputs["From Min"].default_value = 0.42; mask_rad.inputs["From Max"].default_value = 0.98
        mask_rad.inputs["To Min"].default_value = 1.0; mask_rad.inputs["To Max"].default_value = 0.0
        nt.links.new(r2.outputs["Value"], mask_rad.inputs["Value"])

        # アイメイクは100%活かし、額にかかる前髪影だけを v=0.558..0.585 でクリーンカット
        mask_top = nt.nodes.new("ShaderNodeMapRange"); mask_top.clamp = True
        mask_top.inputs["From Min"].default_value = 0.558; mask_top.inputs["From Max"].default_value = 0.585
        mask_top.inputs["To Min"].default_value = 1.0; mask_top.inputs["To Max"].default_value = 0.0
        nt.links.new(add_v.outputs["Value"], mask_top.inputs["Value"])

        m1 = nt.nodes.new("ShaderNodeMath"); m1.operation = "MULTIPLY"
        nt.links.new(mask_rad.outputs["Result"], m1.inputs[0]); nt.links.new(mask_top.outputs["Result"], m1.inputs[1])
        m2 = nt.nodes.new("ShaderNodeMath"); m2.operation = "MULTIPLY"
        nt.links.new(map_ny.outputs["Result"], m2.inputs[0]); nt.links.new(m1.outputs["Value"], m2.inputs[1])
        m3 = nt.nodes.new("ShaderNodeMath"); m3.operation = "MULTIPLY"; m3.inputs[1].default_value = 0.97
        nt.links.new(m2.outputs["Value"], m3.inputs[0])

        mix_c = nt.nodes.new("ShaderNodeMix"); mix_c.data_type = "RGBA"
        nt.links.new(m3.outputs["Value"], mix_c.inputs[0])
        nt.links.new(orig_sock, mix_c.inputs[6])
        nt.links.new(tex_c.outputs["Color"], mix_c.inputs[7])

        emit = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(mix_c.outputs[2], emit.inputs["Color"])
        nt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])

        bake_node = nt.nodes.new("ShaderNodeTexImage"); bake_node.image = baked_img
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
    print("Baked spotless 2K concept face texture")

    for i, mat in enumerate(orig_mats):
        head_obj.data.materials[i] = mat
        if not mat or not mat.use_nodes:
            continue
        is_lip = "lip" in mat.name.lower()
        rebuild_clean_pbr(mat, baked_img, rough=0.56 if is_lip else 0.72, metal=0.0, use_alpha=False)
    for bm_mat in bake_mats:
        bpy.data.materials.remove(bm_mat)


def pose_default_rig_world(rig, bone_rots_deg=None, bone_moves=None):
    """rig.default のフェイシャルボーンをワールド空間の角度・移動量で直感的にポーズする。"""
    for pb in rig.pose.bones:
        pb.rotation_mode = "QUATERNION"
        pb.location = (0.0, 0.0, 0.0)
        pb.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        pb.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()

    if bone_rots_deg:
        for bname, deg in bone_rots_deg.items():
            pb = rig.pose.bones.get(bname)
            if pb is None:
                continue
            q_w = Euler([a * math.pi / 180.0 for a in deg], "XYZ").to_quaternion()
            b_w = (rig.matrix_world @ pb.bone.matrix_local).to_quaternion()
            pb.rotation_quaternion = b_w.inverted() @ q_w @ b_w
    bpy.context.view_layer.update()

    if bone_moves:
        for bname, delta in bone_moves.items():
            pb = rig.pose.bones.get(bname)
            if pb is None:
                continue
            b_mat3 = (rig.matrix_world @ pb.bone.matrix_local).to_3x3()
            pb.location = b_mat3.inverted() @ Vector(delta)
    bpy.context.view_layer.update()


def bake_rig_expressions_to_clean_meshes(raw_objs_map, default_rig, neck_cut_z):
    """rig.default を11種の表情にポーズして評価し、クリーンなワールド座標メッシュ＋
    11種シェイプキー（Basis + 11表情）へ焼き込む。Head は首より下も同時カット。"""

    # ニュートラル時は下唇をわずかに閉じて完全閉口（無表情で歯の白線が出ない自然ポーズ）
    neutral_rots = {"jaw": (-1.2, 0, 0)}
    neutral_moves = {"oris01": (0.0, -0.0004, +0.0014), "oris05": (0.0, 0.0, -0.0005)}

    # 11 種のスタジオ品質フェイシャル表情定義（+X 回転で上まぶた閉じ＆顎開き）
    expressions = {
        "blink": (
            {"jaw": (-1.2, 0, 0),
             "orbicularis03.L": (+26, 0, 0), "orbicularis03.R": (+26, 0, 0),
             "orbicularis04.L": (-6, 0, 0), "orbicularis04.R": (-6, 0, 0)},
            dict(neutral_moves),
        ),
        "blinkL": (
            {"jaw": (-1.2, 0, 0), "orbicularis03.L": (+26, 0, 0), "orbicularis04.L": (-6, 0, 0)},
            dict(neutral_moves),
        ),
        "blinkR": (
            {"jaw": (-1.2, 0, 0), "orbicularis03.R": (+26, 0, 0), "orbicularis04.R": (-6, 0, 0)},
            dict(neutral_moves),
        ),
        "smile": (
            # 自然な閉口微笑み（口を開けず、口角と頬・下まぶただけ優しく上がる）
            {"jaw": (-1.0, 0, 0), "orbicularis04.L": (-7, 0, 0), "orbicularis04.R": (-7, 0, 0)},
            {
                "oris01": (0.0, -0.0004, +0.0012),
                "oris05": (0.0, 0.0, -0.0004),
                "risorius03.L": (+0.0048, +0.0045, +0.0052),
                "risorius03.R": (-0.0048, +0.0045, +0.0052),
                "oris07.L": (+0.0028, +0.0020, +0.0032),
                "oris07.R": (-0.0028, +0.0020, +0.0032),
                "levator04.L": (+0.0018, +0.0015, +0.0032),
                "levator04.R": (-0.0018, +0.0015, +0.0032),
            },
        ),
        "happy": (
            # 上品で可愛い笑顔（顎を開きすぎず +4.0° で前歯がほんのり覗く自然スマイル）
            {"jaw": (+4.0, 0, 0), "orbicularis04.L": (-12, 0, 0), "orbicularis04.R": (-12, 0, 0),
             "orbicularis03.L": (+4, 0, 0), "orbicularis03.R": (+4, 0, 0)},
            {
                "risorius03.L": (+0.0055, +0.0045, +0.0065),
                "risorius03.R": (-0.0055, +0.0045, +0.0065),
                "oris07.L": (+0.0032, +0.0020, +0.0038),
                "oris07.R": (-0.0032, +0.0020, +0.0038),
                "oris05": (0.0, -0.0006, +0.0024),
                "oris03.L": (+0.0010, 0.0, +0.0020),
                "oris03.R": (-0.0010, 0.0, +0.0020),
                "levator04.L": (+0.0022, +0.0018, +0.0045),
                "levator04.R": (-0.0022, +0.0018, +0.0045),
                "oculi01.L": (0.0, 0.0, +0.0022),
                "oculi01.R": (0.0, 0.0, +0.0022),
            },
        ),
        "aa": (
            {"jaw": (+13.0, 0, 0)},
            {
                "oris05": (0.0, -0.0010, +0.0024),
                "oris03.L": (0.0, 0.0, +0.0016),
                "oris03.R": (0.0, 0.0, +0.0016),
                "oris01": (0.0, +0.0008, -0.0018),
                "risorius03.L": (-0.0012, +0.0012, -0.0010),
                "risorius03.R": (+0.0012, +0.0012, -0.0010),
            },
        ),
        "ih": (
            {"jaw": (+5.2, 0, 0)},
            {
                "risorius03.L": (+0.0048, +0.0030, +0.0018),
                "risorius03.R": (-0.0048, +0.0030, +0.0018),
                "oris05": (0.0, 0.0, +0.0015),
            },
        ),
        "ou": (
            {"jaw": (+7.2, 0, 0)},
            {
                "risorius03.L": (-0.0048, -0.0030, 0.0),
                "risorius03.R": (+0.0048, -0.0030, 0.0),
                "oris05": (0.0, -0.0038, +0.0008),
                "oris01": (0.0, -0.0038, -0.0008),
            },
        ),
        "oh": (
            {"jaw": (+10.5, 0, 0)},
            {
                "risorius03.L": (-0.0030, -0.0020, -0.0008),
                "risorius03.R": (+0.0030, -0.0020, -0.0008),
                "oris05": (0.0, -0.0025, +0.0012),
                "oris01": (0.0, -0.0020, -0.0012),
            },
        ),
        "browUp": (
            {"jaw": (-1.2, 0, 0), "orbicularis03.L": (-5, 0, 0), "orbicularis03.R": (-5, 0, 0)},
            {
                **neutral_moves,
                "oculi01.L": (0.0, -0.0010, +0.0055),
                "oculi01.R": (0.0, -0.0010, +0.0055),
                "oculi02.L": (0.0, -0.0005, +0.0045),
                "oculi02.R": (0.0, -0.0005, +0.0045),
            },
        ),
        "browCool": (
            {"jaw": (-1.2, 0, 0), "orbicularis03.L": (+6, 0, 0), "orbicularis03.R": (+6, 0, 0)},
            {
                **neutral_moves,
                "oculi01.L": (-0.0025, -0.0010, -0.0032),
                "oculi01.R": (+0.0025, -0.0010, -0.0032),
                "risorius03.L": (+0.0025, +0.0025, +0.0025),
                "risorius03.R": (-0.0025, +0.0025, +0.0025),
            },
        ),
    }

    # 1. 完全閉口ニュートラルポーズからベースメッシュを作成
    pose_default_rig_world(default_rig, neutral_rots, neutral_moves)
    deps = bpy.context.evaluated_depsgraph_get()
    baked_map = {}
    for key, src_obj in raw_objs_map.items():
        ev = src_obj.evaluated_get(deps)
        mesh = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=deps)
        mesh.name = f"Mirage_{key}"
        mesh.transform(src_obj.matrix_world)
        new_obj = bpy.data.objects.new(f"Mirage_{key}", mesh)
        bpy.context.scene.collection.objects.link(new_obj)
        for p in new_obj.data.polygons:
            p.use_smooth = True
        if key not in ("eyes", "Hair"):
            new_obj.shape_key_add(name="Basis", from_mix=False)
        baked_map[key] = new_obj

    # 2. 各表情をポーズして全パーツ（Head / eyelashes / eyebrows / teeth / tongue）にシェイプキーを焼き込む
    for exp_name, (rots, moves) in expressions.items():
        pose_default_rig_world(default_rig, rots, moves)
        deps = bpy.context.evaluated_depsgraph_get()
        for key, src_obj in raw_objs_map.items():
            if key in ("eyes", "Hair"):
                continue
            dst_obj = baked_map[key]
            ev = src_obj.evaluated_get(deps)
            tmp_mesh = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=False, depsgraph=deps)
            tmp_mesh.transform(src_obj.matrix_world)
            sk = dst_obj.shape_key_add(name=exp_name, from_mix=False)
            sk.value = 0.0
            sk.slider_min = 0.0
            sk.slider_max = 1.0
            n_v = min(len(dst_obj.data.vertices), len(tmp_mesh.vertices))
            for i in range(n_v):
                sk.data[i].co = tmp_mesh.vertices[i].co.copy()
            bpy.data.meshes.remove(tmp_mesh)

    pose_default_rig_world(default_rig)
    print(f"Baked {len(expressions)} studio anatomical expressions across Head/eyelashes/eyebrows/teeth/tongue")

    # 3. 評価済みの Mirage_Head 自身の高さから首の円筒部分 (0.862) で綺麗にカット（襟の外はみ出しゼロ！）
    head_obj = baked_map["Head"]
    hm_mn, hm_mx = world_bounds([head_obj])
    mpfb_h = hm_mx.z - hm_mn.z
    actual_neck_cut = hm_mn.z + mpfb_h * 0.862
    bm = bmesh.new()
    bm.from_mesh(head_obj.data)
    bm.faces.ensure_lookup_table()
    below = [f for f in bm.faces if f.calc_center_median().z < actual_neck_cut]
    bmesh.ops.delete(bm, geom=below, context="FACES")
    bm.to_mesh(head_obj.data)
    bm.free()
    head_obj.data.update()
    print(f"Cut MPFB head below z={actual_neck_cut:.3f} (verts left={len(head_obj.data.vertices)}, mpfb_h={mpfb_h:.3f})")
    return baked_map, mpfb_h, actual_neck_cut


def despeckle_and_darken_wig_texture(wig_obj):
    """Hunyuan3D ウィッグの白ドット除去＋後頭部均一漆黒ベイク。"""
    mat = wig_obj.data.materials[0]
    nt = mat.node_tree
    src_img = find_first_image(nt)
    if src_img is None:
        return None
    w, h = src_img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    src_img.pixels.foreach_get(buf)
    arr = buf.reshape((h, w, 4))
    rgb = arr[:, :, :3]
    lum = rgb[:, :, 0] * 0.2126 + rgb[:, :, 1] * 0.7152 + rgb[:, :, 2] * 0.0722

    # 3x3 近傍メディアンで黒髪上の白ノイズ点を完全除去
    pad_rgb = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
    pad_lum = np.pad(lum, ((1, 1), (1, 1)), mode="edge")
    nl, nr = [], []
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            nl.append(pad_lum[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w])
            nr.append(pad_rgb[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w])
    med_lum = np.median(np.stack(nl, axis=0), axis=0)
    med_rgb = np.median(np.stack(nr, axis=0), axis=0)
    speckle = (med_lum < 0.14) & (lum > med_lum + 0.07)
    arr[:, :, :3] = np.where(speckle[:, :, None], med_rgb, rgb)

    # 髪ウィッグなので残った明色肌端や裏地も含めて全体を深い漆黒〜ダークネイビーに寄せる
    lum2 = arr[:, :, 0] * 0.2126 + arr[:, :, 1] * 0.7152 + arr[:, :, 2] * 0.0722
    # 明るい灰色・ピンク・白残りはすべて自然な黒髪へ圧縮
    bright = lum2 > 0.14
    arr[:, :, 0] = np.where(bright, np.clip(arr[:, :, 0] * 0.12, 0.0, 0.06), arr[:, :, 0])
    arr[:, :, 1] = np.where(bright, np.clip(arr[:, :, 1] * 0.13, 0.0, 0.065), arr[:, :, 1])
    arr[:, :, 2] = np.where(bright, np.clip(arr[:, :, 2] * 0.16, 0.0, 0.085), arr[:, :, 2])

    dst = bpy.data.images.new("Mirage_HairWig_Tex", width=w, height=h, alpha=False)
    dst.colorspace_settings.name = src_img.colorspace_settings.name
    dst.pixels.foreach_set(arr.ravel())
    dst.pack()
    rebuild_clean_pbr(mat, dst, rough=0.86, metal=0.0, use_alpha=False)
    return src_img  # くり抜き判定用に元画像も返す


def extract_hy3d_bob_wig(target_head_obj, target_eye_obj):
    """mirage_head_hy3d.glb から斜め前髪の黒ボブ髪だけを UV 輝度＋顔楕円判定でクリーンにくり抜き、
    MPFB2 フル表情ヘッドの上へ精密フィットさせて独立オブジェクト Mirage_Hair を返す。"""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=HY3D_HEAD_GLB)
    wig = next(o for o in bpy.data.objects if o not in before and o.type == "MESH")
    wig.name = "Mirage_Hair"

    bpy.ops.object.select_all(action="DESELECT")
    wig.select_set(True)
    bpy.context.view_layer.objects.active = wig
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # 元テクスチャを numpy で読み取り、ポリゴン単位で「肌/顔/首」か「黒髪」かを正確に判定
    src_img = find_first_image(wig.data.materials[0].node_tree)
    tw, th = src_img.size
    buf = np.empty(tw * th * 4, dtype=np.float32)
    src_img.pixels.foreach_get(buf)
    img_arr = buf.reshape((th, tw, 4))

    w_mn, w_mx = world_bounds([wig])
    w_cx = (w_mn.x + w_mx.x) * 0.5
    w_cy = (w_mn.y + w_mx.y) * 0.5
    w_w = w_mx.x - w_mn.x
    w_d = w_mx.y - w_mn.y
    w_z0 = w_mn.z
    w_h = w_mx.z - w_mn.z

    # 先に重複頂点を結合＆軽量化（UV シーム保持）
    bm = bmesh.new()
    bm.from_mesh(wig.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bm.to_mesh(wig.data)
    bm.free()
    wig.data.update()

    dec = wig.modifiers.new("Decimate", "DECIMATE")
    dec.decimate_type = "COLLAPSE"
    dec.ratio = 0.16
    dec.delimit = {"UV"}
    bpy.ops.object.modifier_apply(modifier=dec.name)

    # 顔・首・タートルネックをくり抜いて純粋な斜め前髪黒ボブウィッグだけを残す
    bm = bmesh.new()
    bm.from_mesh(wig.data)
    bm.faces.ensure_lookup_table()
    uv_layer = bm.loops.layers.uv.active

    to_delete = []
    for f in bm.faces:
        c = f.calc_center_median()
        dx = c.x - w_cx
        dy = c.y - w_cy
        dz_n = (c.z - w_z0) / w_h  # 0 (襟底) .. 1 (頭頂)

        # 下端タートルネックと首コアは必ず削除
        if dz_n < 0.16 and abs(dx) < w_w * 0.30 and dy < w_d * 0.10:
            to_delete.append(f)
            continue

        # UV ピクセル輝度＆肌色判定（前側 dy < w_d * 0.08 のみ顔くり抜き対象）
        if uv_layer is not None and dy < w_d * 0.08:
            u = sum(lp[uv_layer].uv.x for lp in f.loops) / len(f.loops)
            v = sum(lp[uv_layer].uv.y for lp in f.loops) / len(f.loops)
            px = min(max(int(u * tw), 0), tw - 1)
            py = min(max(int(v * th), 0), th - 1)
            r, g, b = img_arr[py, px, 0], img_arr[py, px, 1], img_arr[py, px, 2]
            lum = r * 0.2126 + g * 0.7152 + b * 0.0722
            # 肌・唇・白目・耳（明るい、または赤み肌色）は削除
            is_skin_or_eye = (lum > 0.135) or (r > g + 0.035 and lum > 0.075)
            # 顔中央の目・鼻・口・顎楕円は色に関わらず必ず抜く（黒目やまつ毛・口割れ目が残らないように！）
            in_eye_mouth_core = (
                abs(dx) < w_w * 0.28
                and 0.14 < dz_n < 0.56
                and dy < -w_d * 0.05
            )
            if is_skin_or_eye or in_eye_mouth_core:
                to_delete.append(f)

    bmesh.ops.delete(bm, geom=to_delete, context="FACES")

    # 細かい孤立断片（まつ毛や耳の欠片 < 120 面）を連結成分判定で一掃
    bm.faces.ensure_lookup_table()
    visited = set()
    small_faces = []
    for f in bm.faces:
        if f in visited:
            continue
        comp = []
        stack = [f]
        visited.add(f)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.edges:
                for nf in e.link_faces:
                    if nf not in visited:
                        visited.add(nf)
                        stack.append(nf)
        if len(comp) < 150:
            small_faces.extend(comp)
    if small_faces:
        bmesh.ops.delete(bm, geom=small_faces, context="FACES")

    bm.to_mesh(wig.data)
    bm.free()
    wig.data.update()

    sm = wig.modifiers.new("SmoothWig", "SMOOTH")
    sm.factor = 0.35
    sm.iterations = 2
    bpy.ops.object.modifier_apply(modifier=sm.name)
    for p in wig.data.polygons:
        p.use_smooth = True

    despeckle_and_darken_wig_texture(wig)

    # MPFB2 ヘッドの頭頂・両目中心に合わせてウィッグを精密フィット
    th_mn, th_mx = world_bounds([target_head_obj])
    te_mn, te_mx = world_bounds([target_eye_obj])
    t_cx = (te_mn.x + te_mx.x) * 0.5
    t_eye_z = (te_mn.z + te_mx.z) * 0.5
    t_top_z = th_mx.z
    t_cy = (th_mn.y + th_mx.y) * 0.5
    # MPFB2 の目の高さ〜頭頂までの距離に対して HY3D ウィッグ（eye_z ≈ 0.525, top = 1.00）をスケール合わせ
    t_eye_to_top = max(t_top_z - t_eye_z, 0.08)
    w_eye_z_orig = w_z0 + w_h * 0.525
    w_eye_to_top = max(w_mx.z - w_eye_z_orig, 0.1)
    wig_scale = (t_eye_to_top / w_eye_to_top) * 1.07

    for v in wig.data.vertices:
        p = v.co
        v.co = Vector((
            (p.x - w_cx) * wig_scale * 1.04 + t_cx,
            (p.y - w_cy) * wig_scale * 1.05 + t_cy + 0.008,
            (p.z - w_mx.z) * wig_scale + t_top_z + 0.012,
        ))
    wig.data.update()
    print(f"Extracted standalone HY3D bob wig: verts={len(wig.data.vertices)}, polys={len(wig.data.polygons)}")
    return wig


def add_hair_sway_shapekeys(wig_obj):
    """独立ウィッグ Mirage_Hair 専用のスプリング揺れシェイプキー（顔には一切触れないので大きく綺麗に揺らせる！）。"""
    mn, mx = world_bounds([wig_obj])
    cx = (mn.x + mx.x) * 0.5
    cy = (mn.y + mx.y) * 0.5
    z0 = mn.z
    hh = max(mx.z - mn.z, 1e-4)

    wig_obj.shape_key_add(name="Basis", from_mix=False)
    sk_x = wig_obj.shape_key_add(name="hairSwayX", from_mix=False)
    sk_z = wig_obj.shape_key_add(name="hairSwayZ", from_mix=False)
    sk_y = wig_obj.shape_key_add(name="hairBounceY", from_mix=False)
    for sk in (sk_x, sk_z, sk_y):
        sk.value = 0.0
        sk.slider_min = -1.0
        sk.slider_max = 1.0

    for i, v in enumerate(wig_obj.data.vertices):
        p = v.co
        dz_n = (p.z - z0) / hh  # 0 (毛先) .. 1 (頭頂)
        # 頭頂〜生え際 (dz_n > 0.72) は固定、下側の毛先ほど大きく揺れる
        t = max(0.0, min(1.0, (0.72 - dz_n) / 0.60))
        hw = t * t * (3.0 - 2.0 * t)
        if hw > 0.005:
            sk_x.data[i].co = p + Vector((0.055 * hw, 0.0, 0.009 * hw))
            sk_z.data[i].co = p + Vector((0.0, 0.048 * hw, 0.008 * hw))
            dx, dy = p.x - cx, p.y - cy
            rl = math.hypot(dx, dy)
            rx = dx / rl if rl > 1e-4 else 0.0
            ry = dy / rl if rl > 1e-4 else 0.0
            sk_y.data[i].co = p + Vector((0.028 * rx * hw, 0.028 * ry * hw, 0.020 * hw))
    print("Added independent hair sway shape keys to Mirage_Hair (5.5cm dynamic swing)")


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # ============================================================
    # 1. TRELLIS.2 ボディを身長 1.70m に正規化し、首元で旧ヘッドを除去
    # ============================================================
    bpy.ops.import_scene.gltf(filepath=TRELLIS_GLB)
    trellis_meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    mn, mx = world_bounds(trellis_meshes)
    src_h = max(mx.z - mn.z, 1e-4)
    target_h = 1.70
    scale_f = target_h / src_h
    cx, cy = (mn.x + mx.x) * 0.5, (mn.y + mx.y) * 0.5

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
    neck_cut_z = b_mn.z + (b_mx.z - b_mn.z) * 0.845
    neck_ring = [v.co for v in body_obj.data.vertices if abs(v.co.z - neck_cut_z) < 0.025 and abs(v.co.x) < 0.12]
    neck_cx = sum(p.x for p in neck_ring) / max(len(neck_ring), 1)
    neck_cy = sum(p.y for p in neck_ring) / max(len(neck_ring), 1)

    bm = bmesh.new()
    bm.from_mesh(body_obj.data)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.calc_center_median().z > neck_cut_z], context="FACES")
    bm.to_mesh(body_obj.data)
    bm.free()
    body_obj.data.update()

    # ============================================================
    # 2. MPFB2 フル解剖学ヘッド（独立眼球・3D歯・3D舌・3Dまつ毛・3D眉＋11表情）
    # ============================================================
    macro = {
        "gender": 0.0,
        "age": 0.20,
        "muscle": 0.35,
        "weight": 0.30,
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

    # 163 ボーン標準フェイシャルリグを追加
    default_rig = HumanService.add_builtin_rig(raw_human, "default", import_weights=True)

    raw_objs_map = {"Head": raw_human}
    for key, cat, kw, atype in [
        ("eyes", "eyes", "high-poly.mhclo", "Eyes"),
        ("eyebrows", "eyebrows", "eyebrow001.mhclo", "Eyebrows"),
        ("eyelashes", "eyelashes", "eyelashes02.mhclo", "Eyelashes"),
        ("teeth", "teeth", "teeth_shape01.mhclo", "Teeth"),
        ("tongue", "tongue", "tongue01.mhclo", "Tongue"),
        ("Hair", "hair", "elvs_witchy_lil_bob.mhclo", "Hair"),
    ]:
        obj = HumanService.add_mhclo_asset(
            find_asset(cat, kw),
            raw_human,
            asset_type=atype,
            subdiv_levels=1 if key == "Hair" else 0,
            material_type="MAKESKIN",
            set_up_rigging=(key != "Hair"),
            interpolate_weights=(key != "Hair"),
            import_subrig=False,
            import_weights=False,
        )
        if obj:
            if key == "eyes":
                tint_eyes_dark_brown(obj)
            elif key == "eyebrows":
                darken_card_mat(obj, val_scale=0.28, rough=0.75, sat_scale=0.30)
            elif key == "eyelashes":
                darken_card_mat(obj, val_scale=0.05, rough=0.68)
            elif key == "Hair":
                darken_card_mat(obj, rough=0.56, jet_black_hair=True)
            elif key == "teeth":
                style_teeth_tongue_mat(obj, is_teeth=True)
            elif key == "tongue":
                style_teeth_tongue_mat(obj, is_teeth=False)
            raw_objs_map[key] = obj

    bpy.context.view_layer.update()
    # 11表情を評価済みメッシュへ焼き込み、首より下をカット
    baked_map, mpfb_h, mpfb_neck_cut = bake_rig_expressions_to_clean_meshes(raw_objs_map, default_rig, 0.0)

    # 元の MPFB オブジェクトと一時リグを削除
    for obj in raw_objs_map.values():
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.objects.remove(default_rig, do_unlink=True)

    head_obj = baked_map["Head"]
    eye_obj = baked_map["eyes"]

    # 評価済みの head_obj と eye_obj（完全一致座標！）を使って 2K コンセプト肌を投影ベイク
    project_concept_face_texture(head_obj, eye_obj)

    # MPFB ヘッドユニットをボディの首元へ小顔バランス（0.91倍）で精密フィット（全シェイプキーごと一括変換！）
    m_neck_pts = [v.co for v in head_obj.data.vertices if v.co.z < mpfb_neck_cut + 0.025]
    m_nx = sum(p.x for p in m_neck_pts) / max(len(m_neck_pts), 1)
    m_ny = sum(p.y for p in m_neck_pts) / max(len(m_neck_pts), 1)
    m_nz = min(p.z for p in m_neck_pts) if m_neck_pts else mpfb_neck_cut

    head_scale = (target_h / mpfb_h) * 0.91
    target_neck_z = neck_cut_z - 0.008

    def transform_mesh_and_keys(obj, fn):
        for v in obj.data.vertices:
            v.co = fn(v.co)
        if obj.data.shape_keys:
            for kb in obj.data.shape_keys.key_blocks:
                for d in kb.data:
                    d.co = fn(d.co)
        obj.data.update()

    def fit_head_pt(p):
        return Vector((
            (p.x - m_nx) * head_scale + neck_cx,
            (p.y - m_ny) * head_scale + neck_cy - 0.003,
            (p.z - m_nz) * head_scale + target_neck_z,
        ))

    for obj in baked_map.values():
        transform_mesh_and_keys(obj, fit_head_pt)

    # 無表情時に閉じた唇から歯が透けず、happy 口角でも隙間が出ないよう歯・舌を奥＋コンパクトへ精密収容
    t_mn0, t_mx0 = world_bounds([baked_map["teeth"]])
    t_c0 = (t_mn0 + t_mx0) * 0.5
    def tuck_oral_pt(p):
        return Vector((
            t_c0.x + (p.x - t_c0.x) * 0.86,
            t_c0.y + (p.y - t_c0.y) * 0.90 + 0.0045,
            t_c0.z + (p.z - t_c0.z) * 0.94,
        ))
    for oral_key in ("teeth", "tongue"):
        transform_mesh_and_keys(baked_map[oral_key], tuck_oral_pt)

    # MPFB2 専用フィット済みの前髪あり黒ボブ (Mirage_Hair) をそのまま独立ウィッグとして使用
    wig_obj = baked_map["Hair"]

    # タートルネック襟（ボディ胸元と同トーンのマット漆黒・首切り口を完全に覆うシームレス設計）
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=48,
        radius=0.050,
        depth=0.036,
        location=(neck_cx, neck_cy, neck_cut_z - 0.006),
    )
    collar = bpy.context.active_object
    collar.name = "Mirage_Collar"
    bm = bmesh.new()
    bm.from_mesh(collar.data)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if abs(f.normal.z) > 0.8], context="FACES")
    bm.to_mesh(collar.data)
    bm.free()
    for v in collar.data.vertices:
        if v.co.z > 0:
            v.co.x *= 0.86; v.co.y *= 0.86
        else:
            v.co.x *= 1.20; v.co.y *= 1.18
    collar.data.update()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for p in collar.data.polygons:
        p.use_smooth = True
    cmat = bpy.data.materials.new("Mirage_Collar_Mat")
    cmat.use_nodes = True
    cbsdf = cmat.node_tree.nodes["Principled BSDF"]
    cbsdf.inputs["Base Color"].default_value = (0.018, 0.018, 0.021, 1.0)
    cbsdf.inputs["Roughness"].default_value = 0.86
    collar.data.materials.append(cmat)

    # 開口時に喉の奥から背景が透けないよう、歯の後ろに暗い口腔インナー球を配置
    t_mn, t_mx = world_bounds([baked_map["teeth"]])
    t_mid = (t_mn + t_mx) * 0.5
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=16,
        ring_count=12,
        radius=0.026,
        location=(t_mid.x, t_mid.y + 0.024, t_mid.z - 0.002),
    )
    mouth_bg = bpy.context.active_object
    mouth_bg.name = "Mirage_MouthInterior"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    mmat = bpy.data.materials.new("Mirage_MouthInterior_Mat")
    mmat.use_nodes = True
    mbsdf = mmat.node_tree.nodes["Principled BSDF"]
    mbsdf.inputs["Base Color"].default_value = (0.045, 0.012, 0.015, 1.0)
    mbsdf.inputs["Roughness"].default_value = 0.92
    mouth_bg.data.materials.append(mmat)

    head_parts = list(baked_map.values()) + [collar, mouth_bg]

    # ============================================================
    # 3. Michelle.glb 骨格を実関節フィット＋実寸 tail＋Bone Heat＋左右脚分離＋左右眼球ボーン追加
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

    s_mn, s_mx = world_bounds([src])
    michelle_h = s_mx.z - s_mn.z
    m_scale = michelle_h / target_h
    y_shift = -0.020
    for part in [body_obj] + head_parts:
        transform_mesh_and_keys(part, lambda p: p * m_scale + Vector((0.0, y_shift, 0.0)))

    # 独立ウィッグに揺れシェイプキーを追加（スケール確定後）
    add_hair_sway_shapekeys(wig_obj)

    # 左右眼球の正確な 3D 中心を計測（独立回転ボーン mixamorig:LeftEye / RightEye 用）
    e_all = [v.co for v in eye_obj.data.vertices]
    el_pts = [p for p in e_all if p.x > 0]
    er_pts = [p for p in e_all if p.x < 0]
    left_eye_c = sum(el_pts, Vector((0, 0, 0))) / max(len(el_pts), 1)
    right_eye_c = sum(er_pts, Vector((0, 0, 0))) / max(len(er_pts), 1)
    print(f"Eyeball centers: L={left_eye_c}, R={right_eye_c}")

    def measure_arm_landmarks(sign_x: float):
        pts = [v.co for v in body_obj.data.vertices]
        def slice_center(x_lo, x_hi, z_lo=0.72, z_hi=1.38):
            sl = [p for p in pts if x_lo <= p.x * sign_x < x_hi and z_lo <= p.z <= z_hi]
            if not sl:
                return None
            return Vector((sum(p.x for p in sl)/len(sl), sum(p.y for p in sl)/len(sl), (min(p.z for p in sl)+max(p.z for p in sl))*0.5))
        sh = Vector((sign_x * 0.145, 0.004, 1.312))
        elbow = slice_center(0.26, 0.30, 0.95, 1.25) or Vector((sign_x * 0.28, 0.0, 1.11))
        wrist = slice_center(0.38, 0.42, 0.80, 1.10) or Vector((sign_x * 0.40, -0.07, 0.94))
        return sh, elbow, wrist, max((elbow - sh).length, 0.18), max((wrist - elbow).length, 0.16)

    sh_l, el_l, wr_l, ulen_l, flen_l = measure_arm_landmarks(+1.0)
    sh_r, el_r, wr_r, ulen_r, flen_r = measure_arm_landmarks(-1.0)
    u_len, f_len = (ulen_l + ulen_r) * 0.5, (flen_l + flen_r) * 0.5
    sh_z, sh_y, sh_x = 1.312, 0.004, 0.145

    arm_inv = arm.matrix_world.inverted()
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones

    def set_bone_world(name: str, w_head: Vector, w_tail: Vector):
        b = eb.get(name)
        if b is not None:
            b.head = arm_inv @ w_head
            b.tail = arm_inv @ w_tail

    def shift_subtree_world(root_name: str, w_delta: Vector):
        root_b = eb.get(root_name)
        if root_b is None:
            return
        l_delta = (arm_inv @ w_delta) - (arm_inv @ Vector((0, 0, 0)))
        stack = [root_b]
        while stack:
            cur = stack.pop()
            cur.head += l_delta; cur.tail += l_delta
            stack.extend(cur.children)

    neck_b, head_b = eb.get("mixamorig:Neck"), eb.get("mixamorig:Head")
    if neck_b and head_b:
        w_nk_h = Vector((0.0, 0.008, 1.355))
        w_hd_h = Vector((0.0, 0.012, 1.425))
        old_hd_w = arm.matrix_world @ head_b.head
        shift_subtree_world("mixamorig:Head", w_hd_h - old_hd_w)
        set_bone_world("mixamorig:Neck", w_nk_h, w_hd_h)

        # 左右眼球ボーンを mixamorig:Head の子として眼球中心に追加（リアルタイム視線追従用！）
        for ename, ec in (("mixamorig:LeftEye", left_eye_c), ("mixamorig:RightEye", right_eye_c)):
            eye_b = eb.new(ename)
            eye_b.parent = head_b
            eye_b.head = arm_inv @ ec
            eye_b.tail = arm_inv @ (ec + Vector((0.0, -0.04, 0.0)))
            eye_b.use_deform = True

    for p_name, c_name in [
        ("mixamorig:Hips", "mixamorig:Spine"),
        ("mixamorig:Spine", "mixamorig:Spine1"),
        ("mixamorig:Spine1", "mixamorig:Spine2"),
        ("mixamorig:Spine2", "mixamorig:Neck"),
        ("mixamorig:LeftUpLeg", "mixamorig:LeftLeg"),
        ("mixamorig:LeftLeg", "mixamorig:LeftFoot"),
        ("mixamorig:LeftFoot", "mixamorig:LeftToeBase"),
        ("mixamorig:RightUpLeg", "mixamorig:RightLeg"),
        ("mixamorig:RightLeg", "mixamorig:RightFoot"),
        ("mixamorig:RightFoot", "mixamorig:RightToeBase"),
    ]:
        pb_e, cb_e = eb.get(p_name), eb.get(c_name)
        if pb_e and cb_e:
            pb_e.tail = cb_e.head.copy()

    for side, sx in (("Left", +1.0), ("Right", -1.0)):
        toe_b = eb.get(f"mixamorig:{side}ToeBase")
        if toe_b:
            w_th = arm.matrix_world @ toe_b.head
            set_bone_world(f"mixamorig:{side}ToeBase", w_th, w_th + Vector((0.0, -0.08, 0.0)))
        w_sh_root = Vector((sx * 0.042, sh_y, sh_z + 0.008))
        w_arm_h = Vector((sx * sh_x, sh_y, sh_z))
        w_fore_h = Vector((sx * (sh_x + u_len), sh_y, sh_z))
        w_hand_h = Vector((sx * (sh_x + u_len + f_len), sh_y, sh_z))
        hand_b = eb.get(f"mixamorig:{side}Hand")
        if hand_b is not None:
            old_hand_w = arm.matrix_world @ hand_b.head
            shift_subtree_world(f"mixamorig:{side}Hand", w_hand_h - old_hand_w)
            hand_b.tail = arm_inv @ (w_hand_h + Vector((sx * 0.09, 0.0, 0.0)))
        set_bone_world(f"mixamorig:{side}Shoulder", w_sh_root, w_arm_h)
        set_bone_world(f"mixamorig:{side}Arm", w_arm_h, w_fore_h)
        set_bone_world(f"mixamorig:{side}ForeArm", w_fore_h, w_hand_h)

    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.context.view_layer.update()

    def apply_world_rot_to_pose_bone(arm_obj, bone_name: str, world_quat):
        pb = arm_obj.pose.bones[bone_name]
        pb.rotation_mode = "QUATERNION"
        parent_w = (arm_obj.matrix_world @ pb.parent.matrix).to_quaternion() if pb.parent else arm_obj.matrix_world.to_quaternion()
        rest_local = (pb.parent.bone.matrix_local.inverted() @ pb.bone.matrix_local).to_quaternion() if pb.parent else pb.bone.matrix_local.to_quaternion()
        bone_w_no_basis = parent_w @ rest_local
        pb.rotation_quaternion = bone_w_no_basis.inverted() @ world_quat @ bone_w_no_basis

    q_up_l = Vector((+1.0, 0.0, 0.0)).rotation_difference((el_l - sh_l).normalized())
    q_up_r = Vector((-1.0, 0.0, 0.0)).rotation_difference((el_r - sh_r).normalized())
    q_fo_l = (q_up_l @ Vector((+1.0, 0.0, 0.0))).rotation_difference((wr_l - el_l).normalized())
    q_fo_r = (q_up_r @ Vector((-1.0, 0.0, 0.0))).rotation_difference((wr_r - el_r).normalized())

    arm_apose = arm.copy()
    arm_apose.data = arm.data.copy()
    arm_apose.name = "__arm_apose"
    bpy.context.scene.collection.objects.link(arm_apose)
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:LeftArm", q_up_l)
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:RightArm", q_up_r)
    bpy.context.view_layer.update()
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:LeftForeArm", q_fo_l)
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:RightForeArm", q_fo_r)
    bpy.context.view_layer.update()

    bpy.ops.object.select_all(action="DESELECT")
    arm_apose.select_set(True)
    bpy.context.view_layer.objects.active = arm_apose
    bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.pose.armature_apply(selected=False)
    bpy.ops.object.mode_set(mode="OBJECT")

    skip_deform = ("Head", "Neck", "Eye", "Thumb", "Index", "Middle", "Ring", "Pinky", "Toe_End")
    for b in arm_apose.data.bones:
        b.use_deform = not any(k in b.name for k in skip_deform)

    bm = bmesh.new()
    bm.from_mesh(body_obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(body_obj.data)
    bm.free()
    body_obj.data.update()

    for vg in list(body_obj.vertex_groups):
        body_obj.vertex_groups.remove(vg)
    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True); arm_apose.select_set(True)
    bpy.context.view_layer.objects.active = arm_apose
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")

    am_tmp = next(m for m in body_obj.modifiers if m.type == "ARMATURE")
    am_tmp.use_deform_preserve_volume = True
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:LeftArm", q_up_l.inverted())
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:RightArm", q_up_r.inverted())
    bpy.context.view_layer.update()
    cur_fo_l = (arm_apose.matrix_world @ arm_apose.pose.bones["mixamorig:LeftForeArm"].tail -
                arm_apose.matrix_world @ arm_apose.pose.bones["mixamorig:LeftForeArm"].head).normalized()
    cur_fo_r = (arm_apose.matrix_world @ arm_apose.pose.bones["mixamorig:RightForeArm"].tail -
                arm_apose.matrix_world @ arm_apose.pose.bones["mixamorig:RightForeArm"].head).normalized()
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:LeftForeArm", cur_fo_l.rotation_difference(Vector((+1.0, 0.0, 0.0))))
    apply_world_rot_to_pose_bone(arm_apose, "mixamorig:RightForeArm", cur_fo_r.rotation_difference(Vector((-1.0, 0.0, 0.0))))
    bpy.context.view_layer.update()

    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.modifier_apply(modifier=am_tmp.name)
    bpy.data.objects.remove(arm_apose, do_unlink=True)
    bpy.data.objects.remove(src, do_unlink=True)

    # Tポーズ状態で最終 Bone Heat 再計算＋左右脚完全分離＋脇腹フェード
    for b in arm.data.bones:
        b.use_deform = not any(k in b.name for k in skip_deform)
    for vg in list(body_obj.vertex_groups):
        body_obj.vertex_groups.remove(vg)
    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True); arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    for b in arm.data.bones:
        b.use_deform = True

    left_leg_ids = {vg.index for vg in body_obj.vertex_groups if any(k in vg.name for k in ("LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToe"))}
    right_leg_ids = {vg.index for vg in body_obj.vertex_groups if any(k in vg.name for k in ("RightUpLeg", "RightLeg", "RightFoot", "RightToe"))}
    arm_vg_ids = {vg.index for vg in body_obj.vertex_groups if any(k in vg.name for k in ("Arm", "Hand"))}
    sp2_vg = body_obj.vertex_groups.get("mixamorig:Spine2") or body_obj.vertex_groups.get("mixamorig:Spine1")
    for v in body_obj.data.vertices:
        if v.co.z < 0.86:
            if v.co.x > 0.008:
                for g in list(v.groups):
                    if g.group in right_leg_ids:
                        body_obj.vertex_groups[g.group].remove([v.index])
            elif v.co.x < -0.008:
                for g in list(v.groups):
                    if g.group in left_leg_ids:
                        body_obj.vertex_groups[g.group].remove([v.index])
        if sp2_vg is not None and abs(v.co.x) < 0.185 and v.co.z < 1.245:
            fade = max(0.0, min(1.0, (1.245 - v.co.z) / 0.065)) * max(0.0, min(1.0, (0.185 - abs(v.co.x)) / 0.045))
            if fade > 0.01:
                moved = 0.0
                for g in list(v.groups):
                    if g.group in arm_vg_ids:
                        drop = g.weight * fade; nw = g.weight - drop; moved += drop
                        if nw < 1e-4:
                            body_obj.vertex_groups[g.group].remove([v.index])
                        else:
                            body_obj.vertex_groups[g.group].add([v.index], nw, "REPLACE")
                if moved > 0.0:
                    sp2_vg.add([v.index], moved, "ADD")

    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    bpy.ops.object.mode_set(mode="WEIGHT_PAINT")
    bpy.ops.object.vertex_group_smooth(group_select_mode="ALL", factor=0.45, repeat=3, expand=0.0)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
    bpy.ops.object.mode_set(mode="OBJECT")

    # 頭パーツのウェイト設定（眼球は左右独立ボーン、首襟は Spine2/Neck、その他は Head）
    head_bone = "mixamorig:Head"
    neck_bone = "mixamorig:Neck"
    spine2_bone = "mixamorig:Spine2"

    # 眼球: 左目頂点は mixamorig:LeftEye、右目頂点は mixamorig:RightEye
    for vg in list(eye_obj.vertex_groups):
        eye_obj.vertex_groups.remove(vg)
    vg_le = eye_obj.vertex_groups.new(name="mixamorig:LeftEye")
    vg_re = eye_obj.vertex_groups.new(name="mixamorig:RightEye")
    for v in eye_obj.data.vertices:
        (vg_le if v.co.x >= 0 else vg_re).add([v.index], 1.0, "REPLACE")

    # Mirage_Head: 首下部だけ Neck/Spine2 グラデーション、顔は 100% Head
    hm_mn, hm_mx = world_bounds([head_obj])
    hm_h = max(hm_mx.z - hm_mn.z, 1e-4)
    for vg in list(head_obj.vertex_groups):
        head_obj.vertex_groups.remove(vg)
    vg_h = head_obj.vertex_groups.new(name=head_bone)
    vg_n = head_obj.vertex_groups.new(name=neck_bone)
    vg_s = head_obj.vertex_groups.new(name=spine2_bone)
    for v in head_obj.data.vertices:
        tz = (v.co.z - hm_mn.z) / hm_h
        if tz < 0.22:
            u = max(0.0, min(1.0, tz / 0.22))
            if (1.0 - u) * 0.4 > 1e-4: vg_s.add([v.index], (1.0 - u) * 0.4, "REPLACE")
            if (1.0 - u) * 0.6 > 1e-4: vg_n.add([v.index], (1.0 - u) * 0.6, "REPLACE")
            if u > 1e-4: vg_h.add([v.index], u, "REPLACE")
        else:
            vg_h.add([v.index], 1.0, "REPLACE")

    # まつ毛・眉・歯・舌・ウィッグ・口腔インナーは Head 1.0
    for part in [baked_map["eyebrows"], baked_map["eyelashes"], baked_map["teeth"], baked_map["tongue"], wig_obj, mouth_bg]:
        for vg in list(part.vertex_groups):
            part.vertex_groups.remove(vg)
        vg = part.vertex_groups.new(name=head_bone)
        vg.add(list(range(len(part.data.vertices))), 1.0, "REPLACE")

    # 襟カラー: Spine2 0.65 / Neck 0.35
    for vg in list(collar.vertex_groups):
        collar.vertex_groups.remove(vg)
    collar.vertex_groups.new(name=spine2_bone).add(list(range(len(collar.data.vertices))), 0.65, "REPLACE")
    collar.vertex_groups.new(name=neck_bone).add(list(range(len(collar.data.vertices))), 0.35, "REPLACE")

    for part in head_parts:
        part.parent = arm
        part.matrix_parent_inverse = arm.matrix_world.inverted()
        am_p = part.modifiers.new("Armature", "ARMATURE")
        am_p.object = arm

    # ============================================================
    # 4. .blend & .glb 書き出し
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
        export_morph=True,
        export_morph_normal=True,
        export_animations=False,
        export_image_format="WEBP",
    )
    shutil.copy2(OUT_GLB_ROOT, OUT_GLB_STAGE)
    print(f"Saved: {OUT_BLEND_ROOT}")
    print(f"Saved: {OUT_GLB_ROOT} ({os.path.getsize(OUT_GLB_ROOT) / 1024 / 1024:.2f} MB)")
    print(f"Saved: {OUT_GLB_STAGE}")

    # ============================================================
    # 5. 表情 4 パターン（neutral / happy / blink / aa）＋全身プレビューレンダリング
    # ============================================================
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 800
    scene.render.resolution_y = 950
    scene.world = bpy.data.worlds.new("W") if scene.world is None else scene.world
    scene.world.use_nodes = True
    bg = next((n for n in scene.world.node_tree.nodes if n.type == "BACKGROUND"), None)
    if bg:
        bg.inputs[0].default_value = (0.04, 0.04, 0.05, 1)
        bg.inputs[1].default_value = 0.72

    for i, (x, y, z, e) in enumerate([(2.0, -2.8, 2.3, 420), (-2.2, -2.0, 1.7, 230), (0.0, 2.5, 2.2, 300)]):
        ld = bpy.data.lights.new(f"L{i}", "AREA")
        ld.energy = e; ld.size = 2.4
        lo = bpy.data.objects.new(f"L{i}", ld)
        lo.location = Vector((x, y, z))
        lo.rotation_euler = (Vector((0, 0, 1.2)) - lo.location).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)

    cam_d = bpy.data.cameras.new("C")
    cam = bpy.data.objects.new("C", cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam

    f_mn, f_mx = world_bounds([body_obj, head_obj, wig_obj])
    fh = f_mx.z - f_mn.z

    def set_expression(exp_name, val):
        for part in [baked_map["Head"], baked_map["eyebrows"], baked_map["eyelashes"], baked_map["teeth"], baked_map["tongue"]]:
            if part.data.shape_keys and exp_name in part.data.shape_keys.key_blocks:
                part.data.shape_keys.key_blocks[exp_name].value = val

    def clear_expressions():
        for part in [baked_map["Head"], baked_map["eyebrows"], baked_map["eyelashes"], baked_map["teeth"], baked_map["tongue"]]:
            if part.data.shape_keys:
                for kb in part.data.shape_keys.key_blocks[1:]:
                    kb.value = 0.0

    # 髪・眉・まつ毛カードから頬へ落ちる硬い縦影を防止（Web Three.js 側とも一致）
    for card_part in (wig_obj, baked_map["eyebrows"], baked_map["eyelashes"]):
        card_part.visible_shadow = False

    # 顔アップ 4 表情
    cam_d.lens = 85
    cam.location = Vector((0.0, -0.78, fh * 0.90))
    cam.rotation_euler = (Vector((0.0, 0.0, fh * 0.89)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    for fname, exp in [("expr_neutral.png", None), ("expr_happy.png", "happy"), ("expr_blink.png", "blink"), ("expr_aa.png", "aa")]:
        clear_expressions()
        if exp:
            set_expression(exp, 1.0)
        bpy.context.view_layer.update()
        scene.render.filepath = f"{ART_DIR}/{fname}"
        bpy.ops.render.render(write_still=True)

    # 自然立ち姿（笑顔 0.45）
    clear_expressions()
    set_expression("smile", 0.5)
    apply_world_rot_to_pose_bone(arm, "mixamorig:LeftArm", Vector((1, 0, 0)).rotation_difference(Vector((0.35, 0, -0.94)).normalized()))
    apply_world_rot_to_pose_bone(arm, "mixamorig:RightArm", Vector((-1, 0, 0)).rotation_difference(Vector((-0.35, 0, -0.94)).normalized()))
    bpy.context.view_layer.update()
    cam_d.lens = 50
    cam.location = Vector((0.0, -3.1, fh * 0.52))
    cam.rotation_euler = (Vector((0.0, 0.0, fh * 0.50)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = f"{ART_DIR}/full_idle.png"
    bpy.ops.render.render(write_still=True)
    print("FULL EXPRESSION PREVIEWS DONE")


if __name__ == "__main__":
    build()
