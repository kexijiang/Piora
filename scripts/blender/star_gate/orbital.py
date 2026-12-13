"""Machined sectors for the transfer tunnel, stator, induction coils and gimbal."""
from math import ceil, cos, radians, sin, tau
from random import Random

from stage import BLUE, GOLD, ICE, LILAC, WHITE, alloy, group, key, lamp, mesh, put, spin


class Sector:
    """Batch a sector into one mesh, then link its geometry around the axle."""

    def __init__(self):
        self.vertices = []
        self.faces = []
        self.materials = []
        self.indices = []

    def arc(self, r, width, a, extent, z, depth, mat, bevel=0, clip=0):
        """Annular stave with machined edges. Depth extends towards -Z."""
        b = min(bevel, width*.45, depth*.45)
        s = r+width
        d = z-depth
        section = [(r, d+b), (r, z-b), (r+b, z), (s-b, z),
                   (s, z-b), (s, d+b), (s-b, d), (r+b, d)] if b else [(r, d), (r, z), (s, z), (s, d)]
        steps = max(1, ceil(extent/2.2))
        start, stride = len(self.vertices), len(section)
        if mat not in self.materials:
            self.materials.append(mat)
        index = self.materials.index(mat)
        for i in range(steps+1):
            for j, (radius, height) in enumerate(section):
                trim = clip*abs((radius - r)/width - .5)*2
                angle = radians(a + trim + (extent - trim*2)*i/steps)
                self.vertices.append((radius*cos(angle), radius*sin(angle), height))
                if i:
                    k = start + (i-1)*stride
                    p, q = k+j, k+(j+1) % stride
                    self.faces.append((p, q, q+stride, p+stride))
                    self.indices.append(index)
        self.faces.extend([tuple(range(start, start+stride))[::-1], tuple(range(start+steps*stride, len(self.vertices)))])
        self.indices.extend([index, index])

    def array(self, collection, parent, name, count, phase=0):
        obj = mesh(collection, name, self.vertices, self.faces, None, parent)
        for mat in self.materials:
            obj.data.materials.append(mat)
        obj.data.polygons.foreach_set("material_index", self.indices)
        for i in range(count):
            part = obj if not i else put(collection, name, obj.data, parent)
            part.rotation_euler.z = radians(phase + 360*i/count)


def build():
    titanium = alloy("Milled titanium", (.29, .335, .44), .28, .87, True)
    chalk = alloy("Porcelain armour", (.59, .68, .8), .27, .6, True)
    graphite = alloy("Black ceramic", (.021, .034, .064), .28, .74, True)
    steel = alloy("Cold steel", (.076, .105, .155), .25, .91, True)
    trim = alloy("Palladium", (.52, .63, .79), .17, .95)
    copper = alloy("Anodised bronze", (.81, .265, .065), .27, .87)
    ice = lamp("Deuterium  /  arc", ICE, [(1, 5), (18, 11), (29, 32), (54, 3.5), (124, 2.3), (160, 31), (180, 2.7)])
    arc = lamp("Cobalt  /  undertow", BLUE, [(1, 3), (16, 7), (31, 25), (58, 3), (134, 2.3), (160, 18), (180, 2.3)])
    hot = lamp("Beacon  /  amber", GOLD, 7)
    white = lamp("Habitat lights", WHITE, 4)
    violet = lamp("Drive plasma", LILAC, 5.8)
    rng = Random(2076)
    gate = group("02  /  Helix • drive")
    axle = put(gate, "Drive axis")
    axle.location.z = -.86
    # The bearing brakes as the two counter-rotating iris leaves unfold.
    ring = put(gate, "Inner rotor", parent=axle)
    spin(ring, [(1, -129), (13, -90), (29, -4), (54, 28), (89, 35), (240, 102)])
    rotor = Sector()
    add = rotor.arc
    add(3.09, .32, .12, 29.76, .11, .65, steel, .036)
    add(3.035, .062, .15, 29.7, -.21, .25, trim, .014)
    add(3.013, .034, .31, 29.38, -.267, .062, ice)
    add(3.052, .09, .11, 29.78, .145, .212, graphite, .017)
    add(3.04, .04, .26, 29.48, .095, .05, arc, .008)
    add(3.10, .034, .11, 29.78, .154, .012, trim)
    add(3.18, .088, .25, 29.5, .167, .06, graphite, .014)
    for j in range(3):
        a = 10*j
        add(3.178, .033, a+.1, 9.66, .178, .024, ice if j == 1 else arc, .006)
        add(3.233, .026, a+.5, 8.5, .171, .007, copper)
    for j in range(22):
        add(3.018, .036, j*30/22, .18, -.095, .188, titanium)
    add(3.293, .096, .14, 29.72, .215, .14, titanium, .025, .25)
    for j in range(14):
        add(3.308, .043, 1.26+j*1.97, .84, .218, .012, graphite)
    rotor.array(gate, ring, "Induction • coil", 12)

    stator = put(gate, "Station frame", parent=axle)
    spin(stator, [(1, 29), (40, 18), (240, -10)])
    body = Sector()
    add = body.arc
    add(3.43, .66, .1, 59.8, .12, .79, graphite, .065)
    add(3.404, .084, .16, 59.68, .24, .64, steel, .024)
    add(3.424, .02, .34, 59.3, .25, .051, trim, .005)
    add(3.88, .115, .06, 59.88, .216, .122, copper, .02)
    add(4.045, .096, .18, 59.64, -.18, .51, trim, .02)
    add(4.13, .022, .6, 58.8, -.26, .26, arc)
    for j in range(6):
        a = 10*j
        add(3.49, .559, a+.6, 8.83, .243, .155, steel, .018, .31)
        add(3.52, .31, a+.84, 8.37, .294, .16, titanium if j in (1, 4) else steel, .022, .41)
        for k in range(5):
            add(3.54+k*.058, .02, a+1.12, 7.58, .318, .038, graphite)
        for k in range(6):
            add(3.85, .174, a+.97+1.37*k, .72, .302, .092, graphite, .011)
            if rng.random() < .62:
                add(3.88, .027, a+1.02+1.37*k, .39, .312, .024, rng.choice([white, hot, arc]))
    for a, length, plate in [(1, 8, graphite), (10.1, 15, titanium), (35, 15, titanium), (51, 8, graphite)]:
        add(3.502, .36, a, length, .412, .147, plate, .026, .82)
        add(3.519, .289, a+1, length-2, .421, .06, graphite if plate == graphite else steel, .009, .25)
        add(3.545, .013, a+2, length-4, .43, .02, trim)
        add(3.705, .034, a+1.56, length-3.12, .433, .025, hot if plate == graphite else arc)
        for j in range(3):
            add(3.585, .081, a+1.7+.53*j, .23, .431, .02, copper)
    # Six independent pointed armour shoes, with recessed louvres and latches.
    add(3.277, .98, 25.6, 8.8, .532, .94, graphite, .068, 1.12)
    add(3.336, .83, 26.27, 7.46, .596, .238, titanium, .036, .78)
    add(3.45, .62, 26.91, 6.18, .635, .12, steel, .021, .45)
    for k in range(10):
        add(3.489+k*.052, .027, 27.91, 4.18, .661, .041, graphite)
    add(3.33, .058, 27.41, 5.18, .62, .17, hot, .011)
    add(4.118, .06, 28, 4, .614, .13, copper)
    for a in [25.92, 33.55]:
        add(3.585, .333, a, .53, .635, .28, trim, .024)
    body.array(gate, stator, "Stator • armour", 6)

    shells = group("03  /  Vanes • counterweight")
    cradle = put(shells, "Gimbal pitch")
    cradle.location.z = -1.4
    key(cradle, 'rotation_euler', [(f, (radians(a), radians(b), 0)) for f, a, b in
                                   [(1, 42, -22), (32, -5, 7), (69, -18, 17), (180, -10, -14), (240, 8, -19)]])
    vanes = put(shells, "Breakaway sectors", parent=cradle)
    spin(vanes, [(1, 115), (27, 26), (65, -15), (240, -117)])
    vane = Sector()
    add = vane.arc
    add(4.46, .042, 0, 120, .047, .32, trim, .013)
    add(4.58, .032, 2, 116, .14, .05, titanium)
    add(4.612, .018, 5, 110, .13, .023, arc)
    for start in [1, 30, 59]:
        add(4.51, .482, start, 28, .153, .43, graphite, .039, .64)
        add(4.53, .115, start+.7, 26.6, .192, .149, titanium, .025, .23)
        add(4.54, .018, start+1, 26, .196, .08, arc)
        for j in range(15):
            add(4.67, .28, start+1.5+j*1.68, .63, .211, .139, steel, .008)
        add(4.673, .255, start+1, 26, .243, .081, steel, .021, .67)
        add(4.71, .133, start+2, 24, .253, .039, graphite, .012)
        add(4.722, .075, start+2.5, 23, .26, .024, arc if start == 30 else titanium, .01)
        for offset in [1.14, 25.6]:
            add(4.557, .474, start+offset, 1.16, .284, .593, copper, .026)
            add(4.69, .18, start+offset+.32, .53, .296, .022, hot)
    add(4.98, .088, 1.4, 85, -.18, .51, titanium, .025)
    for j in range(12):
        add(4.69, .116, 92+j*2, .64, .13, .09, white if j % 4 == 0 else steel)
    vane.array(shells, vanes, "Gyroscope • segment", 3)

    # Near-field architecture is on a bent approach line. It travels past
    # camera, never crossing the lens or intersecting the drive assembly.
    track = group("01  /  Departure lane")
    for i, (z, x, y, scale) in enumerate([(10.5, -.38, .18, 1.08), (16, -1.85, .97, 1.14),
                                        (22, -3.42, 1.87, .92), (27.8, -4.86, 2.78, .81)]):
        tunnel = put(track, f"Slip ring {i+1}")
        tunnel.location = x, y, z
        tunnel.scale = (scale,)*3
        spin(tunnel, [(1, 19*i), (45, 19*i + (26 if i%2 else -24)), (240, 19*i + (42 if i%2 else -48))])
        s = Sector()
        add = s.arc
        add(4.97, .39, .28, 44.44, .19, .82, graphite, .041)
        add(4.92, .071, .28, 44.44, .3, .26, steel, .017)
        add(4.907, .017, 1, 43, .27, .052, ice)
        add(4.931, .041, .58, 43.84, .321, .047, arc)
        add(5.054, .128, .42, 44.16, .245, .247, titanium, .018)
        for j in range(8):
            add(5.217, .335, j*5.6+.34, 5.03, .278, .73, steel, .026, .22)
            add(5.31, .025, j*5.6+1, 3.5, .287, .032, white if j%4 == 0 else violet)
        add(4.64, 1.2, 18, 9, .575, 1.75, graphite, .084, 1.13)
        add(4.78, .88, 19, 7, .668, .19, titanium, .047, .47)
        add(4.82, .45, 19.7, 5.6, .719, .21, graphite, .036)
        for j in range(3):
            add(4.865+.11*j, .036, 20, 5, .733, .06, hot)
        add(4.605, .065, 20, 5, .46, 1.39, graphite)
        for j in range(11):
            add(4.59, .035, 20.08, 4.84, .394-j*.12, .047, copper if j == 0 else steel)
        for a in [19.57, 24.95]:
            add(4.59, .117, a, .48, .367, 1.24, arc, .012)
        s.array(track, tunnel, f"Accelerator {i+1} • rails", 8)
