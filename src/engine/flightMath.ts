import { AIRPORTS } from '../data';
import corridorsData from '../data/corridors.json';
import type {
  Aircraft,
  Airport,
  AirwayWaypoint,
  FlightPhase,
  FlightRouteGeoJson,
  FlightTelemetry,
  GeoJsonLineFeature,
  GeoJsonPointFeature,
  GeoJsonWaypointFeature,
  GeoPoint,
  HistoryRoutesGeoJson,
  RouteRecommendation,
} from '../types';
import { routeAirwayPath } from './airwayRouter';

const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_NM = 1.852;
const FT_TO_KM = 0.0003048;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_ROUTE_CACHE_SIZE = 64;
const MAX_NEARBY_HUBS = 24;
const MAX_HISTORY_COORDS = 96;

const PHASE_BOUNDS = {
  BOARDING_END: 0.04,
  TAXI_END: 0.08,
  CLIMB_END: 0.22,
  CRUISE_END: 0.78,
  DESCENT_END: 0.92,
  LANDING_END: 0.99,
} as const;

type Vec3 = readonly [number, number, number];

interface CorridorWaypoint {
  lat: number;
  lon: number;
  name?: string;
}

interface CorridorPairEntry {
  label: string;
  waypoints: CorridorWaypoint[];
}

interface RegionCorridorEntry {
  from: string[];
  to: string[];
  label: string;
  waypoints: CorridorWaypoint[];
}

interface CorridorsFile {
  version: number;
  pairs: Record<string, CorridorPairEntry>;
  regionCorridors: RegionCorridorEntry[];
}

interface ResolvedCorridor {
  label: string | null;
  waypoints: CorridorWaypoint[];
}

interface SampledRoute {
  originIata: string;
  destinationIata: string;
  points: GeoPoint[];
  unwrappedLons: number[];
  cumDistKm: number[];
  totalDistanceKm: number;
  sidKm: number;
  starKm: number;
  depRunway: { designator: string; headingDeg: number };
  arrRunway: { designator: string; headingDeg: number };
  corridorLabel: string | null;
  corridorWaypointCount: number;
  waypoints: AirwayWaypoint[];
  primaryAirway: string | null;
}

const CORRIDORS = corridorsData as CorridorsFile;
const routeCache = new Map<string, SampledRoute>();

const IN_WEST_IATAS = new Set(['BOM', 'AMD', 'GOI', 'PNQ', 'UDR', 'IDR']);
const IN_SOUTH_IATAS = new Set(['BLR', 'HYD', 'MAA', 'COK', 'TRV', 'CJB', 'VTZ', 'CMB', 'MLE']);
const IN_NORTH_IATAS = new Set(['DEL', 'JAI', 'LKO', 'IXC', 'ATQ', 'SXR', 'NAG', 'KTM']);
const IN_EAST_IATAS = new Set(['CCU', 'BBI', 'GAU', 'IXB', 'PAT']);
const ME_IATAS = new Set(['DXB', 'DOH', 'AUH']);
const NA_EAST_IATAS = new Set(['JFK', 'EWR', 'BOS', 'IAD', 'MIA', 'ATL', 'ORD', 'DTW', 'MSP', 'YYZ']);
const NA_WEST_IATAS = new Set(['LAX', 'SFO', 'SEA', 'DEN', 'LAS', 'PHX', 'DFW', 'IAH', 'YVR']);
const SE_ASIA_IATAS = new Set(['SIN', 'KUL', 'BKK']);
const EAST_ASIA_IATAS = new Set(['HKG', 'TPE', 'PVG', 'PEK', 'ICN', 'HND', 'NRT']);
const OCEANIA_IATAS = new Set(['SYD', 'MEL', 'AKL']);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeDeg(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

function normalizeLon(lon: number): number {
  return (((lon + 540) % 360) + 360) % 360 - 180;
}

function angularDiffDeg(a: number, b: number): number {
  return ((b - a + 540) % 360) - 180;
}

function easeOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return 1 - (1 - x) ** 3;
}

function easeInOutQuad(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
}

function toVec3(p: GeoPoint): Vec3 {
  const lat = p.lat * DEG_TO_RAD;
  const lon = p.lon * DEG_TO_RAD;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lon), cosLat * Math.sin(lon), Math.sin(lat)];
}

function fromVec3(v: Vec3): GeoPoint {
  const [x, y, z] = v;
  const hyp = Math.hypot(x, y);
  return {
    lat: Math.atan2(z, hyp) * RAD_TO_DEG,
    lon: normalizeLon(Math.atan2(y, x) * RAD_TO_DEG),
  };
}

function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function subVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scaleVec3(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function lenVec3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-15) {
    return [1, 0, 0];
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Unit tangent vector on the sphere at point `p` pointing along compass `bearingDeg`.
 */
function tangentVec3At(p: GeoPoint, bearingDeg: number): Vec3 {
  const pv = toVec3(p);
  const rawEast: Vec3 = [-pv[1], pv[0], 0];
  const east = lenVec3(rawEast) > 1e-9 ? normalizeVec3(rawEast) : ([0, 1, 0] as Vec3);
  const north = normalizeVec3(cross(pv, east));
  const brng = normalizeDeg(bearingDeg) * DEG_TO_RAD;
  return normalizeVec3(addVec3(scaleVec3(north, Math.cos(brng)), scaleVec3(east, Math.sin(brng))));
}

function destinationPoint(origin: GeoPoint, bearingDeg: number, distanceKm: number): GeoPoint {
  if (distanceKm === 0) {
    return { lat: origin.lat, lon: origin.lon };
  }
  const lat1 = origin.lat * DEG_TO_RAD;
  const lon1 = origin.lon * DEG_TO_RAD;
  const brng = normalizeDeg(bearingDeg) * DEG_TO_RAD;
  const angularDist = distanceKm / EARTH_RADIUS_KM;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinD = Math.sin(angularDist);
  const cosD = Math.cos(angularDist);

  const sinLat2 = clamp(sinLat1 * cosD + cosLat1 * sinD * Math.cos(brng), -1, 1);
  const lat2 = Math.asin(sinLat2);
  const lon2 =
    lon1 + Math.atan2(Math.sin(brng) * sinD * cosLat1, cosD - sinLat1 * sinLat2);

  return {
    lat: lat2 * RAD_TO_DEG,
    lon: normalizeLon(lon2 * RAD_TO_DEG),
  };
}

function slerpVec3(va: Vec3, vb: Vec3, t: number): Vec3 {
  if (t <= 0) return va;
  if (t >= 1) return vb;

  const cosOmega = clamp(dot(va, vb), -1, 1);
  const omega = Math.acos(cosOmega);
  const sinOmega = Math.sin(omega);

  if (omega < 1e-9) {
    return normalizeVec3([
      va[0] + (vb[0] - va[0]) * t,
      va[1] + (vb[1] - va[1]) * t,
      va[2] + (vb[2] - va[2]) * t,
    ]);
  }

  // Handle antipodal or near-antipodal points via a deterministic orthogonal great circle.
  if (sinOmega < 1e-6) {
    const ref: Vec3 = Math.abs(va[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const axis = normalizeVec3(cross(va, ref));
    const ortho = normalizeVec3(cross(axis, va));
    const angle = Math.PI * t;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    return [
      va[0] * cosA + ortho[0] * sinA,
      va[1] * cosA + ortho[1] * sinA,
      va[2] * cosA + ortho[2] * sinA,
    ];
  }

  const w1 = Math.sin((1 - t) * omega) / sinOmega;
  const w2 = Math.sin(t * omega) / sinOmega;
  return [
    va[0] * w1 + vb[0] * w2,
    va[1] * w1 + vb[1] * w2,
    va[2] * w1 + vb[2] * w2,
  ];
}

function unwrapLongitudes(points: GeoPoint[]): number[] {
  if (points.length === 0) return [];
  const unwrapped = new Array<number>(points.length);
  unwrapped[0] = points[0].lon;
  for (let i = 1; i < points.length; i++) {
    let dLon = points[i].lon - points[i - 1].lon;
    while (dLon > 180) dLon -= 360;
    while (dLon < -180) dLon += 360;
    unwrapped[i] = unwrapped[i - 1] + dLon;
  }
  return unwrapped;
}

function getCorridorRegions(airport: Airport): string[] {
  const code = airport.iata.trim().toUpperCase();
  const tags: string[] = [];

  if (IN_WEST_IATAS.has(code)) {
    tags.push('IN_WEST', 'IN');
  } else if (IN_SOUTH_IATAS.has(code)) {
    tags.push('IN_SOUTH', 'IN');
  } else if (IN_NORTH_IATAS.has(code)) {
    tags.push('IN_NORTH', 'IN');
  } else if (IN_EAST_IATAS.has(code)) {
    tags.push('IN_EAST', 'IN');
  } else if (airport.region === 'IN') {
    tags.push(airport.lon < 75.5 ? 'IN_WEST' : airport.lat > 24 ? 'IN_NORTH' : 'IN_SOUTH', 'IN');
  } else if (airport.region === 'EU') {
    tags.push('EU');
  } else if (ME_IATAS.has(code)) {
    tags.push('ME');
  } else if (NA_EAST_IATAS.has(code)) {
    tags.push('NA_EAST', 'US');
  } else if (NA_WEST_IATAS.has(code)) {
    tags.push('NA_WEST', 'US');
  } else if (airport.region === 'US') {
    tags.push(airport.lon > -95 ? 'NA_EAST' : 'NA_WEST', 'US');
  } else if (SE_ASIA_IATAS.has(code)) {
    tags.push('SE_ASIA', 'GLOBAL_EAST');
  } else if (EAST_ASIA_IATAS.has(code)) {
    tags.push('EAST_ASIA', 'GLOBAL_EAST');
  } else if (OCEANIA_IATAS.has(code)) {
    tags.push('OCEANIA', 'GLOBAL_EAST');
  } else {
    tags.push(airport.region);
  }

  return tags;
}

function filterRegionWaypoints(
  origin: Airport,
  destination: Airport,
  rawWaypoints: CorridorWaypoint[],
): CorridorWaypoint[] {
  const directKm = haversineDistanceKm(origin, destination);
  if (directKm < 250 || rawWaypoints.length === 0) {
    return [];
  }

  const va = toVec3(origin);
  const vb = toVec3(destination);
  const chord = subVec3(vb, va);
  const chordLenSq = dot(chord, chord);
  if (chordLenSq < 1e-8) {
    return [];
  }

  const kept: CorridorWaypoint[] = [];
  let lastProj = 0.02;

  for (const wp of rawWaypoints) {
    const distFromOrigin = haversineDistanceKm(origin, wp);
    const distToDest = haversineDistanceKm(wp, destination);
    if (distFromOrigin < 160 || distToDest < 160) {
      continue;
    }

    const vw = toVec3(wp);
    const proj = dot(subVec3(vw, va), chord) / chordLenSq;
    if (proj < 0.03 || proj > 0.97) {
      continue;
    }
    if (proj < lastProj - 0.025) {
      continue;
    }
    lastProj = Math.max(lastProj, proj);
    kept.push(wp);
  }

  return kept;
}

function resolveCorridor(origin: Airport, destination: Airport): ResolvedCorridor {
  const oCode = origin.iata.trim().toUpperCase();
  const dCode = destination.iata.trim().toUpperCase();

  const forwardKey = `${oCode}-${dCode}`;
  const forwardPair = CORRIDORS.pairs[forwardKey];
  if (forwardPair) {
    const wps = forwardPair.waypoints.filter(
      (wp) =>
        haversineDistanceKm(origin, wp) >= 45 && haversineDistanceKm(wp, destination) >= 45,
    );
    return { label: forwardPair.label, waypoints: wps };
  }

  const reverseKey = `${dCode}-${oCode}`;
  const reversePair = CORRIDORS.pairs[reverseKey];
  if (reversePair) {
    const wps = [...reversePair.waypoints]
      .reverse()
      .filter(
        (wp) =>
          haversineDistanceKm(origin, wp) >= 45 && haversineDistanceKm(wp, destination) >= 45,
      );
    return { label: reversePair.label, waypoints: wps };
  }

  const oTags = getCorridorRegions(origin);
  const dTags = getCorridorRegions(destination);

  for (const entry of CORRIDORS.regionCorridors) {
    const forwardMatch =
      entry.from.some((t) => oTags.includes(t)) && entry.to.some((t) => dTags.includes(t));
    if (forwardMatch) {
      const wps = filterRegionWaypoints(origin, destination, entry.waypoints);
      if (wps.length > 0) {
        return { label: entry.label, waypoints: wps };
      }
    }

    const reverseMatch =
      entry.to.some((t) => oTags.includes(t)) && entry.from.some((t) => dTags.includes(t));
    if (reverseMatch) {
      const wps = filterRegionWaypoints(origin, destination, [...entry.waypoints].reverse());
      if (wps.length > 0) {
        return { label: entry.label, waypoints: wps };
      }
    }
  }

  return { label: null, waypoints: [] };
}

function evalCubicBezierOnSphere(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const u = 1 - t;
  const b0 = u * u * u;
  const b1 = 3 * u * u * t;
  const b2 = 3 * u * t * t;
  const b3 = t * t * t;
  return normalizeVec3([
    p0[0] * b0 + p1[0] * b1 + p2[0] * b2 + p3[0] * b3,
    p0[1] * b0 + p1[1] * b1 + p2[1] * b2 + p3[1] * b3,
    p0[2] * b0 + p1[2] * b1 + p2[2] * b2 + p3[2] * b3,
  ]);
}

function evalCentripetalCatmullRomVec3(
  p0: Vec3,
  p1: Vec3,
  p2: Vec3,
  p3: Vec3,
  u: number,
): Vec3 {
  const d01 = Math.max(1e-6, lenVec3(subVec3(p1, p0)));
  const d12 = Math.max(1e-6, lenVec3(subVec3(p2, p1)));
  const d23 = Math.max(1e-6, lenVec3(subVec3(p3, p2)));

  const t0 = 0;
  const t1 = t0 + Math.sqrt(d01);
  const t2 = t1 + Math.sqrt(d12);
  const t3 = t2 + Math.sqrt(d23);
  const t = t1 + (t2 - t1) * clamp(u, 0, 1);

  const mix = (a: Vec3, b: Vec3, ta: number, tb: number): Vec3 => {
    const denom = tb - ta;
    if (Math.abs(denom) < 1e-12) return a;
    const wa = (tb - t) / denom;
    const wb = (t - ta) / denom;
    return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
  };

  const a1 = mix(p0, p1, t0, t1);
  const a2 = mix(p1, p2, t1, t2);
  const a3 = mix(p2, p3, t2, t3);
  const b1 = mix(a1, a2, t0, t2);
  const b2 = mix(a2, a3, t1, t3);
  return normalizeVec3(mix(b1, b2, t1, t2));
}

function pushUniquePoint(points: GeoPoint[], candidate: GeoPoint): void {
  const prev = points[points.length - 1];
  if (!prev) {
    points.push(candidate);
    return;
  }
  if (Math.abs(prev.lat - candidate.lat) < 1e-6 && Math.abs(prev.lon - candidate.lon) < 1e-6) {
    return;
  }
  points.push(candidate);
}

function buildSampledRoute(origin: Airport, destination: Airport): SampledRoute {
  const directKm = haversineDistanceKm(origin, destination);
  const airwayRoute = routeAirwayPath(origin, destination);
  const fallbackCorridor =
    airwayRoute.waypoints.length === 0 ? resolveCorridor(origin, destination) : null;

  const namedWaypoints: AirwayWaypoint[] =
    airwayRoute.waypoints.length > 0
      ? airwayRoute.waypoints
      : (fallbackCorridor?.waypoints ?? []).map((wp, idx) => ({
          code: (wp.name ?? `WPT${String(idx + 1).padStart(2, '0')}`).toUpperCase().slice(0, 5),
          lat: wp.lat,
          lon: wp.lon,
          airway: fallbackCorridor?.label ?? undefined,
        }));

  const waypoints: GeoPoint[] = namedWaypoints;
  const primaryAirway = airwayRoute.primaryAirway ?? fallbackCorridor?.label ?? null;

  const firstTarget: GeoPoint = waypoints[0] ?? destination;
  const lastTarget: GeoPoint = waypoints[waypoints.length - 1] ?? origin;

  const depGcBearing = initialBearingDeg(origin, firstTarget);
  const depRunway = getActiveRunwayHeading(origin, depGcBearing);
  const arrGcBearing = normalizeDeg(initialBearingDeg(destination, lastTarget) + 180);
  const arrRunway = getActiveRunwayHeading(destination, arrGcBearing);

  if (directKm < 0.05) {
    return {
      originIata: origin.iata,
      destinationIata: destination.iata,
      points: [
        { lat: origin.lat, lon: origin.lon },
        { lat: destination.lat, lon: destination.lon },
      ],
      unwrappedLons: [origin.lon, destination.lon],
      cumDistKm: [0, 0],
      totalDistanceKm: 0,
      sidKm: 0,
      starKm: 0,
      depRunway,
      arrRunway,
      corridorLabel: null,
      corridorWaypointCount: 0,
      waypoints: [],
      primaryAirway: null,
    };
  }

  const firstLegKm = haversineDistanceKm(origin, firstTarget);
  const lastLegKm = haversineDistanceKm(lastTarget, destination);

  // Straight runway climb-out / final approach lengths (scaled gracefully to route distance).
  const baseRunwayKm = directKm < 40 ? directKm * 0.12 : clamp(directKm * 0.018, 8, 25);
  const sidTurnAngleRad = Math.abs(angularDiffDeg(depRunway.headingDeg, depGcBearing)) * DEG_TO_RAD;
  const starTurnAngleRad = Math.abs(angularDiffDeg(arrGcBearing, arrRunway.headingDeg)) * DEG_TO_RAD;

  const sidMaxBudget = firstLegKm * (waypoints.length > 0 ? 0.72 : 0.45);
  const sidKm = Math.min(baseRunwayKm, sidMaxBudget * 0.28);
  const sidLeadKm = Math.min(
    sidMaxBudget - sidKm,
    clamp(firstLegKm * 0.28, Math.max(12, sidKm * 1.6), 75 + sidTurnAngleRad * 65),
  );

  const starMaxBudget = lastLegKm * (waypoints.length > 0 ? 0.72 : 0.45);
  const starKm = Math.min(baseRunwayKm, starMaxBudget * 0.28);
  const starLeadKm = Math.min(
    starMaxBudget - starKm,
    clamp(lastLegKm * 0.28, Math.max(12, starKm * 1.6), 75 + starTurnAngleRad * 65),
  );

  const sidEnd = destinationPoint(origin, depRunway.headingDeg, sidKm);
  const sidJoin = slerpGreatCircle(
    origin,
    firstTarget,
    clamp((sidKm + sidLeadKm) / Math.max(0.1, firstLegKm), 0.005, 0.72),
  );
  const sidJoinBearing = initialBearingDeg(sidJoin, firstTarget);

  const starStart = destinationPoint(destination, normalizeDeg(arrRunway.headingDeg + 180), starKm);
  const starSplit = slerpGreatCircle(
    destination,
    lastTarget,
    clamp((starKm + starLeadKm) / Math.max(0.1, lastLegKm), 0.005, 0.72),
  );
  const starSplitBearing = normalizeDeg(initialBearingDeg(starSplit, lastTarget) + 180);

  const points: GeoPoint[] = [];

  // 1) Straight SID climb-out aligned strictly with origin active runway heading.
  const sidStraightSteps = 4;
  for (let i = 0; i <= sidStraightSteps; i++) {
    const d = (i / sidStraightSteps) * sidKm;
    pushUniquePoint(points, destinationPoint(origin, depRunway.headingDeg, d));
  }

  // 2) Smooth cubic Bezier SID turn from runway axis onto initial airway bearing.
  const sidHandleRad = (Math.max(4, sidLeadKm) * 0.42) / EARTH_RADIUS_KM;
  const sidB0 = toVec3(sidEnd);
  const sidB1 = addVec3(sidB0, scaleVec3(tangentVec3At(sidEnd, depRunway.headingDeg), sidHandleRad));
  const sidB3 = toVec3(sidJoin);
  const sidB2 = subVec3(sidB3, scaleVec3(tangentVec3At(sidJoin, sidJoinBearing), sidHandleRad));
  const turnSteps = 16;
  for (let i = 1; i <= turnSteps; i++) {
    pushUniquePoint(points, fromVec3(evalCubicBezierOnSphere(sidB0, sidB1, sidB2, sidB3, i / turnSteps)));
  }

  // 3) Smooth geodesic centripetal Catmull-Rom spline across corridor waypoints.
  const enroutePoints: GeoPoint[] = [sidJoin, ...waypoints, starSplit];
  const enrouteVecs = enroutePoints.map(toVec3);

  if (enrouteVecs.length === 2) {
    const legKm = haversineDistanceKm(sidJoin, starSplit);
    const steps = clamp(Math.ceil(legKm / 120), 12, 96);
    for (let i = 1; i <= steps; i++) {
      pushUniquePoint(points, fromVec3(slerpVec3(enrouteVecs[0], enrouteVecs[1], i / steps)));
    }
  } else {
    const startPhantom = toVec3(sidEnd);
    const endPhantom = toVec3(starStart);
    for (let seg = 0; seg < enrouteVecs.length - 1; seg++) {
      const p0 = seg === 0 ? startPhantom : enrouteVecs[seg - 1];
      const p1 = enrouteVecs[seg];
      const p2 = enrouteVecs[seg + 1];
      const p3 = seg + 2 < enrouteVecs.length ? enrouteVecs[seg + 2] : endPhantom;

      const legKm = haversineDistanceKm(enroutePoints[seg], enroutePoints[seg + 1]);
      const steps = clamp(Math.ceil(legKm / 110), 8, 28);
      for (let i = 1; i <= steps; i++) {
        pushUniquePoint(points, fromVec3(evalCentripetalCatmullRomVec3(p0, p1, p2, p3, i / steps)));
      }
    }
  }

  // 4) Smooth cubic Bezier STAR alignment turn onto destination active runway heading.
  const starHandleRad = (Math.max(4, starLeadKm) * 0.42) / EARTH_RADIUS_KM;
  const starB0 = toVec3(starSplit);
  const starB1 = addVec3(starB0, scaleVec3(tangentVec3At(starSplit, starSplitBearing), starHandleRad));
  const starB3 = toVec3(starStart);
  const starB2 = subVec3(starB3, scaleVec3(tangentVec3At(starStart, arrRunway.headingDeg), starHandleRad));
  for (let i = 1; i <= turnSteps; i++) {
    pushUniquePoint(
      points,
      fromVec3(evalCubicBezierOnSphere(starB0, starB1, starB2, starB3, i / turnSteps)),
    );
  }

  // 5) Straight final approach aligned strictly with destination active runway heading.
  const starStraightSteps = 4;
  for (let i = 1; i <= starStraightSteps; i++) {
    const remainingKm = starKm * (1 - i / starStraightSteps);
    pushUniquePoint(
      points,
      destinationPoint(destination, normalizeDeg(arrRunway.headingDeg + 180), remainingKm),
    );
  }

  const cumDistKm = new Array<number>(points.length);
  cumDistKm[0] = 0;
  for (let i = 1; i < points.length; i++) {
    cumDistKm[i] = cumDistKm[i - 1] + haversineDistanceKm(points[i - 1], points[i]);
  }
  const totalDistanceKm = cumDistKm[cumDistKm.length - 1];

  // Attach monotonic cumulative route distance to each named airway waypoint.
  const locatedWaypoints: AirwayWaypoint[] = [];
  let searchStart = 0;
  for (let w = 0; w < namedWaypoints.length; w++) {
    const wp = namedWaypoints[w];
    let bestIdx = searchStart;
    let bestD = Infinity;
    for (let i = searchStart; i < points.length; i++) {
      const d = haversineDistanceKm(points[i], wp);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    searchStart = bestIdx;
    locatedWaypoints.push({
      ...wp,
      cumDistKm: cumDistKm[bestIdx],
    });
  }

  return {
    originIata: origin.iata,
    destinationIata: destination.iata,
    points,
    unwrappedLons: unwrapLongitudes(points),
    cumDistKm,
    totalDistanceKm,
    sidKm,
    starKm,
    depRunway,
    arrRunway,
    corridorLabel: primaryAirway,
    corridorWaypointCount: locatedWaypoints.length,
    waypoints: locatedWaypoints,
    primaryAirway,
  };
}

function getSampledRoute(origin: Airport, destination: Airport): SampledRoute {
  const key = `${origin.iata}:${origin.lat.toFixed(4)},${origin.lon.toFixed(4)}->${destination.iata}:${destination.lat.toFixed(4)},${destination.lon.toFixed(4)}`;
  const cached = routeCache.get(key);
  if (cached) {
    // Refresh LRU order.
    routeCache.delete(key);
    routeCache.set(key, cached);
    return cached;
  }

  const built = buildSampledRoute(origin, destination);
  if (routeCache.size >= MAX_ROUTE_CACHE_SIZE) {
    const oldestKey = routeCache.keys().next().value;
    if (oldestKey !== undefined) {
      routeCache.delete(oldestKey);
    }
  }
  routeCache.set(key, built);
  return built;
}

function locateDistanceOnRoute(
  route: SampledRoute,
  targetDistKm: number,
): { segIndex: number; frac: number; position: GeoPoint; unwrappedLon: number } {
  const n = route.points.length;
  if (n <= 1 || route.totalDistanceKm <= 0 || targetDistKm <= 0) {
    return {
      segIndex: 0,
      frac: 0,
      position: { lat: route.points[0].lat, lon: route.points[0].lon },
      unwrappedLon: route.unwrappedLons[0],
    };
  }
  if (targetDistKm >= route.totalDistanceKm) {
    return {
      segIndex: n - 2,
      frac: 1,
      position: { lat: route.points[n - 1].lat, lon: route.points[n - 1].lon },
      unwrappedLon: route.unwrappedLons[n - 1],
    };
  }

  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (route.cumDistKm[mid] <= targetDistKm) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const d0 = route.cumDistKm[lo];
  const d1 = route.cumDistKm[lo + 1];
  const span = d1 - d0;
  const frac = span > 1e-9 ? clamp((targetDistKm - d0) / span, 0, 1) : 0;

  const p0 = route.points[lo];
  const p1 = route.points[lo + 1];
  const unwrappedLon =
    route.unwrappedLons[lo] + (route.unwrappedLons[lo + 1] - route.unwrappedLons[lo]) * frac;
  const lat = p0.lat + (p1.lat - p0.lat) * frac;

  return {
    segIndex: lo,
    frac,
    position: { lat, lon: normalizeLon(unwrappedLon) },
    unwrappedLon,
  };
}

function sampleRouteInternal(
  route: SampledRoute,
  progress: number,
): { position: GeoPoint; headingDeg: number; unwrappedLon: number; segIndex: number; frac: number } {
  const t = clamp(progress, 0, 1);
  if (route.totalDistanceKm < 0.05) {
    return {
      position: { lat: route.points[0].lat, lon: route.points[0].lon },
      headingDeg: route.depRunway.headingDeg,
      unwrappedLon: route.unwrappedLons[0],
      segIndex: 0,
      frac: 0,
    };
  }

  const targetDistKm = t * route.totalDistanceKm;
  const loc = locateDistanceOnRoute(route, targetDistKm);

  let headingDeg: number;
  if (targetDistKm <= route.sidKm * 0.98) {
    headingDeg = route.depRunway.headingDeg;
  } else if (targetDistKm >= route.totalDistanceKm - route.starKm * 0.98) {
    headingDeg = route.arrRunway.headingDeg;
  } else {
    const deltaKm = clamp(route.totalDistanceKm * 0.001, 0.4, 4.0);
    const back = locateDistanceOnRoute(route, Math.max(0, targetDistKm - deltaKm));
    const fwd = locateDistanceOnRoute(route, Math.min(route.totalDistanceKm, targetDistKm + deltaKm));
    headingDeg = initialBearingDeg(back.position, fwd.position);
  }

  return {
    position: loc.position,
    headingDeg,
    unwrappedLon: loc.unwrappedLon,
    segIndex: loc.segIndex,
    frac: loc.frac,
  };
}

function downsampleCoordinates(coords: [number, number][], maxPoints: number): [number, number][] {
  if (coords.length <= maxPoints || maxPoints < 2) {
    return coords;
  }
  const result: [number, number][] = [];
  const lastIdx = coords.length - 1;
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.round((i / (maxPoints - 1)) * lastIdx);
    result.push(coords[idx]);
  }
  return result;
}

export function haversineDistanceKm(a: GeoPoint, b: GeoPoint): number {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLat = lat2 - lat1;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const h =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfLon * sinHalfLon;
  return 2 * EARTH_RADIUS_KM * Math.asin(clamp(Math.sqrt(h), 0, 1));
}

export function kmToNm(km: number): number {
  return km / KM_PER_NM;
}

export function initialBearingDeg(a: GeoPoint, b: GeoPoint): number {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  if (Math.abs(x) < 1e-15 && Math.abs(y) < 1e-15) {
    return 0;
  }
  return normalizeDeg(Math.atan2(y, x) * RAD_TO_DEG);
}

export function slerpGreatCircle(a: GeoPoint, b: GeoPoint, t: number): GeoPoint {
  if (t <= 0) return { lat: a.lat, lon: a.lon };
  if (t >= 1) return { lat: b.lat, lon: b.lon };
  return fromVec3(slerpVec3(toVec3(a), toVec3(b), t));
}

export function getActiveRunwayHeading(
  airport: Airport,
  targetBearingDeg: number,
): { designator: string; headingDeg: number } {
  const target = normalizeDeg(targetBearingDeg);
  const primaryHeading = normalizeDeg(airport.runway.headingDeg);
  const reciprocalHeading = normalizeDeg(airport.runway.reciprocalDeg);
  const parts = airport.runway.designator.split('/').map((s) => s.trim());
  const primaryDesig = parts[0] || String(Math.round(primaryHeading / 10) || 36).padStart(2, '0');
  const reciprocalDesig =
    parts[1] || String(Math.round(reciprocalHeading / 10) || 36).padStart(2, '0');

  const diffPrimary = Math.abs(angularDiffDeg(primaryHeading, target));
  const diffReciprocal = Math.abs(angularDiffDeg(reciprocalHeading, target));

  if (diffPrimary <= diffReciprocal) {
    return { designator: primaryDesig, headingDeg: primaryHeading };
  }
  return { designator: reciprocalDesig, headingDeg: reciprocalHeading };
}

export function getRunwayVectorEndpoints(
  airport: Airport,
  headingDeg: number,
  lengthKm?: number,
): [GeoPoint, GeoPoint] {
  const resolvedLengthKm =
    lengthKm ?? (airport.runway.lengthFt ? airport.runway.lengthFt * FT_TO_KM : 3.2);
  const halfLen = Math.max(0.2, resolvedLengthKm / 2);
  const hdg = normalizeDeg(headingDeg);
  const thresholdStart = destinationPoint(airport, normalizeDeg(hdg + 180), halfLen);
  const thresholdEnd = destinationPoint(airport, hdg, halfLen);
  return [thresholdStart, thresholdEnd];
}

export function sampleRoutePosition(
  origin: Airport,
  destination: Airport,
  progress: number,
): { position: GeoPoint; headingDeg: number } {
  const route = getSampledRoute(origin, destination);
  const sampled = sampleRouteInternal(route, progress);
  return {
    position: sampled.position,
    headingDeg: sampled.headingDeg,
  };
}

export function computeRunwayAlignedPath(
  origin: Airport,
  destination: Airport,
  steps = 96,
): GeoPoint[] {
  const route = getSampledRoute(origin, destination);
  const safeSteps = Math.max(8, Math.round(steps));
  if (route.points.length <= safeSteps + 1) {
    return route.points.map((p) => ({ lat: p.lat, lon: p.lon }));
  }

  const out: GeoPoint[] = [];
  for (let i = 0; i <= safeSteps; i++) {
    const t = i / safeSteps;
    out.push(locateDistanceOnRoute(route, t * route.totalDistanceKm).position);
  }
  return out;
}

export function buildFlightRouteGeoJson(
  origin: Airport,
  destination: Airport,
  progress: number,
  nearbyHubs?: Airport[],
): FlightRouteGeoJson {
  const route = getSampledRoute(origin, destination);
  const t = clamp(progress, 0, 1);
  const fullCoords: [number, number][] = route.points.map((p, i) => [route.unwrappedLons[i], p.lat]);
  const lastCoord = fullCoords[fullCoords.length - 1];
  const firstCoord = fullCoords[0];

  let completedCoords: [number, number][];
  let remainingCoords: [number, number][];

  if (t <= 0) {
    completedCoords = [firstCoord, firstCoord];
    remainingCoords = fullCoords;
  } else if (t >= 1) {
    completedCoords = fullCoords;
    remainingCoords = [lastCoord, lastCoord];
  } else {
    const sampled = sampleRouteInternal(route, t);
    const splitCoord: [number, number] = [sampled.unwrappedLon, sampled.position.lat];

    completedCoords = fullCoords.slice(0, sampled.segIndex + 1);
    const tail = completedCoords[completedCoords.length - 1];
    if (
      !tail ||
      Math.abs(tail[0] - splitCoord[0]) > 1e-8 ||
      Math.abs(tail[1] - splitCoord[1]) > 1e-8
    ) {
      completedCoords.push(splitCoord);
    }
    if (completedCoords.length < 2) {
      completedCoords.unshift(firstCoord);
    }

    remainingCoords = [splitCoord];
    const nextStart = fullCoords[sampled.segIndex + 1];
    const startIdx =
      nextStart &&
      Math.abs(nextStart[0] - splitCoord[0]) <= 1e-8 &&
      Math.abs(nextStart[1] - splitCoord[1]) <= 1e-8
        ? sampled.segIndex + 2
        : sampled.segIndex + 1;
    for (let i = startIdx; i < fullCoords.length; i++) {
      remainingCoords.push(fullCoords[i]);
    }
    if (remainingCoords.length < 2) {
      remainingCoords.push(lastCoord);
    }
  }

  const originCode = origin.iata.trim().toUpperCase();
  const destCode = destination.iata.trim().toUpperCase();

  const airportFeatures: GeoJsonPointFeature[] = [
    {
      type: 'Feature',
      properties: {
        iata: origin.iata,
        city: origin.city,
        role: 'origin',
        runwayDesignator: route.depRunway.designator,
        runwayHeadingDeg: route.depRunway.headingDeg,
      },
      geometry: {
        type: 'Point',
        coordinates: [origin.lon, origin.lat],
      },
    },
    {
      type: 'Feature',
      properties: {
        iata: destination.iata,
        city: destination.city,
        role: 'destination',
        runwayDesignator: route.arrRunway.designator,
        runwayHeadingDeg: route.arrRunway.headingDeg,
      },
      geometry: {
        type: 'Point',
        coordinates: [destination.lon, destination.lat],
      },
    },
  ];

  if (nearbyHubs && nearbyHubs.length > 0) {
    const seen = new Set<string>([originCode, destCode]);
    let added = 0;
    for (const hub of nearbyHubs) {
      if (added >= MAX_NEARBY_HUBS) break;
      const code = hub.iata.trim().toUpperCase();
      if (seen.has(code)) continue;
      seen.add(code);
      added++;
      airportFeatures.push({
        type: 'Feature',
        properties: {
          iata: hub.iata,
          city: hub.city,
          role: 'hub',
        },
        geometry: {
          type: 'Point',
          coordinates: [hub.lon, hub.lat],
        },
      });
    }
  }

  const waypointFeatures: GeoJsonWaypointFeature[] = route.waypoints.map((wp, index) => {
    const loc =
      wp.cumDistKm !== undefined ? locateDistanceOnRoute(route, wp.cumDistKm) : null;
    const lon = loc ? loc.unwrappedLon : wp.lon;
    return {
      type: 'Feature',
      properties: {
        code: wp.code,
        airway: wp.airway ?? route.primaryAirway ?? 'DCT',
        index,
      },
      geometry: {
        type: 'Point',
        coordinates: [lon, wp.lat],
      },
    };
  });

  return {
    completed: {
      type: 'Feature',
      properties: {
        segment: 'completed',
        origin: origin.iata,
        destination: destination.iata,
      },
      geometry: {
        type: 'LineString',
        coordinates: completedCoords,
      },
    },
    remaining: {
      type: 'Feature',
      properties: {
        segment: 'remaining',
        origin: origin.iata,
        destination: destination.iata,
      },
      geometry: {
        type: 'LineString',
        coordinates: remainingCoords,
      },
    },
    fullPath: {
      type: 'Feature',
      properties: {
        segment: 'full',
        origin: origin.iata,
        destination: destination.iata,
      },
      geometry: {
        type: 'LineString',
        coordinates: fullCoords,
      },
    },
    airports: {
      type: 'FeatureCollection',
      features: airportFeatures,
    },
    waypoints: {
      type: 'FeatureCollection',
      features: waypointFeatures,
    },
  };
}

export function buildHistoryRoutesGeoJson(
  routes: Array<{ origin: Airport; destination: Airport; count?: number }>,
): HistoryRoutesGeoJson {
  const features: GeoJsonLineFeature[] = [];
  const visitedMap = new Map<string, Airport>();

  for (const entry of routes) {
    const sampled = getSampledRoute(entry.origin, entry.destination);
    const coords = downsampleCoordinates(
      sampled.points.map((p, i) => [sampled.unwrappedLons[i], p.lat] as [number, number]),
      MAX_HISTORY_COORDS,
    );

    features.push({
      type: 'Feature',
      properties: {
        origin: entry.origin.iata,
        destination: entry.destination.iata,
        count: entry.count ?? 1,
      },
      geometry: {
        type: 'LineString',
        coordinates: coords,
      },
    });

    const oKey = entry.origin.iata.trim().toUpperCase();
    const dKey = entry.destination.iata.trim().toUpperCase();
    if (!visitedMap.has(oKey)) visitedMap.set(oKey, entry.origin);
    if (!visitedMap.has(dKey)) visitedMap.set(dKey, entry.destination);
  }

  const airportFeatures: GeoJsonPointFeature[] = Array.from(visitedMap.values()).map((airport) => ({
    type: 'Feature',
    properties: {
      iata: airport.iata,
      city: airport.city,
      role: 'hub',
    },
    geometry: {
      type: 'Point',
      coordinates: [airport.lon, airport.lat],
    },
  }));

  return {
    type: 'FeatureCollection',
    features,
    airports: {
      type: 'FeatureCollection',
      features: airportFeatures,
    },
  };
}

export function computeRealFlightMinutes(distanceKm: number, aircraft: Aircraft): number {
  if (distanceKm <= 0 || aircraft.cruiseSpeedKmh <= 0) {
    return 0;
  }
  const cruiseMin = (distanceKm / aircraft.cruiseSpeedKmh) * 60;
  const baseOverheadMin = aircraft.wingletStyle === 'straight' ? 12 : 18;
  const scaledOverhead = distanceKm < 120 ? baseOverheadMin * (distanceKm / 120) : baseOverheadMin;
  return Math.max(1, Math.round(cruiseMin + scaledOverhead));
}

function getEffectiveCruiseAltitudeFt(
  origin: Airport,
  destination: Airport,
  aircraft: Aircraft,
  distanceKm: number,
): number {
  const floorFt = Math.max(origin.elevationFt, destination.elevationFt) + 4000;
  const cappedForDistance =
    distanceKm < 650
      ? Math.max(floorFt, Math.round((distanceKm * 62) / 1000) * 1000)
      : aircraft.cruiseAltitudeFt;
  return Math.max(
    Math.max(origin.elevationFt, destination.elevationFt) + 1500,
    Math.min(aircraft.cruiseAltitudeFt, cappedForDistance),
  );
}

function computeUpperAirWindComponentKts(
  originIata: string,
  destinationIata: string,
  phase: FlightPhase,
  phaseProgress: number,
  progress: number,
  altitudeFt: number,
  fieldElevationFt: number,
  position: GeoPoint,
  headingDeg: number,
  aircraft: Aircraft,
): number {
  if (phase === 'BOARDING' || phase === 'TAXI' || phase === 'ARRIVED') {
    return 0;
  }
  if (phase === 'LANDING' && phaseProgress >= 0.72) {
    return 0;
  }

  const aglFt = Math.max(0, altitudeFt - fieldElevationFt);
  if (aglFt < 500) {
    return 0;
  }

  // Smooth altitude ramp from 0 at 500 ft AGL to 1.0 at FL350+.
  const rawAltFactor = clamp((aglFt - 500) / 34500, 0, 1);
  const altFactor = rawAltFactor * rawAltFactor * (3 - 2 * rawAltFactor);

  // Scale gently for turboprops (lower cruise FL250) and supersonic (above tropopause jet core).
  const profileScale =
    aircraft.engineType === 'turboprop'
      ? 0.58
      : aircraft.engineType === 'supersonic'
        ? 0.85
        : 1.0;

  // Deterministic route seed so the same route exhibits smooth, repeatable upper-air winds.
  const routeKey = `${originIata.trim().toUpperCase()}->${destinationIata.trim().toUpperCase()}`;
  let hash = 2166136261;
  for (let i = 0; i < routeKey.length; i++) {
    hash ^= routeKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const phaseOffsetRad = ((hash >>> 0) % 360) * DEG_TO_RAD;

  // Realistic mid-latitude westerly jet-stream bias (peaks near ±42° latitude).
  const absLat = Math.abs(position.lat);
  const jetBand = Math.exp(-Math.pow((absLat - 42) / 18, 2));
  const tradeBand = Math.max(0, 1 - absLat / 24);
  const eastComponent = Math.sin(normalizeDeg(headingDeg) * DEG_TO_RAD);
  const westerlyBiasKts = (jetBand * 34 - tradeBand * 6) * eastComponent;

  // Gentle deterministic synoptic variation along the route.
  const synopticWave =
    0.65 * Math.sin(phaseOffsetRad + position.lat * 0.09 + position.lon * 0.07) +
    0.35 * Math.cos(phaseOffsetRad * 1.7 + progress * Math.PI * 1.5);
  const synopticKts = synopticWave * 18;

  const windKts = Math.round(clamp((westerlyBiasKts + synopticKts) * altFactor * profileScale, -42, 52));
  return windKts === 0 ? 0 : windKts;
}

export function computeFlightTelemetry(
  origin: Airport,
  destination: Airport,
  aircraft: Aircraft,
  totalDurationMs: number,
  elapsedMs: number,
  nowMs = Date.now(),
): FlightTelemetry {
  const safeTotalMs = Math.max(1, totalDurationMs);
  const clampedElapsedMs = clamp(elapsedMs, 0, safeTotalMs);
  const remainingMs = Math.max(0, safeTotalMs - clampedElapsedMs);
  const progress = clamp(clampedElapsedMs / safeTotalMs, 0, 1);

  const route = getSampledRoute(origin, destination);
  const distanceTotalKm = route.totalDistanceKm;
  const distanceTotalNm = kmToNm(distanceTotalKm);
  const realFlightMin = computeRealFlightMinutes(distanceTotalKm, aircraft);
  const timeScaleFactor = realFlightMin > 0 ? (realFlightMin * 60_000) / safeTotalMs : 1;

  const cruiseAltFt = getEffectiveCruiseAltitudeFt(origin, destination, aircraft, distanceTotalKm);
  const approachAltFt = Math.min(cruiseAltFt, destination.elevationFt + 1500);
  const cruiseSpeedKts = aircraft.cruiseSpeedKts;

  let phase: FlightPhase;
  let phaseProgress: number;
  let routeProgress: number;
  let altitudeFt: number;
  let trueAirspeedKtsRaw: number;

  if (progress >= PHASE_BOUNDS.LANDING_END) {
    phase = 'ARRIVED';
    phaseProgress = 1;
    routeProgress = 1;
    altitudeFt = destination.elevationFt;
    trueAirspeedKtsRaw = 0;
  } else if (progress < PHASE_BOUNDS.BOARDING_END) {
    phase = 'BOARDING';
    phaseProgress = progress / PHASE_BOUNDS.BOARDING_END;
    routeProgress = 0;
    altitudeFt = origin.elevationFt;
    trueAirspeedKtsRaw = 0;
  } else if (progress < PHASE_BOUNDS.TAXI_END) {
    phase = 'TAXI';
    phaseProgress =
      (progress - PHASE_BOUNDS.BOARDING_END) /
      (PHASE_BOUNDS.TAXI_END - PHASE_BOUNDS.BOARDING_END);
    routeProgress = 0;
    altitudeFt = origin.elevationFt;
    // Gentle pushback/taxi roll peaking near 22 kts before lining up on the runway.
    trueAirspeedKtsRaw = Math.sin(phaseProgress * Math.PI) * 22;
  } else if (progress < PHASE_BOUNDS.CLIMB_END) {
    phase = 'TAKEOFF_CLIMB';
    phaseProgress =
      (progress - PHASE_BOUNDS.TAXI_END) / (PHASE_BOUNDS.CLIMB_END - PHASE_BOUNDS.TAXI_END);
    routeProgress =
      (progress - PHASE_BOUNDS.TAXI_END) / (PHASE_BOUNDS.LANDING_END - PHASE_BOUNDS.TAXI_END);
    altitudeFt = origin.elevationFt + (cruiseAltFt - origin.elevationFt) * easeOutCubic(phaseProgress);
    const vRotate = Math.min(155, cruiseSpeedKts * 0.45);
    trueAirspeedKtsRaw =
      phaseProgress < 0.1
        ? (phaseProgress / 0.1) * vRotate
        : vRotate + (cruiseSpeedKts - vRotate) * easeOutCubic((phaseProgress - 0.1) / 0.9);
  } else if (progress < PHASE_BOUNDS.CRUISE_END) {
    phase = 'CRUISE';
    phaseProgress =
      (progress - PHASE_BOUNDS.CLIMB_END) / (PHASE_BOUNDS.CRUISE_END - PHASE_BOUNDS.CLIMB_END);
    routeProgress =
      (progress - PHASE_BOUNDS.TAXI_END) / (PHASE_BOUNDS.LANDING_END - PHASE_BOUNDS.TAXI_END);
    altitudeFt = cruiseAltFt;
    trueAirspeedKtsRaw = cruiseSpeedKts;
  } else if (progress < PHASE_BOUNDS.DESCENT_END) {
    phase = 'DESCENT';
    phaseProgress =
      (progress - PHASE_BOUNDS.CRUISE_END) / (PHASE_BOUNDS.DESCENT_END - PHASE_BOUNDS.CRUISE_END);
    routeProgress =
      (progress - PHASE_BOUNDS.TAXI_END) / (PHASE_BOUNDS.LANDING_END - PHASE_BOUNDS.TAXI_END);
    altitudeFt =
      cruiseAltFt - (cruiseAltFt - approachAltFt) * easeInOutQuad(phaseProgress);
    const approachSpeedKts = Math.min(170, cruiseSpeedKts * 0.52);
    trueAirspeedKtsRaw =
      cruiseSpeedKts - (cruiseSpeedKts - approachSpeedKts) * easeInOutQuad(phaseProgress);
  } else {
    phase = 'LANDING';
    phaseProgress =
      (progress - PHASE_BOUNDS.DESCENT_END) /
      (PHASE_BOUNDS.LANDING_END - PHASE_BOUNDS.DESCENT_END);
    routeProgress =
      (progress - PHASE_BOUNDS.TAXI_END) / (PHASE_BOUNDS.LANDING_END - PHASE_BOUNDS.TAXI_END);
    const touchdownPoint = 0.72;
    const approachSpeedKts = Math.min(170, cruiseSpeedKts * 0.52);
    const touchdownSpeedKts = Math.min(132, cruiseSpeedKts * 0.42);
    if (phaseProgress < touchdownPoint) {
      const f = phaseProgress / touchdownPoint;
      altitudeFt = approachAltFt - (approachAltFt - destination.elevationFt) * f;
      trueAirspeedKtsRaw = approachSpeedKts - (approachSpeedKts - touchdownSpeedKts) * f;
    } else {
      const r = (phaseProgress - touchdownPoint) / (1 - touchdownPoint);
      altitudeFt = destination.elevationFt;
      trueAirspeedKtsRaw = touchdownSpeedKts * (1 - easeOutCubic(r));
    }
  }

  const sampled = sampleRouteInternal(route, routeProgress);
  const distanceCoveredKm = distanceTotalKm * clamp(routeProgress, 0, 1);
  const distanceRemainingKm = Math.max(0, distanceTotalKm - distanceCoveredKm);
  const trueAirspeedKts = Math.round(Math.max(0, trueAirspeedKtsRaw));
  const fieldElevationFt =
    phase === 'DESCENT' || phase === 'LANDING' || phase === 'ARRIVED'
      ? destination.elevationFt
      : origin.elevationFt;
  const windComponentKts = computeUpperAirWindComponentKts(
    origin.iata,
    destination.iata,
    phase,
    phaseProgress,
    progress,
    altitudeFt,
    fieldElevationFt,
    sampled.position,
    sampled.headingDeg,
    aircraft,
  );
  const groundSpeedKts = Math.max(0, Math.round(trueAirspeedKts + windComponentKts));

  // Locate next upcoming airway waypoint & active airway ID in O(k) (k <= 12).
  let nextWaypointCode: string | undefined;
  let nextWaypointDistNm: number | undefined;
  let activeAirway: string | undefined = route.primaryAirway ?? undefined;

  if (phase !== 'ARRIVED') {
    for (let i = 0; i < route.waypoints.length; i++) {
      const wp = route.waypoints[i];
      const wpDistKm = wp.cumDistKm ?? 0;
      if (wpDistKm > distanceCoveredKm + 1) {
        nextWaypointCode = wp.code;
        nextWaypointDistNm = Math.max(1, Math.round(kmToNm(wpDistKm - distanceCoveredKm)));
        activeAirway = wp.airway ?? activeAirway;
        break;
      }
    }
    if (!nextWaypointCode) {
      nextWaypointCode = destination.iata.toUpperCase();
      nextWaypointDistNm = Math.max(0, Math.round(kmToNm(distanceRemainingKm)));
    }
  }

  return {
    progress,
    phase,
    phaseProgress: clamp(phaseProgress, 0, 1),
    position: sampled.position,
    headingDeg: Math.round(sampled.headingDeg * 10) / 10,
    altitudeFt: Math.round(altitudeFt),
    groundSpeedKts,
    groundSpeedKmh: Math.round(groundSpeedKts * KM_PER_NM),
    trueAirspeedKts,
    windComponentKts,
    distanceTotalKm,
    distanceCoveredKm,
    distanceRemainingKm,
    distanceTotalNm,
    distanceCoveredNm: kmToNm(distanceCoveredKm),
    elapsedMs: clampedElapsedMs,
    remainingMs,
    etaTimestamp: nowMs + remainingMs,
    timeScaleFactor: Math.round(timeScaleFactor * 100) / 100,
    nextWaypointCode,
    nextWaypointDistNm,
    activeAirway,
  };
}

export function recommendRoutes(
  originIata: string,
  durationMin: number,
  aircraft: Aircraft,
  airports: Airport[] = AIRPORTS,
  limit = 6,
): RouteRecommendation[] {
  const normalizedOrigin = originIata.trim().toUpperCase();
  const origin = airports.find((a) => a.iata.toUpperCase() === normalizedOrigin);
  if (!origin || limit <= 0) {
    return [];
  }

  const targetMin = Math.max(5, durationMin);
  const candidates = airports.filter((a) => a.iata.toUpperCase() !== normalizedOrigin);
  const inRange = candidates.filter(
    (dest) => haversineDistanceKm(origin, dest) <= aircraft.rangeKm * 0.98,
  );
  const pool = inRange.length > 0 ? inRange : candidates;

  return pool
    .map((destination) => {
      const distanceKm = haversineDistanceKm(origin, destination);
      const realDurationMin = computeRealFlightMinutes(distanceKm, aircraft);
      const ratioError = Math.log(Math.max(1, realDurationMin) / targetMin);
      const matchScore = Math.max(
        1,
        Math.min(100, Math.round(100 * Math.exp(-(ratioError * ratioError) / 0.45))),
      );
      return {
        origin,
        destination,
        distanceKm,
        distanceNm: kmToNm(distanceKm),
        realDurationMin,
        matchScore,
      };
    })
    .sort((a, b) => {
      if (b.matchScore !== a.matchScore) {
        return b.matchScore - a.matchScore;
      }
      return Math.abs(a.realDurationMin - targetMin) - Math.abs(b.realDurationMin - targetMin);
    })
    .slice(0, limit);
}

export function pickRandomRoute(
  airports: Airport[],
  aircraft: Aircraft,
  durationMin?: number,
  preferredOriginIata?: string,
): { origin: Airport; destination: Airport } {
  if (airports.length < 2) {
    throw new Error('At least two airports are required to pick a route.');
  }

  const normalizedPreferred = preferredOriginIata?.trim().toUpperCase();
  const preferredOrigin = normalizedPreferred
    ? airports.find((a) => a.iata.toUpperCase() === normalizedPreferred)
    : undefined;
  const origin = preferredOrigin ?? airports[Math.floor(Math.random() * airports.length)];

  if (durationMin !== undefined && durationMin > 0) {
    const recs = recommendRoutes(origin.iata, durationMin, aircraft, airports, 8);
    if (recs.length > 0) {
      const pick = recs[Math.floor(Math.random() * recs.length)];
      return { origin: pick.origin, destination: pick.destination };
    }
  }

  const others = airports.filter((a) => a.iata !== origin.iata);
  const inRange = others.filter((a) => haversineDistanceKm(origin, a) <= aircraft.rangeKm);
  const pool = inRange.length > 0 ? inRange : others;
  const destination = pool[Math.floor(Math.random() * pool.length)];
  return { origin, destination };
}

export function generateFlightNumber(originIata: string, destinationIata: string): string {
  const key = `${originIata.trim().toUpperCase()}-${destinationIata.trim().toUpperCase()}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  const base = Math.abs(hash) % 800;
  const jitter = Math.floor(Math.random() * 100);
  const num = 100 + ((base + jitter) % 899);
  return `FF ${num}`;
}
