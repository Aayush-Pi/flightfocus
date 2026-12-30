import { useMemo, useState } from 'preact/hooks';
import type { Aircraft, AircraftCategory, AircraftEngineType, AircraftSelectorProps } from '../types';
import { getAircraftSilhouetteSvg } from './aircraftIcons';
import './AircraftSelector.css';

type CategoryFilter = 'ALL' | AircraftCategory;

const FILTER_OPTIONS: ReadonlyArray<{ value: CategoryFilter; label: string }> = [
  { value: 'ALL', label: 'ALL' },
  { value: 'Narrowbody', label: 'NARROWBODY' },
  { value: 'Widebody', label: 'WIDEBODY' },
  { value: 'Regional', label: 'REGIONAL' },
  { value: 'Specialty', label: 'SPECIALTY' },
];

function formatEngineCue(engineType: AircraftEngineType, engineCount: 2 | 4): string {
  switch (engineType) {
    case 'quad-jet':
      return `${engineCount}× JET`;
    case 'turboprop':
      return `${engineCount}× PROP`;
    case 'supersonic':
      return `${engineCount}× SST`;
    case 'bizjet':
      return `${engineCount}× BIZ`;
    case 'twin-jet':
    default:
      return `${engineCount}× JET`;
  }
}

function formatFlightLevel(altitudeFt: number): string {
  return `FL${Math.round(altitudeFt / 100)}`;
}

function formatSpeedCue(aircraft: Aircraft): { primary: string; badge?: string } {
  if (aircraft.isSupersonic) {
    return { primary: `${aircraft.cruiseSpeedKts.toLocaleString('en-US')} kts`, badge: 'M2.02' };
  }
  return { primary: `${aircraft.cruiseSpeedKts.toLocaleString('en-US')} kts` };
}

export function AircraftSelector({
  aircraftList,
  selectedId,
  onSelect,
}: AircraftSelectorProps) {
  const [activeFilter, setActiveFilter] = useState<CategoryFilter>('ALL');

  const counts = useMemo(() => {
    const map: Record<CategoryFilter, number> = {
      ALL: aircraftList.length,
      Narrowbody: 0,
      Widebody: 0,
      Regional: 0,
      Specialty: 0,
    };
    for (const ac of aircraftList) {
      map[ac.category] += 1;
    }
    return map;
  }, [aircraftList]);

  const silhouetteMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const ac of aircraftList) {
      map.set(ac.id, getAircraftSilhouetteSvg(ac.id));
    }
    return map;
  }, [aircraftList]);

  const filteredAircraft = useMemo(() => {
    if (activeFilter === 'ALL') return aircraftList;
    return aircraftList.filter((ac) => ac.category === activeFilter);
  }, [aircraftList, activeFilter]);

  return (
    <div class="ac-selector">
      <div class="ac-filter-bar" role="tablist" aria-label="Filter fleet by category">
        {FILTER_OPTIONS.map((option) => {
          const isActive = activeFilter === option.value;
          const count = counts[option.value];
          return (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={isActive}
              class={`ac-filter-pill ${isActive ? 'is-active' : ''}`}
              onClick={() => setActiveFilter(option.value)}
            >
              <span class="ac-filter-label">{option.label}</span>
              <span class="ac-filter-count tabular">{count}</span>
            </button>
          );
        })}
      </div>

      <div class="ac-grid" role="radiogroup" aria-label="Select aircraft">
        {filteredAircraft.map((aircraft) => {
          const isSelected =
            aircraft.id === selectedId ||
            (selectedId === 'g650' && aircraft.id === 'g650er');
          const speed = formatSpeedCue(aircraft);
          const flightLevel = formatFlightLevel(aircraft.cruiseAltitudeFt);
          const altitudeFormatted = `${aircraft.cruiseAltitudeFt.toLocaleString('en-US')} ft`;
          const rangeFormatted = `${aircraft.rangeKm.toLocaleString('en-US')} km`;
          const silhouetteSvg = silhouetteMap.get(aircraft.id) ?? '';

          return (
            <button
              key={aircraft.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              class={`ac-card ${isSelected ? 'is-selected' : ''}`}
              onClick={() => onSelect(aircraft)}
            >
              <div class="ac-card-top">
                <span class="ac-category-badge">{aircraft.category}</span>
                <span class="ac-engine-cue tabular">
                  {formatEngineCue(aircraft.engineType, aircraft.engineCount)}
                </span>
              </div>

              <div
                class="ac-silhouette-wrap"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: silhouetteSvg }}
              />

              <div class="ac-identity">
                <div class="ac-name-row">
                  <span class="ac-short-name">{aircraft.shortName}</span>
                  {speed.badge && <span class="ac-mach-badge tabular">{speed.badge}</span>}
                </div>
                <span class="ac-manufacturer">{aircraft.manufacturer}</span>
              </div>

              <div class="ac-specs">
                <div class="ac-spec-row">
                  <span class="ac-spec-key">SPD</span>
                  <span class="ac-spec-val tabular">{speed.primary}</span>
                </div>
                <div class="ac-spec-row" title={altitudeFormatted}>
                  <span class="ac-spec-key">ALT</span>
                  <span class="ac-spec-val tabular">
                    {flightLevel}
                    <span class="ac-spec-sub"> / {altitudeFormatted}</span>
                  </span>
                </div>
                <div class="ac-spec-row">
                  <span class="ac-spec-key">RNG</span>
                  <span class="ac-spec-val tabular">{rangeFormatted}</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
