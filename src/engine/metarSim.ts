import type { Airport, MetarReport } from '../types';

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeCompassDeg(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

function formatMetarTemp(tempC: number): string {
  const rounded = Math.round(tempC);
  if (rounded < 0) {
    return `M${String(Math.abs(rounded)).padStart(2, '0')}`;
  }
  return String(rounded).padStart(2, '0');
}

function roundToTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isLateNightLocalTime(timestampMs = Date.now()): boolean {
  const local = new Date(timestampMs);
  const mins = local.getHours() * 60 + local.getMinutes();
  return mins >= 120 && mins <= 330; // 02:00 through 05:30 local time
}

/**
 * Synthesizes a deterministic local ICAO METAR report stable for each UTC hour.
 * Uses airport latitude, elevation, and runway heading with zero external APIs.
 */
export function getSimulatedMetar(
  airport: Airport,
  nowMs = Date.now(),
  flightStartedAtMs?: number,
): MetarReport {
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const utcHour = date.getUTCHours();

  const icao = airport.icao.trim().toUpperCase();
  const iata = airport.iata.trim().toUpperCase();
  const seedKey = `${icao}:${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(utcHour).padStart(2, '0')}`;
  const rng = createRng(hashString(seedKey));

  // Wind direction aligned near runway heading so active runway operations stay realistic.
  const dirOffsetDeg = (rng() * 2 - 1) * 35;
  const rawHeading = normalizeCompassDeg(airport.runway.headingDeg + dirOffsetDeg);
  const roundedHeading = Math.round(rawHeading / 10) * 10;
  const windDirDeg = roundedHeading === 0 ? 360 : roundedHeading;
  const windSpeedKts = Math.round(4 + rng() * 12 + (Math.abs(airport.lat) > 35 ? rng() * 3 : 0));
  const dirStr = String(windDirDeg).padStart(3, '0');
  const spdStr = String(windSpeedKts).padStart(2, '0');
  const windSummary = `${dirStr}/${spdStr}KT`;

  // Latitude, season, elevation, and local solar hour temperature model.
  const localHour = (utcHour + airport.lon / 15 + 24) % 24;
  const diurnalC = Math.sin(((localHour - 8.5) / 24) * Math.PI * 2) * 4.5;
  const hemisphereSign = airport.lat >= 0 ? 1 : -1;
  const seasonalC =
    Math.cos(((month - 6) / 12) * Math.PI * 2) *
    hemisphereSign *
    Math.min(10, Math.abs(airport.lat) * 0.24);
  const baseTempC = 30 - Math.pow(Math.min(90, Math.abs(airport.lat)) / 90, 1.35) * 42;
  const lapseC = airport.elevationFt * 0.00198;
  const tempJitterC = (rng() * 2 - 1) * 2.5;
  const tempC = Math.round(clamp(baseTempC + seasonalC + diurnalC - lapseC + tempJitterC, -18, 42));

  // Serene sky distribution: predominantly VFR/MVFR with occasional IFR.
  const skyRoll = rng();
  let condition: MetarReport['condition'];
  let visibilityToken: string;
  let skyToken: string;
  let cloudDensity: number;
  let hazeDensity: number;
  let dewSpreadC: number;
  let qnhBase: number;

  if (skyRoll < 0.16) {
    condition = 'VFR';
    visibilityToken = '9999';
    skyToken = 'SKC';
    cloudDensity = roundToTwo(0.12 + rng() * 0.06);
    hazeDensity = roundToTwo(0.06 + rng() * 0.08);
    dewSpreadC = 7 + Math.round(rng() * 5);
    qnhBase = 1018;
  } else if (skyRoll < 0.52) {
    const baseHundreds = 25 + Math.floor(rng() * 20);
    condition = 'VFR';
    visibilityToken = rng() < 0.65 ? '9999' : '8000';
    skyToken = `FEW${String(baseHundreds).padStart(3, '0')}`;
    cloudDensity = roundToTwo(0.2 + rng() * 0.12);
    hazeDensity = roundToTwo(0.1 + rng() * 0.12);
    dewSpreadC = 5 + Math.round(rng() * 5);
    qnhBase = 1015;
  } else if (skyRoll < 0.78) {
    const baseHundreds = 22 + Math.floor(rng() * 18);
    condition = 'VFR';
    visibilityToken = rng() < 0.55 ? '8000' : '6000';
    skyToken = `SCT${String(baseHundreds).padStart(3, '0')}`;
    cloudDensity = roundToTwo(0.36 + rng() * 0.14);
    hazeDensity = roundToTwo(0.16 + rng() * 0.14);
    dewSpreadC = 4 + Math.round(rng() * 4);
    qnhBase = 1013;
  } else if (skyRoll < 0.94) {
    const baseHundreds = 18 + Math.floor(rng() * 12);
    condition = 'MVFR';
    visibilityToken = rng() < 0.5 ? '5000' : '4500';
    skyToken = `BKN${String(baseHundreds).padStart(3, '0')}`;
    cloudDensity = roundToTwo(0.56 + rng() * 0.14);
    hazeDensity = roundToTwo(0.26 + rng() * 0.16);
    dewSpreadC = 2 + Math.round(rng() * 3);
    qnhBase = 1010;
  } else {
    const baseHundreds = 9 + Math.floor(rng() * 8);
    condition = 'IFR';
    visibilityToken = rng() < 0.5 ? '3200' : '2800';
    skyToken = `OVC${String(baseHundreds).padStart(3, '0')}`;
    cloudDensity = roundToTwo(0.72 + rng() * 0.1);
    hazeDensity = roundToTwo(0.38 + rng() * 0.17);
    dewSpreadC = 1 + Math.round(rng() * 2);
    qnhBase = 1007;
  }

  const dewC = tempC - dewSpreadC;
  const qnh = Math.round(clamp(qnhBase + (rng() * 2 - 1) * 5, 1004, 1026));
  const timeGroup = `${String(day).padStart(2, '0')}${String(utcHour).padStart(2, '0')}00Z`;
  const quietSkies = isLateNightLocalTime(flightStartedAtMs ?? nowMs);
  const rawBase = `${icao} ${timeGroup} ${dirStr}${spdStr}KT ${visibilityToken} ${skyToken} ${formatMetarTemp(tempC)}/${formatMetarTemp(dewC)} Q${qnh}`;
  const raw = quietSkies ? `${rawBase} RMK QUIET SKIES` : rawBase;

  return {
    icao,
    iata,
    raw,
    condition,
    windSummary,
    cloudDensity: clamp(cloudDensity, 0.12, 0.82),
    hazeDensity: clamp(hazeDensity, 0.06, 0.55),
    tempC,
  };
}
