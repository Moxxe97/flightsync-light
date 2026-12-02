# Canada outline (`src/geo/canada-boundary.js`)

Generated, not hand-drawn (2026-12-02). Rebuild only when the policy or the
source data changes, then run `pnpm test` (`__tests__/geo/canada.test.js` pins
known points) and re-score stored flights ("Recompute from stored OFPs").

**Policy (owner's decision 2026-12-02):** Canadian sovereign territory = land
(incl. Canada's half of the Great Lakes) + 12 nm territorial sea measured from
the natural coastline (equidistance where it meets the USA, Greenland or
Saint-Pierre-et-Miquelon), **plus** the internal waters the owner counts: Gulf of
St. Lawrence; Hudson Bay, James Bay, Hudson Strait, Ungava Bay, Foxe Basin; the
channels of the Arctic archipelago. Open Arctic Ocean, Beaufort Sea, Baffin
Bay and Labrador Sea are outside. Not modelled: Canada's straight baselines
(they push the territorial sea further out along parts of Nova Scotia,
Newfoundland, Labrador and BC), so the outline is slightly conservative there.

Internal waters are found by closing every gap narrower than ~2 × 60 nm between
Canadian coasts and keeping the enclosed water, only inside three lat/lon boxes
(see `2_build_outline.py`), so open ocean is never added.

## Rebuild

```bash
python3 -m venv /tmp/canada-venv && /tmp/canada-venv/bin/pip install shapely pyproj numpy pyshp
mkdir /tmp/ne && cd /tmp/ne && curl -LO https://naciscdn.org/naturalearth/10m/cultural/ne_10m_admin_0_countries.zip && unzip ne_10m_admin_0_countries.zip
cd <repo>/packages/core/scripts/canada-boundary
/tmp/canada-venv/bin/python -I 1_build_reference.py /tmp/ne/ne_10m_admin_0_countries.shp /tmp/ref.pkl
/tmp/canada-venv/bin/python -I 2_build_outline.py /tmp/ref.pkl /tmp/outline.json
python3 -I 3_export_js.py /tmp/outline.json ../../src/geo/canada-boundary.js
```

Natural Earth 10m borders are good to roughly a kilometre (narrow border
rivers such as the St. Croix are coarser): far below anything that changes a
flight's Canadian time, but don't write tests on points that close to a border.
