"""Render the dashboard's hanging key art with Blender and write web/app/views/art.js.

Run: /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/render-keys.py -- <repository root>
"""
import base64
import os
import sys
import tempfile

import bpy

ROOT = sys.argv[sys.argv.index("--") + 1]
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from blender_bench import (BLADE_LENGTH, BLADE_WIDTH, BOW_HEIGHT, BOW_WIDTH, BRASS, CAPS, S, blade_plates, bow_plates, circle, lamp, material, plate, reset, sky)

DENSITY = 3
PEG_SIZE = 64
STOPS = [(0.0, 0.04), (0.3, 0.12), (0.47, 0.62), (0.56, 0.98), (1.0, 0.75)]


def bench(x0, y0, x1, y1):
    scene = reset()
    scene.render.film_transparent = True
    sky(scene, STOPS)
    data = bpy.data.cameras.new("camera")
    data.type, data.ortho_scale = "ORTHO", max(x1 - x0, y1 - y0) * S
    camera = bpy.data.objects.new("camera", data)
    camera.location = ((x0 + x1) / 2 * S, -(y0 + y1) / 2 * S, 5)
    scene.collection.objects.link(camera)
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = (x1 - x0) * DENSITY, (y1 - y0) * DENSITY
    lamp("key light", (-0.6, 0.9, 2.2), (0.48, -0.5, 0), 34, 1.1)
    return scene


def render(scene, name):
    path = os.path.join(OUT, f"{name}.png")
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return path


def bow(color):
    scene = bench(0, 0, BOW_WIDTH, BOW_HEIGHT)
    bow_plates(material("brass", BRASS, 1.0, 0.3), material("cap", color, 0.0, 0.42, 0.35))
    return render(scene, f"bow-{color[1:].lower()}")


def blade():
    scene = bench(30, 0, 30 + BLADE_WIDTH, BLADE_LENGTH)
    blade_plates(material("brass", BRASS, 1.0, 0.34, brushed=True), material("groove", "#8F6E28", 1.0, 0.5), top=0)
    return render(scene, "blade")


def peg():
    scene = bench(0, 0, PEG_SIZE, PEG_SIZE)
    brass = material("brass", BRASS, 1.0, 0.24)
    middle = PEG_SIZE / 2
    plate([circle(middle, middle, 27, 96)], 2, 3, brass)
    plate([circle(middle, middle, 11, 96)], 14, 3, brass, z=12)
    return render(scene, "peg")


def to_webp(path):
    image = bpy.data.images.load(path)
    settings = bpy.context.scene.render.image_settings
    settings.file_format, settings.color_mode, settings.quality = "WEBP", "RGBA", 84
    target = path[:-4] + ".webp"
    image.save_render(target, scene=bpy.context.scene)
    with open(target, "rb") as handle:
        return "data:image/webp;base64," + base64.b64encode(handle.read()).decode()


OUT = tempfile.mkdtemp(prefix="warden-key-art-")
blade_uri = to_webp(blade())
peg_uri = to_webp(peg())
bows = ", ".join(f'"{color}": "{to_webp(bow(color))}"' for color in CAPS)
with open(os.path.join(ROOT, "web/app/views/art.js"), "w") as handle:
    handle.write(f'export const BLADE = "{blade_uri}";\nexport const BLADE_LENGTH = {BLADE_LENGTH};\nexport const BOWS = {{ {bows} }};\nexport const PEG = "{peg_uri}";\n')
print("art written; renders in", OUT)
