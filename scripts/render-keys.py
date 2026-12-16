"""Render the dashboard's key and ring art with Blender and write web/app/views/art.js.

Run: /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/render-keys.py -- <repository root>
Units: one SVG pixel of the key drawing in web/app/views/key.js is 0.01 Blender units.
"""
import base64
import math
import os
import sys
import tempfile

import bpy

ROOT = sys.argv[sys.argv.index("--") + 1]
S = 0.01
DENSITY = 3
CAPS = ["#C2378B", "#2F6FD6", "#F0B323", "#6A3FB5", "#1A8F86", "#A9AFAE"]
BRASS, NICKEL = "#C29A3F", "#9FA6A4"
BLADE_LENGTH = 200


def linear(hex_color):
    def channel(text):
        c = int(text, 16) / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return tuple(channel(hex_color[i:i + 2]) for i in (1, 3, 5)) + (1.0,)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 64
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.world = bpy.data.worlds.new("bench")
    scene.world.use_nodes = True
    tree = scene.world.node_tree
    coord, split, ramp = (tree.nodes.new(t) for t in ("ShaderNodeTexCoord", "ShaderNodeSeparateXYZ", "ShaderNodeValToRGB"))
    background = next(n for n in tree.nodes if n.type == "BACKGROUND")
    tree.links.new(coord.outputs["Generated"], split.inputs[0])
    tree.links.new(split.outputs["Z"], ramp.inputs[0])
    tree.links.new(ramp.outputs[0], background.inputs[0])
    stops = ramp.color_ramp.elements
    stops[0].color, stops[1].color = (0.015, 0.016, 0.015, 1), (0.95, 0.94, 0.9, 1)
    stops.new(0.5).color = (0.12, 0.12, 0.11, 1)
    return scene


def frame(scene, x0, y0, x1, y1):
    data = bpy.data.cameras.new("camera")
    data.type, data.ortho_scale = "ORTHO", max(x1 - x0, y1 - y0) * S
    camera = bpy.data.objects.new("camera", data)
    camera.location = ((x0 + x1) / 2 * S, -(y0 + y1) / 2 * S, 5)
    scene.collection.objects.link(camera)
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = round((x1 - x0) * DENSITY), round((y1 - y0) * DENSITY)


def lamp(location, energy, size):
    data = bpy.data.lights.new("lamp", "AREA")
    data.energy, data.size = energy, size
    obj = bpy.data.objects.new("lamp", data)
    obj.location = location
    obj.rotation_euler = (math.radians(-25), math.radians(-25), 0)
    bpy.context.scene.collection.objects.link(obj)


def material(color, metallic, roughness, coat=0.0):
    mat = bpy.data.materials.new(color)
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = linear(color)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Coat Weight"].default_value = coat
    if metallic:
        brush(mat.node_tree, bsdf)
    return mat


def brush(tree, bsdf):
    mapping, noise, bump = (tree.nodes.new(t) for t in ("ShaderNodeMapping", "ShaderNodeTexNoise", "ShaderNodeBump"))
    tree.links.new(tree.nodes.new("ShaderNodeTexCoord").outputs["Object"], mapping.inputs[0])
    mapping.inputs["Scale"].default_value = (2, 220, 1)
    noise.inputs["Scale"].default_value = 6
    bump.inputs["Strength"].default_value = 0.08
    tree.links.new(mapping.outputs[0], noise.inputs[0])
    tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    tree.links.new(bump.outputs[0], bsdf.inputs["Normal"])


def rounded(x, y, w, h, r, steps=8):
    corners = [(x + w - r, y + h - r, 0), (x + r, y + h - r, 90), (x + r, y + r, 180), (x + w - r, y + r, 270)]
    return [(cx + r * math.cos(math.radians(a + 90 * i / steps)), cy + r * math.sin(math.radians(a + 90 * i / steps)))
            for cx, cy, a in corners for i in range(steps + 1)]


def circle(cx, cy, r, steps=36):
    return [(cx + r * math.cos(2 * math.pi * i / steps), cy + r * math.sin(2 * math.pi * i / steps)) for i in range(steps)]


def plate(loops, depth, bevel, mat, z=0.0):
    curve = bpy.data.curves.new("plate", "CURVE")
    curve.dimensions, curve.fill_mode = "2D", "BOTH"
    curve.extrude, curve.bevel_depth, curve.bevel_resolution = depth * S, bevel * S, 3
    for points in loops:
        spline = curve.splines.new("POLY")
        spline.points.add(len(points) - 1)
        for point, (px, py) in zip(spline.points, points):
            point.co = (px * S, -py * S, 0, 1)
        spline.use_cyclic_u = True
    obj = bpy.data.objects.new("plate", curve)
    obj.data.materials.append(mat)
    obj.location.z = z * S
    bpy.context.scene.collection.objects.link(obj)


def render(scene, name):
    path = os.path.join(OUT, f"{name}.png")
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return path


def blade():
    scene = reset()
    frame(scene, 0, 0, BLADE_LENGTH, 42)
    brass = material(BRASS, 1.0, 0.32)
    end = BLADE_LENGTH - 10
    plate([[(-30, 10), (end, 10), (BLADE_LENGTH - 1, 21), (end, 32), (-30, 32)]], 2.2, 0.9, brass)
    plate([[(-30, 19.6), (end - 8, 19.6), (end - 6, 21), (end - 8, 22.4), (-30, 22.4)]], 0.1, 0.25, material("#9C7A2E", 1.0, 0.5), 3.0)
    lamp((0.4, 0.5, 0.8), 5, 1.2)
    return render(scene, "blade")


def bow(color):
    scene = reset()
    frame(scene, 0, 0, 50, 42)
    brass = material(BRASS, 1.0, 0.3)
    hole = circle(14, 21, 5)
    plate([rounded(1, 3, 44, 36, 11), hole], 3, 1.2, brass)
    plate([rounded(40, 7, 9, 28, 3)], 3.4, 1, brass)
    plate([rounded(4.5, 6.5, 37, 29, 8), circle(14, 21, 7.5)], 1.4, 0.8, material(color, 0.0, 0.38, 0.6), 2.2)
    lamp((0.05, 0.25, 0.6), 2.4, 0.5)
    return render(scene, f"bow-{color[1:].lower()}")


def link():
    scene = reset()
    frame(scene, -6, -10, 6, 10)
    bpy.ops.mesh.primitive_torus_add(major_radius=0.075, minor_radius=0.019, major_segments=64, minor_segments=16)
    ring = bpy.context.active_object
    ring.scale = (0.55, 1.0, 1.0)
    ring.rotation_euler = (math.radians(-8), math.radians(14), 0)
    ring.data.materials.append(material(NICKEL, 1.0, 0.22))
    bpy.ops.object.shade_smooth()
    lamp((0.05, 0.15, 0.5), 1.4, 0.3)
    return render(scene, "link")


def rod():
    scene = reset()
    frame(scene, 0, -2, 64, 2)
    bpy.ops.mesh.primitive_cylinder_add(radius=0.017, depth=2, vertices=64, location=(0.32, 0, 0), rotation=(0, math.radians(90), 0))
    bpy.context.active_object.data.materials.append(material(NICKEL, 1.0, 0.2))
    bpy.ops.object.shade_smooth()
    lamp((0.32, 0.4, 0.6), 3, 1)
    return render(scene, "rod")


def to_webp(path):
    image = bpy.data.images.load(path)
    scene = bpy.context.scene
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.quality = 82
    target = path[:-4] + ".webp"
    image.save_render(target, scene=scene)
    with open(target, "rb") as handle:
        return "data:image/webp;base64," + base64.b64encode(handle.read()).decode()


def write_module(art):
    bows = ", ".join(f'"{color}": "{uri}"' for color, uri in art["bows"].items())
    lines = [f'export const BLADE = "{art["blade"]}";', f"export const BLADE_LENGTH = {BLADE_LENGTH};",
             f"export const BOWS = {{ {bows} }};", f'export const LINK = "{art["link"]}";', f'export const ROD = "{art["rod"]}";']
    with open(os.path.join(ROOT, "web/app/views/art.js"), "w") as handle:
        handle.write("\n".join(lines) + "\n")


OUT = tempfile.mkdtemp(prefix="warden-key-art-")
art = {"blade": to_webp(blade()), "bows": {color: to_webp(bow(color)) for color in CAPS}, "link": to_webp(link()), "rod": to_webp(rod())}
write_module(art)
print("art written; renders in", OUT)
