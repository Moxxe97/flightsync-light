# Builds the app's new Canada outline from the validation reference:
#   land ∪ 12 nm territorial sea (equidistance where it meets the US / Greenland /
#   St-Pierre-et-Miquelon), plus the internal waters the owner keeps counting
#   (2026-12-02): Gulf of St. Lawrence, Hudson Bay complex, Arctic archipelago.
# Internal waters = enclosed water left after closing every gap narrower than
# ~2×R between Canadian coasts, restricted to those three areas, so open ocean
# (Beaufort Sea, Arctic Ocean, Baffin Bay, Labrador Sea) is never added.
import sys, pickle, json, time
import numpy as np, shapely
from shapely.geometry import box, Polygon, MultiPolygon, mapping
from shapely.ops import unary_union, transform
from pyproj import Transformer

ref = pickle.load(open(sys.argv[1], 'rb'))
out = sys.argv[2]
can, oth, cb, ob = ref['can'], ref['oth'], ref['can_buf'], ref['oth_buf']
fwd = Transformer.from_crs('EPSG:4326', 'EPSG:3978', always_xy=True)
inv = Transformer.from_crs('EPSG:3978', 'EPSG:4326', always_xy=True)
KM = 1000.0; NM = 1852.0
t0 = time.time()

# 1. Unambiguous part: Canadian land, and water within 12 nm of it that is not
#    within 12 nm of another country.
base = unary_union([can, cb.difference(ob).difference(oth)])
# 2. Overlapping 12 nm zones: equidistance, on a 1 km grid (small areas).
amb = cb.intersection(ob).difference(can).difference(oth)
add = []
for part in getattr(amb, 'geoms', [amb]):
    if part.is_empty or part.area < 1e6: continue
    x0, y0, x1, y1 = part.bounds
    xs = np.arange(x0, x1 + KM, KM); ys = np.arange(y0, y1 + KM, KM)
    X, Y = np.meshgrid(xs, ys); X, Y = X.ravel(), Y.ravel()
    inside = shapely.contains_xy(part, X, Y)
    X, Y = X[inside], Y[inside]
    if not len(X): continue
    pts = shapely.points(X, Y)
    mine = shapely.distance(pts, can) <= shapely.distance(pts, oth)
    cells = [box(x - KM / 2, y - KM / 2, x + KM / 2, y + KM / 2) for x, y in zip(X[mine], Y[mine])]
    if cells: add.append(unary_union(cells).intersection(part))
base = unary_union([base] + add)
print('base built %.0fs' % (time.time() - t0))

# 3. Internal waters the owner keeps counting.
def lonlat_box(w, s, e, n):
    return transform(fwd.transform, Polygon([(w, s), (e, s), (e, n), (w, n)]).segmentize(0.5))
masks = unary_union([
    lonlat_box(-70.6, 45.5, -55.4, 52.3),   # Gulf of St. Lawrence
    lonlat_box(-96.0, 50.5, -63.0, 70.8),   # Hudson Bay, James Bay, Hudson Strait, Ungava Bay, Foxe Basin
    lonlat_box(-141.0, 67.5, -60.0, 84.0),  # Arctic archipelago channels
])
R = 60 * NM
closed = base.buffer(R, resolution=4).buffer(-R, resolution=4)
filled = unary_union([Polygon(p.exterior) for p in getattr(closed, 'geoms', [closed])])
fill = filled.difference(base).intersection(masks).difference(ob).difference(oth)
final = unary_union([base, fill])
print('internal waters added: %.0f km²  (%.0fs)' % (fill.area / 1e6, time.time() - t0))

# 4. Simplify (≤ 1 nm), keep polygons only, drop slivers and tiny holes
#    (≤ 25 km²: 1 km-grid leftovers along the equidistance lines), back to lon/lat.
polys_full = [g for g in getattr(final, 'geoms', [final]) if g.geom_type == 'Polygon']
simple = MultiPolygon(polys_full).simplify(1.0 * NM, preserve_topology=True)
polys = [Polygon(p.exterior, [h for h in p.interiors if Polygon(h).area > 25e6])
         for p in getattr(simple, 'geoms', [simple]) if p.geom_type == 'Polygon' and p.area > 20e6]
rings = []
for p in polys:
    for ring in [p.exterior] + list(p.interiors):
        lon, lat = inv.transform(*ring.xy)
        rings.append([[round(a, 4), round(b, 4)] for a, b in zip(lon, lat)])
nv = sum(len(r) for r in rings)
json.dump(rings, open(out, 'w'))
print('polygons %d, rings %d, vertices %d  (%.0fs)' % (len(polys), len(rings), nv, time.time() - t0))
