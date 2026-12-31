import { AIRPORTS } from '../data';
import type { Airport, NpcFlight } from '../types';
import { haversineDistanceKm, sampleRoutePosition } from './flightMath';
import { getIcaoAircraftCode, getNpcRegistration } from './registration';

const KM_PER_NM = 1.852;
const MS_PER_HOUR = 3_600_000;
const TURNAROUND_PAD_MS = 14 * 60_000;

interface NpcFlightSpec {
  id: string;
  callsign: string;
  aircraftType: string;
  originIata: string;
  destinationIata: string;
  cruiseAltitudeFt: number;
  cruiseSpeedKts: number;
  approachSpeedKts: number;
  phaseOffset: number;
}

interface ResolvedNpcFlight extends NpcFlightSpec {
  index: number;
  origin: Airport;
  destination: Airport;
  icaoType: string;
  registration: string;
  distanceKm: number;
  cycleDurationMs: number;
}

/**
 * 20 realistic ambient flights distributed across Indian domestic trunks,
 * India-Gulf/Europe, EU trunks, US trunks, and Transatlantic/Asia-Pacific.
 * Staggered initial phaseOffset values keep climb, cruise, and descent populated.
 */
const NPC_FLIGHT_SPECS: ReadonlyArray<NpcFlightSpec> = [
  // Indian domestic trunks (6)
  {
    id: 'npc-igo-6e214',
    callsign: 'IGO 6E214',
    aircraftType: 'A320neo',
    originIata: 'BOM',
    destinationIata: 'DEL',
    cruiseAltitudeFt: 35000,
    cruiseSpeedKts: 448,
    approachSpeedKts: 145,
    phaseOffset: 0.42,
  },
  {
    id: 'npc-vti-945',
    callsign: 'VTI 945',
    aircraftType: 'A320neo',
    originIata: 'BLR',
    destinationIata: 'BOM',
    cruiseAltitudeFt: 34000,
    cruiseSpeedKts: 444,
    approachSpeedKts: 145,
    phaseOffset: 0.09,
  },
  {
    id: 'npc-aic-539',
    callsign: 'AIC 539',
    aircraftType: 'A320neo',
    originIata: 'DEL',
    destinationIata: 'MAA',
    cruiseAltitudeFt: 37000,
    cruiseSpeedKts: 454,
    approachSpeedKts: 148,
    phaseOffset: 0.61,
  },
  {
    id: 'npc-igo-6e418',
    callsign: 'IGO 6E418',
    aircraftType: 'ATR 72-600',
    originIata: 'HYD',
    destinationIata: 'BLR',
    cruiseAltitudeFt: 18000,
    cruiseSpeedKts: 274,
    approachSpeedKts: 118,
    phaseOffset: 0.87,
  },
  {
    id: 'npc-aic-675',
    callsign: 'AIC 675',
    aircraftType: 'A320neo',
    originIata: 'BOM',
    destinationIata: 'CCU',
    cruiseAltitudeFt: 35000,
    cruiseSpeedKts: 450,
    approachSpeedKts: 146,
    phaseOffset: 0.28,
  },
  {
    id: 'npc-igo-6e2405',
    callsign: 'IGO 6E2405',
    aircraftType: 'B737 MAX 8',
    originIata: 'COK',
    destinationIata: 'DEL',
    cruiseAltitudeFt: 36000,
    cruiseSpeedKts: 455,
    approachSpeedKts: 148,
    phaseOffset: 0.72,
  },

  // India <-> Gulf / Europe / SE Asia (4)
  {
    id: 'npc-uae-501',
    callsign: 'UAE 501',
    aircraftType: 'B777-300ER',
    originIata: 'BOM',
    destinationIata: 'DXB',
    cruiseAltitudeFt: 36000,
    cruiseSpeedKts: 488,
    approachSpeedKts: 155,
    phaseOffset: 0.53,
  },
  {
    id: 'npc-aic-131',
    callsign: 'AIC 131',
    aircraftType: 'B787-9',
    originIata: 'DEL',
    destinationIata: 'LHR',
    cruiseAltitudeFt: 38000,
    cruiseSpeedKts: 492,
    approachSpeedKts: 152,
    phaseOffset: 0.34,
  },
  {
    id: 'npc-dlh-757',
    callsign: 'DLH 757',
    aircraftType: 'B787-9',
    originIata: 'FRA',
    destinationIata: 'BOM',
    cruiseAltitudeFt: 39000,
    cruiseSpeedKts: 490,
    approachSpeedKts: 152,
    phaseOffset: 0.68,
  },
  {
    id: 'npc-sia-423',
    callsign: 'SIA 423',
    aircraftType: 'A350-900',
    originIata: 'BLR',
    destinationIata: 'SIN',
    cruiseAltitudeFt: 39000,
    cruiseSpeedKts: 496,
    approachSpeedKts: 150,
    phaseOffset: 0.11,
  },

  // EU trunks (3)
  {
    id: 'npc-baw-908',
    callsign: 'BAW 908',
    aircraftType: 'A320neo',
    originIata: 'LHR',
    destinationIata: 'FRA',
    cruiseAltitudeFt: 31000,
    cruiseSpeedKts: 438,
    approachSpeedKts: 142,
    phaseOffset: 0.47,
  },
  {
    id: 'npc-afr-217',
    callsign: 'AFR 217',
    aircraftType: 'A320neo',
    originIata: 'CDG',
    destinationIata: 'MAD',
    cruiseAltitudeFt: 35000,
    cruiseSpeedKts: 446,
    approachSpeedKts: 144,
    phaseOffset: 0.89,
  },
  {
    id: 'npc-klm-1613',
    callsign: 'KLM 1613',
    aircraftType: 'B737 MAX 8',
    originIata: 'AMS',
    destinationIata: 'IST',
    cruiseAltitudeFt: 37000,
    cruiseSpeedKts: 456,
    approachSpeedKts: 148,
    phaseOffset: 0.25,
  },

  // US trunks (3)
  {
    id: 'npc-ual-901',
    callsign: 'UAL 901',
    aircraftType: 'B787-9',
    originIata: 'JFK',
    destinationIata: 'LAX',
    cruiseAltitudeFt: 38000,
    cruiseSpeedKts: 484,
    approachSpeedKts: 152,
    phaseOffset: 0.56,
  },
  {
    id: 'npc-ual-412',
    callsign: 'UAL 412',
    aircraftType: 'B737 MAX 8',
    originIata: 'ORD',
    destinationIata: 'SFO',
    cruiseAltitudeFt: 36000,
    cruiseSpeedKts: 458,
    approachSpeedKts: 148,
    phaseOffset: 0.31,
  },
  {
    id: 'npc-dal-104',
    callsign: 'DAL 104',
    aircraftType: 'A320neo',
    originIata: 'ATL',
    destinationIata: 'MIA',
    cruiseAltitudeFt: 33000,
    cruiseSpeedKts: 442,
    approachSpeedKts: 144,
    phaseOffset: 0.13,
  },

  // Transatlantic & Asia-Pacific (4)
  {
    id: 'npc-baw-198',
    callsign: 'BAW 198',
    aircraftType: 'A350-900',
    originIata: 'LHR',
    destinationIata: 'JFK',
    cruiseAltitudeFt: 38000,
    cruiseSpeedKts: 494,
    approachSpeedKts: 152,
    phaseOffset: 0.48,
  },
  {
    id: 'npc-ana-830',
    callsign: 'ANA 830',
    aircraftType: 'B787-9',
    originIata: 'SIN',
    destinationIata: 'HND',
    cruiseAltitudeFt: 39000,
    cruiseSpeedKts: 492,
    approachSpeedKts: 152,
    phaseOffset: 0.74,
  },
  {
    id: 'npc-uae-354',
    callsign: 'UAE 354',
    aircraftType: 'A380-800',
    originIata: 'DXB',
    destinationIata: 'SIN',
    cruiseAltitudeFt: 37000,
    cruiseSpeedKts: 502,
    approachSpeedKts: 156,
    phaseOffset: 0.39,
  },
  {
    id: 'npc-qfa-128',
    callsign: 'QFA 128',
    aircraftType: 'A350-900',
    originIata: 'HKG',
    destinationIata: 'SYD',
    cruiseAltitudeFt: 40000,
    cruiseSpeedKts: 498,
    approachSpeedKts: 154,
    phaseOffset: 0.85,
  },
];

const AIRPORT_BY_IATA = new Map<string, Airport>(
  AIRPORTS.map((airport) => [airport.iata.toUpperCase(), airport]),
);

const RESOLVED_NPC_FLIGHTS: ReadonlyArray<ResolvedNpcFlight> = (() => {
  const list: ResolvedNpcFlight[] = [];
  for (let i = 0; i < NPC_FLIGHT_SPECS.length; i++) {
    const spec = NPC_FLIGHT_SPECS[i];
    const origin = AIRPORT_BY_IATA.get(spec.originIata);
    const destination = AIRPORT_BY_IATA.get(spec.destinationIata);
    if (!origin || !destination) continue;

    const distanceKm = Math.max(120, haversineDistanceKm(origin, destination));
    const cruiseKmh = Math.max(250, spec.cruiseSpeedKts * KM_PER_NM);
    // Realistic real-time duration: cruise block time plus climb/descent padding.
    const cycleDurationMs = Math.max(
      45 * 60_000,
      Math.round((distanceKm / cruiseKmh) * MS_PER_HOUR + TURNAROUND_PAD_MS),
    );

    list.push({
      ...spec,
      index: i,
      origin,
      destination,
      icaoType: getIcaoAircraftCode(spec.aircraftType),
      registration: getNpcRegistration(spec.callsign, origin.country, spec.aircraftType),
      distanceKm,
      cycleDurationMs,
    });
  }
  return list;
})();

function easeOutCubic(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return 1 - (1 - x) ** 3;
}

function easeInOutQuad(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
}

function formatFlightLevel(altitudeFt: number): string {
  const hundreds = Math.max(10, Math.round(altitudeFt / 100));
  return `FL${String(hundreds).padStart(3, '0')}`;
}

/**
 * Deterministic, stateless snapshot of ambient air traffic along real corridors.
 * Zero mutable simulation loop or external API calls; leverages the LRU-cached
 * corridor splines in `flightMath.ts`.
 */
export function getAmbientTrafficSnapshot(
  nowMs: number,
  excludeRoute?: { originIata: string; destinationIata: string },
): NpcFlight[] {
  const excludeA = excludeRoute?.originIata.trim().toUpperCase();
  const excludeB = excludeRoute?.destinationIata.trim().toUpperCase();

  const snapshot: NpcFlight[] = [];

  for (let i = 0; i < RESOLVED_NPC_FLIGHTS.length; i++) {
    const flight = RESOLVED_NPC_FLIGHTS[i];

    if (
      excludeA &&
      excludeB &&
      ((flight.originIata === excludeA && flight.destinationIata === excludeB) ||
        (flight.originIata === excludeB && flight.destinationIata === excludeA))
    ) {
      continue;
    }

    const rawProgress = nowMs / flight.cycleDurationMs + flight.phaseOffset;
    const progress = ((rawProgress % 1) + 1) % 1;

    const climbEnd = 0.14;
    const descentStart = 0.86;
    const depBaseFt = flight.origin.elevationFt + 1500;
    const arrBaseFt = flight.destination.elevationFt + 1500;

    let altitudeFt: number;
    let groundSpeedKts: number;

    if (progress < climbEnd) {
      const t = progress / climbEnd;
      altitudeFt = depBaseFt + (flight.cruiseAltitudeFt - depBaseFt) * easeOutCubic(t);
      groundSpeedKts =
        flight.approachSpeedKts +
        (flight.cruiseSpeedKts - flight.approachSpeedKts) * easeOutCubic(t);
    } else if (progress > descentStart) {
      const t = (progress - descentStart) / (1 - descentStart);
      altitudeFt = flight.cruiseAltitudeFt - (flight.cruiseAltitudeFt - arrBaseFt) * easeInOutQuad(t);
      groundSpeedKts =
        flight.cruiseSpeedKts -
        (flight.cruiseSpeedKts - flight.approachSpeedKts) * easeInOutQuad(t);
    } else {
      // Gentle deterministic upper-air speed drift (+/- 5 kts) during cruise
      const speedWave = Math.sin(nowMs / 180_000 + flight.index * 1.37) * 5;
      altitudeFt = flight.cruiseAltitudeFt;
      groundSpeedKts = flight.cruiseSpeedKts + speedWave;
    }

    const roundedAltFt = Math.round(altitudeFt / 100) * 100;
    const roundedSpeedKts = Math.max(0, Math.round(groundSpeedKts));
    const sampled = sampleRoutePosition(flight.origin, flight.destination, progress);

    snapshot.push({
      id: flight.id,
      callsign: flight.callsign,
      aircraftType: flight.aircraftType,
      icaoType: flight.icaoType,
      registration: flight.registration,
      originIata: flight.originIata,
      destinationIata: flight.destinationIata,
      position: sampled.position,
      headingDeg: Math.round(sampled.headingDeg * 10) / 10,
      altitudeFt: roundedAltFt,
      flightLevel: formatFlightLevel(roundedAltFt),
      groundSpeedKts: roundedSpeedKts,
    });
  }

  return snapshot;
}
