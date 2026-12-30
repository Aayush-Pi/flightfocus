export type AirportRegion = 'IN' | 'EU' | 'US' | 'GLOBAL';

export interface RunwayInfo {
  designator: string;
  headingDeg: number;
  reciprocalDeg: number;
  lengthFt?: number;
}

export interface Airport {
  iata: string;
  icao: string;
  name: string;
  city: string;
  country: string;
  region: AirportRegion;
  lat: number;
  lon: number;
  elevationFt: number;
  runway: RunwayInfo;
}

export type WingletStyle = 'sharklet' | 'raked' | 'blended' | 'straight' | 'delta';

export interface Aircraft {
  id: string;
  name: string;
  shortName: string;
  manufacturer: string;
  cruiseSpeedKts: number;
  cruiseSpeedKmh: number;
  cruiseAltitudeFt: number;
  rangeKm: number;
  wingletStyle: WingletStyle;
  engineCount: 2 | 4;
  isSupersonic?: boolean;
  seatColumns: string[];
  typicalRows: number;
}
