"""Blender 5.2 scene primitives. The camera looks along -Z, Y is up."""
from math import radians

import bpy
from mathutils import Vector

SCENE = bpy.context.scene
ICE = (.16, .72, 1.)
BLUE = (.035, .29, 1.)
LILAC = (.43, .23, 1.)
GOLD = (1., .225, .041)
WHITE = (.83, .93, 1.)


def group(name):
    collection = bpy.data.collections.new(name)
    SCENE.collection.children.link(collection)
    return collection


def put(collection, name, data=None, parent=None):
    obj = bpy.data.objects.new(name, data)
    collection.objects.link(obj)
    obj.parent = parent
    if data is None:
        obj.empty_display_size = .36
    return obj


def mesh(collection, name, vertices, faces, material, parent=None, uv=False):
    data = bpy.data.meshes.new(name)
    data.from_pydata(vertices, [], faces)
    data.update()
    if material:
        data.materials.append(material)
    obj = put(collection, name, data, parent)
    if uv:
        layer = data.uv_layers.new()
        layer.data.foreach_set("uv", uv)
    return obj


def sheet(collection, name, w, h, z, material, parent=None):
    obj = mesh(collection, name, [(-w/2, -h/2, 0), (w/2, -h/2, 0), (w/2, h/2, 0), (-w/2, h/2, 0)],
               [(0, 1, 2, 3)], material, parent, (0, 0, 1, 0, 1, 1, 0, 1))
    obj.location.z = z
    return obj


def key(owner, path, frames):
    for frame, value in frames:
        setattr(owner, path, value)
        owner.keyframe_insert(path, frame=frame)


def spin(root, frames):
    key(root, 'rotation_euler', [(f, (0, 0, radians(a))) for f, a in frames])


def resize(root, frames):
    key(root, 'scale', [(f, (s, s, s)) for f, s in frames])


def material(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.cycles.emission_sampling = 'NONE'
    mat.node_tree.nodes.clear()
    return mat


def connect(tree, input_, value):
    if isinstance(value, bpy.types.NodeSocket):
        tree.links.new(value, input_)
    else:
        input_.default_value = value


def node(tree, kind, x, y, **values):
    n = tree.nodes.new("ShaderNode" + kind)
    n.location = (x, y)
    for name, value in values.items():
        connect(tree, n.inputs[name], value)
    return n


def finish(mat, shader, x=500):
    node(mat.node_tree, 'OutputMaterial', x, 0, Surface=shader.outputs[0])
    return mat


def math_node(tree, op, a, b, x, y):
    m = node(tree, 'Math', x, y)
    m.operation = op
    connect(tree, m.inputs[0], a)
    connect(tree, m.inputs[1], b)
    return m.outputs[0]


def ramp(tree, source, colors, x, y):
    r = node(tree, 'ValToRGB', x, y, Fac=source)
    entries = r.color_ramp.elements
    entries.remove(entries[1])
    for i, (stop, color) in enumerate(colors):
        e = entries[0] if not i else entries.new(stop)
        e.position = stop
        e.color = (*color, 1)
    return r.outputs[0]


def glowing(mat, color, intensity, additive=False, x=200):
    tree = mat.node_tree
    emission = node(tree, 'Emission', x, 20, Color=color)
    if isinstance(intensity, list):
        key(emission.inputs['Strength'], 'default_value', intensity)
    else:
        connect(tree, emission.inputs['Strength'], intensity)
    if additive:
        # A self-luminous optically thin layer, invisible to light sampling.
        tr = node(tree, 'BsdfTransparent', x, -150)
        mix = node(tree, 'AddShader', x+190, 0)
        tree.links.new(tr.outputs[0], mix.inputs[0])
        tree.links.new(emission.outputs[0], mix.inputs[1])
        return finish(mat, mix, x+400)
    return finish(mat, emission, x+220)


def lamp(name, color, intensity):
    return glowing(material(name), (*color, 1), intensity)


def alloy(name, color, roughness=.29, metallic=.84, texture=False):
    mat = material(name)
    mat.diffuse_color = (*color, 1)
    t = mat.node_tree
    shader = node(t, 'BsdfPrincipled', 110, 60, **{
        'Base Color': (*color, 1), 'Roughness': roughness, 'Metallic': metallic,
        'Coat Weight': .18, 'Coat Roughness': .21,
    })
    if texture:
        coords = node(t, 'TexCoord', -950, 80)
        n = node(t, 'TexNoise', -720, 80, Vector=coords.outputs['Object'], Scale=29., Detail=3.5, Roughness=.65)
        r = ramp(t, n.outputs[0], [(.28, (roughness*.66,)*3), (.71, (roughness*1.4,)*3)], -390, 50)
        t.links.new(r, shader.inputs['Roughness'])
        bump = node(t, 'Bump', -230, -290, Strength=.15, Distance=.002, Height=n.outputs[0])
        t.links.new(bump.outputs[0], shader.inputs['Normal'])
    return finish(mat, shader)


def setup(ratio, samples, backend):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    global SCENE
    SCENE = bpy.context.scene
    SCENE.name = "PIORA  /  First Light"
    SCENE.frame_start, SCENE.frame_end = 1, 240
    render = SCENE.render
    render.engine = 'CYCLES'
    render.resolution_x, render.resolution_y = 1920, 1080
    render.resolution_percentage = ratio
    render.fps = 30
    render.use_motion_blur = True
    render.motion_blur_shutter = .36
    render.use_persistent_data = True
    render.image_settings.file_format = 'PNG'
    render.image_settings.color_mode = 'RGB'
    render.image_settings.compression = 18
    render.dither_intensity = 1.12
    cycles = SCENE.cycles
    cycles.max_bounces = 3
    cycles.diffuse_bounces = 1
    cycles.glossy_bounces = 2
    cycles.transparent_max_bounces = 12
    cycles.volume_bounces = 0
    cycles.sample_clamp_indirect = 3.
    cycles.use_adaptive_sampling = True
    cycles.adaptive_threshold = .046
    cycles.adaptive_min_samples = min(6, samples)
    cycles.samples = samples
    cycles.use_denoising = True
    cycles.use_animated_seed = False
    if backend != 'CPU':
        prefs = bpy.context.preferences.addons['cycles'].preferences
        prefs.compute_device_type = backend
        prefs.refresh_devices()
        for device in prefs.devices:
            device.use = device.type == backend
        if any(d.use for d in prefs.devices):
            cycles.device = 'GPU'
            if backend == 'OPTIX':
                cycles.denoiser = 'OPTIX'
                cycles.denoising_use_gpu = True
    SCENE.view_settings.view_transform = 'AgX'
    SCENE.view_settings.look = 'AgX - Medium High Contrast'
    SCENE.view_settings.exposure = -.68
    SCENE.world = bpy.data.worlds.new("Cold fill")
    SCENE.world.use_nodes = True
    SCENE.world.node_tree.nodes["Background"].inputs[0].default_value = (.033, .051, .10, 1)
    for frame, name in [(1, "01  Approach"), (25, "02  Ignition"), (53, "03  First light"),
                        (73, "04  Earliest handoff"), (118, "05  Poster"), (145, "06  Transit"),
                        (184, "07  Open sky"), (211, "08  Drift")]:
        SCENE.timeline_markers.new(name, frame=frame)
    return SCENE


def optics():
    tree = bpy.data.node_groups.new("Optics  /  halation and diffraction", "CompositorNodeTree")
    tree.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    SCENE.compositing_node_group = tree
    render = tree.nodes.new("CompositorNodeRLayers")
    render.scene = SCENE
    render.location = (-400, 0)
    image = render.outputs["Image"]
    for i, (kind, threshold, amount, size) in enumerate([
        ("Fog Glow", 1.12, .52, .16), ("Bloom", .96, .48, .42),
    ]):
        glow = tree.nodes.new("CompositorNodeGlare")
        glow.location = (-140 + i*235, 0)
        for name, value in [('Type', kind), ('Quality', 'High' if i == 0 else 'Medium'),
                            ('Threshold', threshold), ('Size', size), ('Strength', amount),
                            ('Streaks', 2), ('Color Modulation', .16), ('Fade', .96)]:
            glow.inputs[name].default_value = value
        tree.links.new(image, glow.inputs["Image"])
        image = glow.outputs["Image"]
    out = tree.nodes.new("NodeGroupOutput")
    out.location = (600, 0)
    tree.links.new(image, out.inputs["Image"])


def camera(collection):
    data = bpy.data.cameras.new("36 mm / tracking")
    data.sensor_width = 36.
    data.clip_end = 1024
    data.lens = 36
    # The title and focal plane ride the same dolly through the gate.
    rig = put(collection, "Transit dolly")
    key(rig, 'location', [(f, (0, 0, z)) for f, z in [
        (1, 0), (138, 0), (150, -2.7), (163, -11.1), (174, -18.3), (193, -22.35), (240, -24.12),
    ]])
    cam = put(collection, "Camera • inbound", data, rig)
    data.dof.use_dof = True
    data.dof.focus_object = rig
    data.dof.aperture_blades = 8
    key(data.dof, "aperture_fstop", [(1, .95), (20, 1.05), (42, 3.8), (240, 3.8)])
    SCENE.camera = cam
    # The dive slows just before the lockup. The second passage involves a
    # lateral arc before the dolly levels out over the planet.
    for f, x, y, z, roll in [
        (1, -6.7, 3.7, 37, -26), (9, -4.7, 2.5, 32.6, -20),
        (19, -2.1, 1.1, 23.7, -9.5), (28, -.75, .22, 14.3, -2.9),
        (34, -.34, .063, 13.1, -1), (49, -.13, .012, 14.8, -.1),
        (65, 0, 0, 15.7, 0), (103, 1.36, .48, 16.62, 0), (118, .92, .36, 16.56, 0),
        (144, -.38, -.06, 16.12, 0), (171, -.04, -.05, 15.61, 0),
        (191, 0, .0, 15.23, 0), (240, -.13, .03, 16.15, 0),
    ]:
        cam.location = (x, y, z)
        cam.rotation_euler = Vector((0, 0, 1)).rotation_difference(Vector((x, y, z)).normalized()).to_euler()
        cam.rotation_euler.rotate_axis('Z', radians(roll))
        cam.keyframe_insert("location", frame=f)
        cam.keyframe_insert("rotation_euler", frame=f)
    return rig


def backdrop(collection, path, width):
    img = bpy.data.images.load(str(path))
    img.pack()
    img.filepath = "//meridian.jpg"
    mat = material("Meridian  /  stellar nursery")
    texture = node(mat.node_tree, "TexImage", -260, 70)
    texture.image = img
    glowing(mat, texture.outputs[0], 4.)
    sky = sheet(collection, "Exosphere", width*16, width*12, -240, mat)
    key(sky, "location", [(1, (35, -21, -240)), (14, (20, -12, -240)), (39, (0, 0, -240)),
                          (103, (-12, -4, -240)), (148, (0, -22, -240)), (199, (6, -24, -240)),
                          (240, (9, -22, -240))])
    sky.visible_shadow = False
    sky.visible_glossy = False
    sky.visible_diffuse = False


def lights(collection):
    def area(name, pos, color, energy, size, height, target=(0, 0, 0)):
        d = bpy.data.lights.new(name, 'AREA')
        d.shape = 'RECTANGLE'
        d.color, d.size, d.size_y = color, size, height
        if isinstance(energy, list):
            key(d, "energy", energy)
        else:
            d.energy = energy
        ob = put(collection, name, d)
        ob.location = pos
        ob.rotation_euler = (Vector(pos) - Vector(target)).to_track_quat('Z', 'Y').to_euler()
        return ob
    area("Dawn / key", (-6, 4, 5), (.51, .78, 1.), 630, 5, 2.8)
    area("Ion / rim", (5, -2, 2.5), (.21, .55, 1.), 470, 3, 2)
    area("Corona", (-4, -2, -3), (.24, .64, 1.), 1750, 3, 3)
    area("Sun", (5, 4, -2), (1., .45, .17), 2450, 2.4, 2.4)
    area("Zenith", (0, 5, 1.5), (.72, .78, 1.), 320, 5, .8)
    area("Glint", (0, -4, 4), (.48, .32, 1.), 250, 4, .64)
    area("Entry / side", (0, 1.9, 14), (.27, .61, 1.), 580, 5, 7, (1, 0, 20))
    area("Flash", (0, 0, 4), (.42, .76, 1.), [(1, 35), (18, 130), (28, 3250), (41, 22), (68, 4)], 4, 3)
