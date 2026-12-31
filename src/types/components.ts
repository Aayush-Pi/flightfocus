import type { Aircraft, Airport } from './aviation';
import type {
  FlightPhase,
  FlightTelemetry,
  MapProjectionMode,
  MapStyleId,
  TimeOfDayMode,
  WindowViewMode,
} from './flight';

export interface FlightMapProps {
  origin?: Airport;
  destination?: Airport;
  aircraft?: Aircraft;
  flightNumber?: string;
  registration?: string;
  airports?: Airport[];
  telemetry?: FlightTelemetry | null;
  mode: MapProjectionMode;
  onModeChange?: (mode: MapProjectionMode) => void;
  mapStyle?: MapStyleId;
  onMapStyleChange?: (style: MapStyleId) => void;
  compact?: boolean;
  ecoMode?: boolean;
  showTraffic?: boolean;
  onToggleTraffic?: (enabled: boolean) => void;
  historyRoutes?: Array<{ origin: Airport; destination: Airport; count?: number }>;
  interactive?: boolean;
  className?: string;
}

export interface AircraftMarkerState {
  headingDeg: number;
  altitudeFt: number;
  groundSpeedKts: number;
  phase: FlightPhase;
}

export interface AircraftMarkerHandle {
  element: HTMLButtonElement;
  update: (state: AircraftMarkerState) => void;
}

export interface AircraftSelectorProps {
  aircraftList: Aircraft[];
  selectedId: string;
  registration?: string;
  onSelect: (aircraft: Aircraft) => void;
}

export interface CabinWindowProps {
  aircraft: Aircraft;
  origin: Airport;
  destination: Airport;
  telemetry: FlightTelemetry;
  registration?: string;
  viewMode: WindowViewMode;
  timeOfDay: TimeOfDayMode;
  shadeLevel: number;
  onShadeChange: (level: number) => void;
  paused?: boolean;
  compact?: boolean;
  ecoMode?: boolean;
  showTraffic?: boolean;
  weatherCloudDensity?: number;
  weatherHazeDensity?: number;
  className?: string;
}
