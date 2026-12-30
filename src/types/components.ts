import type { Aircraft, Airport } from './aviation';
import type {
  FlightTelemetry,
  MapProjectionMode,
  TimeOfDayMode,
  WindowViewMode,
} from './flight';

export interface FlightMapProps {
  origin?: Airport;
  destination?: Airport;
  telemetry?: FlightTelemetry | null;
  mode: MapProjectionMode;
  onModeChange?: (mode: MapProjectionMode) => void;
  compact?: boolean;
  historyRoutes?: Array<{ origin: Airport; destination: Airport; count?: number }>;
  interactive?: boolean;
  className?: string;
}

export interface CabinWindowProps {
  aircraft: Aircraft;
  origin: Airport;
  destination: Airport;
  telemetry: FlightTelemetry;
  viewMode: WindowViewMode;
  timeOfDay: TimeOfDayMode;
  shadeLevel: number;
  onShadeChange: (level: number) => void;
  paused?: boolean;
  compact?: boolean;
  className?: string;
}
