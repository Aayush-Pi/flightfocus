import { AIRPORTS } from '../data';
import type {
  Aircraft,
  Airport,
  FlightPhase,
  FlightTelemetry,
  GeoPoint,
  RouteRecommendation,
} from '../types';

const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_NM = 1.852;
const FT_TO_KM = 0.0003048;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const RUNWAY_BLEND_FRACTION = 0.03;
const MAX_RUNWAY_TANGENT_KM = 22;

const PHASE_BOUNDS = {
  BOARDING_END: 0.04,
  TAXI_END: 0.08,
  CLIMB_END: 0.22,
  CRUISE_END: 0.78,
  DESCENT_END: 0.92,
  LANDING_END: 0.99,
} as const;

type Vec3 = readonly [number, number, number];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeDeg(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

function angularDiffDeg(a: number, b: number): number {
  const diff = ((b - a + 540) % 360) - 180;
  return diff;
}

function lerpAngleDeg(a: number, b: number, t: number): number {
  return normalizeDeg(a + angularDiffDeg(a, b) * t);
}

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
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
    lon: Math.atan2(y, x) * RAD_TO_DEG,
  };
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

function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-15) {
    return [1, 0, 0];
  }
  return [v[0] / len, v[1] / len, v[2] / len];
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
    lon: (((lon2 * RAD_TO_DEG) + 540) % 360) - 180,
  };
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

  const va = toVec3(a);
  const vb = toVec3(b);
  const cosOmega = clamp(dot(va, vb), -1, 1);
  const omega = Math.acos(cosOmega);
  const sinOmega = Math.sin(omega);

  if (omega < 1e-9) {
    return fromVec3(
      normalizeVec3([
        va[0] + (vb[0] - va[0]) * t,
        va[1] + (vb[1] - va[1]) * t,
        va[2] + (vb[2] - va[2]) * t,
      ]),
    );
  }

  // Handle antipodal or near-antipodal points via a deterministic orthogonal great circle.
  if (sinOmega < 1e-6) {
    const ref: Vec3 = Math.abs(va[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const axis = normalizeVec3(cross(va, ref));
    const ortho = normalizeVec3(cross(axis, va));
    const angle = Math.PI * t;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    return fromVec3([
      va[0] * cosA + ortho[0] * sinA,
      va[1] * cosA + ortho[1] * sinA,
      va[2] * cosA + ortho[2] * sinA,
    ]);
  }

  const w1 = Math.sin((1 - t) * omega) / sinOmega;
  const w2 = Math.sin(t * omega) / sinOmega;
  return fromVec3([
    va[0] * w1 + vb[0] * w2,
    va[1] * w1 + vb[1] * w2,
    va[2] * w1 + vb[2] * w2,
  ]);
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
  const t = clamp(progress, 0, 1);
  const distanceKm = haversineDistanceKm(origin, destination);

  if (distanceKm < 0.01) {
    return {
      position: { lat: origin.lat, lon: origin.lon },
      headingDeg: normalizeDeg(origin.runway.headingDeg),
    };
  }

  const depGcBearing = initialBearingDeg(origin, destination);
  const depRunway = getActiveRunwayHeading(origin, depGcBearing);
  const arrGcBearing = normalizeDeg(initialBearingDeg(destination, origin) + 180);
  const arrRunway = getActiveRunwayHeading(destination, arrGcBearing);

  if (t <= 0) {
    return {
      position: { lat: origin.lat, lon: origin.lon },
      headingDeg: depRunway.headingDeg,
    };
  }

  if (t >= 1) {
    return {
      position: { lat: destination.lat, lon: destination.lon },
      headingDeg: arrRunway.headingDeg,
    };
  }

  const gcPos = slerpGreatCircle(origin, destination, t);
  const gcBearing =
    t < 0.999
      ? initialBearingDeg(gcPos, slerpGreatCircle(origin, destination, Math.min(1, t + 0.001)))
      : initialBearingDeg(slerpGreatCircle(origin, destination, Math.max(0, t - 0.001)), gcPos);

  const tangentLenKm = Math.min(distanceKm * RUNWAY_BLEND_FRACTION, MAX_RUNWAY_TANGENT_KM);

  if (t < RUNWAY_BLEND_FRACTION) {
    const u = t / RUNWAY_BLEND_FRACTION;
    const w = smoothstep(u);
    const depExt = destinationPoint(origin, depRunway.headingDeg, tangentLenKm * u);
    const position = slerpGreatCircle(depExt, gcPos, w);
    const headingDeg = lerpAngleDeg(depRunway.headingDeg, gcBearing, w);
    return { position, headingDeg };
  }

  if (t > 1 - RUNWAY_BLEND_FRACTION) {
    const v = (1 - t) / RUNWAY_BLEND_FRACTION;
    const w = smoothstep(v);
    const arrExt = destinationPoint(
      destination,
      normalizeDeg(arrRunway.headingDeg + 180),
      tangentLenKm * v,
    );
    const position = slerpGreatCircle(arrExt, gcPos, w);
    const headingDeg = lerpAngleDeg(gcBearing, arrRunway.headingDeg, 1 - w);
    return { position, headingDeg };
  }

  return { position: gcPos, headingDeg: gcBearing };
}

export function computeRunwayAlignedPath(
  origin: Airport,
  destination: Airport,
  steps = 96,
): GeoPoint[] {
  const safeSteps = Math.max(8, Math.round(steps));
  const fractions = new Set<number>();

  // Denser sampling inside departure and arrival runway blend zones for crisp turns.
  const endSamples = 8;
  for (let i = 0; i <= endSamples; i++) {
    const f = (i / endSamples) * RUNWAY_BLEND_FRACTION;
    fractions.add(Number(f.toFixed(6)));
    fractions.add(Number((1 - f).toFixed(6)));
  }

  for (let i = 0; i <= safeSteps; i++) {
    fractions.add(Number((i / safeSteps).toFixed(6)));
  }

  return Array.from(fractions)
    .sort((a, b) => a - b)
    .map((t) => sampleRoutePosition(origin, destination, t).position);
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
    distanceKm < 650 ? Math.max(floorFt, Math.round((distanceKm * 62) / 1000) * 1000) : aircraft.cruiseAltitudeFt;
  return Math.max(
    Math.max(origin.elevationFt, destination.elevationFt) + 1500,
    Math.min(aircraft.cruiseAltitudeFt, cappedForDistance),
  );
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

  const distanceTotalKm = haversineDistanceKm(origin, destination);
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
  let groundSpeedKts: number;

  if (progress >= PHASE_BOUNDS.LANDING_END) {
    phase = 'ARRIVED';
    phaseProgress = 1;
    routeProgress = 1;
    altitudeFt = destination.elevationFt;
    groundSpeedKts = 0;
  } else if (progress < PHASE_BOUNDS.BOARDING_END) {
    phase = 'BOARDING';
    phaseProgress = progress / PHASE_BOUNDS.BOARDING_END;
    routeProgress = 0;
    altitudeFt = origin.elevationFt;
    groundSpeedKts = 0;
  } else if (progress < PHASE_BOUNDS.TAXI_END) {
    phase = 'TAXI';
    phaseProgress =
      (progress - PHASE_BOUNDS.BOARDING_END) /
      (PHASE_BOUNDS.TAXI_END - PHASE_BOUNDS.BOARDING_END);
    routeProgress = 0;
    altitudeFt = origin.elevationFt;
    // Gentle pushback/taxi roll peaking near 22 kts before lining up on the runway.
    groundSpeedKts = Math.sin(phaseProgress * Math.PI) * 22;
  } else if (progress < PHASE_BOUNDS.CLIMB_END) {
    phase = 'TAKEOFF_CLIMB';
    phaseProgress =
      (progress - PHASE_BOUNDS.TAXI_END) / (PHASE_BOUNDS.CLIMB_END - PHASE_BOUNDS.TAXI_END);
    routeProgress =
      (progress - PHASE_BOUNDS.TAXI_END) / (PHASE_BOUNDS.LANDING_END - PHASE_BOUNDS.TAXI_END);
    altitudeFt = origin.elevationFt + (cruiseAltFt - origin.elevationFt) * easeOutCubic(phaseProgress);
    const vRotate = Math.min(155, cruiseSpeedKts * 0.45);
    groundSpeedKts =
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
    groundSpeedKts = cruiseSpeedKts;
  } else if (progress < PHASE_BOUNDS.DESCENT_END) {
    phase = 'DESCENT';
    phaseProgress =
      (progress - PHASE_BOUNDS.CRUISE_END) / (PHASE_BOUNDS.DESCENT_END - PHASE_BOUNDS.CRUISE_END);
    routeProgress =
      (progress - PHASE_BOUNDS.TAXI_END) / (PHASE_BOUNDS.LANDING_END - PHASE_BOUNDS.TAXI_END);
    altitudeFt =
      cruiseAltFt - (cruiseAltFt - approachAltFt) * easeInOutQuad(phaseProgress);
    const approachSpeedKts = Math.min(170, cruiseSpeedKts * 0.52);
    groundSpeedKts =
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
      groundSpeedKts = approachSpeedKts - (approachSpeedKts - touchdownSpeedKts) * f;
    } else {
      const r = (phaseProgress - touchdownPoint) / (1 - touchdownPoint);
      altitudeFt = destination.elevationFt;
      groundSpeedKts = touchdownSpeedKts * (1 - easeOutCubic(r));
    }
  }

  const sampled = sampleRoutePosition(origin, destination, routeProgress);
  const distanceCoveredKm = distanceTotalKm * clamp(routeProgress, 0, 1);
  const distanceRemainingKm = Math.max(0, distanceTotalKm - distanceCoveredKm);
  const roundedSpeedKts = Math.round(Math.max(0, groundSpeedKts));

  return {
    progress,
    phase,
    phaseProgress: clamp(phaseProgress, 0, 1),
    position: sampled.position,
    headingDeg: Math.round(sampled.headingDeg * 10) / 10,
    altitudeFt: Math.round(altitudeFt),
    groundSpeedKts: roundedSpeedKts,
    groundSpeedKmh: Math.round(roundedSpeedKts * KM_PER_NM),
    distanceTotalKm,
    distanceCoveredKm,
    distanceRemainingKm,
    distanceTotalNm,
    distanceCoveredNm: kmToNm(distanceCoveredKm),
    elapsedMs: clampedElapsedMs,
    remainingMs,
    etaTimestamp: nowMs + remainingMs,
    timeScaleFactor: Math.round(timeScaleFactor * 100) / 100,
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
