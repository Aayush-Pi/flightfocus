import type { MapProjectionMode, MapStyleId, TimeOfDayMode, WindowViewMode } from './flight';

export type AppScreen = 'book' | 'inflight' | 'log';

export interface UserSettings {
  homeAirportIata: string;
  defaultAircraftId: string;
  defaultDurationMin: number;
  defaultSeat: string;
  audioEnabled: boolean;
  audioVolume: number;
  chimesEnabled: boolean;
  lastWindowMode: WindowViewMode;
  lastMapMode: MapProjectionMode;
  lastMapStyle: MapStyleId;
  timeOfDay: TimeOfDayMode;
  windowShadeLevel: number;
  distanceUnit: 'km' | 'nm';
  ecoMode: boolean;
  showTraffic: boolean;
  customIntentTags: string[];
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
  homeAirportIata: 'BOM',
  defaultAircraftId: 'a320neo',
  defaultDurationMin: 45,
  defaultSeat: '12A',
  audioEnabled: true,
  audioVolume: 0.5,
  chimesEnabled: true,
  lastWindowMode: 'wing',
  lastMapMode: 'globe',
  lastMapStyle: 'dark',
  timeOfDay: 'auto',
  windowShadeLevel: 0.15,
  distanceUnit: 'km',
  ecoMode: true,
  showTraffic: true,
  customIntentTags: [],
};
