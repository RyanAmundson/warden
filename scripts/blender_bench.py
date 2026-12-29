"""Shared Blender helpers for the Warden key art: colours, materials, key geometry and lights.

One CSS pixel of the hanging key in web/app/views/key.js is 0.01 Blender units. The key's plane is
X right and Y up, so a drawing point (x, y) sits at (x, -y).
"""
import math

import bpy

S = 0.01
BOW_WIDTH, BOW_HEIGHT = 96, 104
HOLE_X, HOLE_Y, HOLE_R = 48, 17, 9
BLADE_WIDTH, BLADE_LENGTH = 36, 206
CAPS = ["#C2378B", "#2F6FD6", "#F0B323", "#6A3FB5", "#1A8F86", "#A9AFAE"]
BRASS, NICKEL = "#C9A04A", "#B4BAB8"


def linear(hex_color):
    def channel(text):
        c = int(text, 16) / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return tuple(channel(hex_color[i:i + 2]) for i in (1, 3, 5)) + (1.0,)


def use_gpu(scene):
    preferences = bpy.context.preferences.addons["cycles"].preferences
    try:
        preferences.compute_device_type = "METAL"
    except TypeError:
        return
    preferences.get_devices()
    for device in preferences.devices:
        device.use = True
    scene.cycles.device = "GPU"


def reset(samples=96):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    use_gpu(scene)
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    return scene


def sky(scene, stops, strength=1.0):
    """Light the scene with a vertical gradient, so metal has a horizon to reflect."""
    scene.world = bpy.data.worlds.new("bench")
    scene.world.use_nodes = True
    tree = scene.world.node_tree
    coord, split, ramp = (tree.nodes.new(t) for t in ("ShaderNodeTexCoord", "ShaderNodeSeparateXYZ", "ShaderNodeValToRGB"))
    background = next(n for n in tree.nodes if n.type == "BACKGROUND")
    background.inputs["Strength"].default_value = strength
    tree.links.new(coord.outputs["Generated"], split.inputs[0])
    half = tree.nodes.new("ShaderNodeMath")
    half.operation = "MULTIPLY_ADD"
    half.inputs[1].default_value = half.inputs[2].default_value = 0.5
    tree.links.new(split.outputs["Y"], half.inputs[0])
    tree.links.new(half.outputs[0], ramp.inputs[0])
    tree.links.new(ramp.outputs[0], background.inputs[0])
    elements = ramp.color_ramp.elements
    while len(elements) < len(stops):
        elements.new(0.5)
    for element, (position, value) in zip(elements, stops):
        element.position = position
        element.color = (value, value * 0.99, value * 0.95, 1)


def material(name, color, metallic, roughness, coat=0.0, brushed=False):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = linear(color)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Coat Weight"].default_value = coat
    if brushed:
        brush(mat.node_tree, bsdf)
    return mat


def brush(tree, bsdf):
    mapping, noise, bump = (tree.nodes.new(t) for t in ("ShaderNodeMapping", "ShaderNodeTexNoise", "ShaderNodeBump"))
    tree.links.new(tree.nodes.new("ShaderNodeTexCoord").outputs["Object"], mapping.inputs[0])
    mapping.inputs["Scale"].default_value = (90, 3, 1)
    noise.inputs["Scale"].default_value = 5
    bump.inputs["Strength"].default_value = 0.06
    tree.links.new(mapping.outputs[0], noise.inputs[0])
    tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    tree.links.new(bump.outputs[0], bsdf.inputs["Normal"])


def arc(cx, cy, r, start, steps=12):
    return [(cx + r * math.cos(math.radians(start + 90 * i / steps)), cy - r * math.sin(math.radians(start + 90 * i / steps))) for i in range(steps + 1)]


def shield(x, y, w, h, top, bottom):
    """A rounded outline with its own radius for the top and the bottom corners, y down."""
    return (arc(x + w - top, y + top, top, 0) + arc(x + top, y + top, top, 90)
            + arc(x + bottom, y + h - bottom, bottom, 180) + arc(x + w - bottom, y + h - bottom, bottom, 270))


def circle(cx, cy, r, steps=48):
    return [(cx + r * math.cos(2 * math.pi * i / steps), cy + r * math.sin(2 * math.pi * i / steps)) for i in range(steps)]


def plate(loops, depth, bevel, mat, z=0.0, parent=None, origin=(0, 0)):
    curve = bpy.data.curves.new("plate", "CURVE")
    curve.dimensions, curve.fill_mode = "2D", "BOTH"
    curve.extrude, curve.bevel_depth, curve.bevel_resolution = depth * S, bevel * S, 4
    for points in loops:
        spline = curve.splines.new("POLY")
        spline.points.add(len(points) - 1)
        for point, (px, py) in zip(spline.points, points):
            point.co = ((px - origin[0]) * S, -(py - origin[1]) * S, 0, 1)
        spline.use_cyclic_u = True
    obj = bpy.data.objects.new("plate", curve)
    obj.data.materials.append(mat)
    obj.location.z = z * S
    obj.parent = parent
    bpy.context.scene.collection.objects.link(obj)
    return obj


def bow_plates(brass, cap, **place):
    """A brass bow in a rubber cap, with the hole the loop passes through and a collar for the blade."""
    plate([shield(1.5, 1.5, 93, 95, 40, 24), circle(HOLE_X, HOLE_Y, HOLE_R)], 3, 1.4, brass, **place)
    plate([shield(26, 91, 44, 11, 3, 3)], 4, 1.4, brass, **place)
    plate([shield(5, 5, 86, 88, 36.5, 20.5), circle(HOLE_X, HOLE_Y, HOLE_R + 3)], 2.4, 1.8, cap, z=3, **place)


def blade_plates(brass, groove, top, cuts=(), **place):
    """A brass blade that hangs down from top, with optional bitting on its right edge."""
    left, right, end = 30, 66, top + BLADE_LENGTH
    edge = [(right, top)] + list(cuts) + [(right, end - 16), (HOLE_X + 5, end - 1), (HOLE_X - 5, end - 1), (left, end - 16), (left, top)]
    plate([edge], 2.2, 0.9, brass, **place)
    plate([[(37, top), (41, top), (41, end - 26), (39, end - 23), (37, end - 26)]], 0.1, 0.3, groove, z=3.05, **place)


def lamp(name, location, target, energy, size, color=(1, 1, 1)):
    data = bpy.data.lights.new(name, "AREA")
    data.energy, data.size, data.color = energy, size, color
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    obj.visible_camera = False
    direction = [t - l for t, l in zip(target, location)]
    from mathutils import Vector
    obj.rotation_euler = Vector(direction).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(obj)
    return obj
