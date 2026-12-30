import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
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

function isSameAircraftId(a: string, b: string): boolean {
  return a === b || (b === 'g650' && a === 'g650er') || (a === 'g650' && b === 'g650er');
}

export function AircraftSelector({
  aircraftList,
  selectedId,
  onSelect,
}: AircraftSelectorProps) {
  const [open, setOpen] = useState(false);
  const [activeFilter, setActiveFilter] = useState<CategoryFilter>('ALL');
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedAircraft = useMemo(
    () =>
      aircraftList.find((ac) => isSameAircraftId(ac.id, selectedId)) ?? aircraftList[0],
    [aircraftList, selectedId],
  );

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

  const selectedSilhouette = useMemo(() => {
    if (!selectedAircraft) return '';
    return getAircraftSilhouetteSvg(selectedAircraft.id);
  }, [selectedAircraft?.id]);

  const filteredAircraft = useMemo(() => {
    if (activeFilter === 'ALL') return aircraftList;
    return aircraftList.filter((ac) => ac.category === activeFilter);
  }, [aircraftList, activeFilter]);

  const closeModal = () => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open]);

  const selectedSpeed = selectedAircraft ? formatSpeedCue(selectedAircraft) : { primary: '--' };
  const selectedLevel = selectedAircraft ? formatFlightLevel(selectedAircraft.cruiseAltitudeFt) : '--';

  return (
    <div class="ac-selector">
      <button
        ref={triggerRef}
        type="button"
        class={`ac-trigger ${open ? 'is-open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          selectedAircraft
            ? `Selected aircraft ${selectedAircraft.shortName}. Click to change aircraft.`
            : 'Select aircraft'
        }
        onClick={() => setOpen(true)}
      >
        <div
          class="ac-trigger-silhouette"
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: selectedSilhouette }}
        />

        <div class="ac-trigger-info">
          <div class="ac-trigger-top">
            <span class="ac-trigger-name">{selectedAircraft?.shortName ?? 'Select Aircraft'}</span>
            {selectedAircraft && (
              <span class="ac-trigger-badge mono">{selectedAircraft.category}</span>
            )}
            {selectedSpeed.badge && (
              <span class="ac-mach-badge tabular">{selectedSpeed.badge}</span>
            )}
          </div>
          {selectedAircraft && (
            <div class="ac-trigger-specs mono">
              <span>{selectedSpeed.primary}</span>
              <span class="ac-spec-dot" aria-hidden="true">·</span>
              <span>{selectedLevel}</span>
              <span class="ac-spec-dot ac-hide-tight" aria-hidden="true">·</span>
              <span class="ac-hide-tight">
                {formatEngineCue(selectedAircraft.engineType, selectedAircraft.engineCount)}
              </span>
            </div>
          )}
        </div>

        <svg
          class="ac-trigger-chevron"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4 6L8 10L12 6"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="square"
          />
        </svg>
      </button>

      {open && (
        <div
          class="ac-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <div
            class="ac-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Select aircraft fleet"
          >
            <div class="ac-modal-head">
              <div class="ac-modal-title-group">
                <span class="ac-modal-title mono">FLEET HANGAR</span>
                <span class="ac-modal-count mono">
                  {filteredAircraft.length} / {aircraftList.length} AIRCRAFT
                </span>
              </div>
              <button
                type="button"
                class="ac-modal-close mono"
                aria-label="Close fleet picker"
                onClick={closeModal}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="square"
                  />
                </svg>
              </button>
            </div>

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

            <div class="ac-modal-body">
              <div class="ac-grid" role="radiogroup" aria-label="Select aircraft">
                {filteredAircraft.map((aircraft) => {
                  const isSelected = isSameAircraftId(aircraft.id, selectedId);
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
                      onClick={() => {
                        onSelect(aircraft);
                        closeModal();
                      }}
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
                          <span class="ac-spec-val tabular">{flightLevel}</span>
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
          </div>
        </div>
      )}
    </div>
  );
}
