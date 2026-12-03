// Data for the year globe (owner's request 2026-12-03): when the app opens, a
// globe draws this year's flights in date order, the part over Canada in amber.
//
// Routes use the real planned track from one stored flight plan per route,
// kept on this device (localStorage), and fall back to a direct line between
// the two airports. The intro can be turned off per device.
import { AIRPORTS, toIata } from '@flightsync/core/data';
import { isInCanada } from '@flightsync/core/geo';
import { parseWaypointsFromOFP } from '@flightsync/core/parsing';

export const TRACKS_KEY = 'fsl-route-tracks';
export const INTRO_KEY = 'fsl-intro-globe';

const round2 = (x) => Math.round(x * 100) / 100;
const EARTH_NM = 3440.065;
const RAD = Math.PI / 180;

// This calendar year's flights that can be placed on the globe, oldest first.
export function yearFlights(flights, today) {
  const prefix = `${today.getFullYear()}-`;
  return (flights || [])
    .filter((f) => typeof f?.date === 'string' && f.date.startsWith(prefix))
    .map((f) => {
      const dep = toIata(f.departure || '');
      const arr = toIata(f.arrival || '');
      return { date: f.date, flightNumber: f.flightNumber || '', dep, arr, route: `${dep}-${arr}`, hours: Number.isFinite(f.totalTime) ? f.totalTime : 0 };
    })
    .filter((f) => f.dep && f.arr && f.dep !== f.arr && AIRPORTS[f.dep] && AIRPORTS[f.arr])
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function yearTotals(list) {
  const airports = new Set(list.flatMap((f) => [f.dep, f.arr]));
  return { flights: list.length, hours: Math.round(list.reduce((s, f) => s + f.hours, 0)), airports: airports.size };
}

function distanceNm([la1, lo1], [la2, lo2]) {
  const p1 = la1 * RAD, p2 = la2 * RAD, dl = (lo2 - lo1) * RAD;
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_NM * Math.asin(Math.sqrt(Math.min(1, h)));
}

function between([la1, lo1], [la2, lo2], f) {
  const p1 = la1 * RAD, p2 = la2 * RAD, l1 = lo1 * RAD, l2 = lo2 * RAD;
  const d = distanceNm([la1, lo1], [la2, lo2]) / EARTH_NM;
  if (d === 0) return [la1, lo1];
  const a = Math.sin((1 - f) * d) / Math.sin(d), b = Math.sin(f * d) / Math.sin(d);
  const x = a * Math.cos(p1) * Math.cos(l1) + b * Math.cos(p2) * Math.cos(l2);
  const y = a * Math.cos(p1) * Math.sin(l1) + b * Math.cos(p2) * Math.sin(l2);
  const z = a * Math.sin(p1) + b * Math.sin(p2);
  return [Math.atan2(z, Math.sqrt(x * x + y * y)) / RAD, Math.atan2(y, x) / RAD];
}

// [[lat, lon], ...] → [[lon, lat, overCanada 0|1], ...] about every stepNm along
// the great circle of each leg (lon first, as the map library expects).
export function densifyRoute(points, stepNm = 25) {
  const out = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const n = Math.max(1, Math.ceil(distanceNm(points[i], points[i + 1]) / stepNm));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const [lat, lon] = k === 0 ? points[i] : k === n ? points[i + 1] : between(points[i], points[i + 1], k / n);
      out.push([round2(lon), round2(lat), isInCanada(lat, lon) ? 1 : 0]);
    }
  }
  return out;
}

// A flight plan's full text → its flight-log waypoints as [lat, lon].
export function trackFromText(text) {
  const track = parseWaypointsFromOFP(text || '').map((w) => [round2(w.lat), round2(w.lon)]);
  return track.length >= 2 ? track : [];
}

const validTrack = (t) => Array.isArray(t) && t.length >= 2 && t.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));

// Sampled points for one route: its stored track, else a direct line.
export function routePoints(route, tracks) {
  if (validTrack(tracks?.[route])) return densifyRoute(tracks[route]);
  const [dep, arr] = route.split('-');
  if (!AIRPORTS[dep] || !AIRPORTS[arr]) return [];
  return densifyRoute([[AIRPORTS[dep].lat, AIRPORTS[dep].lon], [AIRPORTS[arr].lat, AIRPORTS[arr].lon]]);
}

export function readTracks() {
  try {
    const raw = localStorage.getItem(TRACKS_KEY);
    const all = raw ? JSON.parse(raw) : {};
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

export function saveTrack(route, track) {
  if (!route || !validTrack(track)) return;
  const all = readTracks();
  all[route] = track;
  try { localStorage.setItem(TRACKS_KEY, JSON.stringify(all)); } catch { /* storage full or refused: the globe draws a direct line */ }
}

export function introEnabled() {
  try { return localStorage.getItem(INTRO_KEY) !== 'off'; } catch { return true; }
}

export function setIntroEnabled(on) {
  try {
    if (on) localStorage.removeItem(INTRO_KEY);
    else localStorage.setItem(INTRO_KEY, 'off');
  } catch { /* refused storage: the setting lasts until the app closes */ }
}
