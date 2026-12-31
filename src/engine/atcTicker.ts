import type { Aircraft, Airport, AtcCallout, FlightTelemetry } from '../types';
import { getActiveRunwayHeading, initialBearingDeg, kmToNm } from './flightMath';
import { getSimulatedMetar, isLateNightLocalTime } from './metarSim';

export interface AtcCalloutInput {
  origin: Airport;
  destination: Airport;
  aircraft: Aircraft;
  flightNumber: string;
  telemetry: FlightTelemetry;
  gate?: string;
  durationMin?: number;
  startedAtMs?: number;
}

const F1_DURATIONS = new Set([16, 44, 55]);
const F1_AIRPORTS = new Set(['MXP', 'NCE']);

const GATE_CONCOURSES = ['A', 'B', 'C', 'D', 'E'] as const;

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function formatCity(airport: Airport): string {
  const city = airport.city.trim();
  return (city || airport.name.trim() || airport.iata).toUpperCase();
}

function deriveSquawk(flightNumber: string): string {
  const h = hashString(flightNumber.trim().toUpperCase());
  const d1 = 1 + (h % 6); // 1..6 avoids 0000 and 7500/7600/7700 emergency codes
  const d2 = (h >>> 3) % 8;
  const d3 = (h >>> 6) % 8;
  let d4 = (h >>> 9) % 8;
  // Avoid standard VFR code 1200 on IFR clearances.
  if (d1 === 1 && d2 === 2 && d3 === 0 && d4 === 0) {
    d4 = 1;
  }
  return `${d1}${d2}${d3}${d4}`;
}

function deriveGate(airport: Airport, flightNumber: string): string {
  const h = hashString(`${airport.iata.toUpperCase()}-${flightNumber.toUpperCase()}`);
  const concourse = GATE_CONCOURSES[h % GATE_CONCOURSES.length];
  const gateNum = ((h >>> 4) % 28) + 1;
  return `${concourse}${gateNum}`;
}

function formatFlightLevel(altitudeFt: number): string {
  const fl = Math.max(10, Math.round(altitudeFt / 1000) * 10);
  return `FL${String(fl).padStart(3, '0')}`;
}

function formatCardinal(headingDeg: number): string {
  const norm = ((headingDeg % 360) + 360) % 360;
  if (norm >= 315 || norm < 45) return 'north';
  if (norm < 135) return 'east';
  if (norm < 225) return 'south';
  return 'west';
}

function formatQnhFromRaw(raw: string): string {
  const match = raw.match(/\bQ(\d{4})\b/);
  return match ? match[1] : '1013';
}

function formatSpeedCheck(aircraft: Aircraft, trueAirspeedKts: number): string {
  if (aircraft.engineType === 'turboprop') {
    return `TAS ${Math.round(trueAirspeedKts)} kt`;
  }
  const speedOfSoundKts = aircraft.cruiseAltitudeFt >= 36000 ? 573.6 : 601;
  const mach = Math.max(0.55, trueAirspeedKts / speedOfSoundKts);
  return `M${mach.toFixed(2)}`;
}

function buildCallout(station: string, frequency: string, message: string): AtcCallout {
  return {
    station,
    frequency,
    message,
    fullLine: `${station} · ${message}`,
  };
}

/**
 * Generates crisp, phase-aware single-line aviation radio callouts
 * using real airport names, active runway designators, and deterministic squawk codes.
 */
export function getAtcCallout(input: AtcCalloutInput): AtcCallout {
  const { origin, destination, aircraft, flightNumber, telemetry } = input;
  const fn = flightNumber.trim().toUpperCase() || 'FF 101';
  const originCity = formatCity(origin);
  const destCity = formatCity(destination);
  const depGate = input.gate?.trim().toUpperCase() || deriveGate(origin, fn);
  const arrGate = deriveGate(destination, `${fn}-ARR`);

  const routeBearing = initialBearingDeg(origin, destination);
  const depRunway = getActiveRunwayHeading(origin, routeBearing);
  const arrRunway = getActiveRunwayHeading(destination, routeBearing);
  const squawk = deriveSquawk(fn);

  const nowMs = Date.now();
  const originMetar = getSimulatedMetar(origin, nowMs);
  const destMetar = getSimulatedMetar(destination, nowMs);
  const destQnh = formatQnhFromRaw(destMetar.raw);

  const cruiseAltFt = Math.max(
    Math.max(origin.elevationFt, destination.elevationFt) + 4000,
    Math.min(
      aircraft.cruiseAltitudeFt,
      telemetry.distanceTotalKm < 650
        ? Math.round((telemetry.distanceTotalKm * 62) / 1000) * 1000
        : aircraft.cruiseAltitudeFt,
    ),
  );
  const cruiseFl = formatFlightLevel(cruiseAltFt);
  const currentFl = formatFlightLevel(telemetry.altitudeFt);
  const initialClimbFt = Math.min(cruiseAltFt, 6000);
  const p = telemetry.phaseProgress;

  const isF1Route =
    F1_AIRPORTS.has(origin.iata.toUpperCase()) ||
    F1_AIRPORTS.has(destination.iata.toUpperCase());
  const isF1Trigger =
    isF1Route || (input.durationMin !== undefined && F1_DURATIONS.has(Math.round(input.durationMin)));
  const isLateNightShift =
    input.startedAtMs !== undefined && isLateNightLocalTime(input.startedAtMs);

  switch (telemetry.phase) {
    case 'BOARDING': {
      if (p < 0.5) {
        return buildCallout(
          `${originCity} DEL`,
          '121.75',
          `${fn} cleared to ${destCity} as filed, climb ${initialClimbFt.toLocaleString()} ft, squawk ${squawk}`,
        );
      }
      return buildCallout(
        `${originCity} DEL`,
        '121.75',
        `${fn} readback correct, gate ${depGate}, contact GND 121.90 when ready`,
      );
    }

    case 'TAXI': {
      if (p < 0.38) {
        const pushDir = formatCardinal(depRunway.headingDeg + 180);
        return buildCallout(
          `${originCity} GND`,
          '121.90',
          `${fn} gate ${depGate}, pushback approved facing ${pushDir}`,
        );
      }
      return buildCallout(
        `${originCity} GND`,
        '121.90',
        `${fn} cleared to hold short runway ${depRunway.designator}`,
      );
    }

    case 'TAKEOFF_CLIMB': {
      if (p < 0.25) {
        return buildCallout(
          `${originCity} TWR`,
          '118.10',
          `${fn} wind ${originMetar.windSummary}, runway ${depRunway.designator}, cleared for takeoff`,
        );
      }
      if (p < 0.68) {
        return buildCallout(
          `${originCity} DEP`,
          '119.70',
          `${fn} radar contact, climb and maintain ${cruiseFl}`,
        );
      }
      return buildCallout(
        `${originCity} DEP`,
        '119.70',
        telemetry.altitudeFt < cruiseAltFt - 1000
          ? `${fn} passing ${currentFl}, direct enroute, contact CTR 132.45`
          : `${fn} reaching ${cruiseFl}, direct enroute, contact CTR 132.45`,
      );
    }

    case 'CRUISE': {
      const centerCity = telemetry.progress < 0.5 ? originCity : destCity;
      // Subtle F1 race-control radio slip on MXP/NCE or 16/44/55m sessions
      if (isF1Trigger && p >= 0.44 && p < 0.62) {
        return buildCallout(
          'MONZA CTR',
          '132.45',
          `Copy, we are checking — maintain ${cruiseFl}`,
        );
      }
      // Quiet late-night shift sector callout (02:00–05:30 local start)
      if (isLateNightShift && p >= 0.18 && p < 0.36) {
        return buildCallout(
          `${centerCity} CTR`,
          '132.45',
          'Late-night sector, clear air ahead',
        );
      }
      if (p < 0.34) {
        const speedCall = formatSpeedCheck(aircraft, telemetry.trueAirspeedKts);
        return buildCallout(
          `${centerCity} CTR`,
          '132.45',
          `${fn} maintaining ${cruiseFl}, ${speedCall}, smooth air reported`,
        );
      }
      if (p < 0.68) {
        const wind = telemetry.windComponentKts;
        const windCue =
          wind > 0 ? `+${wind} kt tailwind` : wind < 0 ? `${Math.abs(wind)} kt headwind` : 'calm winds aloft';
        const remNm = Math.max(1, Math.round(kmToNm(telemetry.distanceRemainingKm)));
        return buildCallout(
          `${centerCity} CTR`,
          '132.45',
          `${fn} ${windCue}, ${remNm.toLocaleString()} nm to ${destCity}`,
        );
      }
      return buildCallout(
        `${centerCity} CTR`,
        '132.45',
        `${fn} sector handoff, expect runway ${arrRunway.designator} at ${destCity}`,
      );
    }

    case 'DESCENT': {
      if (isF1Trigger && p >= 0.56) {
        return buildCallout(
          'MONACO APP',
          '124.20',
          'Smooth operator, cleared ILS 22L',
        );
      }
      if (p < 0.42) {
        return buildCallout(
          `${destCity} CTR`,
          '132.45',
          `${fn} descend via STAR to FL120, contact APP 124.20`,
        );
      }
      return buildCallout(
        `${destCity} APP`,
        '124.20',
        `${fn} expect ILS runway ${arrRunway.designator}, QNH ${destQnh}`,
      );
    }

    case 'LANDING': {
      if (p < 0.72) {
        return buildCallout(
          `${destCity} TWR`,
          '118.70',
          `${fn} wind ${destMetar.windSummary}, runway ${arrRunway.designator}, cleared to land`,
        );
      }
      return buildCallout(
        `${destCity} TWR`,
        '118.70',
        `${fn} vacate runway ${arrRunway.designator}, contact GND 121.65`,
      );
    }

    case 'ARRIVED': {
      return buildCallout(
        `${destCity} GND`,
        '121.65',
        `${fn} taxi to gate ${arrGate}, engines shut down, blocks on`,
      );
    }
  }
}
