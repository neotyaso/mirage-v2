"""MPFB の人体ベースに Michelle の mixamorig 骨格を載せ、GLB に書き出す。

  blender -b -P character/build_human.py

- 見た目: 肌＋ボディスーツ（面にマテリアルを割り当てる。厚みは持たせない）
- 骨格: Mixamo 互換（mixamorig 65本）なので Mixamo のクリップがそのまま刺さる
- ウェイト: Michelle のメッシュから転送（人体同士なので一番相性が良い）
"""

import bpy
from mathutils import Matrix, Vector

ROOT = "/Users/apple/mirage-v2"
SRC = f"{ROOT}/studio/public/models/mixamo/Michelle.glb"
OUT = f"{ROOT}/studio/public/models/mirage/mirage-human.glb"
BLEND = f"{ROOT}/character/mirage.blend"

bpy.ops.preferences.addon_enable(module="bl_ext.user_default.mpfb")
from bl_ext.user_default.mpfb.services.humanservice import HumanService  # noqa: E402


def make_material(name, color, rough=0.55, metallic=0.0, emission=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metallic
    if emission:
        bsdf.inputs["Emission Color"].default_value = (*color, 1)
        bsdf.inputs["Emission Strength"].default_value = emission
    return mat


bpy.ops.wm.read_factory_settings(use_empty=True)

human = HumanService.create_human(scale=0.1)
if human.data.shape_keys:
    human.shape_key_clear()
bpy.context.view_layer.objects.active = human
for m in list(human.modifiers):
    # MPFB のベースメッシュは helper 用のダミー形状（髪・スカート状の殻）を含む。
    # "Hide helpers" のマスクを適用して消してから使う。
    if m.type == "MASK":
        bpy.ops.object.modifier_apply(modifier=m.name)
    else:
        human.modifiers.remove(m)
for vg in list(human.vertex_groups):
    human.vertex_groups.remove(vg)
print("BODY verts", len(human.data.vertices))

bpy.ops.import_scene.gltf(filepath=SRC)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
src = next(o for o in bpy.data.objects if o.type == "MESH")

# Michelle.glb には SambaDance のアクションが入っていて、インポート直後はそのポーズ。
# ポーズが残ったままウェイト転送すると崩れるので、レストに戻す。
arm.animation_data_clear()
for pb in arm.pose.bones:
    pb.matrix_basis.identity()
for action in list(bpy.data.actions):
    bpy.data.actions.remove(action)
bpy.context.view_layer.update()

# Michelle のメッシュからウェイトだけ転送
bpy.ops.object.select_all(action="DESELECT")
human.select_set(True)
bpy.context.view_layer.objects.active = human
dt = human.modifiers.new("WeightTransfer", "DATA_TRANSFER")
dt.object = src
dt.use_vert_data = True
dt.data_types_verts = {"VGROUP_WEIGHTS"}
dt.vert_mapping = "POLYINTERP_NEAREST"
dt.layers_vgroup_select_src = "ALL"
bpy.ops.object.datalayout_transfer(modifier=dt.name)
bpy.ops.object.modifier_apply(modifier=dt.name)
print("WEIGHTED", sum(1 for v in human.data.vertices if v.groups), "/", len(human.data.vertices))

# Michelle のメッシュは不要
bpy.data.objects.remove(src, do_unlink=True)

# マテリアル: 肌 / スーツ / アクセント
skin = make_material("skin", (0.60, 0.42, 0.33), rough=0.62)
suit = make_material("suit", (0.035, 0.038, 0.055), rough=0.38, metallic=0.35)
accent = make_material("accent", (0.10, 0.92, 0.86), rough=0.3, emission=3.0)
human.data.materials.clear()
for m in (skin, suit, accent):
    human.data.materials.append(m)

z_min = min(v.co.z for v in human.data.vertices)
z_max = max(v.co.z for v in human.data.vertices)
height = z_max - z_min
head_line = z_min + 0.88 * height
foot_line = z_min + 0.055 * height

for poly in human.data.polygons:
    z = sum(human.data.vertices[i].co.z for i in poly.vertices) / len(poly.vertices)
    poly.material_index = 0 if (z > head_line or z < foot_line) else 1

# 胸に細い発光ライン（前面のみ）
for poly in human.data.polygons:
    c = poly.center
    h = c.z - z_min
    if 0.705 * height < h < 0.725 * height and abs(c.x) < 0.09 and c.y < -0.04:
        poly.material_index = 2

# 目（発光）: 顔がのっぺりしないように、Head ボーンに載る球を足す
head_verts = [v.co for v in human.data.vertices if v.co.z > head_line]
if head_verts:
    hz_min = min(v.z for v in head_verts)
    hz_max = max(v.z for v in head_verts)
    hy_min = min(v.y for v in head_verts)
    eye_z = hz_max - 0.45 * (hz_max - hz_min)
    eye_y = hy_min + 0.22 * (max(v.y for v in head_verts) - hy_min)
    for sx in (-1, 1):
        x = sx * 0.033
        # 顔の表面をレイで探して、そのすぐ内側に眼球を置く（頭の中に埋まらないように）
        hit, loc, _normal, _idx = human.ray_cast(Vector((x, -2.0, eye_z)), Vector((0, 1, 0)))
        eye_y = (loc.y + 0.006) if hit else eye_y
        bpy.ops.mesh.primitive_uv_sphere_add(
            segments=16, ring_count=8, radius=0.014,
            location=(x, eye_y, eye_z),
        )
        eye = bpy.context.active_object
        eye.name = f"eye_{'l' if sx < 0 else 'r'}"
        eye.data.materials.append(accent)
        vg = eye.vertex_groups.new(name="mixamorig:Head")
        vg.add(range(len(eye.data.vertices)), 1.0, "REPLACE")
        bpy.ops.object.select_all(action="DESELECT")
        eye.select_set(True)
        human.select_set(True)
        bpy.context.view_layer.objects.active = human
        bpy.ops.object.join()

bpy.ops.object.select_all(action="DESELECT")
human.select_set(True)
bpy.context.view_layer.objects.active = human
try:
    bpy.ops.object.shade_smooth_by_angle(angle=1.0)
except Exception:
    for poly in human.data.polygons:
        poly.use_smooth = True

# 骨格へ装着（ワールド変換は維持）
human.parent = arm
human.matrix_parent_inverse = arm.matrix_world.inverted()
mod = human.modifiers.new("Armature", "ARMATURE")
mod.object = arm

bpy.ops.wm.save_as_mainfile(filepath=BLEND)

bpy.ops.object.select_all(action="DESELECT")
arm.select_set(True)
human.select_set(True)
bpy.context.view_layer.objects.active = arm
bpy.ops.export_scene.gltf(
    filepath=OUT,
    export_format="GLB",
    use_selection=True,
    export_animations=False,
    export_skins=True,
    export_apply=False,
    export_yup=True,
)
print("EXPORTED", OUT, "verts", len(human.data.vertices), "polys", len(human.data.polygons))
