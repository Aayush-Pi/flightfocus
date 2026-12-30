import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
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
const QUICK_PRESETS = [25, 45, 60, 90, 120] as const;
const REGION_FILTERS: Array<'ALL' | AirportRegion> = ['ALL', 'IN', 'EU', 'US', 'GLOBAL'];
const BASE_INTENT_TAGS = ['Coding', 'Study', 'Reading', 'Deep Work', 'Writing'] as const;
const GATE_CONCOURSES = ['A', 'B', 'C', 'D', 'E', 'G'] as const;
const BOARDING_ANIM_MS = 420;
const TEAR_THRESHOLD = 0.65;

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

function formatDurationHuman(minutes: number): string {
  const rounded = Math.max(1, Math.round(minutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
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

function buildBarcodeBars(seed: string, totalWidth = 220, maxBars = 58): Array<{ x: number; w: number }> {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: Array<{ x: number; w: number }> = [];
  let cursor = 0;
  let idx = 0;
  while (cursor < totalWidth - 4 && idx < maxBars) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const h = hash >>> 0;
    const barW = (h % 3) + 1;
    const gapW = ((h >>> 4) % 3) + 1;
    bars.push({ x: cursor, w: barW });
    cursor += barW + gapW;
    idx++;
  }
  return bars;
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

interface AirportPickerProps {
  id: string;
  label: string;
  selected: Airport | undefined;
  airports: Airport[];
  excludeIata?: string;
  onSelect: (iata: string) => void;
}

function AirportPicker({
  id,
  label,
  selected,
  airports,
  excludeIata,
  onSelect,
}: AirportPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return airports
      .filter((a) => {
        if (excludeIata && a.iata === excludeIata) return false;
        if (!q) return true;
        return (
          a.iata.toLowerCase().includes(q) ||
          a.icao.toLowerCase().includes(q) ||
          a.city.toLowerCase().includes(q) ||
          a.country.toLowerCase().includes(q) ||
          a.name.toLowerCase().includes(q)
        );
      })
      .slice(0, 40);
  }, [airports, query, excludeIata]);

  const openPicker = () => {
    setOpen(true);
    setQuery('');
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <div class="bf-airport-picker" ref={wrapperRef}>
      <label class="label-board bf-field-label" htmlFor={id}>
        {label}
      </label>
      <button
        id={id}
        type="button"
        class={`bf-airport-trigger ${open ? 'is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPicker())}
      >
        <span class="bf-airport-iata mono">{selected?.iata ?? '---'}</span>
        <span class="bf-airport-meta">
          <span class="bf-airport-city">{selected?.city ?? 'Select airport'}</span>
          <span class="bf-airport-sub">
            {selected ? `${selected.country} · ${selected.icao}` : 'Search by code or city'}
          </span>
        </span>
      </button>

      {open && (
        <div class="bf-airport-dropdown" role="listbox" aria-label={`${label} options`}>
          <div class="bf-airport-search-wrap">
            <input
              ref={inputRef}
              type="text"
              class="bf-airport-search"
              placeholder="Code, city, or country..."
              value={query}
              onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setOpen(false);
                  setQuery('');
                } else if (e.key === 'Enter' && filtered.length > 0) {
                  e.preventDefault();
                  onSelect(filtered[0].iata);
                  setOpen(false);
                  setQuery('');
                }
              }}
            />
          </div>
          <div class="bf-airport-list">
            {filtered.length === 0 ? (
              <div class="bf-airport-empty">No matching airports</div>
            ) : (
              filtered.map((airport) => {
                const isSelected = airport.iata === selected?.iata;
                return (
                  <button
                    key={airport.iata}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    class={`bf-airport-option ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => {
                      onSelect(airport.iata);
                      setOpen(false);
                      setQuery('');
                    }}
                  >
                    <span class="bf-option-iata mono">{airport.iata}</span>
                    <span class="bf-option-text">
                      <span class="bf-option-city">
                        {airport.city}, {airport.country}
                      </span>
                      <span class="bf-option-name">{airport.name}</span>
                    </span>
                    <span class="bf-option-region mono">{airport.region}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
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
  const [regionFilter, setRegionFilter] = useState<'ALL' | AirportRegion>('ALL');
  const [aircraftId, setAircraftId] = useState<string>(initialAircraft?.id ?? 'a320neo');

  const [originIata, setOriginIata] = useState<string>(() => {
    const found = airports.find((a) => a.iata === settings.homeAirportIata);
    return found?.iata ?? airports[0]?.iata ?? 'BOM';
  });

  const [destinationIata, setDestinationIata] = useState<string>(() => {
    const origin = airports.find((a) => a.iata === settings.homeAirportIata) ?? airports[0];
    if (!origin || !initialAircraft) return airports[1]?.iata ?? 'DEL';
    const recs = getRecommendations(origin.iata, snapDuration(settings.defaultDurationMin), initialAircraft);
    const firstValid = recs.find((r) => r.destination.iata !== origin.iata);
    if (firstValid) return firstValid.destination.iata;
    const other = airports.find((a) => a.iata !== origin.iata);
    return other?.iata ?? origin.iata;
  });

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

  // Boarding pass tear & stamp interaction state
  const [tearProgress, setTearProgress] = useState(0); // 0..1
  const [isDraggingTear, setIsDraggingTear] = useState(false);
  const [isBoarding, setIsBoarding] = useState(false);
  const tearStartRef = useRef<{ x: number; y: number; moved: number; progress: number }>({
    x: 0,
    y: 0,
    moved: 0,
    progress: 0,
  });
  const detachTimerRef = useRef<number | null>(null);

  // Scrubber refs
  const scrubberRef = useRef<HTMLDivElement>(null);
  const isScrubbingRef = useRef(false);

  useEffect(() => {
    return () => {
      if (detachTimerRef.current !== null) {
        window.clearTimeout(detachTimerRef.current);
      }
    };
  }, []);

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

  const filteredAirports = useMemo(() => {
    if (regionFilter === 'ALL') return airports;
    const inRegion = airports.filter((a) => a.region === regionFilter);
    return inRegion.length > 0 ? inRegion : airports;
  }, [airports, regionFilter]);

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
    const maxStart = Math.max(1, aircraft.typicalRows - 4);
    if (parsedSeat.row < seatWindowStart || parsedSeat.row > seatWindowStart + 4) {
      setSeatWindowStart(Math.max(1, Math.min(maxStart, parsedSeat.row - 2)));
    }
  }, [aircraft, parsedSeat.row, parsedSeat.col, seat, seatWindowStart]);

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
    return getRecommendations(origin.iata, durationMin, aircraft).slice(0, 6);
  }, [origin, durationMin, aircraft, getRecommendations]);

  const flightNumber = useMemo(() => {
    if (!origin || !destination) return 'FF 101';
    return generateFlightNumber(origin.iata, destination.iata);
  }, [origin, destination, generateFlightNumber]);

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

  const barcodeBars = useMemo(() => {
    return buildBarcodeBars(
      `${flightNumber}-${origin?.iata ?? ''}-${destination?.iata ?? ''}-${gate}-${seat}`,
      180,
      46,
    );
  }, [flightNumber, origin?.iata, destination?.iata, gate, seat]);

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

  const triggerDepart = () => {
    if (!canDepart || isBoarding || !origin || !destination || !aircraft) return;
    setIsBoarding(true);
    setIsDraggingTear(false);
    setTearProgress(1);

    const plan: FlightPlan = {
      originIata: origin.iata,
      destinationIata: destination.iata,
      aircraftId: aircraft.id,
      durationMin,
      seat,
      gate,
      intentTag,
      flightNumber,
    };

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion) {
      onStartFlight(plan);
      return;
    }

    detachTimerRef.current = window.setTimeout(() => {
      onStartFlight(plan);
    }, BOARDING_ANIM_MS);
  };

  // Tear-stub pointer handling (supports dragging downward along perforation OR pulling right, plus click)
  const handleStubPointerDown = (e: PointerEvent) => {
    if (!canDepart || isBoarding || e.button > 0) return;
    setIsDraggingTear(true);
    tearStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      moved: 0,
      progress: 0,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handleStubPointerMove = (e: PointerEvent) => {
    if (!isDraggingTear || isBoarding) return;
    const dx = e.clientX - tearStartRef.current.x;
    const dy = e.clientY - tearStartRef.current.y;
    const moved = Math.hypot(dx, dy);
    // Tear naturally either downward along the perforation or rightward off the pass
    const tearDistance = Math.max(0, dy, dx * 0.9);
    const progress = Math.max(0, Math.min(1, tearDistance / 110));
    tearStartRef.current.moved = Math.max(tearStartRef.current.moved, moved);
    tearStartRef.current.progress = progress;
    setTearProgress(progress);
  };

  const handleStubPointerUp = (e: PointerEvent) => {
    if (!isDraggingTear) return;
    const el = e.currentTarget as HTMLElement;
    if (el.hasPointerCapture(e.pointerId)) {
      el.releasePointerCapture(e.pointerId);
    }
    const { moved, progress } = tearStartRef.current;
    setIsDraggingTear(false);

    if (progress >= TEAR_THRESHOLD || moved < 8) {
      triggerDepart();
    } else {
      setTearProgress(0);
    }
  };

  const handleStubPointerCancel = (e: PointerEvent) => {
    if (!isDraggingTear) return;
    const el = e.currentTarget as HTMLElement;
    if (el.hasPointerCapture(e.pointerId)) {
      el.releasePointerCapture(e.pointerId);
    }
    setIsDraggingTear(false);
    setTearProgress(0);
  };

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
    const start = Math.max(1, Math.min(Math.max(1, maxRow - 4), seatWindowStart));
    const rows: number[] = [];
    for (let r = start; r < Math.min(maxRow + 1, start + 5); r++) {
      rows.push(r);
    }
    return rows;
  }, [aircraft?.typicalRows, seatWindowStart]);

  const aisleAfterIndex = useMemo(() => {
    const cols = aircraft?.seatColumns ?? [];
    if (cols.length >= 6) return Math.floor(cols.length / 2) - 1;
    if (cols.length === 4) return 1;
    return -1;
  }, [aircraft?.seatColumns]);

  const seatCols = aircraft?.seatColumns ?? ['A', 'B', 'C', 'D', 'E', 'F'];

  const stubInlineStyle = isBoarding
    ? undefined
    : tearProgress > 0
      ? {
          transform: `translate(${(tearProgress * 12).toFixed(1)}px, ${(tearProgress * 22).toFixed(1)}px) rotate(${(tearProgress * 5.2).toFixed(2)}deg)`,
          opacity: `${(1 - tearProgress * 0.2).toFixed(2)}`,
          transition: 'none',
        }
      : undefined;

  return (
    <section class="bf-root" aria-label="Book a focus flight">
      <div class="bf-desk">
        {/* 1. DURATION SCRUBBER */}
        <div class="bf-panel">
          <div class="bf-panel-head">
            <div>
              <span class="label-board">01 · Flight Duration</span>
              <div class="bf-duration-readout">
                <span class="bf-duration-value mono">{durationMin}</span>
                <span class="bf-duration-unit mono">MIN</span>
                <span class="bf-duration-human mono">({formatDurationHuman(durationMin)})</span>
              </div>
            </div>
            <div class="bf-presets" role="group" aria-label="Duration presets">
              {QUICK_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  class={`bf-preset-btn mono ${durationMin === preset ? 'is-active' : ''}`}
                  onClick={() => handleSelectDurationPreset(preset)}
                >
                  {preset}m
                </button>
              ))}
            </div>
          </div>

          <div
            ref={scrubberRef}
            class="bf-scrubber"
            role="slider"
            tabIndex={0}
            aria-label="Flight duration in minutes"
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
                const pct = ((tick.value - MIN_DURATION) / (MAX_DURATION - MIN_DURATION)) * 100;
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
        </div>

        {/* 2. ROUTE SELECTION */}
        <div class="bf-panel">
          <div class="bf-panel-head bf-panel-head-wrap">
            <span class="label-board">02 · Route Plan</span>
            <div class="bf-region-bar" role="group" aria-label="Filter airports by region">
              {REGION_FILTERS.map((region) => (
                <button
                  key={region}
                  type="button"
                  class={`bf-region-btn mono ${regionFilter === region ? 'is-active' : ''}`}
                  onClick={() => setRegionFilter(region)}
                >
                  {region}
                </button>
              ))}
            </div>
          </div>

          <div class="bf-route-row">
            <AirportPicker
              id="bf-origin-picker"
              label="From"
              selected={origin}
              airports={filteredAirports}
              onSelect={(iata) => {
                setOriginIata(iata);
                if (iata === destinationIata) {
                  const alt = airports.find((a) => a.iata !== iata);
                  if (alt) setDestinationIata(alt.iata);
                }
                onUpdateSettings({ homeAirportIata: iata });
              }}
            />

            <button
              type="button"
              class="bf-swap-btn"
              title="Swap origin and destination"
              aria-label="Swap origin and destination"
              onClick={handleSwapRoute}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M3 5.5H12.5M12.5 5.5L9.5 2.5M13 10.5H3.5M3.5 10.5L6.5 13.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="square"
                />
              </svg>
            </button>

            <AirportPicker
              id="bf-dest-picker"
              label="To"
              selected={destination}
              airports={filteredAirports}
              excludeIata={origin?.iata}
              onSelect={(iata) => setDestinationIata(iata)}
            />
          </div>

          <div class="bf-route-meta-bar">
            <div class="bf-route-stats">
              <span class="bf-stat-item mono">
                {formatDistance(routeStats.distanceKm, routeStats.distanceNm, settings.distanceUnit)}
              </span>
              <span class="bf-stat-sep" aria-hidden="true">/</span>
              <span class="bf-stat-item mono">
                REAL {formatDurationHuman(routeStats.realDurationMin)}
              </span>
              <span class={`bf-pace-badge mono ${pace.isReal ? 'is-real' : 'is-scaled'}`}>
                {pace.label}
              </span>
            </div>
            <button
              type="button"
              class="bf-random-btn mono"
              onClick={handleRandomRoute}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2.5 4.5H5.5L10.5 11.5H13.5M11.5 9.5L13.5 11.5L11.5 13.5M2.5 11.5H5.5L7.1 9.2M10.5 4.5H13.5M11.5 2.5L13.5 4.5L11.5 6.5"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="square"
                />
              </svg>
              <span>Random Route</span>
            </button>
          </div>

          {recommendations.length > 0 && (
            <div class="bf-recs">
              <span class="label-board bf-sublabel">
                Duration-Matched Routes from {origin?.iata}
              </span>
              <div class="bf-recs-grid">
                {recommendations.map((rec) => {
                  const isSelected =
                    rec.origin.iata === origin?.iata &&
                    rec.destination.iata === destination?.iata;
                  return (
                    <button
                      key={`${rec.origin.iata}-${rec.destination.iata}`}
                      type="button"
                      class={`bf-rec-card ${isSelected ? 'is-active' : ''}`}
                      onClick={() => {
                        setOriginIata(rec.origin.iata);
                        setDestinationIata(rec.destination.iata);
                      }}
                    >
                      <div class="bf-rec-top">
                        <span class="bf-rec-route mono">
                          {rec.origin.iata} <span class="bf-arrow">→</span> {rec.destination.iata}
                        </span>
                        <span class="bf-rec-time mono">
                          {formatDurationHuman(rec.realDurationMin)}
                        </span>
                      </div>
                      <div class="bf-rec-bottom">
                        <span class="bf-rec-city">{rec.destination.city}</span>
                        <span class="bf-rec-dist mono">
                          {formatDistance(rec.distanceKm, rec.distanceNm, settings.distanceUnit)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* 3. AIRCRAFT SELECTOR (FLEET HANGAR) */}
        <div class="bf-panel">
          <div class="bf-panel-head">
            <span class="label-board">03 · Aircraft Fleet</span>
            {aircraft && (
              <span class="bf-panel-hint mono">
                {aircraft.shortName.toUpperCase()} · {aircraft.engineCount}-ENG ·{' '}
                {aircraft.category.toUpperCase()}
              </span>
            )}
          </div>

          <AircraftSelector
            aircraftList={aircraftList}
            selectedId={aircraft?.id ?? aircraftList[0]?.id ?? ''}
            onSelect={(selected) => handleSelectAircraft(selected.id)}
          />
        </div>

        {/* 4. SEAT & INTENT */}
        <div class="bf-split-panels">
          <div class="bf-panel">
            <div class="bf-panel-head">
              <span class="label-board">04 · Seat</span>
              <div class="bf-row-stepper">
                <button
                  type="button"
                  class="bf-step-btn mono"
                  aria-label="Previous seat rows"
                  disabled={seatWindowStart <= 1}
                  onClick={() => setSeatWindowStart((s) => Math.max(1, s - 4))}
                >
                  −
                </button>
                <span class="bf-selected-seat mono">{seat}</span>
                <button
                  type="button"
                  class="bf-step-btn mono"
                  aria-label="Next seat rows"
                  disabled={seatWindowStart + 4 >= (aircraft?.typicalRows ?? 28)}
                  onClick={() =>
                    setSeatWindowStart((s) =>
                      Math.min(Math.max(1, (aircraft?.typicalRows ?? 28) - 4), s + 4),
                    )
                  }
                >
                  +
                </button>
              </div>
            </div>

            <div class="bf-cabin-grid" role="group" aria-label="Cabin seat map">
              <div class="bf-seat-header-row">
                <span class="bf-row-num" />
                {seatCols.map((col, idx) => (
                  <span
                    key={col}
                    class={`bf-col-label mono ${idx === aisleAfterIndex ? 'has-aisle' : ''}`}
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
                    const isWindow = idx === 0 || idx === seatCols.length - 1;
                    const isSelected = code === seat;
                    return (
                      <button
                        key={code}
                        type="button"
                        aria-label={`Seat ${code}${isWindow ? ' window' : ''}`}
                        aria-pressed={isSelected}
                        class={`bf-seat-cell mono ${isWindow ? 'is-window' : ''} ${
                          isSelected ? 'is-selected' : ''
                        } ${idx === aisleAfterIndex ? 'has-aisle' : ''}`}
                        onClick={() => handleSelectSeat(code)}
                      >
                        {col}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <div class="bf-seat-legend">
              <span class="bf-legend-item">
                <span class="bf-legend-swatch is-window" /> Window
              </span>
              <span class="bf-legend-item">
                <span class="bf-legend-swatch is-selected" /> Assigned
              </span>
            </div>
          </div>

          <div class="bf-panel">
            <div class="bf-panel-head">
              <span class="label-board">05 · Focus Intent</span>
              <span class="bf-panel-hint mono">{intentTag.toUpperCase()}</span>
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
                    placeholder="New tag..."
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
                  + Tag
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 5. FULL HORIZONTAL BOARDING PASS TICKET */}
        <aside class="bf-ticket-section" aria-label="Boarding pass preview">
          <div class="bf-ticket-section-head">
            <span class="label-board">06 · Boarding Pass Issuance</span>
            <span class="bf-panel-hint mono">
              {canDepart ? 'TEAR OR CLICK STUB TO BOARD' : 'SELECT DISTINCT AIRPORTS'}
            </span>
          </div>

          <div class={`bf-ticket ${isBoarding ? 'is-boarding' : ''}`}>
            {/* MAIN PASS (LEFT) */}
            <div class="bf-ticket-main">
              <div class="bf-ticket-stripe" />

              <div class="bf-ticket-head">
                <div class="bf-ticket-brand">
                  <span class="bf-pass-kind mono">BOARDING PASS</span>
                  <span class="bf-carrier label-board">FLIGHTFOCUS AIR</span>
                </div>

                <div class="bf-ticket-head-right">
                  <div class="bf-head-metric">
                    <span class="label-board">FLIGHT</span>
                    <span class="bf-pass-flight mono">{flightNumber}</span>
                  </div>
                  <div class="bf-head-metric is-right">
                    <span class="label-board">DATE</span>
                    <span class="bf-pass-date mono">{formatDateBoard()}</span>
                  </div>
                </div>
              </div>

              <div class="bf-ticket-route">
                <div class="bf-pass-endpoint">
                  <span class="bf-pass-iata mono">{origin?.iata ?? '---'}</span>
                  <span class="bf-pass-city">{origin?.city ?? 'Select origin'}</span>
                  <span class="bf-pass-rwy mono">
                    {origin ? `${origin.icao} · RWY ${origin.runway.designator}` : '--'}
                  </span>
                </div>

                <div class="bf-pass-connector" aria-hidden="true">
                  <span class="bf-conn-dot" />
                  <span class="bf-conn-line" />
                  <svg
                    class="bf-conn-plane"
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" />
                  </svg>
                  <span class="bf-conn-line" />
                  <span class="bf-conn-dot is-dest" />
                </div>

                <div class="bf-pass-endpoint is-right">
                  <span class="bf-pass-iata mono">{destination?.iata ?? '---'}</span>
                  <span class="bf-pass-city">{destination?.city ?? 'Select destination'}</span>
                  <span class="bf-pass-rwy mono">
                    {destination
                      ? `${destination.icao} · RWY ${destination.runway.designator}`
                      : '--'}
                  </span>
                </div>
              </div>

              <div class="bf-ticket-fields">
                <div class="bf-pass-field bf-gate-field">
                  <div class="bf-gate-label-row">
                    <span class="label-board">GATE</span>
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
                            strokeLinecap="square"
                          />
                        </svg>
                      </button>
                    )}
                  </div>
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
                          setGateDraft(sanitizeGateInput((e.currentTarget as HTMLInputElement).value))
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
                      class="bf-gate-value mono"
                      title="Click to edit gate"
                      onClick={() => {
                        setGateDraft(gate);
                        gateCancelRef.current = false;
                        setEditingGate(true);
                      }}
                    >
                      {gate}
                    </button>
                  )}
                </div>

                <div class="bf-pass-field">
                  <span class="label-board">SEAT</span>
                  <span class="bf-pass-val bf-val-amber mono">{seat}</span>
                </div>

                <div class="bf-pass-field">
                  <span class="label-board">AIRCRAFT</span>
                  <span class="bf-pass-val">{aircraft?.shortName ?? '--'}</span>
                </div>

                <div class="bf-pass-field">
                  <span class="label-board">FOCUS INTENT</span>
                  <span class="bf-pass-val">{intentTag}</span>
                </div>

                <div class="bf-pass-field">
                  <span class="label-board">DURATION</span>
                  <span class="bf-pass-val mono">{durationMin}m</span>
                </div>

                <div class="bf-pass-field">
                  <span class="label-board">DISTANCE</span>
                  <span class="bf-pass-val mono">
                    {formatDistance(
                      routeStats.distanceKm,
                      routeStats.distanceNm,
                      settings.distanceUnit,
                    )}
                  </span>
                </div>
              </div>

              <div class="bf-ticket-footer">
                <span class="label-board">
                  {pace.isReal ? '1.0x REAL-TIME CRUISE' : pace.label}
                </span>
                <span class="bf-ticket-seq mono">
                  {origin?.iata ?? '---'}{destination?.iata ?? '---'} · {flightNumber.replace(/\s+/g, '')} ·{' '}
                  {gate}
                </span>
              </div>

              {/* BOARDED STAMP OVERLAY */}
              <div
                class={`bf-boarded-stamp mono ${isBoarding ? 'is-visible' : ''}`}
                aria-hidden={!isBoarding}
              >
                <span>BOARDED</span>
                <span class="bf-stamp-sub">
                  GATE {gate} · {formatDateBoard()}
                </span>
              </div>
            </div>

            {/* PERFORATED TEAR SEAM */}
            <div class="bf-perforation" aria-hidden="true">
              <span class="bf-notch bf-notch-top" />
              <div class="bf-perf-track">
                <div
                  class="bf-perf-progress"
                  style={{ '--tear-progress': tearProgress.toFixed(3) } as Record<string, string>}
                />
              </div>
              <span class="bf-notch bf-notch-bottom" />
            </div>

            {/* RIGHT BOARDING STUB (CLICK OR DRAG TO TEAR) */}
            <div
              role="button"
              tabIndex={canDepart && !isBoarding ? 0 : -1}
              aria-disabled={!canDepart || isBoarding}
              aria-label={`Tear or click boarding stub for flight ${flightNumber} from ${origin?.iata ?? ''} to ${destination?.iata ?? ''} to board`}
              class={`bf-ticket-stub ${isDraggingTear ? 'is-dragging' : ''} ${
                isBoarding ? 'is-detached' : ''
              } ${!canDepart ? 'is-disabled' : ''}`}
              style={stubInlineStyle}
              onPointerDown={handleStubPointerDown}
              onPointerMove={handleStubPointerMove}
              onPointerUp={handleStubPointerUp}
              onPointerCancel={handleStubPointerCancel}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && canDepart && !isBoarding) {
                  e.preventDefault();
                  triggerDepart();
                }
              }}
            >
              <div class="bf-ticket-stripe bf-stub-stripe" />

              <div class="bf-stub-body">
                <div class="bf-stub-top">
                  <span class="bf-stub-route mono">
                    {origin?.iata ?? '---'}
                    <span class="bf-arrow">→</span>
                    {destination?.iata ?? '---'}
                  </span>
                  <span class="bf-stub-flight mono">{flightNumber}</span>
                </div>

                <div class="bf-stub-grid">
                  <div class="bf-stub-metric">
                    <span class="label-board">GATE</span>
                    <span class="bf-stub-val bf-val-amber mono">{gate}</span>
                  </div>
                  <div class="bf-stub-metric">
                    <span class="label-board">SEAT</span>
                    <span class="bf-stub-val mono">{seat}</span>
                  </div>
                </div>

                <div class="bf-stub-barcode-wrap" aria-hidden="true">
                  <svg class="bf-barcode" viewBox="0 0 180 34" preserveAspectRatio="none">
                    {barcodeBars.map((bar, i) => (
                      <rect
                        key={i}
                        x={bar.x}
                        y={0}
                        width={bar.w}
                        height={34}
                        fill="currentColor"
                      />
                    ))}
                  </svg>
                </div>

                <div class="bf-stub-grip">
                  <div class="bf-grip-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                    <span />
                  </div>
                  <span class="bf-grip-cue mono">
                    {isBoarding
                      ? 'BOARDED'
                      : isDraggingTear && tearProgress >= TEAR_THRESHOLD
                        ? 'RELEASE TO BOARD'
                        : 'TEAR / CLICK TO BOARD'}
                  </span>
                  <div class="bf-tear-meter" aria-hidden="true">
                    <div
                      class="bf-tear-meter-fill"
                      style={{ width: `${(tearProgress * 100).toFixed(1)}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
