"""Bake a pleated swatch for VEIL. Run from the repository root with
blender -b --factory-startup --python-exit-code 1 -P studio/scripts/bakeVeilCloth.py

One texel per vertex. Retarget the swatch to the art-directed curtain cuts
in the vertex shader, preserving the top rail, the fan and the opening.
"""
import math
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Vector
import numpy as np


COLS, ROWS = 48, 80
FPS, WARMUP, BLEND = 24, 72, 36
ACROSS, DOWN = 16, 12
FRAMES = ACROSS * DOWN
OUTPUT = Path(__file__).resolve().parents[1] / "public/textures/veil/sail.vat"


def make_cloth():
    # Coordinates in metres. In Blender the warp runs down -Z, wind blows
    # towards -Y and the transverse threads follow the X axis.
    v, u = np.mgrid[0:1:complex(ROWS), 0:1:complex(COLS)]
    phase = 2 * np.pi * (u * 3.4 + .12 * v)
    x = 2.18 * (u - .5)
    y = .086 * np.sin(phase) + .023 * np.sin(2.4 * phase + 3 * v)
    z = 3.84 - 4.02 * v + .09 * (u - .5)
    vertices = np.stack([x, y, z], axis=-1).reshape(-1, 3)
    faces = [(i, i + COLS, i + COLS + 1, i + 1)
             for i in range(COLS * (ROWS - 1)) if i % COLS != COLS - 1]
    mesh = bpy.data.meshes.new("Organza")
    mesh.from_pydata(vertices.tolist(), [], faces)
    mesh.update()
    swatch = bpy.data.objects.new("Right sail", mesh)
    bpy.context.collection.objects.link(swatch)
    pins = swatch.vertex_groups.new(name="Rail")
    pins.add(list(range(COLS)), 1., "REPLACE")
    cloth = swatch.modifiers.new("Silk", "CLOTH")
    cloth.settings.vertex_group_mass = pins.name
    settings = cloth.settings
    settings.quality = 7
    settings.mass = .075
    settings.tension_stiffness = 42
    settings.compression_stiffness = 29
    settings.shear_stiffness = 12
    settings.bending_stiffness = .055
    settings.bending_damping = .25
    settings.air_damping = 2.6
    cloth.collision_settings.use_self_collision = True
    cloth.collision_settings.self_distance_min = .007
    cloth.collision_settings.use_collision = True
    cloth.collision_settings.distance_min = .008
    cloth.collision_settings.collision_quality = 3
    return swatch, cloth, vertices.reshape(ROWS, COLS, 3)


def simulate(end):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = FPS
    scene.frame_end = end
    bpy.ops.mesh.primitive_plane_add(size=30, location=(0, 0, -.12))
    apron = bpy.context.object
    apron.modifiers.new("Deck", "COLLISION")
    apron.collision.thickness_outer = .009
    apron.collision.cloth_friction = 3
    bpy.ops.object.effector_add(type="WIND", location=(1.5, 4, 2))
    fan = bpy.context.object
    swatch, cloth, rest = make_cloth()
    cloth.point_cache.frame_end = end
    points = np.empty_like(rest, dtype=np.float32)
    sequence = []
    for frame in range(1, end + 1):
        t = frame / FPS
        direction = Vector((-.52 + .44 * math.sin(1.93*t), -1., .18 + .32 * math.sin(2.43*t)))
        fan.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
        fan.field.strength = 260 + 238 * math.sin(1.56*t) + 48 * math.sin(4.5*t)
        scene.frame_set(frame)
        mesh = swatch.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        mesh.vertices.foreach_get("co", points.ravel())
        if not np.isfinite(points).all() or abs(points).max() > 10:
            raise ValueError(f"Unstable cloth at frame {frame}")
        if frame % 24 == 0 or frame == end:
            centre = points[ROWS // 2, COLS // 2]
            print(f"{frame}/{end} centre {centre.round(3)} hem z {points[..., 2].min():.3f}", flush=True)
        if frame > WARMUP:
            sequence.append(points.copy())
    return rest, np.array(sequence)


def encode(rest, sequence):
    # Start after the overlap. At the end we are exactly one frame before
    # the first sample, with zero crossfade slope at each end.
    poses = sequence[BLEND:].copy()
    w = np.linspace(0., 1., BLEND)[:, None, None, None]
    w = w**3 * (10 - 15*w + 6*w*w)
    poses[-BLEND:] += w * (sequence[:BLEND] - poses[-BLEND:])
    # Remove the long-term lean of the strip, not the individual folds.
    # Keep each frame in the same coordinate system, including the seam.
    delta = poses - rest
    delta -= delta.mean(axis=(0, 2), keepdims=True)
    delta = delta[..., [0, 2, 1]] * [1., 1., -1.]
    peak = np.max(abs(delta), axis=(0, 1, 2))
    if np.any(peak < .005) or np.any(peak > 4):
        raise ValueError(f"Check displacement {peak}")
    print("peak (m)", peak, "rms", np.sqrt((delta**2).mean(axis=(0, 1, 2))))
    rgba = np.empty((*delta.shape[:3], 4), dtype=np.uint8)
    rgba[..., :3] = np.round(128 + 127 * delta / peak)
    # Compression across the weft is a useful approximation of occlusion
    # in the interior of each fold. Alpha is a data channel.
    transverse = np.gradient(poses[..., 0], axis=2) / np.gradient(rest[..., 0], axis=1)
    rgba[..., 3] = np.round(255 * np.clip(1. - transverse, 0., 1.))
    atlas = rgba.reshape(DOWN, ACROSS, ROWS, COLS, 4).transpose(0, 2, 1, 3, 4)
    header = struct.pack("<4s5H2x3f", b"VSL1", COLS, ROWS, ACROSS, DOWN, FPS, *peak)
    return header + atlas.tobytes()


if __name__ == "__main__":
    probe = "--" in sys.argv and "--probe" in sys.argv[sys.argv.index("--")+1:]
    rest, sequence = simulate(96 if probe else WARMUP + BLEND + FRAMES)
    if not probe:
        data = encode(rest, sequence)
        OUTPUT.write_bytes(data)
        print(f"Wrote {OUTPUT} ({len(data):,} bytes)")
