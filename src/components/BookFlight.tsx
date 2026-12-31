import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { routeAirwayPath } from '../engine/airwayRouter';
import { getFleetRegistration } from '../engine/registration';
import { encodeCode128B } from '../utils/code128';
import type {
  Aircraft,
  Airport,
  AirportRegion,
  FlightPlan,
  RouteRecommendation,
  UserSettings,
} from '../types';
import { AircraftSelector } from './AircraftSelector';
import './BookFlight.css';

export interface BookFlightProps {
  airports: Airport[];
  aircraftList: Aircraft[];
  settings: UserSettings;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  getRecommendations: (
    originIata: string,
    durationMin: number,
    aircraft: Aircraft,
  ) => RouteRecommendation[];
  getRandomRoute: (
    aircraft: Aircraft,
    durationMin?: number,
    preferredOriginIata?: string,
  ) => { origin: Airport; destination: Airport };
  computeRouteStats: (
    origin: Airport,
    destination: Airport,
    aircraft: Aircraft,
  ) => { distanceKm: number; distanceNm: number; realDurationMin: number };
  generateFlightNumber: (originIata: string, destinationIata: string) => string;
  onStartFlight: (plan: FlightPlan) => void;
}

const MIN_DURATION = 5;
const MAX_DURATION = 180;
const STEP_DURATION = 5;
const QUICK_PRESETS = [25, 45, 60, 90] as const;
const REGION_FILTERS: ReadonlyArray<'ALL' | AirportRegion> = ['ALL', 'IN', 'EU', 'US', 'GLOBAL'];
const BASE_INTENT_TAGS = ['Coding', 'Study', 'Reading', 'Deep Work', 'Writing'] as const;
const GATE_CONCOURSES = ['A', 'B', 'C', 'D', 'E', 'G'] as const;
const TEAR_THRESHOLD = 0.78;
const STAMP_DELAY_MS = 100;
const TAKEOFF_DELAY_MS = 700; // 100ms stamp delay + 180ms stamp + 420ms hold
const REDUCED_MOTION_DELAY_MS = 220;

function formatBoardedClock(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function triggerBoardingHaptic(): void {
  try {
    const cap = (
      window as unknown as {
        Capacitor?: {
          Plugins?: {
            Haptics?: { impact?: (opts: { style: string }) => Promise<void> | void };
          };
        };
      }
    ).Capacitor;
    if (cap?.Plugins?.Haptics?.impact) {
      void Promise.resolve(cap.Plugins.Haptics.impact({ style: 'MEDIUM' })).catch(() => {});
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(18);
    }
  } catch {
    // Web / Linux fallback — ignore haptic errors
  }
}

function snapDuration(min: number): number {
  const clamped = Math.max(MIN_DURATION, Math.min(MAX_DURATION, min));
  return Math.round(clamped / STEP_DURATION) * STEP_DURATION;
}

function formatSeatLabel(row: number, col: string): string {
  return `${String(row).padStart(2, '0')}${col}`;
}

function parseSeat(seat: string, aircraft: Aircraft): { row: number; col: string } {
  const match = /^(\d{1,2})([A-Z])$/.exec(seat.trim().toUpperCase());
  const maxRow = Math.max(1, aircraft.typicalRows);
  const cols = aircraft.seatColumns.length > 0 ? aircraft.seatColumns : ['A', 'B', 'C', 'D'];
  if (!match) {
    return { row: Math.min(12, maxRow), col: cols[0] };
  }
  const row = Math.max(1, Math.min(maxRow, Number(match[1])));
  const col = cols.includes(match[2]) ? match[2] : cols[0];
  return { row, col };
}

function getAisleAfterIndices(cols: string[]): Set<number> {
  const set = new Set<number>();
  if (cols.length === 2) {
    set.add(0);
  } else if (cols.length === 4) {
    set.add(1);
  } else if (cols.length === 6) {
    set.add(2);
  } else if (cols.length === 9) {
    set.add(2);
    set.add(5);
  } else if (cols.length >= 10) {
    set.add(2);
    set.add(6);
  } else if (cols.length > 2) {
    set.add(Math.floor(cols.length / 2) - 1);
  }
  return set;
}

function getSeatPosition(
  col: string,
  cols: string[],
  aisleAfter: Set<number>,
): 'WINDOW' | 'AISLE' | 'MIDDLE' {
  const idx = cols.indexOf(col);
  if (idx === 0 || idx === cols.length - 1) return 'WINDOW';
  if (aisleAfter.has(idx) || aisleAfter.has(idx - 1)) return 'AISLE';
  return 'MIDDLE';
}

function formatDurationHuman(minutes: number): string {
  const rounded = Math.max(1, Math.round(minutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function formatDurationCompact(minutes: number): string {
  const rounded = Math.max(1, Math.round(minutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h${String(m).padStart(2, '0')}m`;
}

function deriveBoardingGate(originIata: string, flightNumber: string, offset = 0): string {
  const seed = `${originIata.toUpperCase()}-${flightNumber.toUpperCase()}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const h = Math.abs(hash + offset * 7919) >>> 0;
  const concourse = GATE_CONCOURSES[h % GATE_CONCOURSES.length];
  const gateNum = ((h >>> 4) % 36) + 1;
  return `${concourse}${String(gateNum).padStart(2, '0')}`;
}

function sanitizeGateInput(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
}

function computePaceLabel(realDurationMin: number, selectedDurationMin: number): {
  label: string;
  isReal: boolean;
} {
  if (selectedDurationMin <= 0 || realDurationMin <= 0) {
    return { label: '1.0x REAL', isReal: true };
  }
  const ratio = realDurationMin / selectedDurationMin;
  if (ratio >= 0.85 && ratio <= 1.15) {
    return { label: '1.0x REAL', isReal: true };
  }
  return {
    label: `${ratio.toFixed(1)}x FOCUS PACE`,
    isReal: false,
  };
}

function formatDistance(distanceKm: number, distanceNm: number, unit: 'km' | 'nm'): string {
  if (unit === 'nm') {
    return `${Math.round(distanceNm).toLocaleString()} nm`;
  }
  return `${Math.round(distanceKm).toLocaleString()} km`;
}

function formatDateBoard(): string {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, '0');
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const month = months[now.getMonth()];
  return `${day} ${month}`;
}

interface AirportPickerModalProps {
  title: string;
  selectedIata?: string;
  excludeIata?: string;
  airports: Airport[];
  onSelect: (iata: string) => void;
  onClose: () => void;
}

function AirportPickerModal({
  title,
  selectedIata,
  excludeIata,
  airports,
  onSelect,
  onClose,
}: AirportPickerModalProps) {
  const [regionFilter, setRegionFilter] = useState<'ALL' | AirportRegion>('ALL');
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const counts = useMemo(() => {
    const map: Record<'ALL' | AirportRegion, number> = {
      ALL: 0,
      IN: 0,
      EU: 0,
      US: 0,
      GLOBAL: 0,
    };
    for (const a of airports) {
      if (excludeIata && a.iata === excludeIata) continue;
      map.ALL += 1;
      map[a.region] += 1;
    }
    return map;
  }, [airports, excludeIata]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return airports.filter((a) => {
      if (excludeIata && a.iata === excludeIata) return false;
      if (regionFilter !== 'ALL' && a.region !== regionFilter) return false;
      if (!q) return true;
      return (
        a.iata.toLowerCase().includes(q) ||
        a.icao.toLowerCase().includes(q) ||
        a.city.toLowerCase().includes(q) ||
        a.country.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q)
      );
    });
  }, [airports, excludeIata, regionFilter, query]);

  return (
    <div
      class="bf-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="bf-modal bf-airport-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div class="bf-modal-head">
          <div class="bf-modal-title-group">
            <span class="bf-modal-title mono">{title}</span>
            <span class="bf-modal-count mono">{filtered.length} AIRPORTS</span>
          </div>
          <button
            type="button"
            class="bf-modal-close mono"
            aria-label="Close airport picker"
            onClick={onClose}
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

        <div class="bf-airport-controls">
          <input
            ref={inputRef}
            type="text"
            class="bf-airport-search"
            placeholder="Search IATA, ICAO, city, or country..."
            value={query}
            onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && filtered.length > 0) {
                e.preventDefault();
                onSelect(filtered[0].iata);
                onClose();
              }
            }}
          />

          <div class="bf-region-bar" role="tablist" aria-label="Filter airports by region">
            {REGION_FILTERS.map((region) => {
              const active = regionFilter === region;
              return (
                <button
                  key={region}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  class={`bf-region-btn mono ${active ? 'is-active' : ''}`}
                  onClick={() => setRegionFilter(region)}
                >
                  <span>{region}</span>
                  <span class="bf-region-count">{counts[region]}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div class="bf-airport-list" role="listbox" aria-label={`${title} list`}>
          {filtered.length === 0 ? (
            <div class="bf-airport-empty mono">No matching airports</div>
          ) : (
            filtered.map((airport) => {
              const isSelected = airport.iata === selectedIata;
              return (
                <button
                  key={airport.iata}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  class={`bf-airport-option ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => {
                    onSelect(airport.iata);
                    onClose();
                  }}
                >
                  <span class="bf-option-iata mono">{airport.iata}</span>
                  <span class="bf-option-text">
                    <span class="bf-option-city">
                      {airport.city}, {airport.country}
                    </span>
                    <span class="bf-option-name">
                      {airport.icao} · {airport.name}
                    </span>
                  </span>
                  <span class="bf-option-region mono">{airport.region}</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export function BookFlight({
  airports,
  aircraftList,
  settings,
  onUpdateSettings,
  getRecommendations,
  getRandomRoute,
  computeRouteStats,
  generateFlightNumber,
  onStartFlight,
}: BookFlightProps) {
  const initialAircraft =
    aircraftList.find((a) => a.id === settings.defaultAircraftId) ?? aircraftList[0];

  const [durationMin, setDurationMin] = useState<number>(() =>
    snapDuration(settings.defaultDurationMin),
  );
  const [aircraftId, setAircraftId] = useState<string>(initialAircraft?.id ?? 'a320neo');

  const [originIata, setOriginIata] = useState<string>(() => {
    const found = airports.find((a) => a.iata === settings.homeAirportIata);
    return found?.iata ?? airports[0]?.iata ?? 'BOM';
  });

  const [destinationIata, setDestinationIata] = useState<string>(() => {
    const origin = airports.find((a) => a.iata === settings.homeAirportIata) ?? airports[0];
    if (!origin || !initialAircraft) return airports[1]?.iata ?? 'DEL';
    const recs = getRecommendations(
      origin.iata,
      snapDuration(settings.defaultDurationMin),
      initialAircraft,
    );
    const firstValid = recs.find((r) => r.destination.iata !== origin.iata);
    if (firstValid) return firstValid.destination.iata;
    const other = airports.find((a) => a.iata !== origin.iata);
    return other?.iata ?? origin.iata;
  });

  const [activeAirportPicker, setActiveAirportPicker] = useState<'origin' | 'destination' | null>(
    null,
  );
  const [seatMapOpen, setSeatMapOpen] = useState(false);

  const [seat, setSeat] = useState<string>(settings.defaultSeat || '12A');
  const [seatWindowStart, setSeatWindowStart] = useState<number>(10);
  const [intentTag, setIntentTag] = useState<string>(BASE_INTENT_TAGS[0]);
  const [addingTag, setAddingTag] = useState(false);
  const [newTagDraft, setNewTagDraft] = useState('');

  // Gate customization state (resets on route change)
  const [gateRollOffset, setGateRollOffset] = useState<number>(0);
  const [gateOverride, setGateOverride] = useState<string | null>(null);
  const [editingGate, setEditingGate] = useState(false);
  const [gateDraft, setGateDraft] = useState('');
  const gateCancelRef = useRef(false);

  // Custom duration drawer/input toggle
  const [customDurationOpen, setCustomDurationOpen] = useState(
    () => !QUICK_PRESETS.includes(snapDuration(settings.defaultDurationMin) as (typeof QUICK_PRESETS)[number]),
  );
  const [durationDraft, setDurationDraft] = useState('');

  // Two-step pre-flight flow: 'setup' (Step 1) -> 'pass' (Step 2)
  const [step, setStep] = useState<'setup' | 'pass'>('setup');

  // Swipe-to-tear, rip & BOARDED stamp state (Step 2)
  const [tearProgress, setTearProgress] = useState(0); // 0..1
  const [isDraggingTear, setIsDraggingTear] = useState(false);
  const [isTearingLocked, setIsTearingLocked] = useState(false);
  const [isRipped, setIsRipped] = useState(false);
  const [stampVisible, setStampVisible] = useState(false);
  const [boardedClock, setBoardedClock] = useState('');
  const [tearTrackTravelPx, setTearTrackTravelPx] = useState(280);

  const tearTrackRef = useRef<HTMLDivElement>(null);
  const tearDragRef = useRef<{
    pointerId: number | null;
    startX: number;
    travelPx: number;
    moved: number;
    progress: number;
  }>({
    pointerId: null,
    startX: 0,
    travelPx: 280,
    moved: 0,
    progress: 0,
  });
  const lastTapMsRef = useRef(0);
  const stampTimerRef = useRef<number | null>(null);
  const takeoffTimerRef = useRef<number | null>(null);

  // Scrubber & trigger refs
  const scrubberRef = useRef<HTMLDivElement>(null);
  const isScrubbingRef = useRef(false);
  const seatTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    return () => {
      if (stampTimerRef.current !== null) window.clearTimeout(stampTimerRef.current);
      if (takeoffTimerRef.current !== null) window.clearTimeout(takeoffTimerRef.current);
    };
  }, []);

  // Measure swipe track width cleanly when Step 2 is visible
  useEffect(() => {
    if (step !== 'pass') return;
    const el = tearTrackRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) {
        setTearTrackTravelPx(Math.max(80, w - 58));
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [step]);

  // Close seat map popover on Escape
  useEffect(() => {
    if (!seatMapOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSeatMapOpen(false);
        requestAnimationFrame(() => seatTriggerRef.current?.focus());
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [seatMapOpen]);

  // Reset custom gate whenever route changes
  useEffect(() => {
    setGateOverride(null);
    setGateRollOffset(0);
    setEditingGate(false);
    setGateDraft('');
  }, [originIata, destinationIata]);

  const aircraft = useMemo(
    () => aircraftList.find((a) => a.id === aircraftId) ?? aircraftList[0],
    [aircraftList, aircraftId],
  );

  const origin = useMemo(
    () => airports.find((a) => a.iata === originIata) ?? airports[0],
    [airports, originIata],
  );

  const destination = useMemo(
    () => airports.find((a) => a.iata === destinationIata) ?? airports[1] ?? airports[0],
    [airports, destinationIata],
  );

  // Keep seat valid when aircraft changes
  const parsedSeat = useMemo(() => {
    if (!aircraft) return { row: 12, col: 'A' };
    return parseSeat(seat, aircraft);
  }, [seat, aircraft]);

  useEffect(() => {
    if (!aircraft) return;
    const valid = formatSeatLabel(parsedSeat.row, parsedSeat.col);
    if (valid !== seat) {
      setSeat(valid);
    }
    const maxStart = Math.max(1, aircraft.typicalRows - 5);
    if (parsedSeat.row < seatWindowStart || parsedSeat.row > seatWindowStart + 5) {
      setSeatWindowStart(Math.max(1, Math.min(maxStart, parsedSeat.row - 2)));
    }
  }, [aircraft, parsedSeat.row, parsedSeat.col, seat, seatWindowStart]);

  const seatCols = useMemo(
    () => (aircraft?.seatColumns?.length ? aircraft.seatColumns : ['A', 'B', 'C', 'D', 'E', 'F']),
    [aircraft?.seatColumns],
  );

  const aisleAfterSet = useMemo(() => getAisleAfterIndices(seatCols), [seatCols]);

  const seatPosition = useMemo(
    () => getSeatPosition(parsedSeat.col, seatCols, aisleAfterSet),
    [parsedSeat.col, seatCols, aisleAfterSet],
  );

  const aisleCols = useMemo(
    () => seatCols.filter((c) => getSeatPosition(c, seatCols, aisleAfterSet) === 'AISLE'),
    [seatCols, aisleAfterSet],
  );

  const routeStats = useMemo(() => {
    if (!origin || !destination || !aircraft) {
      return { distanceKm: 0, distanceNm: 0, realDurationMin: 0 };
    }
    if (origin.iata === destination.iata) {
      return { distanceKm: 0, distanceNm: 0, realDurationMin: 0 };
    }
    return computeRouteStats(origin, destination, aircraft);
  }, [origin, destination, aircraft, computeRouteStats]);

  const recommendations = useMemo(() => {
    if (!origin || !aircraft) return [];
    return getRecommendations(origin.iata, durationMin, aircraft).slice(0, 3);
  }, [origin, durationMin, aircraft, getRecommendations]);

  const flightNumber = useMemo(() => {
    if (!origin || !destination) return 'FF 101';
    return generateFlightNumber(origin.iata, destination.iata);
  }, [origin, destination, generateFlightNumber]);

  const registration = useMemo(() => {
    if (!aircraft || !origin) return '';
    return getFleetRegistration(aircraft.id, origin.country);
  }, [aircraft, origin]);

  const primaryAirway = useMemo(() => {
    if (!origin || !destination || origin.iata === destination.iata) return null;
    return routeAirwayPath(origin, destination).primaryAirway;
  }, [origin, destination]);

  const gate = useMemo(() => {
    if (gateOverride) return gateOverride;
    return deriveBoardingGate(origin?.iata ?? 'BOM', flightNumber, gateRollOffset);
  }, [gateOverride, origin?.iata, flightNumber, gateRollOffset]);

  const pace = useMemo(
    () => computePaceLabel(routeStats.realDurationMin, durationMin),
    [routeStats.realDurationMin, durationMin],
  );

  const allIntentTags = useMemo(() => {
    const custom = settings.customIntentTags.filter(
      (t) => !BASE_INTENT_TAGS.some((base) => base.toLowerCase() === t.toLowerCase()),
    );
    return [...BASE_INTENT_TAGS, ...custom];
  }, [settings.customIntentTags]);

  const boardingBarcode = useMemo(() => {
    const dep = origin?.iata ?? '---';
    const arr = destination?.iata ?? '---';
    const payload = [
      'FF',
      `${dep}-${arr}`,
      registration || aircraft?.shortName || 'A320',
      `${durationMin}M`,
    ].join(' ');
    return encodeCode128B(payload);
  }, [origin?.iata, destination?.iata, registration, aircraft?.shortName, durationMin]);

  const canDepart = Boolean(origin && destination && aircraft && origin.iata !== destination.iata);

  // Scrubber helpers
  const updateDurationFromClientX = (clientX: number) => {
    const el = scrubberRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const rawMin = MIN_DURATION + ratio * (MAX_DURATION - MIN_DURATION);
    setDurationMin(snapDuration(rawMin));
  };

  const handleScrubberPointerDown = (e: PointerEvent) => {
    const target = e.currentTarget as HTMLDivElement;
    isScrubbingRef.current = true;
    target.setPointerCapture(e.pointerId);
    updateDurationFromClientX(e.clientX);
  };

  const handleScrubberPointerMove = (e: PointerEvent) => {
    if (!isScrubbingRef.current) return;
    updateDurationFromClientX(e.clientX);
  };

  const handleScrubberPointerUp = (e: PointerEvent) => {
    if (!isScrubbingRef.current) return;
    isScrubbingRef.current = false;
    const target = e.currentTarget as HTMLDivElement;
    if (target.hasPointerCapture(e.pointerId)) {
      target.releasePointerCapture(e.pointerId);
    }
    onUpdateSettings({ defaultDurationMin: durationMin });
  };

  const handleScrubberKeyDown = (e: KeyboardEvent) => {
    let next = durationMin;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      next = snapDuration(durationMin + STEP_DURATION);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      next = snapDuration(durationMin - STEP_DURATION);
    } else if (e.key === 'Home') {
      next = MIN_DURATION;
    } else if (e.key === 'End') {
      next = MAX_DURATION;
    } else {
      return;
    }
    e.preventDefault();
    setDurationMin(next);
    onUpdateSettings({ defaultDurationMin: next });
  };

  const handleSelectDurationPreset = (preset: number) => {
    const snapped = snapDuration(preset);
    setDurationMin(snapped);
    setCustomDurationOpen(false);
    setDurationDraft('');
    onUpdateSettings({ defaultDurationMin: snapped });
  };

  const handleSwapRoute = () => {
    if (!origin || !destination) return;
    setOriginIata(destination.iata);
    setDestinationIata(origin.iata);
    onUpdateSettings({ homeAirportIata: destination.iata });
  };

  const handleRandomRoute = () => {
    if (!aircraft) return;
    const picked = getRandomRoute(aircraft, durationMin, origin?.iata);
    if (picked.origin && picked.destination) {
      setOriginIata(picked.origin.iata);
      setDestinationIata(picked.destination.iata);
      onUpdateSettings({ homeAirportIata: picked.origin.iata });
    }
  };

  const handleSelectAircraft = (id: string) => {
    setAircraftId(id);
    onUpdateSettings({ defaultAircraftId: id });
  };

  const handleSelectSeat = (nextSeat: string) => {
    setSeat(nextSeat);
    onUpdateSettings({ defaultSeat: nextSeat });
  };

  const handleQuickWindow = () => {
    const firstWin = seatCols[0];
    const lastWin = seatCols[seatCols.length - 1];
    const nextCol = parsedSeat.col === firstWin && lastWin !== firstWin ? lastWin : firstWin;
    handleSelectSeat(formatSeatLabel(parsedSeat.row, nextCol));
  };

  const handleQuickAisle = () => {
    if (aisleCols.length === 0) return;
    const currentIdx = aisleCols.indexOf(parsedSeat.col);
    const nextCol =
      currentIdx >= 0 ? aisleCols[(currentIdx + 1) % aisleCols.length] : aisleCols[0];
    handleSelectSeat(formatSeatLabel(parsedSeat.row, nextCol));
  };

  const handleAddCustomTag = () => {
    const cleaned = newTagDraft.trim().slice(0, 20);
    if (!cleaned) {
      setAddingTag(false);
      setNewTagDraft('');
      return;
    }
    const existing = allIntentTags.find((t) => t.toLowerCase() === cleaned.toLowerCase());
    if (existing) {
      setIntentTag(existing);
    } else {
      onUpdateSettings({
        customIntentTags: [...settings.customIntentTags, cleaned],
      });
      setIntentTag(cleaned);
    }
    setAddingTag(false);
    setNewTagDraft('');
  };

  const handleRemoveCustomTag = (tag: string) => {
    const updated = settings.customIntentTags.filter((t) => t !== tag);
    onUpdateSettings({ customIntentTags: updated });
    if (intentTag === tag) {
      setIntentTag(BASE_INTENT_TAGS[0]);
    }
  };

  const handleSaveGate = () => {
    if (gateCancelRef.current) {
      gateCancelRef.current = false;
      setEditingGate(false);
      setGateDraft('');
      return;
    }
    const cleaned = sanitizeGateInput(gateDraft);
    if (cleaned) {
      setGateOverride(cleaned);
    }
    setEditingGate(false);
    setGateDraft('');
  };

  const handleRerollGate = () => {
    setGateOverride(null);
    setEditingGate(false);
    setGateDraft('');
    setGateRollOffset((n) => n + 1);
  };

  const handleSaveDuration = () => {
    const parsed = Number.parseInt(durationDraft.trim(), 10);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(MIN_DURATION, Math.min(MAX_DURATION, parsed));
      setDurationMin(clamped);
      onUpdateSettings({ defaultDurationMin: clamped });
    }
    setDurationDraft('');
  };

  const handleOpenBoardingPass = () => {
    if (!canDepart) return;
    setTearProgress(0);
    setIsDraggingTear(false);
    setIsTearingLocked(false);
    setIsRipped(false);
    setStampVisible(false);
    setStep('pass');
  };

  const handleBackToSetup = () => {
    if (isTearingLocked) return;
    setTearProgress(0);
    setIsDraggingTear(false);
    setStep('setup');
  };

  const completeBoardingTear = () => {
    if (!canDepart || isTearingLocked || !origin || !destination || !aircraft) return;
    setIsTearingLocked(true);
    setIsDraggingTear(false);
    setTearProgress(1);
    setIsRipped(true);
    setBoardedClock(formatBoardedClock());
    triggerBoardingHaptic();

    const plan: FlightPlan = {
      originIata: origin.iata,
      destinationIata: destination.iata,
      aircraftId: aircraft.id,
      durationMin,
      seat,
      gate,
      intentTag,
      flightNumber,
      registration,
    };

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion) {
      setStampVisible(true);
      takeoffTimerRef.current = window.setTimeout(() => {
        onStartFlight(plan);
      }, REDUCED_MOTION_DELAY_MS);
      return;
    }

    stampTimerRef.current = window.setTimeout(() => {
      setStampVisible(true);
    }, STAMP_DELAY_MS);

    takeoffTimerRef.current = window.setTimeout(() => {
      onStartFlight(plan);
    }, TAKEOFF_DELAY_MS);
  };

  const handleTearPointerDown = (e: PointerEvent) => {
    if (!canDepart || isTearingLocked || e.button > 0) return;
    const trackEl = e.currentTarget as HTMLDivElement;
    const rect = trackEl.getBoundingClientRect();
    const travelPx = Math.max(80, rect.width - 58);
    setTearTrackTravelPx(travelPx);
    tearDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      travelPx,
      moved: 0,
      progress: 0,
    };
    setIsDraggingTear(true);
    trackEl.setPointerCapture(e.pointerId);
  };

  const handleTearPointerMove = (e: PointerEvent) => {
    if (!isDraggingTear || isTearingLocked) return;
    const drag = tearDragRef.current;
    if (drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    drag.moved = Math.max(drag.moved, Math.abs(dx));
    const progress = Math.max(0, Math.min(1, dx / drag.travelPx));
    drag.progress = progress;
    setTearProgress(progress);

    // Auto-snap completion once swiped across the full seam
    if (progress >= 0.96) {
      const trackEl = e.currentTarget as HTMLDivElement;
      if (trackEl.hasPointerCapture(e.pointerId)) {
        trackEl.releasePointerCapture(e.pointerId);
      }
      drag.pointerId = null;
      completeBoardingTear();
    }
  };

  const handleTearPointerUp = (e: PointerEvent) => {
    const drag = tearDragRef.current;
    if (!isDraggingTear || drag.pointerId !== e.pointerId) return;
    const trackEl = e.currentTarget as HTMLDivElement;
    if (trackEl.hasPointerCapture(e.pointerId)) {
      trackEl.releasePointerCapture(e.pointerId);
    }
    drag.pointerId = null;
    setIsDraggingTear(false);

    if (isTearingLocked) return;

    if (drag.progress >= TEAR_THRESHOLD) {
      completeBoardingTear();
      return;
    }

    // Optional double-tap fallback on the tear handle/track
    if (drag.moved < 10) {
      const now = Date.now();
      if (now - lastTapMsRef.current < 360) {
        lastTapMsRef.current = 0;
        completeBoardingTear();
        return;
      }
      lastTapMsRef.current = now;
    }

    setTearProgress(0);
  };

  const handleTearPointerCancel = (e: PointerEvent) => {
    const drag = tearDragRef.current;
    if (!isDraggingTear || drag.pointerId !== e.pointerId) return;
    const trackEl = e.currentTarget as HTMLDivElement;
    if (trackEl.hasPointerCapture(e.pointerId)) {
      trackEl.releasePointerCapture(e.pointerId);
    }
    drag.pointerId = null;
    setIsDraggingTear(false);
    if (!isTearingLocked) {
      setTearProgress(0);
    }
  };

  const isPresetActive = QUICK_PRESETS.includes(durationMin as (typeof QUICK_PRESETS)[number]);
  const scrubberRatio = (durationMin - MIN_DURATION) / (MAX_DURATION - MIN_DURATION);
  const ticks = useMemo(() => {
    const list: Array<{ value: number; kind: 'major' | 'medium' | 'minor' }> = [];
    for (let v = MIN_DURATION; v <= MAX_DURATION; v += STEP_DURATION) {
      if (v === 5 || v % 30 === 0) {
        list.push({ value: v, kind: 'major' });
      } else if (v % 15 === 0) {
        list.push({ value: v, kind: 'medium' });
      } else {
        list.push({ value: v, kind: 'minor' });
      }
    }
    return list;
  }, []);

  const visibleRows = useMemo(() => {
    const maxRow = aircraft?.typicalRows ?? 28;
    const count = Math.min(6, maxRow);
    const start = Math.max(1, Math.min(Math.max(1, maxRow - count + 1), seatWindowStart));
    const rows: number[] = [];
    for (let r = start; r < start + count && r <= maxRow; r++) {
      rows.push(r);
    }
    return rows;
  }, [aircraft?.typicalRows, seatWindowStart]);

  const knobTranslatePx = tearProgress * tearTrackTravelPx;
  const stubDragStyle = isRipped
    ? undefined
    : tearProgress > 0
      ? {
          transform: `translate3d(0px, ${(tearProgress * 3.5).toFixed(2)}px, 0) rotate(${(tearProgress * 1.4).toFixed(2)}deg)`,
        }
      : undefined;

  return (
    <section class="bf-root" aria-label="Book a focus flight">
      {step === 'setup' ? (
        <div key="step-setup" class="bf-pass-shell bf-step-enter">
          {/* STEP 1 — FLIGHT SETUP CARD */}
          <div class="bf-pass-section bf-pass-top">
            <div class="bf-pass-eyebrow">
              <div class="bf-eyebrow-left">
                <span class="bf-pass-badge mono">FLIGHT SETUP</span>
                <span class="bf-eyebrow-sep" aria-hidden="true">·</span>
                <span class="bf-eyebrow-flight mono">{flightNumber}</span>
                <span class="bf-eyebrow-sep" aria-hidden="true">·</span>
                <span class="bf-eyebrow-date mono">{formatDateBoard()}</span>
              </div>

              <div class="bf-eyebrow-right">
                <div class="bf-gate-inline">
                  <span class="bf-gate-k mono">GATE</span>
                  {editingGate ? (
                    <form
                      class="bf-gate-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSaveGate();
                      }}
                    >
                      <input
                        type="text"
                        class="bf-gate-input mono"
                        value={gateDraft}
                        maxLength={4}
                        autoFocus
                        aria-label="Custom boarding gate"
                        onInput={(e) =>
                          setGateDraft(
                            sanitizeGateInput((e.currentTarget as HTMLInputElement).value),
                          )
                        }
                        onBlur={handleSaveGate}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            gateCancelRef.current = true;
                            setEditingGate(false);
                            setGateDraft('');
                          }
                        }}
                      />
                    </form>
                  ) : (
                    <button
                      type="button"
                      class="bf-gate-btn mono"
                      title="Click to edit boarding gate"
                      onClick={() => {
                        setGateDraft(gate);
                        gateCancelRef.current = false;
                        setEditingGate(true);
                      }}
                    >
                      {gate}
                    </button>
                  )}
                  {!editingGate && (
                    <button
                      type="button"
                      class="bf-gate-reroll"
                      title="Assign another departure gate"
                      aria-label="Re-roll departure gate"
                      onClick={handleRerollGate}
                    >
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path
                          d="M13 8a5 5 0 1 1-1.35-3.42M13 3v2.5h-2.5"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  class="bf-random-pill mono"
                  title="Pick a random route"
                  onClick={handleRandomRoute}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M2.5 4.5H5.5L10.5 11.5H13.5M11.5 9.5L13.5 11.5L11.5 13.5M2.5 11.5H5.5L7.1 9.2M10.5 4.5H13.5M11.5 2.5L13.5 4.5L11.5 6.5"
                      stroke="currentColor"
                      strokeWidth="1.35"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span>Random</span>
                </button>
              </div>
            </div>

            <div class="bf-hero-route">
              <button
                type="button"
                class="bf-hero-endpoint"
                aria-haspopup="dialog"
                aria-expanded={activeAirportPicker === 'origin'}
                aria-label={`Origin airport ${origin?.iata ?? ''} ${origin?.city ?? ''}. Tap to change.`}
                onClick={() => setActiveAirportPicker('origin')}
              >
                <span class="bf-hero-role mono">FROM</span>
                <span class="bf-hero-iata mono">{origin?.iata ?? '---'}</span>
                <span class="bf-hero-city">{origin?.city ?? 'Select origin'}</span>
                <span class="bf-hero-rwy mono">
                  {origin ? `${origin.icao} · RWY ${origin.runway.designator}` : '--'}
                </span>
              </button>

              <div class="bf-hero-center">
                <span class="bf-hero-line" aria-hidden="true" />
                <button
                  type="button"
                  class="bf-hero-swap"
                  title="Swap origin and destination"
                  aria-label="Swap origin and destination"
                  onClick={handleSwapRoute}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" />
                  </svg>
                </button>
                <span class="bf-hero-line" aria-hidden="true" />
              </div>

              <button
                type="button"
                class="bf-hero-endpoint is-right"
                aria-haspopup="dialog"
                aria-expanded={activeAirportPicker === 'destination'}
                aria-label={`Destination airport ${destination?.iata ?? ''} ${destination?.city ?? ''}. Tap to change.`}
                onClick={() => setActiveAirportPicker('destination')}
              >
                <span class="bf-hero-role mono">TO</span>
                <span class="bf-hero-iata mono">{destination?.iata ?? '---'}</span>
                <span class="bf-hero-city">{destination?.city ?? 'Select destination'}</span>
                <span class="bf-hero-rwy mono">
                  {destination ? `${destination.icao} · RWY ${destination.runway.designator}` : '--'}
                </span>
              </button>
            </div>

            <div class="bf-hero-meta">
              <div class="bf-route-stats">
                <span class="bf-stat-item mono">
                  {formatDistance(
                    routeStats.distanceKm,
                    routeStats.distanceNm,
                    settings.distanceUnit,
                  )}
                </span>
                <span class="bf-stat-sep" aria-hidden="true">·</span>
                <span class="bf-stat-item mono">
                  {formatDurationHuman(routeStats.realDurationMin)}
                </span>
                <span class={`bf-pace-pill mono ${pace.isReal ? 'is-real' : 'is-scaled'}`}>
                  {pace.label}
                </span>
              </div>

              {recommendations.length > 0 && (
                <div class="bf-rec-strip" role="group" aria-label="Suggested routes">
                  {recommendations.slice(0, 3).map((rec) => {
                    const isSelected =
                      rec.origin.iata === origin?.iata &&
                      rec.destination.iata === destination?.iata;
                    return (
                      <button
                        key={`${rec.origin.iata}-${rec.destination.iata}`}
                        type="button"
                        title={`${rec.origin.city} to ${rec.destination.city} · ${formatDistance(
                          rec.distanceKm,
                          rec.distanceNm,
                          settings.distanceUnit,
                        )}`}
                        class={`bf-rec-chip mono ${isSelected ? 'is-active' : ''}`}
                        onClick={() => {
                          setOriginIata(rec.origin.iata);
                          setDestinationIata(rec.destination.iata);
                        }}
                      >
                        <span>{rec.destination.iata}</span>
                        <span class="bf-rec-dur">{formatDurationCompact(rec.realDurationMin)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* PERFORATED DASHED HAIRLINE */}
          <div class="bf-perf-seam" aria-hidden="true">
            <span class="bf-perf-notch is-left" />
            <span class="bf-perf-dash" />
            <span class="bf-perf-notch is-right" />
          </div>

          {/* MIDDLE SECTION: DURATION PILLS + AIRCRAFT/REG + SEAT + INTENT */}
          <div class="bf-pass-section bf-pass-middle bf-setup-lower">
            {/* Duration Row */}
            <div class="bf-group">
              <div class="bf-group-head">
                <span class="label-board">Flight Duration</span>
                <span class="bf-duration-summary mono">
                  {durationMin}m
                  {durationMin >= 60 ? ` · ${formatDurationHuman(durationMin)}` : ''}
                </span>
              </div>

              <div class="bf-duration-pills" role="group" aria-label="Flight duration presets">
                {QUICK_PRESETS.map((preset) => {
                  const active = durationMin === preset && !customDurationOpen;
                  return (
                    <button
                      key={preset}
                      type="button"
                      class={`bf-pill mono ${active ? 'is-active' : ''}`}
                      aria-pressed={active}
                      onClick={() => handleSelectDurationPreset(preset)}
                    >
                      {preset}m
                    </button>
                  );
                })}
                <button
                  type="button"
                  class={`bf-pill bf-pill-custom mono ${
                    customDurationOpen || !isPresetActive ? 'is-active' : ''
                  }`}
                  aria-expanded={customDurationOpen}
                  onClick={() => setCustomDurationOpen((open) => !open)}
                >
                  {!isPresetActive ? `${durationMin}m · Custom` : 'Custom'}
                </button>
              </div>

              {customDurationOpen && (
                <div class="bf-custom-duration-drawer">
                  <div
                    ref={scrubberRef}
                    class="bf-scrubber"
                    role="slider"
                    tabIndex={0}
                    aria-label="Custom flight duration in minutes"
                    aria-valuemin={MIN_DURATION}
                    aria-valuemax={MAX_DURATION}
                    aria-valuenow={durationMin}
                    aria-valuetext={`${durationMin} minutes`}
                    onPointerDown={handleScrubberPointerDown}
                    onPointerMove={handleScrubberPointerMove}
                    onPointerUp={handleScrubberPointerUp}
                    onPointerCancel={handleScrubberPointerUp}
                    onKeyDown={handleScrubberKeyDown}
                  >
                    <div class="bf-scrubber-rail">
                      <div
                        class="bf-scrubber-fill"
                        style={{ width: `${(scrubberRatio * 100).toFixed(3)}%` }}
                      />
                    </div>

                    <div class="bf-ticks" aria-hidden="true">
                      {ticks.map((tick) => {
                        const pct =
                          ((tick.value - MIN_DURATION) / (MAX_DURATION - MIN_DURATION)) * 100;
                        return (
                          <div
                            key={tick.value}
                            class={`bf-tick is-${tick.kind}`}
                            style={{ left: `${pct.toFixed(3)}%` }}
                          >
                            <span class="bf-tick-line" />
                            {tick.kind === 'major' && (
                              <span class="bf-tick-label mono">{tick.value}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div
                      class="bf-scrubber-needle"
                      style={{ left: `${(scrubberRatio * 100).toFixed(3)}%` }}
                      aria-hidden="true"
                    >
                      <span class="bf-needle-cap" />
                      <span class="bf-needle-stem" />
                    </div>
                  </div>

                  <form
                    class="bf-exact-min-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSaveDuration();
                    }}
                  >
                    <label class="label-board bf-exact-label" htmlFor="bf-exact-min">
                      Exact (5–180m)
                    </label>
                    <input
                      id="bf-exact-min"
                      type="text"
                      inputMode="numeric"
                      class="bf-exact-input mono"
                      placeholder={String(durationMin)}
                      maxLength={3}
                      value={durationDraft}
                      onInput={(e) =>
                        setDurationDraft(
                          (e.currentTarget as HTMLInputElement).value.replace(/[^0-9]/g, ''),
                        )
                      }
                      onBlur={handleSaveDuration}
                    />
                    <button type="submit" class="bf-exact-apply mono">
                      Set
                    </button>
                  </form>
                </div>
              )}
            </div>

            {/* Aircraft + Seat Tile Row */}
            <div class="bf-row-aircraft-seat">
              <div class="bf-group">
                <div class="bf-group-head">
                  <span class="label-board">Aircraft &amp; Tail</span>
                  <span class="bf-group-hint mono">{aircraftList.length} Fleet</span>
                </div>
                <AircraftSelector
                  aircraftList={aircraftList}
                  selectedId={aircraft?.id ?? aircraftList[0]?.id ?? ''}
                  registration={registration}
                  onSelect={(selected) => handleSelectAircraft(selected.id)}
                />
              </div>

              <div class="bf-group">
                <div class="bf-group-head">
                  <span class="label-board">Seat</span>
                  <div class="bf-seat-quick" role="group" aria-label="Quick seat position toggle">
                    <button
                      type="button"
                      class={`bf-quick-pos mono ${seatPosition === 'WINDOW' ? 'is-active' : ''}`}
                      title="Select window seat"
                      onClick={handleQuickWindow}
                    >
                      W
                    </button>
                    {aisleCols.length > 0 && (
                      <button
                        type="button"
                        class={`bf-quick-pos mono ${seatPosition === 'AISLE' ? 'is-active' : ''}`}
                        title="Select aisle seat"
                        onClick={handleQuickAisle}
                      >
                        A
                      </button>
                    )}
                  </div>
                </div>

                <button
                  ref={seatTriggerRef}
                  type="button"
                  class={`bf-seat-trigger ${seatMapOpen ? 'is-open' : ''}`}
                  aria-haspopup="dialog"
                  aria-expanded={seatMapOpen}
                  aria-label={`Selected seat ${seat} ${seatPosition}. Click to open cabin seat map.`}
                  onClick={() => setSeatMapOpen(true)}
                >
                  <div class="bf-seat-trigger-left">
                    <span class="bf-seat-code mono">{seat}</span>
                    <span class="bf-seat-pos mono">{seatPosition}</span>
                  </div>
                  <svg
                    class="bf-chevron"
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
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>
            </div>

            {/* Focus Intent Pills */}
            <div class="bf-group">
              <div class="bf-group-head">
                <span class="label-board">Focus Intent</span>
              </div>

              <div class="bf-intent-list" role="radiogroup" aria-label="Focus intent">
                {allIntentTags.map((tag) => {
                  const isCustom = !BASE_INTENT_TAGS.some((base) => base === tag);
                  const active = intentTag === tag;
                  return (
                    <div key={tag} class={`bf-intent-chip-wrap ${active ? 'is-active' : ''}`}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={active}
                        class={`bf-intent-chip ${active ? 'is-active' : ''}`}
                        onClick={() => setIntentTag(tag)}
                      >
                        {tag}
                      </button>
                      {isCustom && (
                        <button
                          type="button"
                          class="bf-intent-remove mono"
                          aria-label={`Remove ${tag} tag`}
                          onClick={() => handleRemoveCustomTag(tag)}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}

                {addingTag ? (
                  <form
                    class="bf-tag-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleAddCustomTag();
                    }}
                  >
                    <input
                      type="text"
                      class="bf-tag-input"
                      placeholder="Custom tag..."
                      maxLength={20}
                      value={newTagDraft}
                      autoFocus
                      onInput={(e) => setNewTagDraft((e.currentTarget as HTMLInputElement).value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setAddingTag(false);
                          setNewTagDraft('');
                        }
                      }}
                    />
                    <button type="submit" class="bf-tag-confirm mono">
                      Add
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    class="bf-intent-add mono"
                    onClick={() => setAddingTag(true)}
                  >
                    + Custom
                  </button>
                )}
              </div>
            </div>

            {/* Step 1 Primary CTA -> Step 2 Boarding Pass */}
            <button
              type="button"
              class="bf-board-cta mono"
              disabled={!canDepart}
              onClick={handleOpenBoardingPass}
            >
              {!canDepart ? 'SELECT DISTINCT AIRPORTS' : 'NEXT · BOARDING PASS →'}
            </button>
          </div>
        </div>
      ) : (
        /* STEP 2 — TACTILE BOARDING PASS WITH SWIPE-TO-TEAR RIP & BOARDED STAMP */
        <div key="step-pass" class="bf-bp-stage bf-step-enter">
          <div class="bf-bp-topbar">
            <button
              type="button"
              class="bf-back-btn mono"
              disabled={isTearingLocked}
              onClick={handleBackToSetup}
            >
              ← Edit Flight
            </button>
            <span class="bf-bp-step-tag mono">{flightNumber} · {intentTag}</span>
          </div>

          <div class={`bf-bp-card ${isRipped ? 'is-ripped' : ''}`}>
            {/* UPPER PASS */}
            <div class="bf-bp-upper">
              <div class="bf-bp-head">
                <span class="bf-pass-badge mono">BOARDING PASS</span>
                <span class="bf-bp-airframe mono">
                  {aircraft?.shortName ?? '--'}
                  {registration ? ` · ${registration}` : ''}
                </span>
              </div>

              <div class="bf-bp-route">
                <div class="bf-bp-stop">
                  <span class="bf-bp-iata mono">{origin?.iata ?? '---'}</span>
                  <span class="bf-bp-city">{origin?.city ?? '--'}</span>
                </div>

                <div class="bf-bp-center">
                  <div class="bf-bp-center-line">
                    <span class="bf-hero-line" aria-hidden="true" />
                    <svg
                      class="bf-bp-plane"
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" />
                    </svg>
                    <span class="bf-hero-line" aria-hidden="true" />
                  </div>
                  <span class="bf-bp-dur-pill mono">
                    {formatDurationHuman(durationMin)}
                  </span>
                </div>

                <div class="bf-bp-stop is-right">
                  <span class="bf-bp-iata mono">{destination?.iata ?? '---'}</span>
                  <span class="bf-bp-city">{destination?.city ?? '--'}</span>
                </div>
              </div>

              {/* Clean 2-Row Metadata Grid */}
              <div class="bf-bp-meta-grid">
                <div class="bf-bp-meta-cell">
                  <span class="label-board">Gate</span>
                  <span class="bf-bp-meta-val is-amber mono">{gate}</span>
                </div>
                <div class="bf-bp-meta-cell">
                  <span class="label-board">{primaryAirway ? 'Seat · Airway' : 'Seat'}</span>
                  <span class="bf-bp-meta-val mono">
                    {seat}
                    {primaryAirway ? ` · VIA ${primaryAirway}` : ''}
                  </span>
                </div>
                <div class="bf-bp-meta-cell">
                  <span class="label-board">Route Dist</span>
                  <span class="bf-bp-meta-val mono">
                    {formatDistance(
                      routeStats.distanceKm,
                      routeStats.distanceNm,
                      settings.distanceUnit,
                    )}
                  </span>
                </div>
                <div class="bf-bp-meta-cell">
                  <span class="label-board">Date</span>
                  <span class="bf-bp-meta-val mono">{formatDateBoard()}</span>
                </div>
              </div>

              {/* BOARDED Rubber-Stamp Overlay */}
              <div
                class={`bf-bp-stamp mono ${stampVisible ? 'is-visible' : ''}`}
                aria-hidden={!stampVisible}
              >
                <span class="bf-bp-stamp-main">BOARDED</span>
                <span class="bf-bp-stamp-sub">
                  {boardedClock || formatBoardedClock()} · {origin?.iata ?? '---'}
                </span>
              </div>
            </div>

            {/* INTERACTIVE PERFORATION SEAM / SWIPE TRACK (>= 48px touch hit area) */}
            <div
              ref={tearTrackRef}
              role="slider"
              tabIndex={isTearingLocked ? -1 : 0}
              aria-label="Swipe left to right along the perforation line to tear boarding pass and board flight, or double-tap"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(tearProgress * 100)}
              aria-disabled={isTearingLocked}
              class={`bf-tear-track ${isDraggingTear ? 'is-dragging' : ''} ${
                isRipped ? 'is-ripped' : ''
              }`}
              onPointerDown={handleTearPointerDown}
              onPointerMove={handleTearPointerMove}
              onPointerUp={handleTearPointerUp}
              onPointerCancel={handleTearPointerCancel}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !isTearingLocked) {
                  e.preventDefault();
                  completeBoardingTear();
                }
              }}
            >
              <span class="bf-bp-notch is-left" aria-hidden="true" />
              <span class="bf-bp-notch is-right" aria-hidden="true" />

              <div class="bf-tear-line-wrap" aria-hidden="true">
                <div class="bf-tear-dash" />
                <div
                  class="bf-tear-unzip"
                  style={{ transform: `scaleX(${tearProgress.toFixed(4)})` }}
                />
              </div>

              <div
                class="bf-tear-knob"
                aria-hidden="true"
                style={{
                  transform: `translate3d(${knobTranslatePx.toFixed(2)}px, 0, 0)`,
                }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M5 4L9 8L5 12M9.5 4L13.5 8L9.5 12"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            </div>

            {/* LOWER DETACHABLE STUB (Pure transform + opacity rip) */}
            <div
              class={`bf-bp-stub ${isDraggingTear ? 'is-dragging' : ''} ${
                isRipped ? 'is-ripped' : ''
              }`}
              style={stubDragStyle}
            >
              <div
                class="bf-bp-thermal-strip"
                role="img"
                aria-label={`Code 128B boarding pass barcode: ${boardingBarcode.text}`}
              >
                <svg
                  class="bf-bp-barcode"
                  viewBox={`0 0 ${boardingBarcode.totalModules} 48`}
                  preserveAspectRatio="none"
                  shapeRendering="crispEdges"
                  aria-hidden="true"
                >
                  {boardingBarcode.rects.map((bar, i) => (
                    <rect
                      key={i}
                      x={bar.x}
                      y={0}
                      width={bar.width}
                      height={48}
                      fill="#0B0D11"
                    />
                  ))}
                </svg>
                <span class="bf-bp-barcode-text mono">{boardingBarcode.text}</span>
              </div>

              <div class="bf-bp-stub-hint mono">
                {isRipped
                  ? 'STUB DETACHED · CLEARED FOR TAKEOFF'
                  : tearProgress >= TEAR_THRESHOLD
                    ? 'RELEASE TO TEAR & BOARD'
                    : 'SWIPE ALONG LINE TO TEAR & BOARD'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SEARCHABLE AIRPORT PICKER MODAL */}
      {activeAirportPicker && (
        <AirportPickerModal
          title={
            activeAirportPicker === 'origin' ? 'SELECT ORIGIN AIRPORT' : 'SELECT DESTINATION AIRPORT'
          }
          selectedIata={activeAirportPicker === 'origin' ? origin?.iata : destination?.iata}
          excludeIata={activeAirportPicker === 'origin' ? destination?.iata : origin?.iata}
          airports={airports}
          onSelect={(iata) => {
            if (activeAirportPicker === 'origin') {
              setOriginIata(iata);
              if (iata === destinationIata) {
                const alt = airports.find((a) => a.iata !== iata);
                if (alt) setDestinationIata(alt.iata);
              }
              onUpdateSettings({ homeAirportIata: iata });
            } else {
              setDestinationIata(iata);
            }
          }}
          onClose={() => setActiveAirportPicker(null)}
        />
      )}

      {/* COMPACT CABIN SEAT MAP MODAL / POPOVER */}
      {seatMapOpen && (
        <div
          class="bf-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setSeatMapOpen(false);
              requestAnimationFrame(() => seatTriggerRef.current?.focus());
            }
          }}
        >
          <div class="bf-modal bf-seat-modal" role="dialog" aria-modal="true" aria-label="Cabin seat map">
            <div class="bf-modal-head">
              <div class="bf-modal-title-group">
                <span class="bf-modal-title mono">CABIN SEAT MAP</span>
                <span class="bf-modal-count mono">{aircraft?.shortName ?? '--'}</span>
              </div>
              <button
                type="button"
                class="bf-modal-close mono"
                aria-label="Close seat map"
                onClick={() => {
                  setSeatMapOpen(false);
                  requestAnimationFrame(() => seatTriggerRef.current?.focus());
                }}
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

            <div class="bf-seat-modal-toolbar">
              <div class="bf-row-stepper">
                <button
                  type="button"
                  class="bf-step-btn mono"
                  aria-label="Previous seat rows"
                  disabled={seatWindowStart <= 1}
                  onClick={() => setSeatWindowStart((s) => Math.max(1, s - 6))}
                >
                  −
                </button>
                <span class="bf-row-range mono">
                  ROWS {String(visibleRows[0] ?? 1).padStart(2, '0')}–
                  {String(visibleRows[visibleRows.length - 1] ?? 1).padStart(2, '0')}
                </span>
                <button
                  type="button"
                  class="bf-step-btn mono"
                  aria-label="Next seat rows"
                  disabled={seatWindowStart + 5 >= (aircraft?.typicalRows ?? 28)}
                  onClick={() =>
                    setSeatWindowStart((s) =>
                      Math.min(Math.max(1, (aircraft?.typicalRows ?? 28) - 5), s + 6),
                    )
                  }
                >
                  +
                </button>
              </div>

              <div class="bf-seat-modal-status mono">
                <span class="bf-val-amber">{seat}</span> · {seatPosition}
              </div>
            </div>

            <div class="bf-cabin-grid" role="group" aria-label="Select a seat">
              <div class="bf-seat-header-row">
                <span class="bf-row-num" />
                {seatCols.map((col, idx) => (
                  <span
                    key={col}
                    class={`bf-col-label mono ${aisleAfterSet.has(idx) ? 'has-aisle' : ''}`}
                  >
                    {col}
                  </span>
                ))}
              </div>

              {visibleRows.map((row) => (
                <div key={row} class="bf-seat-row">
                  <span class="bf-row-num mono">{String(row).padStart(2, '0')}</span>
                  {seatCols.map((col, idx) => {
                    const code = formatSeatLabel(row, col);
                    const pos = getSeatPosition(col, seatCols, aisleAfterSet);
                    const isSelected = code === seat;
                    return (
                      <button
                        key={code}
                        type="button"
                        aria-label={`Seat ${code} ${pos.toLowerCase()}`}
                        aria-pressed={isSelected}
                        class={`bf-seat-cell mono ${pos === 'WINDOW' ? 'is-window' : ''} ${
                          isSelected ? 'is-selected' : ''
                        } ${aisleAfterSet.has(idx) ? 'has-aisle' : ''}`}
                        onClick={() => handleSelectSeat(code)}
                      >
                        {col}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>

            <div class="bf-seat-modal-foot">
              <div class="bf-seat-legend">
                <span class="bf-legend-item">
                  <span class="bf-legend-swatch is-window" /> Window
                </span>
                <span class="bf-legend-item">
                  <span class="bf-legend-swatch is-selected" /> Assigned
                </span>
              </div>

              <button
                type="button"
                class="bf-seat-done-btn mono"
                onClick={() => {
                  setSeatMapOpen(false);
                  requestAnimationFrame(() => seatTriggerRef.current?.focus());
                }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
