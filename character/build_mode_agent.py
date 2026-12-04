"""MPFB2 のアジア系女性素体＋公式 CC0 アセット＋モード系オールブラック衣装で
Mixamo 65 ボーン互換の 3D キャラクターを構築し、GLB / blend を書き出す。

実行:
  blender -b -P character/build_mode_agent.py
"""

import math
import os
import shutil

import bmesh
import bpy
from mathutils import Vector

ROOT = "/Users/apple/mirage-v2"
MICHELLE_GLB = f"{ROOT}/studio/public/models/mixamo/Michelle.glb"
OUT_GLB_ROOT = f"{ROOT}/mirage_mode.glb"
OUT_BLEND_ROOT = f"{ROOT}/mirage_mode.blend"
OUT_GLB_STAGE = f"{ROOT}/studio/public/models/mirage/mirage_mode.glb"

bpy.ops.preferences.addon_enable(module="bl_ext.user_default.mpfb")
from bl_ext.user_default.mpfb.services.assetservice import AssetService  # noqa: E402
from bl_ext.user_default.mpfb.services.humanservice import HumanService  # noqa: E402


def find_asset(category: str, keyword: str) -> str:
    items = AssetService.list_mhmat_assets(category) if category == "skins" else AssetService.list_mhclo_assets(category)
    paths = list(items.values()) if isinstance(items, dict) else list(items)
    for p in sorted(paths):
        if keyword.lower() in os.path.basename(p).lower():
            return p
    raise FileNotFoundError(f"Asset not found: {category}/{keyword} in {len(paths)} items")


def make_pbr_mat(name: str, color, rough=0.45, metallic=0.0, alpha=1.0, coat=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metallic
    if "Alpha" in bsdf.inputs and alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND" if hasattr(mat, "blend_method") else "HASHED"
    if coat > 0.0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    return mat


def darken_material(obj, color_tint=(0.025, 0.025, 0.03), rough=0.35, coat=0.25):
    """髪・眉・まつ毛のテクスチャ付きマテリアルを艶のある漆黒寄りに調整する。"""
    for mat in obj.data.materials:
        if not mat or not mat.use_nodes:
            continue
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        base_in = bsdf.inputs["Base Color"]
        if base_in.is_linked:
            # テクスチャの濃淡は活かしつつ漆黒へ寄せる
            orig_sock = base_in.links[0].from_socket
            nt.links.remove(base_in.links[0])
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 0.92
            mix.inputs["B"].default_value = (*color_tint, 1.0)
            nt.links.new(orig_sock, mix.inputs["A"])
            nt.links.new(mix.outputs["Result"], base_in)
        else:
            base_in.default_value = (*color_tint, 1.0)
        if "Roughness" in bsdf.inputs and not bsdf.inputs["Roughness"].is_linked:
            bsdf.inputs["Roughness"].default_value = rough
        if "Coat Weight" in bsdf.inputs:
            bsdf.inputs["Coat Weight"].default_value = coat


def duplicate_body_shell(name: str, src_obj, pred, offset: float, thickness: float, mat):
    """素体のポリゴンから条件 pred(center, h_norm, height) に合う面だけ抜き出して衣装メッシュを作る。"""
    z_min = min(v.co.z for v in src_obj.data.vertices)
    z_max = max(v.co.z for v in src_obj.data.vertices)
    height = max(z_max - z_min, 1e-4)

    bm = bmesh.new()
    bm.from_mesh(src_obj.data)
    bm.faces.ensure_lookup_table()
    to_del = []
    for f in bm.faces:
        c = f.calc_center_median()
        h = (c.z - z_min) / height
        if not pred(c, h, height):
            to_del.append(f)
    bmesh.ops.delete(bm, geom=to_del, context="FACES")

    if len(bm.faces) == 0:
        bm.free()
        return None

    # 表面法線方向に少しだけ浮かせて素体貫通を防ぐ
    bm.normal_update()
    for v in bm.verts:
        v.co += v.normal * offset

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(mat)
    for p in mesh.polygons:
        p.use_smooth = True

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)

    if thickness > 0.0:
        sol = obj.modifiers.new("Solidify", "SOLIDIFY")
        sol.thickness = thickness
        sol.offset = 1.0
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=sol.name)

    return obj


def add_belt_ring(name: str, z_pos: float, rx: float, ry: float, height: float, mat, buckle_mat):
    """ウエストのダブルバックル・コルセットベルト用の革バンドとシルバーバックルを作る。"""
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=1.0, depth=height, location=(0, 0, z_pos))
    band = bpy.context.active_object
    band.name = name
    band.scale = (rx, ry, 1.0)
    bpy.ops.object.transform_apply(scale=True)
    # 上下の蓋を消して中空バンドにする
    bm = bmesh.new()
    bm.from_mesh(band.data)
    caps = [f for f in bm.faces if abs(f.normal.z) > 0.8]
    bmesh.ops.delete(bm, geom=caps, context="FACES")
    bm.to_mesh(band.data)
    bm.free()
    sol = band.modifiers.new("Solidify", "SOLIDIFY")
    sol.thickness = 0.005
    sol.offset = 1.0
    bpy.ops.object.modifier_apply(modifier=sol.name)
    band.data.materials.append(mat)
    for p in band.data.polygons:
        p.use_smooth = True

    # 正面バックル
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, -ry - 0.006, z_pos))
    buckle = bpy.context.active_object
    buckle.name = f"{name}_buckle"
    buckle.scale = (0.032, 0.009, height * 1.15)
    bpy.ops.object.transform_apply(scale=True)
    buckle.data.materials.append(buckle_mat)
    return [band, buckle]


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # 1. アジア系 20代前半の女性素体（MPFB2）
    macro = {
        "gender": 0.0,      # 女性
        "age": 0.25,        # 20代前半
        "muscle": 0.42,
        "weight": 0.34,     # スレンダー
        "proportions": 0.72,
        "height": 0.56,     # 約 1.68〜1.70m
        "cupsize": 0.52,
        "firmness": 0.65,
        "race": {
            "african": 0.0,
            "asian": 0.85,
            "caucasian": 0.15,
        },
    }
    human = HumanService.create_human(
        mask_helpers=True,
        detailed_helpers=True,
        extra_vertex_groups=True,
        feet_on_ground=True,
        scale=0.1,
        macro_detail_dict=macro,
    )
    print("Base human verts:", len(human.data.vertices))

    # 2. リアル肌 PBR（glTF 互換の MAKESKIN）
    skin_path = find_asset("skins", "young_asian_female.mhmat")
    HumanService.set_character_skin(skin_path, human, skin_type="MAKESKIN")
    # 肌のラフネスを少し整えて RE Engine 風の自然な艶にする
    for mat in human.data.materials:
        if mat and mat.use_nodes:
            bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf and "Roughness" in bsdf.inputs and not bsdf.inputs["Roughness"].is_linked:
                bsdf.inputs["Roughness"].default_value = 0.46

    # 3. リアル眼球・眉毛・まつ毛・ショートボブ髪（CC0）
    head_attachments = []
    for cat, kw, atype in [
        ("eyes", "high-poly.mhclo", "Eyes"),
        ("eyebrows", "eyebrow002.mhclo", "Eyebrows"),
        ("eyelashes", "eyelashes02.mhclo", "Eyelashes"),
        ("hair", "bob02.mhclo", "Hair"),
    ]:
        asset_path = find_asset(cat, kw)
        obj = HumanService.add_mhclo_asset(
            asset_path,
            human,
            asset_type=atype,
            subdiv_levels=0,
            material_type="MAKESKIN",
            set_up_rigging=False,
            interpolate_weights=False,
            import_subrig=False,
            import_weights=False,
        )
        if obj:
            if cat in ("eyebrows", "eyelashes", "hair"):
                darken_material(obj, color_tint=(0.02, 0.02, 0.028), rough=0.32 if cat == "hair" else 0.5, coat=0.35 if cat == "hair" else 0.0)
            elif cat == "eyes":
                for mat in obj.data.materials:
                    if mat and mat.use_nodes:
                        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                        if bsdf and "Coat Weight" in bsdf.inputs:
                            bsdf.inputs["Coat Weight"].default_value = 1.0
                            bsdf.inputs["Roughness"].default_value = 0.08
            head_attachments.append(obj)
            print(f"Added {cat}: {obj.name} ({len(obj.data.vertices)} verts)")

    # シェイプキーとヘルパーマスクを整理してクリーンなメッシュにする
    bpy.context.view_layer.objects.active = human
    if human.data.shape_keys:
        human.shape_key_clear()
    for m in list(human.modifiers):
        if m.type == "MASK":
            bpy.ops.object.modifier_apply(modifier=m.name)
        else:
            human.modifiers.remove(m)
    for vg in list(human.vertex_groups):
        human.vertex_groups.remove(vg)

    # 4. モード系オールブラック衣装を素体からフィット生成
    mat_rib_knit = make_pbr_mat("mode_rib_knit", (0.028, 0.028, 0.032), rough=0.78, metallic=0.0)
    mat_leather = make_pbr_mat("mode_leather", (0.022, 0.022, 0.026), rough=0.28, metallic=0.08, coat=0.35)
    mat_sheer = make_pbr_mat("mode_sheer", (0.03, 0.03, 0.038), rough=0.62, metallic=0.0)
    mat_boot = make_pbr_mat("mode_boots", (0.018, 0.018, 0.022), rough=0.24, metallic=0.1, coat=0.45)
    mat_silver = make_pbr_mat("mode_silver", (0.78, 0.80, 0.84), rough=0.18, metallic=0.95)

    outfit_parts = []

    # 4a. 黒リブ・タートルネック・カットアウトミニドレス（胴体＋首下〜太もも中盤、左鎖骨にカットアウト）
    dress = duplicate_body_shell(
        "outfit_dress",
        human,
        lambda c, h, _ht: (
            0.40 <= h <= 0.865
            and abs(c.x) < 0.21
            # 左鎖骨のモード系カットアウト窓
            and not (0.765 <= h <= 0.825 and 0.02 <= c.x <= 0.11 and c.y < -0.02)
        ),
        offset=0.0035,
        thickness=0.003,
        mat=mat_rib_knit,
    )
    if dress:
        outfit_parts.append(dress)

    # 4b. 黒レザー・クロップドボレロ（肩〜上腕途中）
    bolero = duplicate_body_shell(
        "outfit_bolero",
        human,
        lambda c, h, _ht: (
            0.66 <= h <= 0.845
            and (abs(c.x) >= 0.115 or c.y > 0.04)
            and abs(c.x) <= 0.34
        ),
        offset=0.007,
        thickness=0.004,
        mat=mat_leather,
    )
    if bolero:
        outfit_parts.append(bolero)

    # 4c. シアーメッシュ長袖（上腕途中〜手首）
    sleeves = duplicate_body_shell(
        "outfit_sleeves",
        human,
        lambda c, h, _ht: (0.58 <= h <= 0.84 and 0.31 <= abs(c.x) <= 0.67),
        offset=0.002,
        thickness=0.0012,
        mat=mat_sheer,
    )
    if sleeves:
        outfit_parts.append(sleeves)

    # 4d. フィンガーレス黒レザーグローブ（手首〜手の甲）
    gloves = duplicate_body_shell(
        "outfit_gloves",
        human,
        lambda c, h, _ht: (0.56 <= h <= 0.82 and 0.66 <= abs(c.x) <= 0.77),
        offset=0.003,
        thickness=0.002,
        mat=mat_leather,
    )
    if gloves:
        outfit_parts.append(gloves)

    # 4e. 黒シアータイツ（太もも中盤〜膝上）
    tights = duplicate_body_shell(
        "outfit_tights",
        human,
        lambda c, h, _ht: (0.29 <= h <= 0.43 and abs(c.x) < 0.22),
        offset=0.0018,
        thickness=0.001,
        mat=mat_sheer,
    )
    if tights:
        outfit_parts.append(tights)

    # 4f. 黒レザー・サイハイブーツ（足元〜膝上）
    boots = duplicate_body_shell(
        "outfit_boots",
        human,
        lambda c, h, _ht: (h <= 0.32 and abs(c.x) < 0.24),
        offset=0.0045,
        thickness=0.004,
        mat=mat_boot,
    )
    if boots:
        outfit_parts.append(boots)

    # 4g. コルセットベルト（ウエストの革バンド＋ダブルシルバーバックル）
    z_min = min(v.co.z for v in human.data.vertices)
    z_max = max(v.co.z for v in human.data.vertices)
    height = z_max - z_min
    waist_verts = [v.co for v in human.data.vertices if 0.59 <= (v.co.z - z_min) / height <= 0.66 and abs(v.co.x) < 0.22]
    if waist_verts:
        wx = max(abs(v.x) for v in waist_verts) + 0.009
        wy = max(abs(v.y) for v in waist_verts) + 0.009
        wz_mid = z_min + 0.625 * height
        corset = duplicate_body_shell(
            "outfit_corset",
            human,
            lambda c, h, _ht: (0.59 <= h <= 0.66 and abs(c.x) < 0.20),
            offset=0.0065,
            thickness=0.004,
            mat=mat_leather,
        )
        if corset:
            outfit_parts.append(corset)
        outfit_parts.extend(add_belt_ring("belt_top", wz_mid + 0.022, wx, wy, 0.018, mat_leather, mat_silver))
        outfit_parts.extend(add_belt_ring("belt_bot", wz_mid - 0.022, wx, wy, 0.018, mat_leather, mat_silver))

    # 5. Michelle.glb から Mixamo 65 ボーンとウェイトを移植
    bpy.ops.import_scene.gltf(filepath=MICHELLE_GLB)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    src = next(o for o in bpy.data.objects if o.type == "MESH" and o not in ([human] + head_attachments + outfit_parts))

    arm.animation_data_clear()
    for pb in arm.pose.bones:
        pb.matrix_basis.identity()
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)
    bpy.context.view_layer.update()

    # 素体＆衣装パーツに Michelle からウェイト転送
    body_and_outfit = [human] + outfit_parts
    for obj in body_and_outfit:
        for vg in list(obj.vertex_groups):
            obj.vertex_groups.remove(vg)
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        dt = obj.modifiers.new("WeightTransfer", "DATA_TRANSFER")
        dt.object = src
        dt.use_vert_data = True
        dt.data_types_verts = {"VGROUP_WEIGHTS"}
        dt.vert_mapping = "POLYINTERP_NEAREST"
        dt.layers_vgroup_select_src = "ALL"
        bpy.ops.object.datalayout_transfer(modifier=dt.name)
        bpy.ops.object.modifier_apply(modifier=dt.name)
        obj.parent = arm
        obj.matrix_parent_inverse = arm.matrix_world.inverted()
        am = obj.modifiers.new("Armature", "ARMATURE")
        am.object = arm

    # 頭部パーツ（目・眉・まつ毛・髪）は Head ボーンに 1.0 固定して絶対に崩れないようにする
    head_bone_name = next((b.name for b in arm.data.bones if b.name.endswith("Head")), "mixamorig:Head")
    for obj in head_attachments:
        mw = obj.matrix_world.copy()
        for vg in list(obj.vertex_groups):
            obj.vertex_groups.remove(vg)
        vg = obj.vertex_groups.new(name=head_bone_name)
        vg.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
        obj.parent = arm
        obj.matrix_parent_inverse = arm.matrix_world.inverted()
        obj.matrix_world = mw
        am = obj.modifiers.new("Armature", "ARMATURE")
        am.object = arm

    # Michelle のメッシュを削除
    bpy.data.objects.remove(src, do_unlink=True)

    # テクスチャを blend にパック
    try:
        bpy.ops.file.pack_all()
    except Exception as exc:
        print("pack_all warning:", exc)

    # 6. .blend と .glb を書き出し（リポジトリ直下＋ステージ用）
    os.makedirs(os.path.dirname(OUT_GLB_STAGE), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND_ROOT)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in [arm, human] + head_attachments + outfit_parts:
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

    # 7. プレビューレンダリング（正面・顔アップ・斜め）
    scene = bpy.context.scene
    scene.render.resolution_x = 800
    scene.render.resolution_y = 1000
    scene.world = bpy.data.worlds.new("W") if scene.world is None else scene.world
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.04, 0.04, 0.05, 1)
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = 0.6
    try:
        scene.render.engine = "BLENDER_EEVEE"
    except Exception:
        scene.render.engine = "BLENDER_WORKBENCH"

    for i, (x, y, z, e) in enumerate([(2.2, -2.8, 2.5, 450), (-2.5, -2.0, 1.8, 220), (0.0, 2.8, 2.2, 320)]):
        ldata = bpy.data.lights.new(f"L{i}", "AREA")
        ldata.energy = e
        ldata.size = 2.5
        lobj = bpy.data.objects.new(f"L{i}", ldata)
        lobj.location = Vector((x, y, z))
        scene.collection.objects.link(lobj)

    cdata = bpy.data.cameras.new("Cam")
    cdata.lens = 55
    cam = bpy.data.objects.new("Cam", cdata)
    scene.collection.objects.link(cam)
    scene.camera = cam

    def shoot(loc, tgt, out_path, lens=55):
        cdata.lens = lens
        cam.location = Vector(loc)
        cam.rotation_euler = (Vector(tgt) - cam.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = out_path
        bpy.ops.render.render(write_still=True)

    shoot((0.0, -3.0, 0.95), (0.0, 0.0, 0.88), "/tmp/mode-front.png", 55)
    shoot((0.0, -0.75, 1.54), (0.0, 0.0, 1.53), "/tmp/mode-face.png", 85)
    shoot((2.0, -2.3, 1.15), (0.0, 0.0, 0.88), "/tmp/mode-angle.png", 55)
    print("PREVIEWS DONE")


if __name__ == "__main__":
    build()
