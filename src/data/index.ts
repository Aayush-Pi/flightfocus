import type { Aircraft, Airport, AirportRegion } from '../types';
import airportsData from './airports.json';
import aircraftData from './aircraft.json';

export const AIRPORTS: Airport[] = airportsData as Airport[];
export const AIRCRAFT: Aircraft[] = aircraftData as Aircraft[];

const airportsByIata = new Map<string, Airport>(
  AIRPORTS.map((airport) => [airport.iata.toUpperCase(), airport]),
);

const aircraftById = new Map<string, Aircraft>(
  AIRCRAFT.map((aircraft) => [aircraft.id.toLowerCase(), aircraft]),
);

export function getAirportByIata(iata: string): Airport | undefined {
  return airportsByIata.get(iata.trim().toUpperCase());
}

export function getAircraftById(id: string): Aircraft | undefined {
  return aircraftById.get(id.trim().toLowerCase());
}

export function getAirportsByRegion(region: AirportRegion | 'ALL'): Airport[] {
  if (region === 'ALL') {
    return AIRPORTS;
  }
  return AIRPORTS.filter((airport) => airport.region === region);
}
