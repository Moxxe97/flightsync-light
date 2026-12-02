import { isInCanada } from './canada.js';

// Haversine great-circle distance in nautical miles.
const EARTH_RADIUS_NM = 3440.065;

export function haversineDistance(lat1, lon1, lat2, lon2) {
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
            Math.sin(dLon / 2) ** 2;
  // Clamp: for near-antipodal pairs, floating-point error can push `a`
  // fractionally above 1, making Math.sqrt(a) > 1 and Math.asin(...) return
  // NaN. Clamping to 1 caps the result at the true antipodal distance.
  return 2 * EARTH_RADIUS_NM * Math.asin(Math.sqrt(Math.min(1, a)));
}

// Intermediate point along a great circle, fraction f ∈ [0,1].
function greatCircleIntermediate(lat1, lon1, lat2, lon2, f) {
  const toRad = d => d * Math.PI / 180;
  const toDeg = r => r * 180 / Math.PI;
  const φ1 = toRad(lat1), φ2 = toRad(lat2);
  const λ1 = toRad(lon1), λ2 = toRad(lon2);
  const d = 2 * Math.asin(Math.sqrt(Math.min(1,
    Math.sin((φ2 - φ1) / 2) ** 2 +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin((λ2 - λ1) / 2) ** 2
  )));
  if (d === 0) return [lat1, lon1];
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
  const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
  const z = A * Math.sin(φ1) + B * Math.sin(φ2);
  const φ = Math.atan2(z, Math.sqrt(x * x + y * y));
  const λ = Math.atan2(y, x);
  return [toDeg(φ), toDeg(λ)];
}

// Fraction (0..1) of the great-circle route between two points that lies over
// Canada, by walking in ~5 nm steps and testing midpoint membership. Sampling
// the whole arc — not just the endpoints — means a leg that enters AND exits
// Canada (e.g. crosses the US then re-enters over the Maritimes), or one whose
// endpoints are both Canadian but whose path bows into the US, is measured
// correctly instead of being scored all-or-nothing.
export function greatCircleCanadianFraction(lat1, lon1, lat2, lon2) {
  const total = haversineDistance(lat1, lon1, lat2, lon2);
  // Defense-in-depth: never propagate a non-finite distance (e.g. from
  // malformed/NaN input coordinates) into the fraction calculation.
  if (!Number.isFinite(total) || total === 0) return 0;
  // 5 nm (was 20): measured 2026-12-02 over 2 448 routes/rays, the worst
  // per-path error drops from 39 nm (4.9 min) to 16.5 nm (2.1 min); mean ~0.
  const stepNm = 5;
  const steps = Math.max(1, Math.ceil(total / stepNm));
  let inSteps = 0;
  for (let i = 0; i < steps; i++) {
    const midF = (i + 0.5) / steps;
    const [lat, lon] = greatCircleIntermediate(lat1, lon1, lat2, lon2, midF);
    if (isInCanada(lat, lon)) inSteps++;
  }
  return inSteps / steps;
}

// Approximate distance flown over Canada along the great-circle route.
export function greatCircleCanadianDistance(lat1, lon1, lat2, lon2) {
  const total = haversineDistance(lat1, lon1, lat2, lon2);
  // Defense-in-depth: never propagate a non-finite distance into the result.
  if (!Number.isFinite(total)) return 0;
  return Math.round(total * greatCircleCanadianFraction(lat1, lon1, lat2, lon2));
}
