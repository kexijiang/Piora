"""Build Piora First Light and optionally render a selection, or all 240 frames."""
import argparse
import json
from pathlib import Path
import sys
import time

import bpy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import dawn
import identity
import orbital
import particles
import plasma
import sky
import stage


def frames(spec):
    for part in spec.split(','):
        if not part:
            continue
        pair = part.split('-')
        start, end = int(pair[0]), int(pair[-1])
        if len(pair) > 2 or not 1 <= start <= end <= 240:
            raise ValueError(f"Invalid frame range {part}")
        yield from range(start, end + 1)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--frames', default='')
    p.add_argument('--scale', type=int, default=100)
    p.add_argument('--samples', type=int, default=24)
    p.add_argument('--device', choices=['CPU', 'OPTIX', 'CUDA'], default='OPTIX')
    p.add_argument('--sky', type=Path)
    p.add_argument('--save', action='store_true')
    args = p.parse_args(sys.argv[sys.argv.index("--")+1:])
    run = args.out.resolve()
    (run / 'frames').mkdir(parents=True, exist_ok=True)
    sky_path = args.sky.resolve() if args.sky else run / "meridian.jpg"
    if not args.sky:
        sky.bake(sky_path)
    scene = stage.setup(args.scale, args.samples, args.device)
    set_ = stage.group("00  /  Orbit • lighting and optics")
    dolly = stage.camera(set_)
    stage.lights(set_)
    stage.optics()
    stage.backdrop(set_, sky_path, sky.WIDTH)
    orbital.build()
    plasma.build()
    particles.build()
    identity.build(dolly)
    dawn.build(dolly)
    scene.frame_set(118)
    scene.render.filepath = "//frames/frame_"
    if args.save:
        for path in sorted(HERE.glob('*.py')):
            bpy.data.texts.load(str(path), internal=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(run / "piora_polaris_2076.blend"), copy=True, compress=True, relative_remap=False)
        config = dict(fps=30, duration=8, engine='CYCLES', samples=args.samples, scale=args.scale)
        (run / "render_config.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    for f in frames(args.frames):
        start = time.monotonic()
        scene.frame_set(f)
        scene.render.filepath = str(run / "frames" / f"frame_{f:04}.png")
        bpy.ops.render.render(write_still=True)
        print(f"Rendered frame {f}/240 in {time.monotonic()-start:.2f}s", flush=True)


if __name__ == "__main__":
    main()
