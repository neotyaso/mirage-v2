"""mirage.blend のプレビューをレンダリングする（形とウェイトの確認用）。

  blender -b -P character/render_preview.py -- [pose]

pose を付けると腕を下ろした姿勢も描く（ウェイトの破綻チェック）。
"""

import bpy
import math
import sys

BLEND = "/Users/apple/mirage-v2/character/mirage.blend"
bpy.ops.wm.open_mainfile(filepath=BLEND)

scene = bpy.context.scene
scene.render.resolution_x = 700
scene.render.resolution_y = 900
scene.render.film_transparent = False
scene.world = bpy.data.worlds.new("W") if scene.world is None else scene.world
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.02, 0.02, 0.03, 1)
scene.world.node_tree.nodes["Background"].inputs[1].default_value = 0.4

try:
    scene.render.engine = "BLENDER_EEVEE"
except Exception:
    scene.render.engine = "BLENDER_WORKBENCH"

def add_light(name, loc, energy, size=3.0):
    data = bpy.data.lights.new(name, "AREA")
    data.energy = energy
    data.size = size
    obj = bpy.data.objects.new(name, data)
    obj.location = loc
    bpy.context.scene.collection.objects.link(obj)
    # 原点方向へ
    direction = -obj.location.normalized() if obj.location.length else obj.location
    return obj

import mathutils

for i, (x, y, z, e) in enumerate([(2.4, -3.0, 2.6, 400), (-2.8, -2.2, 1.8, 180), (0, 3.0, 2.2, 220)]):
    add_light(f"L{i}", mathutils.Vector((x, y, z)), e)

cam_data = bpy.data.cameras.new("Cam")
cam_data.lens = 55
cam = bpy.data.objects.new("Cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam

import mathutils

def look_at(obj, target):
    d = target - obj.location
    obj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

target = mathutils.Vector((0, 0, 0.9))

# 正面
cam.location = mathutils.Vector((0, -3.1, 1.0))
look_at(cam, target)
scene.render.filepath = "/tmp/preview-front.png"
bpy.ops.render.render(write_still=True)

# 斜め
cam.location = mathutils.Vector((2.2, -2.4, 1.2))
look_at(cam, target)
scene.render.filepath = "/tmp/preview-side.png"
bpy.ops.render.render(write_still=True)

# 腕を下ろした姿勢（ウェイト確認）
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
if "--pose" in sys.argv:
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    for name, angle in (("mixamorig:LeftArm", -0.9), ("mixamorig:RightArm", 0.9)):
        pb = arm.pose.bones.get(name)
        if pb:
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = (0, 0, angle)
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.context.view_layer.update()
    cam.location = mathutils.Vector((0, -3.1, 1.0))
    look_at(cam, target)
    scene.render.filepath = "/tmp/preview-posed.png"
    bpy.ops.render.render(write_still=True)

print("RENDER DONE")
