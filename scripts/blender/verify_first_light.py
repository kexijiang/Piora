"""Inspect the saved Blender source, not a mock-up of the projection."""
import json
from pathlib import Path
import sys

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

scene = bpy.context.scene
camera = scene.camera
assert scene.name == "PIORA  /  First Light"
assert scene.render.engine == "CYCLES"
assert (scene.frame_start, scene.frame_end, scene.render.fps) == (1, 240, 30)
assert (scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage) == (1920, 1080, 100)
assert scene.frame_current == 118
assert not bpy.data.libraries
assert any(img.packed_file and img.filepath.endswith("meridian.jpg") for img in bpy.data.images)
for script in ["film", "stage", "sky", "orbital", "plasma", "identity", "particles", "dawn"]:
    assert bpy.data.texts[script + ".py"].as_string().strip()

mark = scene.objects["π  /  Orbits aligned"]
letters = [scene.objects["Wordmark • "+letter] for letter in "PIORA"]
assert len(mark.data.vertices) > 3000
assert all(ob.data.splines for ob in letters)
assert camera.animation_data and camera.parent.animation_data


def bounds(obj):
    corners = [world_to_camera_view(scene, camera, obj.matrix_world @ Vector(v)) for v in obj.bound_box]
    assert all(p.z > camera.data.clip_start for p in corners)
    return min(p.x for p in corners), min(p.y for p in corners), max(p.x for p in corners), max(p.y for p in corners)


checks = {}
for f in range(1, 241):
    scene.frame_set(f)
    if f < 55:
        continue
    pi = bounds(mark)
    word = [bounds(letter) for letter in letters]
    # The whole identity must fit inside the central 4:5 crop as well as
    # clear the bottom of the 5:2 crop, even on the earliest normal handoff.
    assert .282 < word[0][0] < word[-1][2] < .718, (f, word)
    assert .28 < pi[0] < pi[2] < .72, (f, pi)
    assert .17 < min(p[1] for p in word) < max(p[3] for p in word) < pi[1] < pi[3] < .85, (f, pi, word)
    assert all(a[2] < b[0] for a, b in zip(word, word[1:])), (f, word)
    assert pi[2] - pi[0] > .133 and pi[3] - pi[1] > .2, (f, pi)
    if f in [55, 73, 118, 160, 190, 240]:
        checks[f] = dict(pi=pi, word=word, cameraZ=camera.matrix_world.translation.z)
assert checks[118]["cameraZ"] > 14 and checks[190]["cameraZ"] < 0
scene.frame_set(118)
report = dict(blender=bpy.app.version_string, scene=scene.name, poster=118, projections=checks)
if "--" in sys.argv:
    Path(sys.argv[sys.argv.index("--")+1]).write_text(json.dumps(report, indent=2), encoding="utf-8")
print(json.dumps(report))
