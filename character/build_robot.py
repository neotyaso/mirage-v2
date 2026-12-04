"""MIRAGE のキャラクター（ロボット）を生成する。

方針:
- 骨格は Michelle.glb の mixamorig（65ボーン）をそのまま使う。
  自作リグにすると Mixamo のクリップがリターゲットなしで刺さらないため。
- メッシュはプリミティブを組み合わせたロボット。各パーツを1本のボーンに
  ウェイト1で割り当てる（剛体）。関節は球で埋めるので破綻しない。
- 座標はアーマチュアのローカル空間（cm、Y=上、+Z=前）。

  blender -b -P character/build_robot.py
"""

import bpy
import bmesh
from mathutils import Matrix, Vector

ROOT = "/Users/apple/mirage-v2"
SRC = f"{ROOT}/studio/public/models/mixamo/Michelle.glb"
OUT = f"{ROOT}/studio/public/models/mirage/mirage.glb"
BLEND = f"{ROOT}/character/mirage-robot.blend"

BODY = (0.035, 0.035, 0.05, 1)
DARK = (0.015, 0.015, 0.02, 1)
CYAN = (0.11, 0.9, 0.84, 1)
PINK = (1.0, 0.18, 0.55, 1)


def material(name, color, emission=0.0, metallic=0.2, rough=0.6):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = rough
    if emission:
        bsdf.inputs["Emission Color"].default_value = color
        bsdf.inputs["Emission Strength"].default_value = emission
    return mat


def new_mesh(name):
    me = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def segment_matrix(head, tail):
    """head→tail を向き、長さを持つ行列。"""
    head, tail = Vector(head), Vector(tail)
    d = tail - head
    length = max(d.length, 1e-6)
    quat = d.normalized().to_track_quat("Z", "Y")
    return Matrix.Translation((head + tail) / 2) @ quat.to_matrix().to_4x4(), length


def part(name, bone, mat, build):
    """1パーツ＝1オブジェクト。頂点はすべて bone にウェイト1。"""
    # Blender のインポート直後のボーン名は `mixamorig:Hips`。グループ名が違うと
    # アーマチュアに紐付かず、Tポーズのまま固まる。
    if ":" not in bone:
        bone = "mixamorig:" + bone.replace("mixamorig", "")
    obj = new_mesh(name)
    bm = bmesh.new()
    build(bm)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.materials.append(mat)
    vg = obj.vertex_groups.new(name=bone)
    vg.add(range(len(obj.data.vertices)), 1.0, "REPLACE")
    return obj


def capsule(bm, head, tail, r1, r2=None):
    mat, length = segment_matrix(head, tail)
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=20,
        radius1=r1, radius2=r2 or r1, depth=length, matrix=mat,
    )
    bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=12, radius=r1, matrix=Matrix.Translation(head))
    bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=12, radius=r2 or r1, matrix=Matrix.Translation(tail))


def ball(bm, center, r):
    bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=12, radius=r, matrix=Matrix.Translation(center))


def box(bm, center, size):
    mat = Matrix.Translation(center) @ Matrix.Diagonal(Vector((size[0], size[1], size[2], 1)))
    bmesh.ops.create_cube(bm, size=1, matrix=mat)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=SRC)

    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    for o in [o for o in bpy.data.objects if o.type == "MESH"]:
        bpy.data.objects.remove(o, do_unlink=True)

    h = {b.name.replace("mixamorig:", ""): b.head_local for b in arm.data.bones}

    body = material("mirage_body", BODY, metallic=0.35, rough=0.45)
    dark = material("mirage_dark", DARK, metallic=0.5, rough=0.35)
    cyan = material("mirage_cyan", CYAN, emission=2.2, metallic=0.0, rough=0.3)
    pink = material("mirage_pink", PINK, emission=2.2, metallic=0.0, rough=0.3)

    parts = []

    # 胴
    parts.append(part("pelvis", "mixamorigHips", body,
                      lambda bm: box(bm, (0, 98, 0), (26, 18, 19))))
    parts.append(part("abdomen", "mixamorigSpine", dark,
                      lambda bm: box(bm, (0, 110, 0), (22, 14, 16))))
    parts.append(part("chest", "mixamorigSpine1", body,
                      lambda bm: box(bm, (0, 122, 0), (28, 16, 19))))
    parts.append(part("collar", "mixamorigSpine2", dark,
                      lambda bm: box(bm, (0, 129.5, 0), (32, 8, 19))))
    parts.append(part("chest_glow", "mixamorigSpine1", cyan,
                      lambda bm: box(bm, (0, 118.5, 9.8), (20, 2.4, 1.6))))
    parts.append(part("core", "mixamorigSpine", pink,
                      lambda bm: box(bm, (0, 106, 9.2), (9, 9, 1.6))))

    # 首・頭
    parts.append(part("neck", "mixamorigNeck", dark,
                      lambda bm: capsule(bm, (0, 131, 0), (0, 136.5, 0), 4.4, 4.0)))
    parts.append(part("head", "mixamorigHead", body,
                      lambda bm: ball(bm, (0, 146.2, 0), 9.6)))
    parts.append(part("visor", "mixamorigHead", cyan,
                      lambda bm: box(bm, (0, 147.2, 7.2), (13.4, 3.4, 3.2))))
    parts.append(part("ear_l", "mixamorigHead", pink,
                      lambda bm: ball(bm, (9.2, 146.2, 0), 2.0)))
    parts.append(part("ear_r", "mixamorigHead", pink,
                      lambda bm: ball(bm, (-9.2, 146.2, 0), 2.0)))

    # 腕（左右）
    for side, sign in (("Left", 1), ("Right", -1)):
        arm_h = h[f"{side}Arm"]
        fore = h[f"{side}ForeArm"]
        hand = h[f"{side}Hand"]
        end = Vector((sign * 78, hand.y, hand.z - 1))
        parts.append(part(f"shoulder_{side}", f"mixamorig{side}Arm", dark,
                          lambda bm, p=arm_h: ball(bm, p, 5.6)))
        parts.append(part(f"upperarm_{side}", f"mixamorig{side}Arm", body,
                          lambda bm, a=arm_h, b=fore: capsule(bm, a, b, 4.6, 4.0)))
        parts.append(part(f"elbow_{side}", f"mixamorig{side}ForeArm", dark,
                          lambda bm, p=fore: ball(bm, p, 4.4)))
        parts.append(part(f"forearm_{side}", f"mixamorig{side}ForeArm", body,
                          lambda bm, a=fore, b=hand: capsule(bm, a, b, 4.0, 3.4)))
        parts.append(part(f"hand_{side}", f"mixamorig{side}Hand", dark,
                          lambda bm, a=hand, b=end: capsule(bm, a, b, 3.6, 3.0)))

    # 脚（左右）
    for side, sign in (("Left", 1), ("Right", -1)):
        hip = h[f"{side}UpLeg"]
        knee = h[f"{side}Leg"]
        ankle = h[f"{side}Foot"]
        toe = h[f"{side}ToeBase"]
        parts.append(part(f"hip_{side}", f"mixamorig{side}UpLeg", dark,
                          lambda bm, p=hip: ball(bm, p, 6.4)))
        parts.append(part(f"thigh_{side}", f"mixamorig{side}UpLeg", body,
                          lambda bm, a=hip, b=knee: capsule(bm, a, b, 6.2, 5.0)))
        parts.append(part(f"knee_{side}", f"mixamorig{side}Leg", dark,
                          lambda bm, p=knee: ball(bm, p, 5.2)))
        parts.append(part(f"shin_{side}", f"mixamorig{side}Leg", body,
                          lambda bm, a=knee, b=ankle: capsule(bm, a, b, 5.0, 4.2)))
        foot_center = (ankle + toe) / 2
        parts.append(part(f"foot_{side}", f"mixamorig{side}Foot", dark,
                          lambda bm, c=foot_center: box(bm, (c.x, c.y + 1.5, c.z + 3), (11, 7, 24))))
        parts.append(part(f"toe_{side}", f"mixamorig{side}ToeBase", pink,
                          lambda bm, c=toe: box(bm, (c.x, c.y, c.z + 6), (10.4, 4, 6))))

    # まとめる
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    mesh = bpy.context.active_object
    mesh.name = "MirageBody"
    mesh.data.name = "MirageBody"

    mod = mesh.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    mesh.parent = arm
    mesh.matrix_parent_inverse = Matrix.Identity(4)

    try:
        bpy.ops.object.shade_smooth_by_angle(angle=0.7)
    except Exception:
        for poly in mesh.data.polygons:
            poly.use_smooth = True

    bpy.ops.wm.save_as_mainfile(filepath=BLEND)

    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    mesh.select_set(True)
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
    print("EXPORTED", OUT, "verts", len(mesh.data.vertices), "groups", len(mesh.vertex_groups))


main()
