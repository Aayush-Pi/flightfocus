import type { Airport } from './aviation';

export type FlightPhase =
  | 'BOARDING'
  | 'TAXI'
  | 'TAKEOFF_CLIMB'
  | 'CRUISE'
  | 'DESCENT'
  | 'LANDING'
  | 'ARRIVED';

export type WindowViewMode = 'wing' | 'horizon' | 'split' | 'pure';

export type MapProjectionMode = 'globe' | 'flat';

export type TimeOfDayMode = 'auto' | 'dawn' | 'day' | 'golden' | 'night';

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface FlightTelemetry {
  progress: number;
  phase: FlightPhase;
  phaseProgress: number;
  position: GeoPoint;
  headingDeg: number;
  altitudeFt: number;
  groundSpeedKts: number;
  groundSpeedKmh: number;
  distanceTotalKm: number;
  distanceCoveredKm: number;
  distanceRemainingKm: number;
  distanceTotalNm: number;
  distanceCoveredNm: number;
  elapsedMs: number;
  remainingMs: number;
  etaTimestamp: number;
  timeScaleFactor: number;
}

export interface RouteRecommendation {
  origin: Airport;
  destination: Airport;
  distanceKm: number;
  distanceNm: number;
  realDurationMin: number;
  matchScore: number;
}

export interface FlightPlan {
  originIata: string;
  destinationIata: string;
  aircraftId: string;
  durationMin: number;
  seat: string;
  intentTag: string;
  flightNumber: string;
  notes?: string;
}

export interface FlightSession {
  id: string;
  flightNumber: string;
  startedAt: number;
  completedAt: number;
  originIata: string;
  destinationIata: string;
  aircraftId: string;
  plannedDurationMin: number;
  actualDurationMin: number;
  distanceKm: number;
  distanceNm: number;
  seat: string;
  intentTag: string;
  notes: string;
  aborted: boolean;
}

export interface ActiveFlightState {
  plan: FlightPlan;
  startedAt: number;
  pausedAt: number | null;
  pausedAccumulatedMs: number;
  totalDurationMs: number;
  status: 'running' | 'paused' | 'arrived';
}
