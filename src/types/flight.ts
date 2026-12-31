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

export type MapStyleId = 'dark' | 'fiord' | 'satellite';

export type TimeOfDayMode = 'auto' | 'dawn' | 'day' | 'golden' | 'night';

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface GeoJsonLineFeature {
  type: 'Feature';
  properties: Record<string, string | number | boolean | null>;
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface GeoJsonPointFeature {
  type: 'Feature';
  properties: {
    iata: string;
    city: string;
    role: 'origin' | 'destination' | 'hub';
    runwayDesignator?: string;
    runwayHeadingDeg?: number;
  };
  geometry: {
    type: 'Point';
    coordinates: [number, number];
  };
}

export interface GeoJsonWaypointFeature {
  type: 'Feature';
  properties: {
    code: string;
    airway: string;
    index: number;
  };
  geometry: {
    type: 'Point';
    coordinates: [number, number];
  };
}

export interface AirwayWaypoint {
  code: string;
  lat: number;
  lon: number;
  airway?: string;
  cumDistKm?: number;
}

export interface FlightRouteGeoJson {
  completed: GeoJsonLineFeature;
  remaining: GeoJsonLineFeature;
  fullPath: GeoJsonLineFeature;
  airports: {
    type: 'FeatureCollection';
    features: GeoJsonPointFeature[];
  };
  waypoints: {
    type: 'FeatureCollection';
    features: GeoJsonWaypointFeature[];
  };
}

export interface HistoryRoutesGeoJson {
  type: 'FeatureCollection';
  features: GeoJsonLineFeature[];
  airports: {
    type: 'FeatureCollection';
    features: GeoJsonPointFeature[];
  };
}

export interface NpcFlight {
  id: string;
  callsign: string;
  aircraftType: string;
  icaoType: string;
  registration: string;
  originIata: string;
  destinationIata: string;
  position: GeoPoint;
  headingDeg: number;
  altitudeFt: number;
  flightLevel: string;
  groundSpeedKts: number;
}

export interface MetarReport {
  icao: string;
  iata: string;
  raw: string;
  condition: 'VFR' | 'MVFR' | 'IFR';
  windSummary: string;
  cloudDensity: number;
  hazeDensity: number;
  tempC: number;
}

export interface AtcCallout {
  station: string;
  frequency: string;
  message: string;
  fullLine: string;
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
  trueAirspeedKts: number;
  windComponentKts: number;
  distanceTotalKm: number;
  distanceCoveredKm: number;
  distanceRemainingKm: number;
  distanceTotalNm: number;
  distanceCoveredNm: number;
  elapsedMs: number;
  remainingMs: number;
  etaTimestamp: number;
  timeScaleFactor: number;
  nextWaypointCode?: string;
  nextWaypointDistNm?: number;
  activeAirway?: string;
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
  gate?: string;
  registration?: string;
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
  gate?: string;
  registration?: string;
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
