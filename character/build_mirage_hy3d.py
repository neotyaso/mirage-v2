"""TRELLIS.2 の衣装ボディ (mirage_trellis2.glb) ＋ Hunyuan3D-2 の超高精細ヘッド (mirage_head_hy3d.glb)
をタートルネック襟元で合体し、Michelle.glb の Mixamo 65 ボーン（Aポーズ→Tポーズ変換付き）を載せて
mirage_final.blend / mirage_final.glb / studio/public/models/mirage/mirage_final.glb を書き出す。

実行:
  /opt/homebrew/bin/blender -b -P character/build_mirage_hy3d.py
"""

import math
import os
import shutil

import bmesh
import bpy
import numpy as np
from mathutils import Vector

ROOT = "/Users/apple/mirage-v2"
TRELLIS_GLB = (
    f"{ROOT}/mirage_trellis2_4k.glb"
    if os.path.exists(f"{ROOT}/mirage_trellis2_4k.glb")
    else f"{ROOT}/mirage_trellis2.glb"
)
HY3D_HEAD_GLB = f"{ROOT}/mirage_head_hy3d.glb"
MICHELLE_GLB = f"{ROOT}/studio/public/models/mixamo/Michelle.glb"
OUT_BLEND_ROOT = f"{ROOT}/mirage_final.blend"
OUT_GLB_ROOT = f"{ROOT}/mirage_final.glb"
OUT_GLB_STAGE = f"{ROOT}/studio/public/models/mirage/mirage_final.glb"
ART_DIR = "/Users/apple/.gemini/antigravity-cli/brain/c18c75af-c59a-47bb-b594-bd5d4c502454"


def world_bounds(objs):
    pts = [o.matrix_world @ v.co for o in objs for v in o.data.vertices]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx


def bake_evaluated_mesh(obj, name: str):
    deps = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(deps)
    mesh = bpy.data.meshes.new_from_object(eval_obj, preserve_all_data_layers=True, depsgraph=deps)
    mesh.name = name
    mesh.transform(obj.matrix_world)
    new_obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(new_obj)
    for p in new_obj.data.polygons:
        p.use_smooth = True
    return new_obj


def despeckle_dark_hair_texture(src_img, new_name="Mirage_Head_CleanTex"):
    """黒い髪の上に焼き込まれた 1〜2px の白いゴミ点（WebGL でキラキラ光る原因）を
    3x3 近傍メディアンで除去する。目・肌・ピアス等の明るい領域は一切変えない。"""
    w, h = src_img.size
    if w == 0 or h == 0:
        return src_img
    buf = np.empty(w * h * 4, dtype=np.float32)
    src_img.pixels.foreach_get(buf)
    arr = buf.reshape((h, w, 4))
    rgb = arr[:, :, :3]
    lum = rgb[:, :, 0] * 0.2126 + rgb[:, :, 1] * 0.7152 + rgb[:, :, 2] * 0.0722

    # 3x3 近傍（中央を除く 8 近傍）の輝度・RGB をシフト配列で集計
    pad_rgb = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
    pad_lum = np.pad(lum, ((1, 1), (1, 1)), mode="edge")
    neigh_lums = []
    neigh_rgbs = []
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            neigh_lums.append(pad_lum[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w])
            neigh_rgbs.append(pad_rgb[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w])
    med_lum = np.median(np.stack(neigh_lums, axis=0), axis=0)
    med_rgb = np.median(np.stack(neigh_rgbs, axis=0), axis=0)

    # 周囲が暗い髪（med_lum < 0.14）なのに自分だけ明るい孤立点（lum > med_lum + 0.07）を近傍色で埋める
    speckle = (med_lum < 0.14) & (lum > med_lum + 0.07)
    count = int(np.sum(speckle))
    out_rgb = np.where(speckle[:, :, None], med_rgb, rgb)
    arr[:, :, :3] = out_rgb

    dst = bpy.data.images.new(new_name, width=w, height=h, alpha=True)
    dst.colorspace_settings.name = src_img.colorspace_settings.name
    dst.pixels.foreach_set(arr.ravel())
    dst.pack()
    print(f"Despeckled {count} white hair noise pixels in {new_name} ({w}x{h})")
    return dst


def darken_back_hair_bake(head_obj, src_img):
    """耳より後ろの後頭部（y > cy + depth * 0.04）に焼き込まれた白〜灰色の背景回り込みを、
    Cycles EMIT ベイクで自然な漆黒ヘアへ完全に修正する（顔・耳・肌は一切触らない）。"""
    h_mn, h_mx = world_bounds([head_obj])
    cy = (h_mn.y + h_mx.y) * 0.5
    depth = max(h_mx.y - h_mn.y, 1e-4)
    y_start = cy + depth * 0.03
    y_full = cy + depth * 0.14

    w, h = src_img.size
    baked_img = bpy.data.images.new("Mirage_Head_BackFixed", width=w, height=h, alpha=False)

    orig_mats = list(head_obj.data.materials)
    bake_mats = []
    for mat in orig_mats:
        bm_mat = bpy.data.materials.new(name=f"__bake_back_{mat.name}")
        bm_mat.use_nodes = True
        nt = bm_mat.node_tree
        nt.nodes.clear()
        out_node = nt.nodes.new("ShaderNodeOutputMaterial")

        tex_in = nt.nodes.new("ShaderNodeTexImage")
        tex_in.image = src_img

        geom = nt.nodes.new("ShaderNodeNewGeometry")
        sep_p = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(geom.outputs["Position"], sep_p.inputs["Vector"])

        # 後頭部マスク: 耳より後ろ (y_start .. y_full) を均一に深い漆黒へ馴染ませる（白・ピンクの色ムラを完全消去）
        back_mask = nt.nodes.new("ShaderNodeMapRange")
        back_mask.clamp = True
        back_mask.inputs["From Min"].default_value = cy + depth * 0.06
        back_mask.inputs["From Max"].default_value = cy + depth * 0.18
        back_mask.inputs["To Min"].default_value = 0.0
        back_mask.inputs["To Max"].default_value = 0.98
        nt.links.new(sep_p.outputs["Y"], back_mask.inputs["Value"])

        mix_c = nt.nodes.new("ShaderNodeMix")
        mix_c.data_type = "RGBA"
        nt.links.new(back_mask.outputs["Result"], mix_c.inputs[0])
        nt.links.new(tex_in.outputs["Color"], mix_c.inputs[6])
        mix_c.inputs[7].default_value = (0.0025, 0.0028, 0.0040, 1.0)

        emit = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(mix_c.outputs[2], emit.inputs["Color"])
        nt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])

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
    print(f"Baked back-hair white patch cleanup ({w}x{h})")

    for i, mat in enumerate(orig_mats):
        head_obj.data.materials[i] = mat
    for bm_mat in bake_mats:
        bpy.data.materials.remove(bm_mat)
    return baked_img


def upgrade_body_pbr_material(body_obj):
    """TRELLIS.2 4K ボディの質感からプラスチック光沢を除去し、Tangent-Space Normal Map を生成・接続する。"""
    for mat in body_obj.data.materials:
        if not mat or not mat.use_nodes:
            continue
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        albedo_img = None
        mr_img = None
        for n in nt.nodes:
            if n.type == "TEX_IMAGE" and n.image:
                if n.image.colorspace_settings.name == "sRGB" and albedo_img is None:
                    albedo_img = n.image
                elif n.image.colorspace_settings.name == "Non-Color" and mr_img is None:
                    mr_img = n.image
        if mr_img is not None:
            # Roughness (G) を物理調整: マット布地は 0.76..0.94、革は 0.42..0.62、金属バックルのみ低ラフネス維持
            w, h = mr_img.size[:]
            px = np.array(mr_img.pixels[:], dtype=np.float32).reshape(h, w, 4)
            rough = px[:, :, 1]
            metal = px[:, :, 2]
            is_metal = metal > 0.35
            is_matte_cloth = (~is_metal) & (rough > 0.56)
            is_leather = (~is_metal) & (~is_matte_cloth)
            rough_new = rough.copy()
            rough_new[is_matte_cloth] = np.clip(0.76 + (rough[is_matte_cloth] - 0.56) * 0.40, 0.76, 0.94)
            rough_new[is_leather] = np.clip(0.42 + rough[is_leather] * 0.30, 0.42, 0.62)
            px[:, :, 1] = rough_new
            mr_img.pixels.foreach_set(px.ravel())
            mr_img.pack()

        if albedo_img is not None and not bsdf.inputs["Normal"].is_linked:
            # 4K Albedo 輝度から 2K Tangent-Space Normal Map を Sobel 合成＋微細な革・布シボを追加
            aw, ah = albedo_img.size[:]
            apx = np.array(albedo_img.pixels[:], dtype=np.float32).reshape(ah, aw, 4)
            step = max(1, aw // 2048)
            sub = apx[::step, ::step, :3]
            lum = 0.2126 * sub[:, :, 0] + 0.7152 * sub[:, :, 1] + 0.0722 * sub[:, :, 2]
            rng = np.random.default_rng(7)
            grain = rng.normal(0.0, 0.010, size=lum.shape).astype(np.float32)
            hmap = lum + grain
            gx = np.roll(hmap, -1, axis=1) - np.roll(hmap, 1, axis=1)
            gy = np.roll(hmap, -1, axis=0) - np.roll(hmap, 1, axis=0)
            strength = 2.4
            nx = -gx * strength
            ny = -gy * strength
            nz = np.ones_like(nx)
            inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
            nrgb = np.empty((hmap.shape[0], hmap.shape[1], 4), dtype=np.float32)
            nrgb[:, :, 0] = np.clip(nx * inv_len * 0.5 + 0.5, 0.0, 1.0)
            nrgb[:, :, 1] = np.clip(ny * inv_len * 0.5 + 0.5, 0.0, 1.0)
            nrgb[:, :, 2] = np.clip(nz * inv_len * 0.5 + 0.5, 0.0, 1.0)
            nrgb[:, :, 3] = 1.0
            n_img = bpy.data.images.new(
                "Mirage_Body_Normal", width=hmap.shape[1], height=hmap.shape[0], alpha=False
            )
            n_img.colorspace_settings.name = "Non-Color"
            n_img.pixels.foreach_set(nrgb.ravel())
            n_img.pack()
            tex_n = nt.nodes.new("ShaderNodeTexImage")
            tex_n.image = n_img
            nmap = nt.nodes.new("ShaderNodeNormalMap")
            nmap.inputs["Strength"].default_value = 0.52
            nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
            nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
            print(f"Upgraded {mat.name}: 4K roughness calibrated + {hmap.shape[1]}x{hmap.shape[0]} Normal Map linked")


def make_clean_opaque_pbr(obj, rough=0.88, metal=0.0):
    """glTF 2.0 書き出しで WebGL と完全一致するクリーンな不透明 Principled BSDF に整える。"""
    for mat in obj.data.materials:
        if not mat or not mat.use_nodes:
            continue
        nt = mat.node_tree
        img = None
        for n in nt.nodes:
            if n.type == "TEX_IMAGE" and n.image is not None:
                img = n.image
                break
        if img is not None:
            img = despeckle_dark_hair_texture(img)
            img = darken_back_hair_bake(obj, img)
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = metal
        if img is not None:
            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image = img
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])


def create_clean_mouth_pocket(head_obj):
    """唇の合わせ目 (dz=0.296) を bmesh で精密に水平分割し、両口角は閉じたまま中央部だけ
    内側に 2.2cm 押し出して暗い口腔ポケットを作る。
    無表情時は上下の唇エッジが完全一致しているため見た目は元の顔と 100% 同一。
    戻り値: (upper_lip_vidxs, lower_lip_vidxs, cavity_vidxs, mouth_info)
    """
    h_mn, h_mx = world_bounds([head_obj])
    cx = (h_mn.x + h_mx.x) * 0.5
    cy = (h_mn.y + h_mx.y) * 0.5
    w = max(h_mx.x - h_mn.x, 1e-4)
    depth = max(h_mx.y - h_mn.y, 1e-4)
    z0 = h_mn.z
    hh = max(h_mx.z - h_mn.z, 1e-4)

    # 実測した口の中心・唇合わせ目
    x_mouth = cx + w * 0.009
    z_seam = z0 + hh * 0.296
    half_w = w * 0.088  # 口角の内側（口角は縫い合わせたまま残す）
    y_front_max = cy - depth * 0.34

    # 口腔内部用の自然なダークボルドー系マットマテリアルを追加（真っ黒四角に見えないよう唇内側へ馴染ませる）
    cavity_mat = bpy.data.materials.new("Mirage_OralCavity_Mat")
    cavity_mat.use_nodes = True
    cbsdf = cavity_mat.node_tree.nodes["Principled BSDF"]
    cbsdf.inputs["Base Color"].default_value = (0.065, 0.018, 0.022, 1.0)
    cbsdf.inputs["Roughness"].default_value = 0.94
    cavity_mat_idx = len(head_obj.data.materials)
    head_obj.data.materials.append(cavity_mat)

    bm = bmesh.new()
    bm.from_mesh(head_obj.data)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    # 1. 口の前面バンドのポリゴンだけを水平面 z = z_seam でクリーンに切断
    mouth_faces = [
        f for f in bm.faces
        if (
            abs(f.calc_center_median().x - x_mouth) < half_w * 1.15
            and abs(f.calc_center_median().z - z_seam) < hh * 0.024
            and f.calc_center_median().y < y_front_max
        )
    ]
    geom_in = list(mouth_faces) + list({e for f in mouth_faces for e in f.edges}) + list({v for f in mouth_faces for v in f.verts})
    res = bmesh.ops.bisect_plane(
        bm,
        geom=geom_in,
        dist=1e-5,
        plane_co=Vector((x_mouth, y_front_max, z_seam)),
        plane_no=Vector((0.0, 0.0, 1.0)),
        clear_inner=False,
        clear_outer=False,
    )
    cut_edges = [
        g for g in res["geom_cut"]
        if isinstance(g, bmesh.types.BMEdge)
        and abs((g.verts[0].co.x + g.verts[1].co.x) * 0.5 - x_mouth) < half_w
        and (g.verts[0].co.y + g.verts[1].co.y) * 0.5 < y_front_max
    ]

    # 2. 口のスリットエッジをすべて上下にクリーン分割（両端の口角頂点は元の隣接面と繋がったまま残る）
    bmesh.ops.split_edges(bm, edges=cut_edges)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    # 分割後に z_seam 上で境界（link_faces == 1）になったエッジを隣接面の Z で上下ループへ確実に分類
    upper_lip_edges = []
    lower_lip_edges = []
    upper_lip_verts = set()
    lower_lip_verts = set()
    for e in bm.edges:
        if len(e.link_faces) != 1:
            continue
        mid = (e.verts[0].co + e.verts[1].co) * 0.5
        if abs(mid.z - z_seam) > 3e-4 or abs(mid.x - x_mouth) > half_w * 1.08 or mid.y > y_front_max:
            continue
        f = e.link_faces[0]
        if f.calc_center_median().z >= z_seam:
            upper_lip_edges.append(e)
            upper_lip_verts.update(e.verts)
        else:
            lower_lip_edges.append(e)
            lower_lip_verts.update(e.verts)

    # 3. 上下の唇ループをそれぞれ個別に奥 (+Y) へ 2段押し出して、上下が絶対に癒着しない暗い口腔ポケットを作る
    cavity_verts = set()
    cav_upper_bmv = set()
    cav_lower_bmv = set()

    def extrude_lip_loop(edges, tag_set):
        if not edges:
            return
        ext1 = bmesh.ops.extrude_edge_only(bm, edges=edges)
        v1 = [g for g in ext1["geom"] if isinstance(g, bmesh.types.BMVert)]
        e1 = [g for g in ext1["geom"] if isinstance(g, bmesh.types.BMEdge)]
        f1 = [g for g in ext1["geom"] if isinstance(g, bmesh.types.BMFace)]
        for v in v1:
            v.co.y += 0.0045
            cavity_verts.add(v)
            tag_set.add(v)
        for f in f1:
            f.material_index = cavity_mat_idx

        ext2 = bmesh.ops.extrude_edge_only(bm, edges=e1)
        v2 = [g for g in ext2["geom"] if isinstance(g, bmesh.types.BMVert)]
        f2 = [g for g in ext2["geom"] if isinstance(g, bmesh.types.BMFace)]
        for v in v2:
            v.co.y += 0.020
            v.co.x = x_mouth + (v.co.x - x_mouth) * 0.72
            v.co.z = z_seam + (v.co.z - z_seam) * 0.55
            cavity_verts.add(v)
            tag_set.add(v)
        for f in f2:
            f.material_index = cavity_mat_idx

    extrude_lip_loop(upper_lip_edges, cav_upper_bmv)
    extrude_lip_loop(lower_lip_edges, cav_lower_bmv)

    bm.verts.ensure_lookup_table()
    upper_vset = {v.index for v in upper_lip_verts}
    lower_vset = {v.index for v in lower_lip_verts}
    cavity_vset = {v.index for v in cavity_verts}
    cav_upper_vset = {v.index for v in cav_upper_bmv}
    cav_lower_vset = {v.index for v in cav_lower_bmv}

    bm.to_mesh(head_obj.data)
    bm.free()
    head_obj.data.update()
    print(
        f"Created clean mouth pocket: cut_edges={len(cut_edges)}, "
        f"upper_v={len(upper_vset)}, lower_v={len(lower_vset)}, cavity_v={len(cavity_vset)}"
    )
    return upper_vset, lower_vset, cavity_vset, cav_upper_vset, cav_lower_vset, (x_mouth, z_seam, y_front_max)


def create_subtle_upper_teeth(head_obj, x_mouth, z_seam):
    """開口・笑顔時だけ唇の奥から自然に覗く、控えめで清潔なマットアイボリーの上歯アーチ＋暗い口腔奥壁を作る。
    無表情時は唇の奥に完全に隠れているため一切透けない。"""
    h_mn, h_mx = world_bounds([head_obj])
    cy = (h_mn.y + h_mx.y) * 0.5
    depth = max(h_mx.y - h_mn.y, 1e-4)
    w = max(h_mx.x - h_mn.x, 1e-4)
    # 唇全体の奥側の Y を測り、左右カーブのどこからも絶対に飛び出さない安全な奥行きへ配置
    front_mouth_ys = [
        v.co.y for v in head_obj.data.vertices
        if abs(v.co.x - x_mouth) < w * 0.085 and abs(v.co.z - z_seam) < 0.010 and v.co.y < cy - depth * 0.28
    ]
    y_lip_safe = max(front_mouth_ys) if front_mouth_ys else (cy - depth * 0.40)

    bm = bmesh.new()
    segs = 14
    rad_x = 0.0135
    rad_y = 0.0085
    z_top = z_seam + 0.0058
    z_bot = z_seam - 0.0006
    y_center = y_lip_safe + 0.0050 + rad_y
    top_ring, bot_ring = [], []
    for k in range(segs + 1):
        ang = math.pi + (k / segs) * math.pi  # -Y 向き半円弧
        px = x_mouth + math.cos(ang) * rad_x
        py = y_center + math.sin(ang) * rad_y
        arc = math.sin((k / segs) * math.pi)
        top_ring.append(bm.verts.new((px, py, z_top)))
        bot_ring.append(bm.verts.new((px, py, z_bot - 0.0010 * arc)))
    for k in range(segs):
        bm.faces.new((top_ring[k], bot_ring[k], bot_ring[k + 1], top_ring[k + 1]))

    # 口腔奥の暗い裏当てプレート（開口時に背景が透けないよう歯の 1cm 奥に配置）
    b_top, b_bot = [], []
    for k in range(segs + 1):
        ang = math.pi + (k / segs) * math.pi
        px = x_mouth + math.cos(ang) * (rad_x * 1.35)
        py = y_center + 0.012 + math.sin(ang) * 0.005
        b_top.append(bm.verts.new((px, py, z_seam + 0.014)))
        b_bot.append(bm.verts.new((px, py, z_seam - 0.018)))
    for k in range(segs):
        f = bm.faces.new((b_top[k], b_bot[k], b_bot[k + 1], b_top[k + 1]))
        f.material_index = 1

    mesh = bpy.data.meshes.new("Mirage_UpperTeeth")
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    teeth_obj = bpy.data.objects.new("Mirage_UpperTeeth", mesh)
    bpy.context.scene.collection.objects.link(teeth_obj)

    tmat = bpy.data.materials.new("Mirage_UpperTeeth_Mat")
    tmat.use_nodes = True
    tbsdf = tmat.node_tree.nodes["Principled BSDF"]
    tbsdf.inputs["Base Color"].default_value = (0.74, 0.70, 0.64, 1.0)
    tbsdf.inputs["Roughness"].default_value = 0.58
    teeth_obj.data.materials.append(tmat)

    bgmat = bpy.data.materials.new("Mirage_OralBg_Mat")
    bgmat.use_nodes = True
    bgbsdf = bgmat.node_tree.nodes["Principled BSDF"]
    bgbsdf.inputs["Base Color"].default_value = (0.025, 0.007, 0.009, 1.0)
    bgbsdf.inputs["Roughness"].default_value = 0.96
    teeth_obj.data.materials.append(bgmat)

    print(f"Created recessed upper teeth + oral backing (y_lip_safe={y_lip_safe:.4f}, z_seam={z_seam:.4f})")
    return teeth_obj


def add_face_and_hair_shapekeys(head_obj, lip_info):
    """元の美しい HY3D 顔・髪を 100% 維持したまま、18 種のリアル表情・視線追従・髪揺れ BlendShape を焼き込む。
    - まばたき＆ウインク: blink / blinkL / blinkR（上まぶた肌＋まつ毛ラインが瞳の上を綺麗に閉じる）
    - 笑顔＆眉: smile / happy / browUp / browCool（下まぶたの微笑み＋口角＋自然な上歯見せ）
    - 開口リップシンク: aa / oh / ou / ih / mouthOpen（分割済み唇が実際に開いて暗い口腔と上歯を見せる）
    - カメラ視線追従: eyeLookL / eyeLookR / eyeLookU / eyeLookD（元の茶色い瞳を目の枠内で滑らかに移動）
    - 髪揺れ: hairSwayX / hairSwayZ / hairBounceY（顔・頬・顎を完全保護してボブ毛先のみ揺らす）
    """
    upper_vset, lower_vset, cavity_vset, cav_upper_vset, cav_lower_vset, (x_mouth, z_seam, y_front_max) = lip_info
    h_mn, h_mx = world_bounds([head_obj])
    cx = (h_mn.x + h_mx.x) * 0.5
    cy = (h_mn.y + h_mx.y) * 0.5
    w = max(h_mx.x - h_mn.x, 1e-4)
    depth = max(h_mx.y - h_mn.y, 1e-4)
    z0 = h_mn.z
    hh = max(h_mx.z - h_mn.z, 1e-4)

    # 実測済みの精密ランドマーク（character's Left = +x, Right = -x）
    x_eye_L = cx + w * 0.166
    z_eye_L = z0 + hh * 0.529
    x_eye_R = cx - w * 0.156
    z_eye_R = z0 + hh * 0.524
    z_eye = z_eye_L
    x_corner_L = x_mouth + w * 0.105
    x_corner_R = x_mouth - w * 0.105
    half_slit_w = w * 0.086

    head_obj.shape_key_add(name="Basis", from_mix=False)
    sk_names = [
        "blink", "blinkL", "blinkR",
        "smile", "happy",
        "aa", "oh", "ou", "ih", "mouthOpen",
        "browUp", "browCool",
        "eyeLookL", "eyeLookR", "eyeLookU", "eyeLookD",
        "hairSwayX", "hairSwayZ", "hairBounceY",
    ]
    sks = {}
    for nm in sk_names:
        sk = head_obj.shape_key_add(name=nm, from_mix=False)
        sk.value = 0.0
        sk.slider_min = -1.0 if nm.startswith("hair") else 0.0
        sk.slider_max = 1.0
        sks[nm] = sk

    # 顔・頬・顎・耳・首を 100% 固定したまま、メッシュ接続に沿った滑らかなラプラシアン平滑化で
    # ボブ毛先＆後ろ髪専用のゼロトゲ揺れウェイト hw_arr を事前計算する
    verts = head_obj.data.vertices
    n_verts = len(verts)
    hw_arr = [0.0] * n_verts
    locked = [False] * n_verts

    for i, v in enumerate(verts):
        p = v.co
        dx = p.x - cx
        dy = p.y - cy
        dz_n = (p.z - z0) / hh
        if i in cavity_vset:
            locked[i] = True
            continue
        # 頭頂〜中腹 (dz_n > 0.54) は完全ロックし、下側のボブ毛先だけ控えめに揺らす（ゴム膨張を完全防止）
        if dz_n > 0.54:
            locked[i] = True
            continue
        # 正面顔・頬・顎・首（中央部）を完全ロック
        if abs(dx) < w * 0.32 and dy < depth * 0.14:
            locked[i] = True
            continue
        # 耳付近を完全ロック
        if abs(dx) < w * 0.44 and dy < depth * 0.12 and 0.28 <= dz_n <= 0.62:
            locked[i] = True
            continue

        # 縦グラデーション: 中腹固定 (0.52) -> 毛先最大 (0.08)
        tip_t = max(0.0, min(1.0, (0.52 - dz_n) / 0.40))
        tip_w = tip_t * tip_t * (3.0 - 2.0 * tip_t)

        # ボブ毛先下部と後ろ髪下端の滑らかな空間ウェイト
        low_curtain = max(0.0, min(1.0, (0.28 - dz_n) / 0.12)) * max(0.0, min(1.0, (abs(dx) - w * 0.30) / (w * 0.08)))
        outer_side = max(0.0, min(1.0, (abs(dx) - w * 0.42) / (w * 0.08)))
        back_hair = max(0.0, min(1.0, (dy - depth * 0.10) / (depth * 0.14)))
        hw_arr[i] = tip_w * max(low_curtain, outer_side, back_hair)

    # メッシュ隣接頂点グラフで 10 回ラプラシアン平滑化（ロック領域は毎パス 0.0 固定 → トゲ・段差が絶対に出ない！）
    adj = [[] for _ in range(n_verts)]
    for e in head_obj.data.edges:
        a, b = e.vertices[0], e.vertices[1]
        adj[a].append(b)
        adj[b].append(a)
    for _ in range(10):
        nxt = list(hw_arr)
        for i in range(n_verts):
            if locked[i]:
                nxt[i] = 0.0
            elif adj[i]:
                nxt[i] = 0.45 * hw_arr[i] + 0.55 * (sum(hw_arr[nb] for nb in adj[i]) / len(adj[i]))
        hw_arr = nxt
    for i, v in enumerate(verts):
        p = v.co
        dx = p.x - cx
        dy = p.y - cy
        dz_n = (p.z - z0) / hh

        is_upper_lip = (i in upper_vset) or (i in cav_upper_vset)
        is_lower_lip = (i in lower_vset) or (i in cav_lower_vset)
        is_cavity = i in cavity_vset
        # 口の前後マスク（顔面前面のみ、耳・後頭部は 0）
        front_fac = max(0.0, min(1.0, (-dy / (depth * 0.18)) - 0.55))

        if front_fac > 0.0 or is_cavity:
            # --- 1. リアルまばたき＆ウインク (blink / blinkL / blinkR) ---
            # 上まぶたの肌＋まつ毛ラインを目の中心まで滑らかに下ろし、瞳部分は奥へわずかに引っ込めて左右対称に完全閉眼！
            for side_key, x_e, z_e, ex_w, drop_z in (
                ("blinkL", x_eye_L, z_eye_L, w * 0.068, -0.0118),
                ("blinkR", x_eye_R, z_eye_R, w * 0.076, -0.0156),
            ):
                ex = (p.x - x_e) / ex_w
                if abs(ex) < 2.4 and not is_cavity:
                    gx = math.exp(-(ex * ex))
                    ez_up = (p.z - (z_e + hh * 0.020)) / (hh * 0.027)
                    w_up = gx * math.exp(-(ez_up * ez_up)) * front_fac
                    ez_iris = (p.z - (z_e - hh * 0.004)) / (hh * 0.016)
                    w_tuck = gx * math.exp(-(ez_iris * ez_iris)) * front_fac
                    ez_lo = (p.z - (z_e - hh * 0.025)) / (hh * 0.017)
                    w_lo = gx * math.exp(-(ez_lo * ez_lo)) * front_fac

                    delta = Vector((0.0, 0.0, 0.0))
                    if w_up > 0.005:
                        delta += Vector((0.0, -0.0028 * w_up, drop_z * w_up))
                    if w_tuck > 0.005:
                        delta += Vector((0.0, +0.0046 * w_tuck, -0.0028 * w_tuck))
                    if w_lo > 0.005:
                        delta += Vector((0.0, -0.0006 * w_lo, +0.0030 * w_lo))
                    if delta.length > 1e-6:
                        sks[side_key].data[i].co = p + delta
                        sks["blink"].data[i].co = sks["blink"].data[i].co + delta

            # --- 2. リアル視線追従 (eyeLookL / eyeLookR / eyeLookU / eyeLookD) ---
            # 目の枠内（虹彩コアのみ）を滑らかにスライドし、まぶた輪郭では 0 にフェードアウト
            if not is_cavity and front_fac > 0.2:
                w_iris = 0.0
                for x_e in (x_eye_L, x_eye_R):
                    ix = (p.x - x_e) / (w * 0.036)
                    iz = (p.z - z_eye) / (hh * 0.017)
                    r2 = ix * ix + iz * iz
                    if r2 < 2.2:
                        w_iris = max(w_iris, math.exp(-r2 * 1.45))
                if w_iris > 0.01:
                    sks["eyeLookL"].data[i].co = p + Vector((+0.0032 * w_iris, 0.0, 0.0))
                    sks["eyeLookR"].data[i].co = p + Vector((-0.0032 * w_iris, 0.0, 0.0))
                    sks["eyeLookU"].data[i].co = p + Vector((0.0, 0.0, +0.0018 * w_iris))
                    sks["eyeLookD"].data[i].co = p + Vector((0.0, 0.0, -0.0018 * w_iris))

            # --- 3. 眉表情 (browUp / browCool) ---
            if not is_cavity and front_fac > 0.1:
                w_brow_up = 0.0
                w_brow_in = 0.0
                brow_sx = 0.0
                for sx, x_e in ((+1.0, x_eye_L), (-1.0, x_eye_R)):
                    bx = (p.x - x_e) / (w * 0.095)
                    bz = (p.z - (z_eye + hh * 0.072)) / (hh * 0.034)
                    g = math.exp(-(bx * bx + bz * bz))
                    if g > w_brow_up:
                        w_brow_up = g
                    bix = (p.x - (x_e - sx * w * 0.045)) / (w * 0.062)
                    biz = (p.z - (z_eye + hh * 0.066)) / (hh * 0.030)
                    gi = math.exp(-(bix * bix + biz * biz))
                    if gi > w_brow_in:
                        w_brow_in = gi
                        brow_sx = sx
                w_brow_up *= front_fac
                w_brow_in *= front_fac
                if w_brow_up > 0.01:
                    sks["browUp"].data[i].co = p + Vector((0.0, -0.0008 * w_brow_up, +0.0052 * w_brow_up))
                if w_brow_in > 0.01:
                    sks["browCool"].data[i].co = p + Vector((-brow_sx * 0.0016 * w_brow_in, -0.0006 * w_brow_in, -0.0034 * w_brow_in))

            # --- 4. 自然な笑顔 (smile: 閉口微笑み / happy: 頬＆目尻笑い＋自然な上歯見せ) ---
            mx_rel = p.x - x_mouth
            side_sign = 1.0 if mx_rel >= 0 else -1.0
            w_corner = 0.0
            for xc in (x_corner_L, x_corner_R):
                cx_d = (p.x - xc) / (w * 0.088)
                cz_d = (p.z - z_seam) / (hh * 0.052)
                w_corner = max(w_corner, math.exp(-(cx_d * cx_d + cz_d * cz_d)))
            w_corner *= (1.0 if is_cavity else front_fac)

            # 頬と下まぶたのデュシェンヌ微笑み（目が笑うと一気に人間らしくなる！）
            w_cheek = 0.0
            w_eye_smile = 0.0
            if not is_cavity:
                for x_e in (x_eye_L, x_eye_R):
                    chx = (p.x - x_e) / (w * 0.115)
                    chz = (p.z - (z_eye - hh * 0.085)) / (hh * 0.068)
                    w_cheek = max(w_cheek, math.exp(-(chx * chx + chz * chz)))
                    esx = (p.x - x_e) / (w * 0.078)
                    esz = (p.z - (z_eye - hh * 0.025)) / (hh * 0.022)
                    w_eye_smile = max(w_eye_smile, math.exp(-(esx * esx + esz * esz)))
                w_cheek *= front_fac
                w_eye_smile *= front_fac

            # smile (閉口微笑み：上品で自然な口角と優しい目元)
            d_smile = Vector((0.0, 0.0, 0.0))
            if w_corner > 0.005:
                d_smile += Vector((side_sign * 0.0032 * w_corner, +0.0040 * w_corner, +0.0066 * w_corner))
            if w_cheek > 0.005:
                d_smile += Vector((0.0, -0.0014 * w_cheek, +0.0026 * w_cheek))
            if w_eye_smile > 0.005:
                d_smile += Vector((0.0, -0.0004 * w_eye_smile, +0.0014 * w_eye_smile))
            if d_smile.length > 1e-6:
                sks["smile"].data[i].co = p + d_smile

            # --- 5. 実開口リップシンク (aa / oh / ou / ih / mouthOpen) & happy の歯見せ開口 ---
            # 唇スリットを基準に「上側 (is_upper)」と「下側 (is_lower)」を厳密に分離して綺麗に口を開く！
            is_upper_side = is_upper_lip or ((not is_lower_lip) and (p.z >= z_seam))
            is_lower_side = is_lower_lip or ((not is_upper_lip) and (p.z < z_seam))

            # 口幅に沿った開閉ウェイト（スリット両端ちょうどで滑らかに 0 になるアーモンド曲線→四角い口角を完全解消！）
            u_m = abs(mx_rel) / (half_slit_w * 0.94)
            w_mx = max(0.0, math.cos(min(u_m, 1.0) * math.pi * 0.5)) ** 2.0
            m_front = 1.0 if is_cavity else front_fac

            # 上唇・下唇それぞれの縦方向減衰（スリット両端付近の口角は必ず 0 に保って丸く自然な唇カーブにする）
            w_up_open = 0.0
            w_lo_open = 0.0
            if is_upper_side and m_front > 0.01:
                dz_u = max(0.0, p.z - z_seam) / (hh * 0.032)
                w_up_open = w_mx * math.exp(-(dz_u * dz_u)) * m_front
            if is_lower_side and m_front > 0.01:
                dz_l = max(0.0, z_seam - p.z)
                w_lo_lip = w_mx * math.exp(-((dz_l / (hh * 0.036)) ** 2))
                # 顎先は唇より下（dz_l > 0.018*hh）からのみ滑らかに追従させ、口角端を下に引っ張らない
                chin_fade = max(0.0, min(1.0, (dz_l - hh * 0.014) / (hh * 0.022)))
                w_lo_chin = chin_fade * math.exp(-((mx_rel / (w * 0.125)) ** 2)) * math.exp(-((dz_l / (hh * 0.095)) ** 2)) * 0.60
                w_lo_open = max(w_lo_lip, w_lo_chin) * m_front

            # happy: 爽やかな笑顔＋上品な歯見せ開口（目尻は優しく笑う程度に抑え、目が細くなりすぎない）
            d_happy = d_smile * 1.18
            if w_eye_smile > 0.005:
                d_happy += Vector((0.0, -0.0002 * w_eye_smile, +0.0006 * w_eye_smile))
            if w_up_open > 0.005:
                d_happy += Vector((0.0, -0.0008 * w_up_open, +0.0020 * w_up_open))
            if w_lo_open > 0.005:
                d_happy += Vector((0.0, +0.0014 * w_lo_open, -0.0048 * w_lo_open))
            if d_happy.length > 1e-6:
                sks["happy"].data[i].co = p + d_happy

            # aa / mouthOpen: 大きく自然に「あ」と開く（上唇 +2.8mm、下唇＆顎 -11.5mm）
            d_aa = Vector((0.0, 0.0, 0.0))
            if w_up_open > 0.005:
                d_aa += Vector((0.0, -0.0010 * w_up_open, +0.0028 * w_up_open))
            if w_lo_open > 0.005:
                d_aa += Vector((0.0, +0.0032 * w_lo_open, -0.0115 * w_lo_open))
            if d_aa.length > 1e-6:
                sks["aa"].data[i].co = p + d_aa
                sks["mouthOpen"].data[i].co = p + d_aa

            # oh: 縦長に丸く「お」（口角を少し内へ、顎 -9.5mm）
            d_oh = Vector((0.0, 0.0, 0.0))
            if w_up_open > 0.005:
                d_oh += Vector((0.0, -0.0022 * w_up_open, +0.0022 * w_up_open))
            if w_lo_open > 0.005:
                d_oh += Vector((0.0, +0.0018 * w_lo_open, -0.0095 * w_lo_open))
            if w_corner > 0.005:
                d_oh += Vector((-side_sign * 0.0038 * w_corner, -0.0015 * w_corner, -0.0012 * w_corner))
            if d_oh.length > 1e-6:
                sks["oh"].data[i].co = p + d_oh

            # ou: すぼめた「う」（唇を前へ、口角を内側へ、小さく開口 -6.0mm）
            d_ou = Vector((0.0, 0.0, 0.0))
            if w_up_open > 0.005:
                d_ou += Vector((0.0, -0.0035 * w_up_open, +0.0014 * w_up_open))
            if w_lo_open > 0.005:
                d_ou += Vector((0.0, -0.0022 * w_lo_open, -0.0062 * w_lo_open))
            if w_corner > 0.005:
                d_ou += Vector((-side_sign * 0.0055 * w_corner, -0.0025 * w_corner, 0.0))
            if d_ou.length > 1e-6:
                sks["ou"].data[i].co = p + d_ou

            # ih: 横に引いた「い」（口角を外へ、軽く開口 -5.2mm）
            d_ih = Vector((0.0, 0.0, 0.0))
            if w_up_open > 0.005:
                d_ih += Vector((0.0, -0.0005 * w_up_open, +0.0018 * w_up_open))
            if w_lo_open > 0.005:
                d_ih += Vector((0.0, +0.0012 * w_lo_open, -0.0052 * w_lo_open))
            if w_corner > 0.005:
                d_ih += Vector((side_sign * 0.0042 * w_corner, +0.0020 * w_corner, +0.0018 * w_corner))
            if d_ih.length > 1e-6:
                sks["ih"].data[i].co = p + d_ih

        # --- 6. ボブ毛先の自然な微揺れ（シルエットを崩さず毛先だけ 1.5cm 品良く揺れる） ---
        hw = hw_arr[i]
        if hw > 0.004:
            sks["hairSwayX"].data[i].co = p + Vector((0.015 * hw, 0.0, 0.0025 * hw))
            sks["hairSwayZ"].data[i].co = p + Vector((0.0, 0.012 * hw, 0.002 * hw))
            rad_len = math.hypot(dx, dy)
            rx = (dx / rad_len) if rad_len > 1e-4 else 0.0
            ry = (dy / rad_len) if rad_len > 1e-4 else 0.0
            sks["hairBounceY"].data[i].co = p + Vector((0.008 * rx * hw, 0.008 * ry * hw, 0.006 * hw))

    print(f"Added {len(sk_names)} anatomical expression, eye-gaze & hair-sway shape keys to Mirage_Head")


def build_mpfb_hands_and_fit_fingers(arm, body_obj, michelle_h):
    """TRELLIS.2 の一体化した水かき状の手を手首でカットし、MPFB2 の華奢な5本指女性ハンド
    （黒レザー指抜きグローブ＋肌色指先）へ差し替え、Mixamo 左右 30 本の指ボーン＆手塗りウェイトを 1:1 移植する。"""
    bpy.ops.preferences.addon_enable(module="bl_ext.user_default.mpfb")
    from bl_ext.user_default.mpfb.services.humanservice import HumanService

    # 1. Mirage_Body の手首の白い膨らみ＆水かき手を肘側 2.6cm からクリーンに除去（ギザギザ残骸ゼロ！）
    l_hand_w = arm.matrix_world @ arm.data.bones["mixamorig:LeftHand"].head_local
    r_hand_w = arm.matrix_world @ arm.data.bones["mixamorig:RightHand"].head_local
    cut_x_l = l_hand_w.x - 0.026
    cut_x_r = r_hand_w.x + 0.026
    bm = bmesh.new()
    bm.from_mesh(body_obj.data)
    bm.faces.ensure_lookup_table()
    old_hand_faces = [
        f for f in bm.faces
        if (f.calc_center_median().x > cut_x_l or f.calc_center_median().x < cut_x_r)
        and f.calc_center_median().z > 1.10
    ]
    bmesh.ops.delete(bm, geom=old_hand_faces, context="FACES")
    bm.to_mesh(body_obj.data)
    bm.free()
    body_obj.data.update()
    print(f"Trimmed old flipper hands from Mirage_Body at |x|>{cut_x_l:.3f} (deleted {len(old_hand_faces)} faces)")

    # 2. MPFB2 の華奢な東アジア系女性ベース＆標準リグ（プロ手塗り指ウェイト付き）を生成
    macro = {
        "gender": 0.0,
        "age": 0.20,
        "muscle": 0.30,
        "weight": 0.28,
        "proportions": 0.72,
        "height": 0.56,
        "race": {"african": 0.0, "asian": 0.88, "caucasian": 0.12},
    }
    raw_h = HumanService.create_human(
        mask_helpers=True,
        detailed_helpers=True,
        extra_vertex_groups=True,
        feet_on_ground=True,
        scale=0.1,
        macro_detail_dict=macro,
    )
    mpfb_rig = HumanService.add_builtin_rig(raw_h, "default", import_weights=True)
    bpy.context.view_layer.update()

    deps = bpy.context.evaluated_depsgraph_get()
    ev = raw_h.evaluated_get(deps)
    hand_mesh = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=deps)
    hand_mesh.name = "Mirage_Hands"
    hand_mesh.transform(raw_h.matrix_world)
    hands_obj = bpy.data.objects.new("Mirage_Hands", hand_mesh)
    bpy.context.scene.collection.objects.link(hands_obj)

    # raw_h の手・指頂点グループをそのまま hands_obj へコピー
    mpfb_mn, mpfb_mx = world_bounds([hands_obj])
    mpfb_h = max(mpfb_mx.z - mpfb_mn.z, 1e-4)
    hand_scale = (michelle_h / mpfb_h) * 0.96

    # MPFB2 リグから左右それぞれの手首〜指ボーンのワールド座標と基底フレームを取得
    finger_map = [
        ("finger1-1", "HandThumb1"), ("finger1-2", "HandThumb2"), ("finger1-3", "HandThumb3"),
        ("finger2-1", "HandIndex1"), ("finger2-2", "HandIndex2"), ("finger2-3", "HandIndex3"),
        ("finger3-1", "HandMiddle1"), ("finger3-2", "HandMiddle2"), ("finger3-3", "HandMiddle3"),
        ("finger4-1", "HandRing1"), ("finger4-2", "HandRing2"), ("finger4-3", "HandRing3"),
        ("finger5-1", "HandPinky1"), ("finger5-2", "HandPinky2"), ("finger5-3", "HandPinky3"),
    ]

    side_transforms = {}
    finger_world_joints = {}
    for side_mpfb, side_mix, sx, target_wrist in (
        ("L", "Left", +1.0, l_hand_w),
        ("R", "Right", -1.0, r_hand_w),
    ):
        b_wr = mpfb_rig.data.bones[f"wrist.{side_mpfb}"]
        b_idx = mpfb_rig.data.bones[f"finger2-1.{side_mpfb}"]
        b_mid = mpfb_rig.data.bones[f"finger3-1.{side_mpfb}"]
        b_pnk = mpfb_rig.data.bones[f"finger5-1.{side_mpfb}"]

        p_wr = mpfb_rig.matrix_world @ b_wr.head_local
        p_idx = mpfb_rig.matrix_world @ b_idx.head_local
        p_mid = mpfb_rig.matrix_world @ b_mid.head_local
        p_pnk = mpfb_rig.matrix_world @ b_pnk.head_local

        u_len = (p_mid - p_wr).normalized()
        u_across = (p_idx - p_pnk)
        u_across = (u_across - u_len * u_across.dot(u_len)).normalized()
        # 手の甲側法線 (+Z になるよう左右で外積順を合わせる)
        u_up = (u_across.cross(u_len) if sx > 0 else u_len.cross(u_across)).normalized()
        u_across = (u_len.cross(u_up) if sx > 0 else u_up.cross(u_len)).normalized()

        # Tポーズ目標軸: 指先 = (+sx, 0, 0), 親指側 = (0, -1, 0), 手の甲 = (0, 0, +1)
        def map_pt(p, p_wr=p_wr, u_len=u_len, u_across=u_across, u_up=u_up, sx=sx, tw=target_wrist):
            rel = p - p_wr
            lx = rel.dot(u_len) * hand_scale
            ly = rel.dot(u_across) * hand_scale
            lz = rel.dot(u_up) * hand_scale
            # 手首を 1.0cm 袖側へ重ねて隙間ゼロに接合
            return Vector((
                tw.x + sx * (lx - 0.008),
                tw.y - ly,
                tw.z + lz,
            ))

        side_transforms[side_mpfb] = (p_wr, u_len, map_pt, sx, target_wrist)
        # 各指関節の変換後ワールド座標を記録（Mixamo Edit Bones を精密配置するため）
        for mpfb_b, mix_suf in finger_map:
            b = mpfb_rig.data.bones.get(f"{mpfb_b}.{side_mpfb}")
            if b:
                h_w = map_pt(mpfb_rig.matrix_world @ b.head_local)
                t_w = map_pt(mpfb_rig.matrix_world @ b.tail_local)
                finger_world_joints[f"mixamorig:{side_mix}{mix_suf}"] = (h_w, t_w)

    # 3. 手＋手首カフ（wrist より 4.2cm 内側〜指先）以外の全身ポリゴンを削除して袖と完全に繋げる
    keep_vidxs_side = {}
    for i, v in enumerate(hands_obj.data.vertices):
        p = v.co
        for side_mpfb, (p_wr, u_len, map_pt, sx, tw) in side_transforms.items():
            # 手首からの距離と方向で左手・右手領域を厳密抽出
            rel = p - p_wr
            along = rel.dot(u_len)
            perp = (rel - u_len * along).length
            if along > -0.042 and perp < 0.088 and (p.x * sx > 0.14):
                keep_vidxs_side[i] = side_mpfb
                break

    # 頂点グループ名→Mixamo ボーン名マッピングを先に準備
    vg_to_mixamo = {}
    for side_mpfb, side_mix in (("L", "Left"), ("R", "Right")):
        vg_to_mixamo[f"lowerarm02.{side_mpfb}"] = f"mixamorig:{side_mix}ForeArm"
        vg_to_mixamo[f"lowerarm01.{side_mpfb}"] = f"mixamorig:{side_mix}ForeArm"
        vg_to_mixamo[f"wrist.{side_mpfb}"] = f"mixamorig:{side_mix}Hand"
        for k in (1, 2, 3, 4):
            vg_to_mixamo[f"metacarpal{k}.{side_mpfb}"] = f"mixamorig:{side_mix}Hand"
        for mpfb_b, mix_suf in finger_map:
            vg_to_mixamo[f"{mpfb_b}.{side_mpfb}"] = f"mixamorig:{side_mix}{mix_suf}"

    # raw_h の各頂点ウェイトを事前抽出
    raw_vg_names = [vg.name for vg in raw_h.vertex_groups]
    orig_weights = {}
    for v in raw_h.data.vertices:
        if v.index not in keep_vidxs_side:
            continue
        acc = {}
        for g in v.groups:
            mname = vg_to_mixamo.get(raw_vg_names[g.group])
            if mname and g.weight > 1e-4:
                acc[mname] = acc.get(mname, 0.0) + g.weight
        if not acc:
            side_mix = "Left" if keep_vidxs_side[v.index] == "L" else "Right"
            acc[f"mixamorig:{side_mix}Hand"] = 1.0
        tot = sum(acc.values())
        orig_weights[v.index] = {k: val / tot for k, val in acc.items()}

    # 不要ポリゴンを削除しつつ、元頂点インデックスを保持してウェイトと位置を正確に変換
    bm = bmesh.new()
    bm.from_mesh(hands_obj.data)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    idx_layer = bm.verts.layers.int.new("orig_idx")
    for v in bm.verts:
        v[idx_layer] = v.index

    del_faces = [f for f in bm.faces if not all(v.index in keep_vidxs_side for v in f.verts)]
    bmesh.ops.delete(bm, geom=del_faces, context="FACES")
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    # 両手を Mixamo Tポーズ手首座標へ精密変換し、指抜き黒レザーグローブ vs 肌色指マテリアルを割り当て
    new_v_weights = {}
    knuckle_x_rel = 0.072  # 手首から第一関節手前まで黒レザー指抜きグローブ、指先は自然な肌色
    for v in bm.verts:
        oi = v[idx_layer]
        side_mpfb = keep_vidxs_side[oi]
        _, _, map_pt, sx, tw = side_transforms[side_mpfb]
        v.co = map_pt(v.co)
        new_v_weights[v.index] = orig_weights[oi]

    # マテリアル 0: 顔と同トーンの自然な暖色ポーセリン肌、マテリアル 1: マット黒レザー指抜きグローブ
    hands_obj.data.materials.clear()
    skin_mat = bpy.data.materials.new("Mirage_HandSkin_Mat")
    skin_mat.use_nodes = True
    sbsdf = skin_mat.node_tree.nodes["Principled BSDF"]
    sbsdf.inputs["Base Color"].default_value = (0.36, 0.22, 0.175, 1.0)
    sbsdf.inputs["Roughness"].default_value = 0.80

    glove_mat = bpy.data.materials.new("Mirage_Glove_Mat")
    glove_mat.use_nodes = True
    gbsdf = glove_mat.node_tree.nodes["Principled BSDF"]
    gbsdf.inputs["Base Color"].default_value = (0.014, 0.014, 0.018, 1.0)
    gbsdf.inputs["Roughness"].default_value = 0.44

    # 解剖学的な指ボーンウェイトで各指の付け根リングに沿って綺麗に指抜き色分け（ジグザグゼロ！）
    bare_finger_keys = (
        "Thumb2", "Thumb3",
        "Index1", "Index2", "Index3",
        "Middle1", "Middle2", "Middle3",
        "Ring1", "Ring2", "Ring3",
        "Pinky1", "Pinky2", "Pinky3",
    )
    for f in bm.faces:
        fw_sum = 0.0
        for v in f.verts:
            wd = new_v_weights[v.index]
            fw_sum += sum(val for k, val in wd.items() if any(bk in k for bk in bare_finger_keys))
        fw_avg = fw_sum / max(len(f.verts), 1)
        f.material_index = 0 if fw_avg > 0.55 else 1

    bm.to_mesh(hands_obj.data)
    bm.free()
    hands_obj.data.materials.append(skin_mat)
    hands_obj.data.materials.append(glove_mat)
    for p in hands_obj.data.polygons:
        p.use_smooth = True
    hands_obj.data.update()

    # 4. Mixamo 骨格の左右 30 本の指ボーンを MPFB2 の実関節座標へ配置しつつ、
    #    Michelle.glb 元のローカル回転軸 (方向ベクトル・roll) を厳密維持してダンス時の指ねじれを完全防止
    arm_inv = arm.matrix_world.inverted()
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones
    snapped = 0
    for bname, (h_w, t_w) in finger_world_joints.items():
        b = eb.get(bname)
        if b is not None:
            orig_vec = b.tail - b.head
            orig_dir = orig_vec.normalized() if orig_vec.length > 1e-6 else Vector((1, 0, 0))
            orig_roll = b.roll
            new_head = arm_inv @ h_w
            new_len = max((arm_inv @ t_w - new_head).length, 1e-3)
            b.head = new_head
            b.tail = new_head + orig_dir * new_len
            b.roll = orig_roll
            snapped += 1
        # 指先 End ボーン (Thumb4/Index4/Middle4/Ring4/Pinky4) も先端へ追従
        if bname.endswith("3"):
            end_b = eb.get(bname[:-1] + "4")
            if end_b is not None and b is not None:
                end_dir = (b.tail - b.head).normalized()
                end_len = max((end_b.tail - end_b.head).length, 1e-3)
                end_b.head = b.tail.copy()
                end_b.tail = b.tail + end_dir * end_len
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.context.view_layer.update()

    # 5. 移植済みウェイトを hands_obj へ書き込み、Subsurf(1) で指＆グローブを滑らかにしてから arm へバインド
    for vg in list(hands_obj.vertex_groups):
        hands_obj.vertex_groups.remove(vg)
    vg_cache = {}
    for vi, wdict in new_v_weights.items():
        for bname, wval in wdict.items():
            vg = vg_cache.get(bname)
            if vg is None:
                vg = hands_obj.vertex_groups.new(name=bname)
                vg_cache[bname] = vg
            vg.add([vi], wval, "REPLACE")

    bpy.ops.object.select_all(action="DESELECT")
    hands_obj.select_set(True)
    bpy.context.view_layer.objects.active = hands_obj
    sub = hands_obj.modifiers.new("SmoothHands", "SUBSURF")
    sub.levels = 1
    sub.render_levels = 1
    bpy.ops.object.modifier_apply(modifier=sub.name)
    for p in hands_obj.data.polygons:
        p.use_smooth = True

    hands_obj.parent = arm
    hands_obj.matrix_parent_inverse = arm.matrix_world.inverted()
    am_hd = hands_obj.modifiers.new("Armature", "ARMATURE")
    am_hd.object = arm
    am_hd.use_deform_preserve_volume = True

    # 一時 MPFB オブジェクトを削除
    bpy.data.objects.remove(raw_h, do_unlink=True)
    bpy.data.objects.remove(mpfb_rig, do_unlink=True)
    print(f"Built anatomical 5-finger MPFB2 hands with fingerless leather gloves (verts={len(hands_obj.data.vertices)}, snapped_finger_bones={snapped})")
    return hands_obj


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # ============================================================
    # 1. TRELLIS.2 ボディを身長 1.70m・足元 z=0 に正規化し、首元で旧ヘッドを除去
    # ============================================================
    bpy.ops.import_scene.gltf(filepath=TRELLIS_GLB)
    trellis_meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    mn, mx = world_bounds(trellis_meshes)
    src_h = max(mx.z - mn.z, 1e-4)
    target_h = 1.70
    scale_f = target_h / src_h
    cx = (mn.x + mx.x) * 0.5
    cy = (mn.y + mx.y) * 0.5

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
    neck_ring_pts = [v.co for v in body_obj.data.vertices if abs(v.co.z - neck_cut_z) < 0.025 and abs(v.co.x) < 0.12]
    neck_cx = sum(p.x for p in neck_ring_pts) / max(len(neck_ring_pts), 1)
    neck_cy = sum(p.y for p in neck_ring_pts) / max(len(neck_ring_pts), 1)
    print(f"TRELLIS body normalized: z=[{b_mn.z:.3f}, {b_mx.z:.3f}], neck=({neck_cx:.3f}, {neck_cy:.3f}, {neck_cut_z:.3f})")

    bm = bmesh.new()
    bm.from_mesh(body_obj.data)
    bm.faces.ensure_lookup_table()
    # 水平平面で綺麗に二分カット（旧三角面削除による肩〜首元のギザギザジャギーを完全撲滅）
    bmesh.ops.bisect_plane(
        bm,
        geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
        plane_co=(0.0, 0.0, neck_cut_z),
        plane_no=(0.0, 0.0, 1.0),
        clear_outer=True,
    )
    # xatlas が UV シームごとに分断した 4,421 破片を UV ループ保持のまま完全結合（ダンス時の背中・脇腹裂けを撲滅）
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-4)
    bm.verts.ensure_lookup_table()
    # 内部に残る微小な浮遊シェル (<200頂点) を除去してメインボディのみ残す
    visited_v = set()
    tiny_verts = []
    for v in bm.verts:
        if v.index in visited_v:
            continue
        stack = [v]
        comp = []
        while stack:
            cur = stack.pop()
            if cur.index in visited_v:
                continue
            visited_v.add(cur.index)
            comp.append(cur)
            for e in cur.link_edges:
                ov = e.other_vert(cur)
                if ov.index not in visited_v:
                    stack.append(ov)
        if len(comp) < 200:
            tiny_verts.extend(comp)
    if tiny_verts:
        bmesh.ops.delete(bm, geom=tiny_verts, context="VERTS")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(body_obj.data)
    bm.free()
    body_obj.data.update()
    upgrade_body_pbr_material(body_obj)

    # ============================================================
    # 2. Hunyuan3D-2 超高精細ヘッドを読み込み・軽量化・首元フィット
    # ============================================================
    before_objs = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=HY3D_HEAD_GLB)
    new_meshes = [o for o in bpy.data.objects if o not in before_objs and o.type == "MESH"]
    head_obj = new_meshes[0]
    head_obj.name = "Mirage_Head"

    bpy.ops.object.select_all(action="DESELECT")
    head_obj.select_set(True)
    bpy.context.view_layer.objects.active = head_obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # 下端のわずかな肩フチ（高さの下 5.5%）をカットし、未結合の重複頂点を結合して穴あきを防ぐ
    h_mn, h_mx = world_bounds([head_obj])
    h_raw = h_mx.z - h_mn.z
    trim_z = h_mn.z + h_raw * 0.055
    bm = bmesh.new()
    bm.from_mesh(head_obj.data)
    bm.faces.ensure_lookup_table()
    lip_faces = [f for f in bm.faces if f.calc_center_median().z < trim_z]
    bmesh.ops.delete(bm, geom=lip_faces, context="FACES")
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bm.to_mesh(head_obj.data)
    bm.free()
    head_obj.data.update()

    # 頂点結合後に UV 境界を保持して軽量化（Web ロード軽快な 5.4 万頂点を保持）
    dec = head_obj.modifiers.new("Decimate", "DECIMATE")
    dec.decimate_type = "COLLAPSE"
    dec.ratio = 0.20
    dec.delimit = {"UV"}
    bpy.ops.object.modifier_apply(modifier=dec.name)

    # AI 生成メッシュ特有の微細な凹凸（髪のキラキラ反射の原因）を軽くスムージング
    sm = head_obj.modifiers.new("Smooth", "SMOOTH")
    sm.factor = 0.35
    sm.iterations = 2
    bpy.ops.object.modifier_apply(modifier=sm.name)

    for p in head_obj.data.polygons:
        p.use_smooth = True
    print(f"HY3D head decimated: verts={len(head_obj.data.vertices)}, polys={len(head_obj.data.polygons)}")

    # Web ステージのブルームでギラつかない自然なマット PBR に整える
    make_clean_opaque_pbr(head_obj, rough=0.86, metal=0.0)

    # 頭サイズを 1.70m モデルに対する理想的な小顔バランス（タートルネック底〜頭頂 = 0.278m）へスケール＆配置
    h_mn, h_mx = world_bounds([head_obj])
    h_cur = max(h_mx.z - h_mn.z, 1e-4)
    target_head_h = 0.278
    h_scale = target_head_h / h_cur
    # 後ろ髪に引っ張られないよう、頭全体の左右中心・前後中心をボディの首中心 (neck_cx, neck_cy) の真上に合わせる
    hn_x = (h_mn.x + h_mx.x) * 0.5
    hn_y = (h_mn.y + h_mx.y) * 0.5
    target_base_z = neck_cut_z - 0.018
    for v in head_obj.data.vertices:
        p = v.co
        v.co = Vector((
            (p.x - hn_x) * h_scale + neck_cx,
            (p.y - hn_y) * h_scale + neck_cy,
            (p.z - h_mn.z) * h_scale + target_base_z,
        ))
    head_obj.data.update()

    # 顎より下の首〜タートルネック領域（ボブ髪や顎ラインには触れず首の芯だけ）を滑らかに細く引き締めて華奢・自然な女性バランスにする
    h_mn2, h_mx2 = world_bounds([head_obj])
    h_hh2 = max(h_mx2.z - h_mn2.z, 1e-4)
    for v in head_obj.data.vertices:
        dx = v.co.x - neck_cx
        dy = v.co.y - neck_cy
        tz = (v.co.z - h_mn2.z) / h_hh2
        # 首の高さ (tz < 0.25) かつ首芯の幅 (|dx| < 0.068, dy < 0.068) のみ滑らかに細くする
        if tz < 0.25 and abs(dx) < 0.068 and abs(dy) < 0.068:
            # 縦方向は顎下 (tz=0.25) で 0、首中腹 (tz=0.08..0.16) で最大 1.0 になるコサインカーブ
            wz = math.sin(max(0.0, min(1.0, (0.25 - tz) / 0.25)) * math.pi * 0.85)
            wx = max(0.0, min(1.0, (0.068 - abs(dx)) / 0.024))
            wy = max(0.0, min(1.0, (0.068 - abs(dy)) / 0.024))
            w_slim = wz * wx * wy
            v.co.x = neck_cx + dx * (1.0 - 0.18 * w_slim)
            v.co.y = neck_cy + dy * (1.0 - 0.12 * w_slim)
    head_obj.data.update()

    # 首元の内側に黒リブ・インナーカラーを入れて頭を傾けても隙間が見えないようにする（細くした首にフィット）
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=48,
        radius=0.036,
        depth=0.045,
        location=(neck_cx, neck_cy + 0.004, neck_cut_z - 0.008),
    )
    collar = bpy.context.active_object
    collar.name = "Mirage_Collar"
    bm = bmesh.new()
    bm.from_mesh(collar.data)
    caps = [f for f in bm.faces if abs(f.normal.z) > 0.8]
    bmesh.ops.delete(bm, geom=caps, context="FACES")
    bm.to_mesh(collar.data)
    bm.free()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for p in collar.data.polygons:
        p.use_smooth = True
    cmat = bpy.data.materials.new("Mirage_Collar_Mat")
    cmat.use_nodes = True
    cbsdf = cmat.node_tree.nodes["Principled BSDF"]
    cbsdf.inputs["Base Color"].default_value = (0.018, 0.018, 0.022, 1.0)
    cbsdf.inputs["Roughness"].default_value = 0.78
    collar.data.materials.append(cmat)

    head_parts = [head_obj, collar]

    # ============================================================
    # 3. Michelle.glb の Mixamo 65 ボーンを実関節位置フィット＋Bone Heat で精密移植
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

    # Michelle の実身長に合わせて Mirage 全体を均一スケール＆Y中心を骨格中心 (+0.005) へ揃える
    s_mn, s_mx = world_bounds([src])
    michelle_h = s_mx.z - s_mn.z
    m_scale = michelle_h / target_h
    y_shift = -0.020
    for part in [body_obj] + head_parts:
        for v in part.data.vertices:
            v.co = v.co * m_scale + Vector((0.0, y_shift, 0.0))
        part.data.update()
    print(f"Matched Mirage height to Michelle: {target_h:.3f}m -> {michelle_h:.3f}m (scale={m_scale:.4f})")

    # Mirage_Body の実際の Aポーズ左右肩・肘・手首の 3D 座標をスライスから計測
    def measure_arm_landmarks(sign_x: float):
        pts = [v.co for v in body_obj.data.vertices]
        def slice_center(x_lo, x_hi, z_lo=0.72, z_hi=1.38):
            sl = [p for p in pts if x_lo <= p.x * sign_x < x_hi and z_lo <= p.z <= z_hi]
            if not sl:
                return None
            return Vector((
                sum(p.x for p in sl) / len(sl),
                sum(p.y for p in sl) / len(sl),
                (min(p.z for p in sl) + max(p.z for p in sl)) * 0.5,
            ))
        sh = Vector((sign_x * 0.145, 0.004, 1.312))
        elbow = slice_center(0.26, 0.30, 0.95, 1.25) or Vector((sign_x * 0.28, 0.0, 1.11))
        wrist = slice_center(0.38, 0.42, 0.80, 1.10) or Vector((sign_x * 0.40, -0.07, 0.94))
        u_len = max((elbow - sh).length, 0.18)
        f_len = max((wrist - elbow).length, 0.16)
        print(f"Arm landmarks ({'+' if sign_x > 0 else '-'}): sh={sh}, elbow={elbow}, wrist={wrist}, u_len={u_len:.3f}, f_len={f_len:.3f}")
        return sh, elbow, wrist, u_len, f_len

    sh_l, el_l, wr_l, ulen_l, flen_l = measure_arm_landmarks(+1.0)
    sh_r, el_r, wr_r, ulen_r, flen_r = measure_arm_landmarks(-1.0)
    u_len = (ulen_l + ulen_r) * 0.5
    f_len = (flen_l + flen_r) * 0.5
    sh_z = 1.312
    sh_y = 0.004
    sh_x = 0.145

    # Edit Mode で肩・上腕・前腕・手（＋指一式）・首・頭ボーンを Mirage_Body の実関節位置へ精密配置
    arm_inv = arm.matrix_world.inverted()
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones

    def set_bone_world(name: str, w_head: Vector, w_tail: Vector):
        b = eb.get(name)
        if b is None:
            return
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
            cur.head += l_delta
            cur.tail += l_delta
            stack.extend(cur.children)

    neck_b = eb.get("mixamorig:Neck")
    head_b = eb.get("mixamorig:Head")
    if neck_b and head_b:
        w_nk_h = Vector((0.0, 0.008, 1.355))
        w_hd_h = Vector((0.0, 0.012, 1.425))
        old_hd_w = arm.matrix_world @ head_b.head
        shift_subtree_world("mixamorig:Head", w_hd_h - old_hd_w)
        set_bone_world("mixamorig:Neck", w_nk_h, w_hd_h)

    # Michelle.glb の背骨・脚・足ボーンは tail が 100 倍（35〜45m！）に伸びており Bone Heat を破壊するため、
    # 全主要ボーンの tail を実寸（子ボーンの head または実足先）へ正規化する
    chain_pairs = [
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
    ]
    for p_name, c_name in chain_pairs:
        pb_e = eb.get(p_name)
        cb_e = eb.get(c_name)
        if pb_e and cb_e:
            pb_e.tail = cb_e.head.copy()

    # 脚の左右 X 位置も Mirage_Body の実際の脚中心 (x ≈ ±0.105) に微調整し、足先 tail を実寸 8cm に揃える
    for side, sx in (("Left", +1.0), ("Right", -1.0)):
        toe_b = eb.get(f"mixamorig:{side}ToeBase")
        if toe_b:
            w_th = arm.matrix_world @ toe_b.head
            set_bone_world(f"mixamorig:{side}ToeBase", w_th, w_th + Vector((0.0, -0.08, 0.0)))
        hand_b_fix = eb.get(f"mixamorig:{side}Hand")
        if hand_b_fix:
            w_hh = arm.matrix_world @ hand_b_fix.head
            # Hand の tail も 3.7m ではなく実寸 9cm に整える（指の head は動かさない）
            hand_b_fix.tail = arm_inv @ (w_hh + Vector((sx * 0.09, 0.0, 0.0)))

    for side, sx in (("Left", +1.0), ("Right", -1.0)):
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
    fore_after_up_l = q_up_l @ Vector((+1.0, 0.0, 0.0))
    fore_after_up_r = q_up_r @ Vector((-1.0, 0.0, 0.0))
    q_fo_l = fore_after_up_l.rotation_difference((wr_l - el_l).normalized())
    q_fo_r = fore_after_up_r.rotation_difference((wr_r - el_r).normalized())
    print(f"3D A-pose angles: LeftArm={q_up_l.angle*57.3:.1f}deg ForeArm={q_fo_l.angle*57.3:.1f}deg | RightArm={q_up_r.angle*57.3:.1f}deg ForeArm={q_fo_r.angle*57.3:.1f}deg")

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

    # Head/Neck/指ボーンのみ除外（ToeBase はブーツ先端のため変形有効のまま！）
    for b in arm_apose.data.bones:
        nm = b.name
        if any(k in nm for k in ("Head", "Neck", "Thumb", "Index", "Middle", "Ring", "Pinky", "Toe_End")):
            b.use_deform = False
        else:
            b.use_deform = True

    bm = bmesh.new()
    bm.from_mesh(body_obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(body_obj.data)
    bm.free()
    body_obj.data.update()

    for vg in list(body_obj.vertex_groups):
        body_obj.vertex_groups.remove(vg)
    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    arm_apose.select_set(True)
    bpy.context.view_layer.objects.active = arm_apose
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")

    zero_verts = sum(1 for v in body_obj.data.vertices if len(v.groups) == 0)
    print(f"Bone Heat on Mirage_Body: groups={len(body_obj.vertex_groups)}, unweighted_verts={zero_verts}")
    if zero_verts > len(body_obj.data.vertices) * 0.05:
        print("Bone Heat partial -> applying ARMATURE_ENVELOPE fallback")
        bpy.ops.object.parent_set(type="ARMATURE_ENVELOPE")

    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    bpy.ops.object.mode_set(mode="WEIGHT_PAINT")
    bpy.ops.object.vertex_group_smooth(group_select_mode="ALL", factor=0.5, repeat=3, expand=0.0)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
    bpy.ops.object.mode_set(mode="OBJECT")

    am_tmp = next((m for m in body_obj.modifiers if m.type == "ARMATURE"), None)
    if am_tmp is None:
        am_tmp = body_obj.modifiers.new("LiftToTPose", "ARMATURE")
        am_tmp.object = arm_apose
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

    # 綺麗な Tポーズへ起こした後（腕が胴体から完全に離れた状態）で、最終 Tポーズ arm に対して
    # 再度 Bone Heat を掛け直すことで、脇腹・コルセットへの腕ウェイト漏れ（万歳時の引っ張られ）を完全ゼロにする
    for b in arm.data.bones:
        nm = b.name
        # Bone Heat 安定化のため Neck は後段の襟ブレンドで割り当てる
        b.use_deform = not any(k in nm for k in ("Head", "Neck", "Thumb", "Index", "Middle", "Ring", "Pinky", "Toe_End"))
    for vg in list(body_obj.vertex_groups):
        body_obj.vertex_groups.remove(vg)
    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    # Bone Heat で漏れた未ウェイト頂点（背中の帯状パッチ原因）を最近傍ウェイト済み頂点から完全補完
    from mathutils.kdtree import KDTree
    weighted_vs = [v for v in body_obj.data.vertices if len(v.groups) > 0]
    unweighted_vs = [v for v in body_obj.data.vertices if len(v.groups) == 0]
    if unweighted_vs and weighted_vs:
        kd = KDTree(len(weighted_vs))
        for i, v in enumerate(weighted_vs):
            kd.insert(v.co, i)
        kd.balance()
        for uv in unweighted_vs:
            _, idx, _ = kd.find(uv.co)
            src_v = weighted_vs[idx]
            for g in src_v.groups:
                body_obj.vertex_groups[g.group].add([uv.index], g.weight, "REPLACE")
    zero_t = sum(1 for v in body_obj.data.vertices if len(v.groups) == 0)
    print(f"Final T-pose Bone Heat on Mirage_Body: groups={len(body_obj.vertex_groups)}, fixed_unweighted={len(unweighted_vs)}, remaining={zero_t}")
    # タートルネック襟上端 (z > 1.35) のみ Neck ボーンへ滑らかにブレンド追従させる
    neck_vg = body_obj.vertex_groups.get("mixamorig:Neck") or body_obj.vertex_groups.new(name="mixamorig:Neck")
    for v in body_obj.data.vertices:
        if v.co.z > 1.35 and abs(v.co.x) < 0.08:
            w_nk = min(0.55, (v.co.z - 1.35) / 0.075 * 0.55)
            if w_nk > 0.02:
                neck_vg.add([v.index], w_nk, "REPLACE")
    # 胴体中央 (|x| < 0.135, z < 1.28) への腕ウェイト漏れを遮断し、ダンス時の脇腹・背中引っ張りをゼロ化
    arm_vg_ids = {
        vg.index
        for vg in body_obj.vertex_groups
        if any(k in vg.name for k in ("LeftArm", "LeftForeArm", "RightArm", "RightForeArm"))
    }
    for v in body_obj.data.vertices:
        if abs(v.co.x) < 0.135 and v.co.z < 1.28:
            for g in list(v.groups):
                if g.group in arm_vg_ids:
                    body_obj.vertex_groups[g.group].remove([v.index])
    # ヘッドレス環境でも安全に全頂点のウェイト合計を 1.0 へ正規化
    for v in body_obj.data.vertices:
        gs = list(v.groups)
        total_w = sum(g.weight for g in gs)
        if total_w > 1e-6 and abs(total_w - 1.0) > 1e-4:
            for g in gs:
                body_obj.vertex_groups[g.group].add([v.index], g.weight / total_w, "REPLACE")
    # 全ボーンの use_deform を復元（Head/Neck は Mirage_Head が使う）
    for b in arm.data.bones:
        b.use_deform = True

    # 左右脚のクロスウェイト漏れを厳格に分離（膝・ブーツが反対側の脚に引っ張られて肥大化するのを完全防止）
    left_leg_ids = {vg.index for vg in body_obj.vertex_groups if any(k in vg.name for k in ("LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToe"))}
    right_leg_ids = {vg.index for vg in body_obj.vertex_groups if any(k in vg.name for k in ("RightUpLeg", "RightLeg", "RightFoot", "RightToe"))}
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

    # 脇の下より下の胴体（z < 1.24, |x| < 0.175）に漏れた Arm/ForeArm ウェイトを滑らかな縦フェードで Spine2 へ戻す
    arm_vg_ids = {vg.index for vg in body_obj.vertex_groups if any(k in vg.name for k in ("Arm", "Hand"))}
    sp2_vg = body_obj.vertex_groups.get("mixamorig:Spine2") or body_obj.vertex_groups.get("mixamorig:Spine1")
    if sp2_vg is not None:
        for v in body_obj.data.vertices:
            if abs(v.co.x) < 0.185 and v.co.z < 1.245:
                tz = max(0.0, min(1.0, (1.245 - v.co.z) / 0.065))
                tx = max(0.0, min(1.0, (0.185 - abs(v.co.x)) / 0.045))
                fade = tz * tx
                if fade > 0.01:
                    moved = 0.0
                    for g in list(v.groups):
                        if g.group in arm_vg_ids:
                            drop = g.weight * fade
                            nw = g.weight - drop
                            moved += drop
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

    am = next((m for m in body_obj.modifiers if m.type == "ARMATURE"), None)
    if am is None:
        am = body_obj.modifiers.new("Armature", "ARMATURE")
        am.object = arm
    am.use_deform_preserve_volume = True

    # 唇の合わせ目を精密スリット＆暗い口腔ポケット作成＋控えめな上歯アーチを内蔵（無表情時は元の顔と 100% 同一！）
    lip_info = create_clean_mouth_pocket(head_obj)
    teeth_obj = create_subtle_upper_teeth(head_obj, lip_info[5][0], lip_info[5][1])
    head_parts.append(teeth_obj)

    # TRELLIS.2 の水かき手を MPFB2 の華奢な5本指女性ハンド＋黒レザー指抜きグローブ＋30本指リグへ差し替え
    hands_obj = build_mpfb_hands_and_fit_fingers(arm, body_obj, michelle_h)
    head_parts.append(hands_obj)

    head_bone = next((b.name for b in arm.data.bones if b.name.endswith("Head")), "mixamorig:Head")
    neck_bone = next((b.name for b in arm.data.bones if b.name.endswith("Neck")), "mixamorig:Neck")
    spine2_bone = next((b.name for b in arm.data.bones if b.name.endswith("Spine2")), "mixamorig:Spine2")

    # Mirage_Head の首〜襟元を Spine2 -> Neck -> Head の滑らかなグラデーションウェイトにし、首が人間らしくしなるようにする
    h_mn_w, h_mx_w = world_bounds([head_obj])
    h_hh_w = max(h_mx_w.z - h_mn_w.z, 1e-4)
    for vg in list(head_obj.vertex_groups):
        head_obj.vertex_groups.remove(vg)
    vg_head = head_obj.vertex_groups.new(name=head_bone)
    vg_neck = head_obj.vertex_groups.new(name=neck_bone)
    vg_spine2 = head_obj.vertex_groups.new(name=spine2_bone)
    for v in head_obj.data.vertices:
        # 顎より下のタートルネック襟元 (t_z < 0.14) のみ Spine2/Neck へ馴染ませ、顔・顎・髪・口腔は 100% Head に固定
        t_z = (v.co.z - h_mn_w.z) / h_hh_w
        is_collar_core = abs(v.co.x - neck_cx * m_scale) < 0.058 * m_scale and t_z < 0.14
        if is_collar_core:
            u = max(0.0, min(1.0, t_z / 0.14))
            w_sp = 0.50 * (1.0 - u)
            w_nk = 0.50 * (1.0 - u)
            w_hd = u
        else:
            w_sp, w_nk, w_hd = 0.0, 0.0, 1.0
        if w_sp > 1e-4:
            vg_spine2.add([v.index], w_sp, "REPLACE")
        if w_nk > 1e-4:
            vg_neck.add([v.index], w_nk, "REPLACE")
        if w_hd > 1e-4:
            vg_head.add([v.index], w_hd, "REPLACE")
    head_obj.parent = arm
    head_obj.matrix_parent_inverse = arm.matrix_world.inverted()
    am_h = head_obj.modifiers.new("Armature", "ARMATURE")
    am_h.object = arm

    # 上歯アーチは Head 1.0 に追従
    for vg in list(teeth_obj.vertex_groups):
        teeth_obj.vertex_groups.remove(vg)
    teeth_obj.vertex_groups.new(name=head_bone).add(list(range(len(teeth_obj.data.vertices))), 1.0, "REPLACE")
    teeth_obj.parent = arm
    teeth_obj.matrix_parent_inverse = arm.matrix_world.inverted()
    am_t = teeth_obj.modifiers.new("Armature", "ARMATURE")
    am_t.object = arm

    # 内側カラー（Mirage_Collar）は胸〜首に追従させて隙間を防ぐ
    for vg in list(collar.vertex_groups):
        collar.vertex_groups.remove(vg)
    c_sp = collar.vertex_groups.new(name=spine2_bone)
    c_nk = collar.vertex_groups.new(name=neck_bone)
    c_sp.add(list(range(len(collar.data.vertices))), 0.65, "REPLACE")
    c_nk.add(list(range(len(collar.data.vertices))), 0.35, "REPLACE")
    collar.parent = arm
    collar.matrix_parent_inverse = arm.matrix_world.inverted()
    am_c = collar.modifiers.new("Armature", "ARMATURE")
    am_c.object = arm

    # 19 種の表情・視線追従・髪揺れシェイプキーを精密ベイク
    add_face_and_hair_shapekeys(head_obj, lip_info)

    # ============================================================
    # 4. .blend と .glb を書き出し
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
        export_morph_normal=False,
        export_animations=False,
        export_image_format="WEBP",
    )
    shutil.copy2(OUT_GLB_ROOT, OUT_GLB_STAGE)
    print(f"Saved: {OUT_BLEND_ROOT}")
    print(f"Saved: {OUT_GLB_ROOT} ({os.path.getsize(OUT_GLB_ROOT) / 1024 / 1024:.2f} MB)")
    print(f"Saved: {OUT_GLB_STAGE}")

    if os.environ.get("MIRAGE_SKIP_PREVIEW") == "1":
        print("MIRAGE_SKIP_PREVIEW=1 -> skipping legacy EEVEE render")
        return

    # ============================================================
    # 5. 表情 5 パターン（neutral / blink / happy / aa / look）＋全身立ち姿プレビューをレンダリング
    # ============================================================
    scene = bpy.context.scene
    scene.render.resolution_x = 800
    scene.render.resolution_y = 950
    scene.world = bpy.data.worlds.new("W") if scene.world is None else scene.world
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.04, 0.04, 0.05, 1)
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = 0.72
    scene.render.engine = "BLENDER_EEVEE"

    for i, (x, y, z, e) in enumerate([(2.2, -2.8, 2.4, 420), (-2.4, -2.0, 1.7, 220), (0.0, 2.6, 2.2, 320)]):
        ld = bpy.data.lights.new(f"L{i}", "AREA")
        ld.energy = e
        ld.size = 2.4
        lo = bpy.data.objects.new(f"L{i}", ld)
        lo.location = Vector((x, y, z))
        lo.rotation_euler = (Vector((0, 0, 1.0)) - lo.location).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)

    cam_d = bpy.data.cameras.new("C")
    cam = bpy.data.objects.new("C", cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam

    f_mn, f_mx = world_bounds([body_obj, head_obj])
    fh = f_mx.z - f_mn.z

    def clear_sk():
        for kb in head_obj.data.shape_keys.key_blocks[1:]:
            kb.value = 0.0

    cam_d.lens = 85
    cam.location = Vector((0.0, -0.78, fh * 0.90))
    cam.rotation_euler = (Vector((0.0, 0.0, fh * 0.89)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    for fname, exp_dict in [
        ("expr_neutral.png", {}),
        ("expr_blink.png", {"blink": 1.0}),
        ("expr_happy.png", {"happy": 1.0}),
        ("expr_aa.png", {"aa": 1.0}),
        ("expr_look.png", {"eyeLookL": 1.0, "smile": 0.7, "browUp": 0.4}),
        ("final_sway_test.png", {"hairSwayX": 1.0, "hairBounceY": 0.75, "smile": 0.5}),
    ]:
        clear_sk()
        for k, val in exp_dict.items():
            head_obj.data.shape_keys.key_blocks[k].value = val
        bpy.context.view_layer.update()
        scene.render.filepath = f"{ART_DIR}/{fname}"
        bpy.ops.render.render(write_still=True)

    # 新しい5本指ハンドの正面・上面クローズアップ検証
    clear_sk()
    lh_w = arm.matrix_world @ arm.pose.bones["mixamorig:LeftHand"].head
    h_ctr = Vector((lh_w.x + 0.06, lh_w.y, lh_w.z))
    cam_d.lens = 75
    for hfname, hloc in [
        ("diag_hand_fixed_front.png", h_ctr + Vector((0.0, -0.40, 0.0))),
        ("diag_hand_fixed_top.png", h_ctr + Vector((0.0, -0.04, 0.40))),
    ]:
        cam.location = hloc
        cam.rotation_euler = (h_ctr - hloc).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = f"{ART_DIR}/{hfname}"
        bpy.ops.render.render(write_still=True)

    # 自然立ち姿（優しい微笑み）
    clear_sk()
    head_obj.data.shape_keys.key_blocks["smile"].value = 0.5
    apply_world_rot_to_pose_bone(arm, "mixamorig:LeftArm", Vector((1, 0, 0)).rotation_difference(Vector((0.35, 0, -0.94)).normalized()))
    apply_world_rot_to_pose_bone(arm, "mixamorig:RightArm", Vector((-1, 0, 0)).rotation_difference(Vector((-0.35, 0, -0.94)).normalized()))
    bpy.context.view_layer.update()
    cam_d.lens = 50
    cam.location = Vector((0.0, -3.1, fh * 0.52))
    cam.rotation_euler = (Vector((0.0, 0.0, fh * 0.50)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = f"{ART_DIR}/full_idle.png"
    bpy.ops.render.render(write_still=True)
    print("FINAL HY3D EXPRESSION PREVIEWS DONE")


if __name__ == "__main__":
    build()
