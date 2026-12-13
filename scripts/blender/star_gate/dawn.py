"""The sky beyond the aperture. The light on the crescent points at the sunrise."""
from math import cos, radians, sin, tau

import bmesh
import bpy

from plasma import light_card, transparent_only, vector_math
from stage import glowing, group, key, material, math_node, mesh, node, put, ramp

BLACK = (0., 0., 0.)


def crescent():
    mat = material("Eos • gas and ice")
    t = mat.node_tree
    normal = node(t, "NewGeometry", -1760, 230).outputs["Normal"]
    light = node(t, "VectorMath", -1520, 240)
    light.operation = "DOT_PRODUCT"
    light.inputs[1].default_value = (-.684, -.28, -.674)
    t.links.new(normal, light.inputs[0])
    lit = math_node(t, 'ADD', light.outputs[1], .25, -1270, 238)
    color = ramp(t, lit, [
        (0, (.002, .004, .013)), (.12, (.015, .017, .055)), (.26, (.041, .066, .16)),
        (.38, (.093, .17, .31)), (.66, (.47, .42, .67)), (.88, (.93, .74, .69)),
    ], -908, 200)
    # Moisture bands parallel to the equator and fine turbulence above them.
    coords = node(t, 'TexCoord', -1780, -414).outputs["Generated"]
    latitude = node(t, 'VectorMath', -1540, -371)
    latitude.operation = 'MULTIPLY'
    latitude.inputs[1].default_value = (1., 1., 18.)
    t.links.new(coords, latitude.inputs[0])
    noise = node(t, 'TexNoise', -1300, -392, Vector=latitude.outputs[0],
                 Scale=4.9, Distortion=.23, Detail=5., Roughness=.61)
    belts = math_node(t, 'MULTIPLY', noise.outputs[0], 1.57, -1074, -412)
    layer = node(t, 'LayerWeight', -1020, -151, Blend=.42)
    b = math_node(t, 'POWER', layer.outputs['Facing'], 8., -728, -210)
    rim = math_node(t, 'MULTIPLY', b, 7., -515, -210)
    intensity = math_node(t, 'ADD', rim, belts, -285, 0)
    return glowing(mat, color, intensity)


def rings(collection, planet):
    mat = material("Eos • ring plane")
    t = mat.node_tree
    vector = node(t, "TexCoord", -1400, 80).outputs['Object']
    radial = vector_math(t, "LENGTH", vector, None, -1130, 80)
    u = math_node(t, 'DIVIDE', radial, 4.15, -908, 80)
    wave = math_node(t, 'MULTIPLY', radial, 123., -970, -196)
    bands = math_node(t, 'SINE', wave, 0, -759, -196)
    gaps = math_node(t, 'MULTIPLY', bands, .32, -524, -196)
    power = math_node(t, 'ADD', gaps, 1, -311, -196)
    curve = ramp(t, u, [
        (.53, BLACK), (.59, (.014, .028, .072)), (.61, (.056, .087, .153)),
        (.64, (.15, .21, .295)), (.67, (.09, .089, .125)), (.684, BLACK),
        (.69, BLACK), (.705, (.17, .17, .26)), (.78, (.32, .29, .41)),
        (.83, (.15, .15, .226)), (.84, BLACK), (.859, BLACK), (.862, (.21, .17, .26)),
        (.89, (.03, .024, .063)), (.96, (.088, .09, .16)), (1, BLACK),
    ], -596, 167)
    glowing(mat, curve, power, True)
    vertices = []
    faces = []
    n = 384
    for i in range(n):
        a = i*tau/n
        for d in (2.16, 4.15):
            vertices.append((d*cos(a), d*sin(a), 0))
        faces.append((2*i, 2*i+1, (2*i+3) % (2*n), (2*i+2) % (2*n)))
    disc = mesh(collection, "Eos / equatorial rings", vertices, faces, mat, planet)
    transparent_only(disc)


def build(dolly):
    collection = group("07  /  Eos • outer orbit")
    data = bpy.data.meshes.new("Eos / crescent")
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=128, v_segments=64, radius=1.94)
    bm.to_mesh(data)
    bm.free()
    for polygon in data.polygons:
        polygon.use_smooth = True
    planet = put(collection, "Eos", data)
    key(planet, 'location', [(1, (4.6, 1.4, -39.4)), (110, (4.6, 1.4, -39.4)),
                             (147, (9.24, 4.13, -39.4)), (240, (9.98, 4.64, -39.4))])
    planet.rotation_euler = (radians(78), 0, radians(23))
    data.materials.append(crescent())
    transparent_only(planet)
    rings(collection, planet)
    for obj in (planet, *planet.children):
        key(obj, "hide_render", [(1, True), (100, False)])

    # A hot core rises over the blue limb. Keep the thin lens streak separate
    # from the much broader light scattered through the atmosphere.
    sunrise = put(collection, "Sunrise")
    key(sunrise, "location", [(1, (-92, -16, -236)), (134, (-92, -20, -236)),
                              (165, (-87, -25.9, -236)), (196, (-85, -24.6, -236)),
                              (240, (-82, -20.5, -236))])
    turn = [(1, 0.), (142, 0.), (170, .36), (200, 1.22), (240, .85)]
    light_card(collection, "Morning / diffraction", 96., .009, 1, turn, [
        (0, (7., 5., 4.)), (.06, (1., .72, .4)), (.28, (.08, .096, .16)),
        (.83, (.007, .017, .035)), (1., BLACK),
    ], sunrise)
    light_card(collection, "Morning / scattering", 65., .97, 0, turn, [
        (0., (25., 16., 9.)), (.022, (12., 6., 2.)), (.033, (1.62, .8, .45)), (.12, (.57, .25, .11)),
        (.28, (.12, .06, .092)), (.57, (.018, .032, .082)), (1, BLACK),
    ], sunrise)
    # Gentle lens veiling around the signet gives it separation on dark stars.
    light_card(collection, "Aurora / reflection", 4.1, .86, -1.26, [
        (1, 0.), (36, .052), (54, .32), (130, .21), (166, 1.16), (193, .66), (240, .38),
    ], [(0, (.018, .056, .23)), (.38, (.012, .033, .145)),
        (.65, (.018, .016, .073)), (1, BLACK)], dolly)
