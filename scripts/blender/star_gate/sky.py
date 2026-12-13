"""Generate the distant sky texture for the orbital set with Blender's bundled NumPy."""
from pathlib import Path
import math

import bpy
import numpy as np

WIDTH = 26
SEED = 314159
GRID = np.random.default_rng(SEED).uniform(-1, 1, (1024, 1024)).astype("f")


def noise(x, y):
    i, j = np.floor(x), np.floor(y)
    u, v = x - i, y - j
    u, v = u*u*(3 - 2*u), v*v*(3 - 2*v)
    i, j = i.astype("i"), j.astype("i")
    a = GRID[j & 1023, i & 1023] * (1-u) + GRID[j & 1023, (i+1) & 1023] * u
    b = GRID[(j+1) & 1023, i & 1023] * (1-u) + GRID[(j+1) & 1023, (i+1) & 1023] * u
    return a*(1-v) + b*v


def fractal(x, y, octaves=6, gain=.56):
    f = noise(x, y)
    for i in range(1, octaves):
        x, y = 1.61*x - 1.22*y + 93, 1.22*x + 1.61*y - 31
        f += gain**i * noise(x, y)
    return f


def saturate(x):
    return np.clip(x, 0, 1)


def light(image, strength, color):
    for channel, radiance in enumerate(color):
        image[:, :, channel] += strength * radiance


def vacuum(x, y):
    """A band of star-forming clouds, with folds of cool dust in front."""
    image = np.empty((*np.broadcast_shapes(x.shape, y.shape), 3), np.float32)
    image[:] = (.0010, .0022, .006)
    s = y - .56*x + .6
    w = fractal(x*.35, y*.37, 5)
    dust = fractal(x*.49 + w*.53, s*.73 + w*.78, 8, .64)
    veil = fractal(x*.69 - 5, s*1.1 + dust*.35, 7)
    depth = np.exp(-.25*(s + dust*.66)**2)
    light(image, np.exp(-.09*(s - 1)**2), (.006, .011, .026))
    light(image, np.exp(-.36*(y-1.5)**2 - .1*(x+5)**2), (.015, .036, .105))
    light(image, depth*np.exp(1.33*dust - .28*veil), (.018, .033, .102))
    light(image, np.exp(-.6*(s-.3)**2 + .95*veil + dust), (.044, .017, .058))
    image *= (1 - .87*depth * np.exp(-5*(veil + .25*dust)**2))[:, :, None]
    # Keep the inside of the aperture quiet once the typography comes into view.
    image *= (.16 + .84*saturate((x*x + y*y) / 18))[:, :, None]
    return image


def starlight(image, density):
    rng = np.random.default_rng(SEED)
    h, w, _ = image.shape
    n = int(28000*density)
    px, py = rng.integers(0, w, n), rng.integers(0, h, n)
    intensity = rng.uniform(.1, 1, n)**6
    t = rng.uniform(0, 1, n)[:, None]
    colors = np.array([.46, .68, 1.]) + t**4*np.array([.54, .12, -.45])
    image[py, px] += colors * (.065 + intensity[:, None]*2.3)
    for i in range(int(1150*density)):
        # Diffraction and the bright core are baked together at infinity.
        width = .43 + rng.random()**3 * 1.12
        radius = 16 if width > 1.1 else 6
        cy, cx = py[i], px[i]
        if not radius < cx < w-radius or not radius < cy < h-radius:
            continue
        v, u = np.mgrid[-radius:radius+1, -radius:radius+1].astype("f")
        r = (u*u + v*v) / (width*width)
        strength = .2 + 3.8*intensity[i]
        fleck = np.exp(-r) + .12*np.exp(-r*.17) + .025*np.exp(-r*.024)
        if radius > 6:
            fleck += .24*np.exp(-abs(u)*.33 - abs(v)*2) + .12*np.exp(-abs(v)*.44 - abs(u)*2)
        light(image[cy-radius:cy+radius+1, cx-radius:cx+radius+1], strength*fleck, colors[i])


def world(image, x, y):
    """Planetocentric coordinates compress the clouds near the limb."""
    dx, dy = x + 11.6, y + 26.9
    radius = 27.35
    r = np.sqrt(dx*dx + dy*dy)
    height = r - radius
    z = np.sqrt(np.maximum(0, radius*radius - r*r))
    u, v = radius*np.arctan2(dx, dy), z
    fold = fractal(.43*u, .54*v, 5)
    vapor = fractal(.84*u + .49*fold, v + .52*fold, 8, .67)
    land = fractal(u*.83 - 4, v*.73, 7)
    terrain = np.empty_like(image)
    terrain[:] = (.0013, .0032, .011)
    sun = np.exp(-.08*(x+5.45)**2)
    grazing = np.exp(-v*.24)
    falloff = np.exp(-v*.71)
    light(terrain, saturate(land)*grazing, (.021, .05, .075))
    light(terrain, grazing*sun, (.016, .09, .24))
    clouds = saturate(.04 + .69*vapor + .19*fold)**1.6
    light(terrain, (grazing*.7+falloff*2.7)*(sun+.13)*clouds, (.39, .63, 1.0))
    # Settlements trace the fractured coastlines on the night side.
    cities = fractal(8*u, 10*v, 4) + noise(u*102, v*108)*.45
    lights = saturate((cities - .86)*2)**3 * np.exp(-12*(land-.12)**2)
    light(terrain, lights*(1-clouds)*(1-falloff), (2.5, .78, .17))
    terrain *= (1-.18*saturate(-height))[:, :, None]
    alpha = saturate(.5 - height*135)[:, :, None]
    image *= 1-alpha
    image += terrain*alpha
    # Limb scattering, then a narrower hot band and a point of sunlight.
    light(image, (.15+sun)*np.exp(-np.abs(height)*3.7), (.029, .26, .89))
    light(image, (.19+sun)*np.exp(-np.abs(height)*32), (.72, 2.25, 3.2))
    beam = np.exp(-.7*(x+5.75)**2 - 3.4*height**2)
    light(image, beam, (.19, .48, .79))
    light(image, np.exp(-5*(x+5.75)**2 - 60*height**2), (3.4, 2.2, 1.7))


def bake(path, pixels=3584):
    """Bake in strips so the authoring step also fits on a laptop."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    height = pixels*3//4
    x = np.linspace(-WIDTH*.5, WIDTH*.5, pixels, dtype="f")[None, :]
    y = np.linspace(-WIDTH*.375, WIDTH*.375, height, dtype="f")[:, None]
    image = np.empty((height, pixels, 3), dtype="f")
    for i in range(0, height, 128):
        image[i:i+128] = vacuum(x, y[i:i+128])
    starlight(image, (pixels/3584)**2)
    for i in range(0, height, 128):
        if y[i, 0] > 2:
            break
        world(image[i:i+128], x, y[i:i+128])
    # Store radiance divided by four in an sRGB texture. In Cycles the sky
    # material undoes the scale before lens effects and the view transform.
    rgba = np.ones((height, pixels, 4), dtype="f")
    rgba[:, :, :3] = image * .25
    texture = bpy.data.images.new("Meridian • high orbit", width=pixels, height=height, float_buffer=True)
    texture.pixels.foreach_set(rgba.ravel())
    scene = bpy.context.scene
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'
    scene.render.image_settings.file_format = 'JPEG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.quality = 97
    texture.save_render(str(path), scene=scene)
    bpy.data.images.remove(texture)


if __name__ == "__main__":
    import sys
    bake(*sys.argv[sys.argv.index("--")+1:])
