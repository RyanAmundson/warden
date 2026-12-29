"""Animate and render the dashboard's splash: a key loop dropped onto a peg, its keys swinging to rest.

Run: /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/render-splash.py -- <repository root> <frames directory> [frame ...]
Name frames to render only those as stills. scripts/render-splash.sh renders every frame and encodes web/media/.
"""
import math
import os
import sys

import bpy

ROOT, OUT, *STILLS = sys.argv[sys.argv.index("--") + 1:]
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from blender_bench import BRASS, CAPS, HOLE_X, HOLE_Y, NICKEL, blade_plates, bow_plates, lamp, material, plate, reset, shield, sky

FPS, SECONDS = 60, 2.4
RADIUS, TUBE, YAW = 1.62, 0.042, math.radians(24)
PEG = 2.3
CATCH = 0.36
SWING = 1.02
DEPTHS = [0, 4, 10, 16, 22]
KEYS = [
    {"color": CAPS[4], "at": -46, "swing": 20, "period": 0.74, "runs": [1, 1, 2, 1, 1, 3, 1, 1, 1, 2, 1, 1, 1, 1, 2, 1]},
    {"color": CAPS[0], "at": -23, "swing": -25, "period": 0.68, "runs": [1, 2, 1, 1, 1, 1, 4, 3, 1, 1, 2, 1, 1, 1, 1, 1]},
    {"color": CAPS[3], "at": 0, "swing": 17, "period": 0.79, "runs": [2, 1, 1, 3, 1, 1, 1, 2, 2, 1, 1, 1, 4, 1, 1, 1]},
    {"color": CAPS[1], "at": 23, "swing": -21, "period": 0.71, "runs": [1, 1, 1, 2, 3, 1, 1, 1, 1, 1, 1, 2, 1, 1, 3, 1]},
    {"color": CAPS[2], "at": 46, "swing": 26, "period": 0.65, "runs": [1, 3, 1, 1, 2, 1, 1, 1, 1, 4, 1, 1, 2, 1, 1, 1]},
]


def bitting(runs, top):
    points = []
    for slot, depth in enumerate(runs):
        y, x = top + 10 + slot * 11, 66 - DEPTHS[depth]
        points += [(66, y), (x, y + 3), (x, y + 8), (66, y + 11)]
    return points


def settle(t, period, decay=1.9):
    """A damped swing that starts with the jolt of the catch and is still by the last frame."""
    tau = max(0.0, t - CATCH)
    rest = 1 - min(1.0, max(0.0, (t - SECONDS + 0.7) / 0.6)) ** 2
    return math.exp(-decay * tau) * math.sin(2 * math.pi * tau / period) * rest


def drop(t):
    if t < CATCH:
        return 6.4 * (1 - (t / CATCH) ** 2)
    tau = t - CATCH
    return 0.13 * math.exp(-7 * tau) * abs(math.sin(math.pi * tau / 0.17))


def wall():
    enamel = material("enamel", "#0F3E2F", 0.0, 0.75)
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, -1.25))
    bpy.context.active_object.data.materials.append(enamel)


def turned(name, radius, z0, z1, mat, bevel=0.03):
    bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=z1 - z0, vertices=96, location=(0, PEG - radius - TUBE if name != "flange" else PEG - 0.13 - TUBE, (z0 + z1) / 2))
    obj = bpy.context.active_object
    obj.name = name
    obj.data.materials.append(mat)
    modifier = obj.modifiers.new("bevel", "BEVEL")
    modifier.width, modifier.segments = bevel, 4
    bpy.ops.object.shade_smooth_by_angle()


def build():
    brass = material("brass", BRASS, 1.0, 0.26)
    blade = material("blade", BRASS, 1.0, 0.32, brushed=True)
    groove = material("groove", "#8F6E28", 1.0, 0.5)
    label = material("label", "#F5F6F3", 0.0, 0.6)
    wall()
    turned("flange", 0.34, -1.25, -1.12, brass)
    turned("peg", 0.13, -1.2, 0.34, brass)
    bpy.ops.mesh.primitive_torus_add(major_radius=RADIUS, minor_radius=TUBE, major_segments=256, minor_segments=32)
    loop = bpy.context.active_object
    loop.rotation_mode = "YXZ"
    loop.data.materials.append(material("nickel", NICKEL, 1.0, 0.16))
    bpy.ops.object.shade_smooth()
    hung = []
    for key in KEYS:
        pivot = bpy.data.objects.new("key", None)
        bpy.context.scene.collection.objects.link(pivot)
        place = {"parent": pivot, "origin": (HOLE_X, HOLE_Y - 5)}
        cap = material(key["color"], key["color"], 0.0, 0.36, 0.5)
        bow_plates(brass, cap, **place)
        plate([shield(10, 35, 76, 51, 6, 11)], 0.3, 0.6, label, z=7.2, **place)
        blade_plates(blade, groove, top=96, cuts=bitting(key["runs"], 96), **place)
        hung.append((pivot, key))
    return loop, hung


def pose(t, loop, hung):
    """Hang the loop from the peg, turn it about the peg, and let every key swing from its own point on the loop."""
    top, turn = PEG + drop(t), math.radians(8) * settle(t, SWING, 1.6)
    centre = (RADIUS * math.sin(turn), top - RADIUS * math.cos(turn))
    loop.location = (centre[0], centre[1], 0)
    loop.rotation_euler = (0, YAW, turn)
    for pivot, key in hung:
        around = math.radians(key["at"]) + turn
        x, y = RADIUS * math.sin(around), -RADIUS * math.cos(around)
        pivot.location = (centre[0] + x * math.cos(YAW), centre[1] + y, -x * math.sin(YAW))
        lean = math.radians(key["at"] * 0.36 + key["swing"] * settle(t, key["period"]))
        twist = math.radians(-6 + 0.55 * key["swing"] * settle(t, key["period"] * 1.37))
        pivot.rotation_euler = (0, twist, lean)


def shoot(scene):
    data = bpy.data.cameras.new("camera")
    data.lens, data.sensor_width = 62, 36
    camera = bpy.data.objects.new("camera", data)
    camera.location = (0, -1.2, 23.2)
    scene.collection.objects.link(camera)
    scene.camera = camera
    lamp("key light", (-4.2, 4.6, 6.0), (0, -0.4, 0), 620, 1.6, (1.0, 0.95, 0.86))
    lamp("fill", (5.5, -1.5, 5.0), (0, -0.5, 0), 90, 4, (0.8, 0.93, 1.0))
    lamp("card", (0, 3.0, 16.0), (0, -0.6, 0), 420, 7, (1.0, 0.97, 0.92))
    lamp("rim", (3.0, 5.2, 1.2), (0, -0.4, 0), 120, 1.0, (0.92, 1.0, 0.97))


scene = reset(samples=48)
sky(scene, [(0.0, 0.03), (0.3, 0.09), (0.47, 0.5), (0.56, 0.9), (1.0, 0.7)], 0.34)
scene.render.resolution_x, scene.render.resolution_y = 1600, 1000
scene.render.fps, scene.frame_start, scene.frame_end = FPS, 0, round(FPS * SECONDS) - 1
scene.render.use_motion_blur, scene.render.motion_blur_shutter = True, 0.5
scene.render.use_persistent_data = True
loop, hung = build()
shoot(scene)
for frame in range(scene.frame_start - 1, scene.frame_end + 2):
    pose(max(0.0, frame / FPS), loop, hung)
    for obj in [loop] + [pivot for pivot, _ in hung]:
        obj.keyframe_insert("location", frame=frame)
        obj.keyframe_insert("rotation_euler", frame=frame)
os.makedirs(OUT, exist_ok=True)
for frame in [int(f) for f in STILLS] or range(scene.frame_start, scene.frame_end + 1):
    scene.frame_set(frame)
    scene.render.filepath = os.path.join(OUT, f"{frame:04d}.png")
    bpy.ops.render.render(write_still=True)
