"""Validate and render the self-contained Lucent scene in a background Blender session."""
import argparse
import json
from pathlib import Path
import shutil
import sys

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector


def check_scene(scene):
    render = scene.render
    assert scene.name == "PIORA   /   L U C E N T" and render.engine == "CYCLES"
    assert (scene.frame_start, scene.frame_end, render.fps, render.fps_base) == (1, 240, 30, 1)
    assert (render.resolution_x, render.resolution_y, render.resolution_percentage) == (1920, 1080, 100)
    assert scene.frame_current == 116 and scene.camera.animation_data
    assert not bpy.data.libraries and all(i.packed_file or i.source != "FILE" for i in bpy.data.images)
    assert scene.cycles.use_denoising and scene.cycles.denoiser == "OPENIMAGEDENOISE"
    assert scene.cycles.denoising_input_passes == "RGB_ALBEDO_NORMAL"
    mark = scene.objects["π  /  Cutwork"]
    letters = [scene.objects["Wordmark • " + letter] for letter in "PIORA"]

    def bounds(obj):
        p = [world_to_camera_view(scene, scene.camera, obj.matrix_world @ Vector(v)) for v in obj.bound_box]
        assert not obj.hide_render and all(v.z > scene.camera.data.clip_start for v in p)
        return min(v.x for v in p), min(v.y for v in p), max(v.x for v in p), max(v.y for v in p)

    # Both extremes of the startup document's cover range (4:5 to 5:2)
    # must preserve the full lockup, including the earliest automatic handoff.
    for frame in range(55, 241):
        scene.frame_set(frame)
        left, bottom, right, top = bounds(mark)
        word = [bounds(letter) for letter in letters]
        assert .277 < min(left, word[0][0]) and max(right, word[-1][2]) < .723, frame
        assert .165 < min(p[1] for p in word) < max(p[3] for p in word) < bottom < top < .85, frame
        assert all(a[2] < b[0] for a, b in zip(word, word[1:])), frame
        assert right - left > .128 and top - bottom > .20, frame
    scene.frame_set(116)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--device", choices=["CPU", "OPTIX", "CUDA"], default="CPU")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check-only", action="store_true")
    mode.add_argument("--frames", type=int, nargs="+", help="Render only these one-based frames")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if args.frames and any(not 1 <= frame <= 240 for frame in args.frames):
        parser.error("Frame numbers must be in the range 1–240")
    scene = bpy.context.scene
    check_scene(scene)
    print("Lucent framing verified at frames 55–240")
    if args.check_only:
        return
    out = args.out.resolve()
    (out / "frames").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(bpy.data.filepath, out / "lucent.blend")
    config = dict(film="lucent", blender=bpy.app.version_string, engine=scene.render.engine, fps=30, duration=8)
    (out / "render_config.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    cycles = scene.cycles
    gpu = args.device != "CPU"
    if gpu:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = args.device
        prefs.refresh_devices()
        for device in prefs.devices:
            device.use = device.type == args.device
        if not any(d.use for d in prefs.devices):
            raise RuntimeError(f"No {args.device} device available")
    cycles.device = "GPU" if gpu else "CPU"
    cycles.denoising_use_gpu = gpu
    for frame in args.frames or range(1, 241):
        scene.frame_set(frame)
        cycles.samples = 52 if frame <= 38 else (40 if 145 <= frame <= 182 else 32)
        cycles.adaptive_threshold = .021 if frame <= 38 else .026
        scene.render.filepath = str(out / "frames" / f"frame_{frame:04}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
