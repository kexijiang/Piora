"""A twisted induction field and short, optically thin light pulses."""
from math import cos, sin, tau

from stage import finish, glowing, group, key, material, math_node, mesh, node, put, ramp, resize, sheet, spin


def vector_math(tree, op, a, b, x, y):
    n = node(tree, 'VectorMath', x, y)
    n.operation = op
    tree.links.new(a, n.inputs[0])
    if b is not None:
        tree.links.new(b, n.inputs[1])
    return n.outputs[1 if op == 'LENGTH' else 0]


def pulse(tree, name, frames, x, y):
    value = node(tree, 'Value', x, y)
    value.label = name
    key(value.outputs[0], 'default_value', frames)
    return value.outputs[0]


def field():
    mat = material("The well • radial shear")
    tree = mat.node_tree
    p = node(tree, 'TexCoord', -2200, 120).outputs['Object']
    radius = vector_math(tree, 'LENGTH', p, None, -1970, -170)
    shear = math_node(tree, 'MULTIPLY', radius, -1.67, -1790, -270)
    rot = node(tree, 'VectorRotate', -1580, 50)
    rot.rotation_type = 'Z_AXIS'
    tree.links.new(p, rot.inputs['Vector'])
    tree.links.new(shear, rot.inputs['Angle'])
    noise = node(tree, "TexNoise", -1330, 150, Vector=rot.outputs[0], Scale=1.44, Detail=5.5, Roughness=.69, Distortion=.78)
    noise.noise_dimensions = '4D'
    key(noise.inputs['W'], 'default_value', [(1, .16), (29, 1.43), (74, 1.96), (240, 3.88)])
    gas = ramp(tree, noise.outputs[0], [
        (0, (.002, .01, .07)), (.37, (.037, .032, .32)), (.46, (.14, .09, .79)),
        (.56, (.045, .48, 1.)), (.62, (.39, .17, 1.)), (.7, (.45, .97, 1.)), (.8, (1., .79, .69)),
    ], -1050, 335)
    turbulence = math_node(tree, 'POWER', noise.outputs[0], 4., -1030, -50)
    distortion = math_node(tree, 'MULTIPLY', noise.outputs[0], .15, -1070, -258)
    d = math_node(tree, 'ADD', radius, distortion, -795, -228)
    rim = pulse(tree, 'Horizon radius', [(1, 1.48), (14, 1.28), (22, .66), (26, .03),
                                       (34, 2.49), (43, 3.12), (70, 3.24), (240, 3.22)], -788, -488)
    distance = math_node(tree, 'SUBTRACT', d, rim, -542, -235)
    dist = math_node(tree, 'ABSOLUTE', distance, 0, -323, -235)
    tight = math_node(tree, 'MULTIPLY', dist, -7., -146, -234)
    light = math_node(tree, 'EXPONENT', tight, 0, 46, -251)
    phase = pulse(tree, 'Field intensity', [(1, 82), (16, 123), (26, 260), (31, 86),
                                          (43, 18), (62, 8), (240, 6)], 44, -465)
    ring = math_node(tree, 'MULTIPLY', light, phase, 232, -223)
    slope = math_node(tree, 'DIVIDE', radius, 3.24, -32, 98)
    ambient = ramp(tree, slope, [(0, (.54,)*3), (.53, (.18,)*3), (.8, (.77,)*3), (1, (1.,)*3)], 191, 102)
    signal = math_node(tree, 'ADD', ring, ambient, 462, 0)
    emission = math_node(tree, 'MULTIPLY', turbulence, signal, 652, 0)
    surface = node(tree, 'Emission', 878, 186, Color=gas, Strength=emission)
    # Open from the centre so the dolly can travel through the well.
    reveal = pulse(tree, 'Transit', [(1, -2), (121, -2), (139, 2.41), (147, 5.2)], 440, -515)
    grad = math_node(tree, 'SUBTRACT', reveal, d, 651, -421)
    amount = math_node(tree, 'MULTIPLY', grad, .84, 854, -411)
    clear = node(tree, 'BsdfTransparent', 878, -40)
    mix = node(tree, 'MixShader', 1110, 0)
    tree.links.new(amount, mix.inputs[0])
    tree.links.new(surface.outputs[0], mix.inputs[1])
    tree.links.new(clear.outputs[0], mix.inputs[2])
    return finish(mat, mix, 1310)


def transparent_only(obj):
    obj.visible_shadow = False
    obj.visible_glossy = False
    obj.visible_diffuse = False
    obj.visible_transmission = False


def light_card(collection, name, radius, aspect, z, values, spectrum, parent=None):
    mat = material(name)
    t = mat.node_tree
    coords = node(t, "TexCoord", -831, 0).outputs["Object"]
    dist = vector_math(t, "LENGTH", coords, None, -644, 0)
    color = ramp(t, dist, spectrum, -388, 55)
    glowing(mat, color, values, True)
    obj = sheet(collection, name, 2, 2, z, mat, parent)
    transparent_only(obj)
    obj.scale = radius, radius*aspect, 1
    return obj


def ignition(collection):
    arc = mesh(collection, "Spinning aperture", [(3.32*cos(i*tau/256), 3.32*sin(i*tau/256), 0)
                                                for i in range(256)], [tuple(range(256))], field())
    arc.location.z = -1.53
    arc.visible_shadow = False
    key(arc, 'hide_render', [(1, False), (148, True)])
    spin(arc, [(1, 0), (25, -232), (49, -294), (240, -476)])
    burst = put(collection, "Cascade")
    burst.location.z = .75
    hot = [(0, (1., .94, .91)), (.05, (.54, .76, 1.)), (.16, (.13, .49, 1.)),
           (.38, (.039, .147, .54)), (.7, (.009, .017, .093)), (1, (0, 0, 0))]
    dark = (0., 0., 0.)
    spin(burst, [(1, -26), (9, -20), (19, -9.5), (28, -2.9), (34, -1), (49, 0)])
    light_card(collection, "Corona", 8.4, 1, 0,
               [(1, .036), (15, .08), (22, .23), (27, 5.8), (32, .42), (41, .07), (52, 0)], hot, burst)
    light_card(collection, "Core", .9, 1, .04,
               [(1, 3.), (12, 1.9), (21, 6.), (27, 43.), (32, 2.4), (36, 0)], hot, burst)
    line = [(0, (.96, .98, 1.)), (.04, (.52, .73, .98)), (.16, (.13, .41, .84)),
            (.32, (.012, .085, .3)), (.64, (.003, .014, .06)), (1, dark)]
    light_card(collection, "Axial flare", 12, .021, .056,
               [(1, .47), (18, .61), (23, 1.6), (27, 4.1), (32, .86), (44, 0)], line, burst)
    light_card(collection, "Diffraction", 14, .0026, .058,
               [(1, 4.5), (18, 5.3), (25, 10), (28, 15), (38, 0)], line, burst)
    # A shallow expanding shell visible in front of the mechanical components.
    ripple = put(collection, "Ion front")
    ripple.location.z = 1.4
    resize(ripple, [(1, .0001), (25, .0001), (32, 2.5), (43, 7.7), (57, 10.3)])
    light_card(collection, "Pulse • edge", 1, 1, 0,
               [(1, 0), (25, 0), (29, 3.7), (36, 2.1), (44, .63), (54, 0)],
               [(0, dark), (.59, dark), (.78, (.003, .013, .098)), (.89, (.024, .17, .69)),
                (.904, (.52, .94, 1.)), (.911, (.047, .423, 1.)), (.935, (.062, .14, .61)),
                (.97, (.024, .016, .084)), (1, dark)], ripple)
    for obj in collection.objects:
        if obj.type == 'MESH' and obj != arc:
            key(obj, 'hide_render', [(1, False), (56, True)])


def diffraction(collection, parent, name, color, size, frames):
    spectrum = [(0, (1., .96, .81)), (.06, color), (.28, tuple(c*.18 for c in color)),
                (.62, tuple(c*.026 for c in color)), (1, (0., 0., 0.))]
    for label, radius, aspect, intensity in [("haze", .38, .79, .34), ("blade", 1.9, .007, 1.1),
                                            ("glint", .24, .084, 2.1)]:
        obj = light_card(collection, name+" / "+label, size*radius, aspect, 0.,
                         [(f, v*intensity) for f, v in frames], spectrum, parent)
        if label == "glint":
            obj.rotation_euler.z = 1.32
        key(obj, 'hide_render', [(1, True), (frames[0][0], False), (frames[-1][0]+1, True)])


def transit(collection):
    # Two hot spots run around opposite sides of the bearing. Counter-rotate
    # the light cards to keep the diffraction spikes aligned with the lens.
    for i in range(2):
        joint = put(collection, f"Drive loop {i}")
        bead = put(collection, f"Drive glint {i}", parent=joint)
        bead.location = (3.095, 0, -.47)
        phase = [(f, a+180*i) for f, a in [(54, -104), (87, -54), (112, -28),
                                           (131, 4), (148, 74), (164, 207)]]
        spin(joint, phase)
        spin(bead, [(f, -a) for f, a in phase])
        diffraction(collection, bead, f"Arc {i}", (.19, .65, 1.) if i else (.46, .23, 1.),
                    2.24, [(54, 0), (68, 1.21), (97, .71), (119, 1.31), (142, 4.7), (156, 6.4), (164, 0)])


def build():
    fx = group("04  /  Ignition")
    ignition(fx)
    transit(fx)
