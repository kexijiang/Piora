"""Keyed 3D ribbons. Each system has one mesh and a deterministic shutter path."""
from math import cos, sin, sqrt, tau
from random import Random

from stage import BLUE, GOLD, ICE, LILAC, WHITE, glowing, group, key, material, mesh, node, resize, spin
from plasma import transparent_only


def tint(rgb, intensity):
    return tuple(v*intensity for v in rgb)


class Trails:
    def __init__(self):
        self.vertices, self.faces, self.radiance = [], [], []

    def strip(self, points, widths, colors):
        for i, ((x, y, z), radius, color) in enumerate(zip(points, widths, colors)):
            # The long axis follows the curve in space. The short one faces
            # the camera side of the ribbon rather than the axis of the jet.
            next_ = points[min(len(points)-1, i+1)]
            prev = points[max(i-1, 0)]
            dx, dy = next_[0]-prev[0], next_[1]-prev[1]
            f = radius/max(.000001, sqrt(dx*dx + dy*dy))
            n = len(self.vertices)
            self.vertices.extend(((x-dy*f, y+dx*f, z), (x+dy*f, y-dx*f, z)))
            self.radiance.extend((*color, 1, *color, 1))
            if i:
                self.faces.append((n-2, n-1, n+1, n))

    def dash(self, p, d, radius, color):
        self.strip([p, (p[0]+d[0]*.78, p[1]+d[1]*.78, p[2]+d[2]*.78),
                    (p[0]+d[0], p[1]+d[1], p[2]+d[2])],
                   [radius*.09, radius, radius*.51], [tint(color, .04), color, tint(color, .45)])

    def emit(self, collection, name, levels, parent=None):
        mat = material(name)
        colors = node(mat.node_tree, 'VertexColor', -180, 30)
        colors.layer_name = "Radiance"
        glowing(mat, colors.outputs[0], levels, True)
        obj = mesh(collection, name, self.vertices, self.faces, mat, parent)
        transparent_only(obj)
        channel = obj.data.color_attributes.new(name='Radiance', type='FLOAT_COLOR', domain='POINT')
        channel.data.foreach_set('color', self.radiance)
        if levels[-1][1] == 0:
            key(obj, 'hide_render', [(1, False), (levels[-1][0]+1, True)])
        return obj


def inlet(collection, rng):
    # Current-carrying strands twist through the apertures on the approach.
    streams = Trails()
    for j in range(5):
        origin = j*tau/5 + .23
        group_color = [ICE, LILAC, GOLD, ICE, BLUE][j]
        for line in range(15):
            phase = origin + rng.gauss(0, .056)
            offset = rng.gauss(0, .18)
            width = rng.uniform(.002, .009)
            brightness = rng.uniform(.24, 1.6) if line else 4.2
            n = 46
            steps, widths, colors = [], [], []
            for k in range(n):
                u = k/(n-1)
                r = .76 + 2.6*(1 - (1-u)**6) + offset + .13*sin(7*u+j)
                a = phase + 1.91*u - .46*(1-u)**6 + offset*u
                z = 30*u
                steps.append((r*cos(a)-.156*z, r*sin(a)+.082*z, z))
                widths.append(width*(.22+.78*sin(u*2.2)))
                colors.append(tint(group_color, brightness*(.18+sin(u*3.12)**1.8)))
            streams.strip(steps, widths, colors)
    ob = streams.emit(collection, "Approach / field lines", [(1, .86), (16, 1.32), (22, 1.77), (30, 0)])
    spin(ob, [(1, 0), (22, -23), (34, -36)])
    for layer in range(3):
        dust = Trails()
        for i in range(530):
            z = rng.uniform(-2, 33)
            a = rng.random()*tau
            r = rng.uniform(1.65, 7.62)
            s, c = sin(a), cos(a)
            length = rng.uniform(.09, 1.48)*(layer+1)*.37
            pos = (r*c - .146*z, r*s + .076*z, z)
            vel = ((.11*c-.146)*length, (.11*s+.076)*length, length)
            color = rng.choice([ICE, WHITE, ICE, GOLD, BLUE, LILAC])
            dust.dash(pos, vel, rng.uniform(.004, .014), tint(color, rng.uniform(.39, 3.4)))
        ob = dust.emit(collection, f"Approach / tracer {layer}", [(1, 1), (18, 1.52), (25, 2.31), (32, 0)])
        key(ob, 'location', [(1, (0, 0, 0)), (29, (-1.14*layer, .57*layer, 5.1+layer*6.25))])


def release(collection, rng):
    for i in range(3):
        plasma = Trails()
        for j in range(510):
            a = rng.random()*tau
            s, c = sin(a), cos(a)
            r = rng.uniform(.59, 1.67)
            z = rng.uniform(-.14, .81)
            pos = (r*c, r*s, z)
            length = .015 + .165*rng.random()**4
            vel = ((c-.12*s)*length, (s+.12*c)*length, z/r*length)
            color = rng.choice([ICE, BLUE, WHITE, GOLD, ICE, LILAC])
            plasma.dash(pos, vel, rng.uniform(.0004, .0023), tint(color, rng.uniform(.73, 4.3)))
        f = i*3
        ob = plasma.emit(collection, f"Ejecta / shell {i}", [(1, 0), (25+f, 0), (32+f, 2.34),
                                                            (39+f, 1.21), (50+f, .63), (67+f, 0)])
        resize(ob, [(1, .0001), (25+f, .0001), (35+f, 2.25), (46+f, 4.18), (73+f, 5.87)])
        spin(ob, [(25+f, -38), (50+f, -6), (78+f, 0)])


def drift(collection, rng):
    # Keep the negative space around the wordmark clear as the gate coasts.
    for i in range(3):
        motes = Trails()
        for j in range(570):
            a = rng.random()*tau
            s, c = sin(a), cos(a)
            z = rng.uniform(-.38, 6.8)
            r = rng.uniform(3.33, 10.78)
            w = .002 + .010*rng.random()**3
            length = w * (1.8 + rng.random()**5 * 4.6)
            color = rng.choice([GOLD, GOLD, WHITE, ICE, LILAC])
            motes.dash((r*c, r*s, z), (length*(c-s), length*(s+c), 0.), w, tint(color, rng.uniform(.39, 4.6)))
        ob = motes.emit(collection, f"Magnetic dust / layer {i}",
                        [(1, .38), (33, .8), (60, .92), (171, .56), (240, .2)])
        direction = [1., -.58, 1.4][i]
        spin(ob, [(1, -12), (41, 0), (124, 12*direction), (240, 32*direction)])
        key(ob, 'location', [(1, (0, 0, -2)), (61, (0, 0, 0)), (240, (0, 0, i*1.52))])


def outbound(collection, rng):
    # A stationary ion wake behind the drive. The rapid change in perspective
    # as the lens passes through supplies most of its apparent velocity.
    jet = Trails()
    for _ in range(2150):
        a = rng.random()*tau
        s, c = sin(a), cos(a)
        z = rng.uniform(-28, -.3)
        r = rng.uniform(2.9, 6.4) - .122*z
        w = .003 + .013*rng.random()**3
        length = .23 + 4.3*rng.random()**3
        color = rng.choice([WHITE, BLUE, LILAC, GOLD, ICE, ICE])
        jet.dash((r*c, r*s, z), (c*.038*length, s*.038*length, length), w, tint(color, rng.uniform(.25, 5.8)))
    ob = jet.emit(collection, "Transit / wake", [(1, 0), (133, 0), (150, .68), (164, 1.72), (176, .92), (191, 0)])
    key(ob, 'hide_render', [(1, True), (133, False), (192, True)])
    spin(ob, [(134, 4), (176, -8)])


def build():
    collection = group("06  /  Particle wakes")
    rng = Random(31415)
    inlet(collection, rng)
    release(collection, rng)
    drift(collection, rng)
    outbound(collection, rng)
