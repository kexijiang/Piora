"""Solid π inlay from the three cubic paths of desktop/build/piora-icon.svg."""
from math import atan2, cos, pi, radians, sin
from pathlib import Path
import re
import xml.etree.ElementTree as ET

import bpy
from mathutils import Vector

from plasma import diffraction
from stage import ICE, WHITE, alloy, finish, group, key, lamp, material, math_node, mesh, node, put, ramp, resize

ICON = Path(__file__).resolve().parents[3] / 'desktop' / 'build' / 'piora-icon.svg'
MM = .00415


def read_paths():
    paths = ET.parse(ICON).findall("{*}path")
    stroke = next(p for p in paths if p.get('stroke') == 'url(#pi)')
    curves = []
    for path in stroke.get('d').split("M")[1:]:
        values = [float(s) for s in re.findall(r"-?[\d.]+", path)]
        curves.append([Vector(xy) for xy in zip(values[::2], values[1::2])])
    assert len(curves) == 3 and all(len(c) == 4 for c in curves)
    return curves, float(stroke.get('stroke-width'))/2


def offset(curve, t, radius):
    a, b, c, d = curve
    s = 1-t
    center = a*(s**3) + b*(3*s*s*t) + c*(3*s*t*t) + d*(t**3)
    tangent = (b-a)*(s*s) + (c-b)*(2*s*t) + (d-c)*(t*t)
    return center + Vector((tangent.y, -tangent.x)).normalized()*radius


def contour(paths, half):
    """Intersect each leg with the underside of the arch to avoid seams.
    Each profile has identical topology, so the bevel loops join cleanly.
    """
    arch, left, right = paths
    points = []

    def join(leg, side):
        # x is monotone along the arch and y is monotone down each leg.
        u, v = .5, .05
        for _ in range(9):
            dx, dy = offset(leg, v, side*half) - offset(arch, u, -half)
            u += dx/(840 - 1800*(u-.5)**2)
            v -= dy/510
        return u, v

    def run(path, a, b, radius, n=32):
        for i in range(n):
            points.append(offset(path, a+(b-a)*i/n, radius))

    def cap(path, end=1):
        c = path[3 if end else 0]
        normal = offset(path, end, half if end else -half) - c
        angle = atan2(normal.y, normal.x)
        for i in range(32):
            theta = angle + pi*i/32
            points.append(c + half*Vector((cos(theta), sin(theta))))

    run(arch, 0, 1, half, 70)
    cap(arch)
    t = 1
    for leg in (right, left):
        a, b = join(leg, 1)
        run(arch, t, a, -half, 16)
        run(leg, b, 1, half, 40)
        cap(leg)
        t, b = join(leg, -1)
        run(leg, 1, b, -half, 40)
    run(arch, t, 0, -half, 16)
    cap(arch, 0)
    return [((p.x-518)*MM, (537-p.y)*MM) for p in points]


def nacre():
    face = material("Opal • fired ceramic")
    t = face.node_tree
    coords = node(t, "TexCoord", -1090, 170)
    axis = node(t, "VectorMath", -870, 160)
    axis.operation = "DOT_PRODUCT"
    t.links.new(coords.outputs["Generated"], axis.inputs[0])
    axis.inputs[1].default_value = (.48, -.52, 0)
    projection = math_node(t, 'ADD', axis.outputs[1], .52, -660, 130)
    color = ramp(t, projection, [
        (0, (1., .54, .145)), (.22, (1., .85, .77)), (.45, (.63, .27, 1.)),
        (.70, (.23, .046, 1.)), (.87, (.024, .52, 1.)), (1, (.13, 1., 1.)),
    ], -402, 144)
    # A moving strip of reflected light sweeps the inlay during the coast.
    pos = node(t, 'Value', -680, -162)
    key(pos.outputs[0], 'default_value', [(1, -.5), (67, -.5), (100, 1.43),
                                          (155, 1.43), (194, -.5), (240, -.5)])
    d = math_node(t, 'SUBTRACT', projection, pos.outputs[0], -470, -219)
    a = math_node(t, 'ABSOLUTE', d, 0., -239, -219)
    glint = ramp(t, a, [(0, (4.,)*3), (.064, (.74,)*3), (.22, (.0,)*3)], 0, -219)
    surface = node(t, "BsdfPrincipled", 580, 110, **{
        'Metallic': .88, 'Base Color': color, 'Roughness': .234, 'Coat Weight': .21,
        'Coat Roughness': .123, 'Emission Color': color,
    })
    level = node(t, 'Value', 67, 24)
    key(level.outputs[0], 'default_value', [
        (1, 0.), (28, .03), (37, .24), (48, 2.6), (65, 1.07), (118, 1.27), (160, 1.66), (240, 1.33),
    ])
    power = math_node(t, 'ADD', level.outputs[0], glint, 350, -11)
    t.links.new(power, surface.inputs["Emission Strength"])
    return finish(face, surface, 912)


def monogram(collection, parent):
    paths, radius = read_paths()
    rim = alloy("Signet / mirrored edge", (.62, .72, .88), .11, .96)
    dark = alloy("Signet / black steel", (.068, .092, .128), .19, .86)
    strip = lamp("Signet / xenon", ICE, [(1, 1), (27, 9), (41, 16), (61, 3), (140, 4.3), (240, 3)])
    inlay = nacre()
    # Bevels are extruded from the original stroke, not from a substitute font.
    loops = [(radius-4, -.193, dark), (radius, -.159, rim), (radius, -.079, dark),
             (radius-1, -.070, rim), (radius-1, -.045, strip), (radius, -.034, rim),
             (radius, .106, dark), (radius-2, .128, rim), (radius-9, .147, rim),
             (radius-11, .15, dark), (radius-12, .15, rim), (radius-13, .146, dark),
             (radius-16, .151, strip), (radius-20, .17, rim), (radius-23, .174, inlay)]
    vertices, faces, indices = [], [], []
    palette = [dark, rim, strip, inlay]
    for j, (width, z, mat) in enumerate(loops):
        outline = contour(paths, width)
        n = len(outline)
        vertices.extend((x, y, z) for x, y in outline)
        if j:
            for i in range(n):
                a, b = (j-1)*n+i, (j-1)*n+(i+1) % n
                faces.append((a, a+n, b+n, b))
                indices.append(palette.index(mat))
    faces.extend([tuple(range(n)), tuple(reversed(range(len(vertices)-n, len(vertices))))])
    indices.extend([0, 3])
    mark = mesh(collection, "π  /  Orbits aligned", vertices, faces, None, parent)
    for mat in palette:
        mark.data.materials.append(mat)
    mark.data.polygons.foreach_set('material_index', indices)
    mark.location = (0, .558, .15)
    resize(mark, [(1, .0001), (24, .0001), (32, .49), (44, 1.076), (61, 1), (240, 1)])
    key(mark, 'rotation_euler', [(f, (radians(x), radians(y), radians(z))) for f, x, y, z in [
        (1, -12, -155, 24), (25, -10, -123, 18), (33, -5, -53, 8),
        (47, 4, 8, -.8), (66, 0, 0, 0), (96, -3, -9, .4),
        (119, 1.3, -2, .1), (152, .4, 6, -.15), (193, 0, 0, 0), (240, .8, 1.5, .05),
    ]])
    for name, pos, color, frames in [
        ("First glint", (-1.23, 1.029, .2), (1., .58, .31), [(41, 0), (53, 2.67), (67, .32), (74, 0)]),
        ("Second glint", (1.228, -1.196, .2), (.15, .68, 1.), [(70, 0), (89, 2.77), (103, .34), (112, 0)]),
        ("Last glint", (-1.244, 1.035, .2), (1., .58, .31), [(179, 0), (193, 2.18), (211, .13), (222, 0)]),
    ]:
        spot = put(collection, name, parent=mark)
        spot.location = pos
        diffraction(collection, spot, name, color, 1.11, frames)
    return mark


def typeset(collection, parent):
    """A geometric extended wordmark cut by hand; no font dependency."""
    def arc(cx, cy, r, a, b):
        return [(cx+r*cos(radians(a+(b-a)*i/12)), cy+r*sin(radians(a+(b-a)*i/12))) for i in range(13)]

    def square(w, h, r):
        return (arc(w-r, h-r, r, 0, 90) + arc(-w+r, h-r, r, 90, 180)
                + arc(-w+r, -h+r, r, 180, 270) + arc(w-r, -h+r, r, 270, 360))

    loop = arc(.153, .071, .159, 90, -90)
    inner = arc(.151, .071, .085, -90, 90)
    p = [(-.29, -.23), (-.29, .23), *loop, (-.21, -.088), (-.21, -.23)]
    hole = [(-.21, -.014), *inner, (-.21, .156)]
    glyphs = [
        (p, hole),
        ([(-.041, -.23), (.041, -.23), (.041, .23), (-.041, .23)],),
        (square(.323, .23, .185), square(.243, .155, .115)[::-1]),
        ([(-.29, -.23), (-.29, .23), *loop, (.144, -.088), (.32, -.23), (.202, -.23),
          (.033, -.088), (-.21, -.088), (-.21, -.23)], hole),
        ([(-.346, -.23), (-.048, .23), (.047, .23), (.346, -.23), (.249, -.23),
          (0, .157), (-.15, -.079), (.081, -.079), (.127, -.151), (-.197, -.151), (-.249, -.23)],),
    ]
    ink = lamp("Logotype • porcelain white", WHITE, [(1, 0), (36, .8), (55, 3.35), (69, 2.15), (240, 2.22)])
    for i, contours in enumerate(glyphs):
        glyph = 'PIORA'[i]
        data = bpy.data.curves.new(glyph, "CURVE")
        data.dimensions = "2D"
        data.fill_mode = 'BOTH'
        data.extrude = .014
        data.bevel_depth = .002
        data.bevel_resolution = 2
        data.materials.append(ink)
        for contour in contours:
            poly = data.splines.new('POLY')
            poly.points.add(len(contour)-1)
            for point, (x, y) in zip(poly.points, contour):
                point.co = (x, y, 0., 1.)
            poly.use_cyclic_u = True
        ob = put(collection, f"Wordmark • {glyph}", data, parent)
        x = [-1.68, -.98, -.22, .759, 1.668][i]
        f = 34 + [3, 1, 0, 2, 4][i]
        key(ob, 'location', [(f, (x*.73, -1.22, -.4)), (f+19, (x*.957, -1.486, .085)),
                             (69, (x, -1.486, .085)), (240, (x*1.035, -1.486, .085))])
        key(ob, 'rotation_euler', [(f, (radians(-90), 0, 0)), (f+17, (0, 0, 0))])
        resize(ob, [(1, .0001), (f, .0001), (f+17, 1.), (240, 1.)])


def build(dolly):
    collection = group("05  /  PIORA • signet")
    title = put(collection, "Orbit • title", parent=dolly)
    resize(title, [(1, 1), (128, 1), (158, .91), (187, 1.22), (240, 1.25)])
    monogram(collection, title)
    typeset(collection, title)
