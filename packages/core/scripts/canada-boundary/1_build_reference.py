# Reference "sovereign territory": Natural Earth 10m Canada land (incl. its half
# of the Great Lakes) ∪ water within 12 nm of it, minus other countries' land,
# with overlapping 12 nm zones split by equidistance. Projected in EPSG:3978
# (NAD83 Canada Atlas Lambert) for the buffer (scale error ≤ ~6 % → ≤ 0.7 nm on 12 nm).
import sys, pickle, time
import shapefile, shapely
from shapely.geometry import shape, box
from shapely.ops import transform, unary_union
from pyproj import Transformer

shp, out = sys.argv[1], sys.argv[2]
t0 = time.time()
r = shapefile.Reader(shp)
fields = [f[0] for f in r.fields[1:]]
iA3, iAd = fields.index('ADM0_A3'), fields.index('ADMIN')
region = box(-180, 30, -30, 86)
can, others = None, []
for sr in r.iterShapeRecords():
    a3, name = sr.record[iA3], sr.record[iAd]
    g = shape(sr.shape.__geo_interface__)
    if a3 == 'CAN':
        can = g
    elif g.intersects(region):
        others.append((name, g.intersection(region)))
print('others in region:', sorted(n for n, _ in others))
fwd = Transformer.from_crs('EPSG:4326', 'EPSG:3978', always_xy=True)
proj = lambda g: shapely.make_valid(transform(fwd.transform, g))
can_p = proj(can)
# Only these can reach Canada's 12 nm zone (Russia/Bermuda/Mexico are far away).
oth_p = unary_union([proj(g) for n, g in others if n in ('United States of America', 'Greenland', 'Saint Pierre and Miquelon')])
NM = 1852.0
can_buf = can_p.buffer(12 * NM, resolution=8)
oth_buf = oth_p.buffer(12 * NM, resolution=8)
pickle.dump({'can': can_p, 'oth': oth_p, 'can_buf': can_buf, 'oth_buf': oth_buf}, open(out, 'wb'))
print('built in %.0fs' % (time.time() - t0))
