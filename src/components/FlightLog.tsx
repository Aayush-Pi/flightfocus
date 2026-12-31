import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getFleetRegistration } from '../engine/registration';
import type { Aircraft, Airport, FlightSession } from '../types';
import './FlightLog.css';

export interface FlightLogProps {
  sessions: FlightSession[];
  airports: Airport[];
  aircraftList: Aircraft[];
  distanceUnit: 'km' | 'nm';
  onToggleDistanceUnit?: (unit: 'km' | 'nm') => void;
  onExportJson: () => void;
  onImportJson: (jsonText: string) => Promise<{ imported: number; total: number }>;
  onDeleteSession?: (id: string) => void;
  renderHistoryMap: (
    routes: Array<{ origin: Airport; destination: Airport; count: number }>,
  ) => ComponentChildren;
}

const HEATMAP_BUCKETS = ['#15181E', '#3D351E', '#6E5C25', '#B38E31', '#F5C542'] as const;
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTH_UPPER = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const GATE_CONCOURSES = ['A', 'B', 'C', 'D', 'E', 'G'] as const;
const HEATMAP_WEEKS = 26;
const HEATMAP_CELL_SIZE = 15;
const HEATMAP_CELL_GAP = 4;
const HEATMAP_STEP = HEATMAP_CELL_SIZE + HEATMAP_CELL_GAP;
const HEATMAP_LEFT_AXIS_W = 34;
const HEATMAP_TOP_AXIS_H = 20;
const HEATMAP_RIGHT_PAD = 14;
const HEATMAP_BOTTOM_PAD = 6;
const HEATMAP_WIDTH =
  HEATMAP_LEFT_AXIS_W + HEATMAP_WEEKS * HEATMAP_STEP - HEATMAP_CELL_GAP + HEATMAP_RIGHT_PAD;
const HEATMAP_HEIGHT =
  HEATMAP_TOP_AXIS_H + 7 * HEATMAP_STEP - HEATMAP_CELL_GAP + HEATMAP_BOTTOM_PAD;
const HEATMAP_MONTH_MIN_GAP = 36;
const HEATMAP_MONTH_LABEL_MAX_W = 24;

const EQUALIZED_KM_PER_MIN = 14; // A320neo cruise baseline: 840 km/h = 14 km/min
const EARTH_CIRCUMFERENCE_KM = 40_075;
const EARTH_TO_MOON_KM = 384_400;
const ODOMETER_BADGES = [
  { thresholdKm: 1_644, label: 'TIFOSI SECTOR' },
  { thresholdKm: 40_075, label: 'CIRCUMNAVIGATOR' },
  { thresholdKm: 384_400, label: 'LUNAR TRANSFER' },
] as const;

const WEEKLY_CHART_W = 560;
const WEEKLY_CHART_H = 220;
const WEEKLY_PAD_LEFT = 42;
const WEEKLY_PAD_RIGHT = 28;
const WEEKLY_PAD_TOP = 24;
const WEEKLY_PAD_BOTTOM = 38;
const WEEKLY_PLOT_W = WEEKLY_CHART_W - WEEKLY_PAD_LEFT - WEEKLY_PAD_RIGHT;
const WEEKLY_PLOT_H = WEEKLY_CHART_H - WEEKLY_PAD_TOP - WEEKLY_PAD_BOTTOM;
const WEEKLY_PLOT_RIGHT = WEEKLY_CHART_W - WEEKLY_PAD_RIGHT;
const WEEKLY_PLOT_BOTTOM = WEEKLY_CHART_H - WEEKLY_PAD_BOTTOM;

function roundedTopBarPath(x: number, y: number, w: number, h: number, radius = 4): string {
  if (h <= 0) return '';
  const r = Math.min(radius, w / 2, h);
  const bottom = y + h;
  return `M ${x} ${bottom} L ${x} ${y + r} Q ${x} ${y} ${x + r} ${y} L ${x + w - r} ${y} Q ${x + w} ${y} ${x + w} ${y + r} L ${x + w} ${bottom} Z`;
}

function deriveBoardingGate(originIata: string, flightNumber: string): string {
  const seed = `${originIata.toUpperCase()}-${flightNumber.toUpperCase()}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const h = Math.abs(hash) >>> 0;
  const concourse = GATE_CONCOURSES[h % GATE_CONCOURSES.length];
  const gateNum = ((h >>> 4) % 36) + 1;
  return `${concourse}${String(gateNum).padStart(2, '0')}`;
}

function buildBarcodeBars(seed: string, totalWidth = 140, maxBars = 36): Array<{ x: number; w: number }> {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: Array<{ x: number; w: number }> = [];
  let cursor = 0;
  let idx = 0;
  while (cursor < totalWidth - 3 && idx < maxBars) {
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

function toLocalDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDayShort(date: Date): string {
  return `${MONTH_ABBR[date.getMonth()]} ${date.getDate()}`;
}

function formatShortDate(timestamp: number): string {
  const d = new Date(timestamp);
  return `${String(d.getDate()).padStart(2, '0')} ${MONTH_UPPER[d.getMonth()]} ${d.getFullYear()}`;
}

function formatDateTime(timestamp: number): string {
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${formatShortDate(timestamp)} · ${hh}:${mm}`;
}

function formatFocusTime(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function formatAirframeHours(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return `${rounded}m`;
  return `${(rounded / 60).toFixed(1)}h`;
}

function normalizeAircraftId(id: string): string {
  const key = id.trim().toLowerCase();
  return key === 'g650' ? 'g650er' : key;
}

function formatWeekLabel(weekStart: Date): string {
  return `${weekStart.getDate()} ${MONTH_ABBR[weekStart.getMonth()]}`;
}

function getBucketIndex(minutes: number): number {
  if (minutes <= 0) return 0;
  if (minutes < 30) return 1;
  if (minutes < 60) return 2;
  if (minutes < 120) return 3;
  return 4;
}

function computeStreakDays(activeDayKeys: Set<string>): number {
  if (activeDayKeys.size === 0) return 0;
  const cursor = new Date();
  cursor.setHours(12, 0, 0, 0);

  if (!activeDayKeys.has(toLocalDayKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
  }

  let streak = 0;
  while (activeDayKeys.has(toLocalDayKey(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

interface HeatmapDay {
  key: string;
  label: string;
  minutes: number;
  flights: number;
  routes: string[];
  col: number;
  row: number;
  bucket: number;
  isToday: boolean;
}

function formatDayReadout(day: HeatmapDay): string {
  if (day.flights === 0) {
    return `${day.label}${day.isToday ? ' (Today)' : ''} · 0m · No flights`;
  }
  const routeSummary = day.routes.length > 0 ? ` (${day.routes.join(', ')})` : '';
  return `${day.label}${day.isToday ? ' (Today)' : ''} · ${formatFocusTime(day.minutes)} · ${
    day.flights
  } flight${day.flights === 1 ? '' : 's'}${routeSummary}`;
}

export function FlightLog({
  sessions,
  airports,
  aircraftList,
  distanceUnit,
  onToggleDistanceUnit,
  onExportJson,
  onImportJson,
  onDeleteSession,
  renderHistoryMap,
}: FlightLogProps) {
  const [hoveredDayKey, setHoveredDayKey] = useState<string | null>(null);
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<{
    kind: 'ok' | 'err';
    message: string;
  } | null>(null);
  const [cockpitSecretVisible, setCockpitSecretVisible] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const secretTapCountRef = useRef(0);
  const secretTapResetRef = useRef<number | null>(null);
  const secretToastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (secretTapResetRef.current !== null) window.clearTimeout(secretTapResetRef.current);
      if (secretToastTimerRef.current !== null) window.clearTimeout(secretToastTimerRef.current);
    };
  }, []);

  const handleCockpitStatusTap = () => {
    secretTapCountRef.current += 1;
    if (secretTapResetRef.current !== null) {
      window.clearTimeout(secretTapResetRef.current);
    }
    if (secretTapCountRef.current >= 5) {
      secretTapCountRef.current = 0;
      setCockpitSecretVisible(true);
      if (secretToastTimerRef.current !== null) {
        window.clearTimeout(secretToastTimerRef.current);
      }
      secretToastTimerRef.current = window.setTimeout(() => {
        setCockpitSecretVisible(false);
        secretToastTimerRef.current = null;
      }, 3600);
      return;
    }
    secretTapResetRef.current = window.setTimeout(() => {
      secretTapCountRef.current = 0;
      secretTapResetRef.current = null;
    }, 2200);
  };

  const airportMap = useMemo(() => {
    const map = new Map<string, Airport>();
    for (const a of airports) map.set(a.iata, a);
    return map;
  }, [airports]);

  const aircraftMap = useMemo(() => {
    const map = new Map<string, Aircraft>();
    for (const a of aircraftList) map.set(a.id, a);
    return map;
  }, [aircraftList]);

  const completedSessions = useMemo(
    () => sessions.filter((s) => !s.aborted),
    [sessions],
  );

  // Aggregate KPI metrics
  const kpis = useMemo(() => {
    let totalMinutes = 0;
    let totalKm = 0;
    let totalNm = 0;
    const airportSet = new Set<string>();
    const activeDays = new Set<string>();

    for (const s of completedSessions) {
      totalMinutes += Math.max(0, s.actualDurationMin);
      totalKm += Math.max(0, s.distanceKm);
      totalNm += Math.max(0, s.distanceNm);
      airportSet.add(s.originIata);
      airportSet.add(s.destinationIata);
      activeDays.add(toLocalDayKey(new Date(s.completedAt || s.startedAt)));
    }

    return {
      totalHours: totalMinutes / 60,
      totalKm,
      totalNm,
      airportsVisited: airportSet.size,
      completedCount: completedSessions.length,
      streakDays: computeStreakDays(activeDays),
    };
  }, [completedSessions]);

  // Equalized Kilometers Flown Odometer (14 km/min across ALL completed + diverted sessions)
  const odometer = useMemo(() => {
    let totalAllMinutes = 0;
    const allVisitedAirports = new Set<string>();
    for (const s of sessions) {
      totalAllMinutes += Math.max(0, s.actualDurationMin);
      if (s.originIata) allVisitedAirports.add(s.originIata);
      if (s.destinationIata) allVisitedAirports.add(s.destinationIata);
    }
    const earnedKm = Math.round(totalAllMinutes * EQUALIZED_KM_PER_MIN);
    const earthMultiple = earnedKm / EARTH_CIRCUMFERENCE_KM;
    const moonMultiple = earnedKm / EARTH_TO_MOON_KM;
    const earthPct = Math.min(100, earthMultiple * 100);
    const moonPct = Math.min(100, moonMultiple * 100);
    const unlockedBadges = ODOMETER_BADGES.filter((b) => earnedKm >= b.thresholdKm);
    return {
      earnedKm,
      earthMultiple,
      moonMultiple,
      earthPct,
      moonPct,
      airportsVisited: allVisitedAirports.size,
      unlockedBadges,
    };
  }, [sessions]);

  // 26-week (182-day window) GitHub-style Heatmap (26 cols × 7 rows, ending on today's week)
  const heatmapData = useMemo(() => {
    const byDay = new Map<
      string,
      { minutes: number; flights: number; routeCounts: Map<string, number> }
    >();

    for (const s of completedSessions) {
      const key = toLocalDayKey(new Date(s.completedAt || s.startedAt));
      let entry = byDay.get(key);
      if (!entry) {
        entry = { minutes: 0, flights: 0, routeCounts: new Map() };
        byDay.set(key, entry);
      }
      entry.minutes += Math.max(0, s.actualDurationMin);
      entry.flights += 1;
      const route = `${s.originIata}→${s.destinationIata}`;
      entry.routeCounts.set(route, (entry.routeCounts.get(route) ?? 0) + 1);
    }

    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const todayKey = toLocalDayKey(today);
    const todayMs = today.getTime();
    const todayDow = today.getDay(); // 0=Sun..6=Sat

    const thisWeekStart = new Date(today);
    thisWeekStart.setDate(today.getDate() - todayDow);

    const start = new Date(thisWeekStart);
    start.setDate(thisWeekStart.getDate() - (HEATMAP_WEEKS - 1) * 7);

    const days: HeatmapDay[] = [];
    const byKey = new Map<string, HeatmapDay>();
    const monthLabels: Array<{ col: number; label: string }> = [];
    let lastMonth = -1;
    let lastLabelX = -Infinity;

    for (let col = 0; col < HEATMAP_WEEKS; col++) {
      const colDate = new Date(start);
      colDate.setDate(start.getDate() + col * 7);
      const colMonth = colDate.getMonth();
      if (colMonth !== lastMonth) {
        const labelX = HEATMAP_LEFT_AXIS_W + col * HEATMAP_STEP;
        const fitsRightEdge = labelX + HEATMAP_MONTH_LABEL_MAX_W <= HEATMAP_WIDTH - 2;
        const hasEnoughGap =
          !Number.isFinite(lastLabelX) || labelX - lastLabelX >= HEATMAP_MONTH_MIN_GAP;

        if (col === 0) {
          // Avoid crowded label at col 0 if col 1 immediately starts a new month
          const nextColDate = new Date(start);
          nextColDate.setDate(start.getDate() + 7);
          if (nextColDate.getMonth() === colMonth && fitsRightEdge) {
            monthLabels.push({ col, label: MONTH_ABBR[colMonth] });
            lastLabelX = labelX;
          }
        } else if (hasEnoughGap && fitsRightEdge) {
          monthLabels.push({ col, label: MONTH_ABBR[colMonth] });
          lastLabelX = labelX;
        }
        lastMonth = colMonth;
      }

      for (let row = 0; row < 7; row++) {
        const d = new Date(start);
        d.setDate(start.getDate() + col * 7 + row);
        if (d.getTime() > todayMs + 3600_000) continue; // omit future dates in final column

        const key = toLocalDayKey(d);
        const entry = byDay.get(key);
        const routes: string[] = [];
        if (entry) {
          for (const [route, count] of entry.routeCounts.entries()) {
            routes.push(count > 1 ? `${route} ×${count}` : route);
          }
        }

        const dayObj: HeatmapDay = {
          key,
          label: formatDayShort(d),
          minutes: entry ? Math.round(entry.minutes) : 0,
          flights: entry ? entry.flights : 0,
          routes,
          col,
          row,
          bucket: entry ? getBucketIndex(entry.minutes) : 0,
          isToday: key === todayKey,
        };
        days.push(dayObj);
        byKey.set(key, dayObj);
      }
    }

    return { days, byKey, monthLabels, todayKey };
  }, [completedSessions]);

  const activeDay = useMemo(() => {
    const key = hoveredDayKey ?? selectedDayKey;
    if (!key) return null;
    return heatmapData.byKey.get(key) ?? null;
  }, [hoveredDayKey, selectedDayKey, heatmapData.byKey]);

  // Last 8 weeks bar chart
  const weeklyData = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dow = today.getDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const currentWeekStart = new Date(today);
    currentWeekStart.setDate(today.getDate() + diffToMon);

    const weeks: Array<{ label: string; minutes: number; startMs: number; endMs: number }> = [];
    for (let w = 7; w >= 0; w--) {
      const ws = new Date(currentWeekStart);
      ws.setDate(currentWeekStart.getDate() - w * 7);
      const we = new Date(ws);
      we.setDate(ws.getDate() + 7);
      weeks.push({
        label: formatWeekLabel(ws),
        minutes: 0,
        startMs: ws.getTime(),
        endMs: we.getTime(),
      });
    }

    for (const s of completedSessions) {
      const ts = s.completedAt || s.startedAt;
      for (const week of weeks) {
        if (ts >= week.startMs && ts < week.endMs) {
          week.minutes += Math.max(0, s.actualDurationMin);
          break;
        }
      }
    }

    const rawMax = Math.max(60, ...weeks.map((w) => w.minutes));
    const tickUnit = rawMax > 300 ? 60 : 30;
    const maxMin = Math.ceil(rawMax / tickUnit) * tickUnit;
    return { weeks, maxMin };
  }, [completedSessions]);

  // Intent tag breakdown
  const intentBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    let total = 0;
    for (const s of completedSessions) {
      const tag = s.intentTag?.trim() || 'Deep Work';
      const mins = Math.max(0, s.actualDurationMin);
      map.set(tag, (map.get(tag) ?? 0) + mins);
      total += mins;
    }
    return Array.from(map.entries())
      .map(([tag, minutes]) => ({
        tag,
        minutes: Math.round(minutes),
        pct: total > 0 ? (minutes / total) * 100 : 0,
      }))
      .sort((a, b) => b.minutes - a.minutes)
      .slice(0, 6);
  }, [completedSessions]);

  // Pilot Logbook — Hours by Aircraft breakdown (completed flights only)
  const aircraftBreakdown = useMemo(() => {
    const grouped = new Map<string, { minutes: number; flights: number }>();
    let totalMinutes = 0;

    for (const s of completedSessions) {
      const canonicalId = normalizeAircraftId(s.aircraftId);
      const mins = Math.max(0, s.actualDurationMin);
      const prev = grouped.get(canonicalId);
      if (prev) {
        prev.minutes += mins;
        prev.flights += 1;
      } else {
        grouped.set(canonicalId, { minutes: mins, flights: 1 });
      }
      totalMinutes += mins;
    }

    return Array.from(grouped.entries())
      .map(([id, stats]) => {
        const ac = aircraftMap.get(id);
        return {
          id,
          shortName: ac?.shortName ?? id.toUpperCase(),
          category: ac?.category ?? 'Fleet',
          minutes: stats.minutes,
          flights: stats.flights,
          pct: totalMinutes > 0 ? (stats.minutes / totalMinutes) * 100 : 0,
        };
      })
      .sort((a, b) => b.minutes - a.minutes || b.flights - a.flights);
  }, [completedSessions, aircraftMap]);

  // Aggregated routes for history map
  const aggregatedRoutes = useMemo(() => {
    const routeCounts = new Map<
      string,
      { origin: Airport; destination: Airport; count: number }
    >();
    for (const s of completedSessions) {
      const origin = airportMap.get(s.originIata);
      const destination = airportMap.get(s.destinationIata);
      if (!origin || !destination) continue;
      const key = `${origin.iata}-${destination.iata}`;
      const prev = routeCounts.get(key);
      if (prev) {
        prev.count += 1;
      } else {
        routeCounts.set(key, { origin, destination, count: 1 });
      }
    }
    return Array.from(routeCounts.values());
  }, [completedSessions, airportMap]);

  const sortedSessions = useMemo(
    () =>
      [...sessions].sort(
        (a, b) => (b.completedAt || b.startedAt) - (a.completedAt || a.startedAt),
      ),
    [sessions],
  );

  const handleImportFile = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = await onImportJson(text);
      setBackupStatus({
        kind: 'ok',
        message: `Imported ${result.imported} new flight${result.imported === 1 ? '' : 's'} (${result.total} total).`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import backup JSON.';
      setBackupStatus({ kind: 'err', message: msg });
    }
  };

  const handleExportClick = () => {
    onExportJson();
    setBackupStatus({
      kind: 'ok',
      message: `Exported ${sessions.length} flight${sessions.length === 1 ? '' : 's'} to JSON backup.`,
    });
  };

  // Weekly bar SVG slot geometry
  const slotW = WEEKLY_PLOT_W / weeklyData.weeks.length;
  const barW = Math.min(28, slotW * 0.5);

  const distanceDisplay =
    distanceUnit === 'nm'
      ? Math.round(kpis.totalNm).toLocaleString()
      : Math.round(kpis.totalKm).toLocaleString();

  return (
    <section class="fl-root" aria-label="Flight logbook and analytics">
      {/* Header Row */}
      <header class="fl-header">
        <div>
          <div class="fl-header-eyebrow">
            <span class="label-board">Logbook &amp; Archive</span>
            <button
              type="button"
              class="fl-status-tag mono"
              onClick={handleCockpitStatusTap}
              aria-label="Flight logbook status"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 2.5C12.7 2.5 13.1 3.1 13.1 4V9L19.5 13.1V14.7L13.1 12.2V16.8L15.4 18.6V19.9L12 18.8L8.6 19.9V18.6L10.9 16.8V12.2L4.5 14.7V13.1L10.9 9V4C10.9 3.1 11.3 2.5 12 2.5Z" />
              </svg>
              <span>SYS · NOMINAL</span>
            </button>
          </div>
          <h1 class="fl-title">Flight Record</h1>
        </div>

        <div class="fl-header-actions">
          {onToggleDistanceUnit && (
            <div class="fl-unit-toggle" role="group" aria-label="Distance unit">
              <button
                type="button"
                class={`fl-unit-btn mono ${distanceUnit === 'km' ? 'is-active' : ''}`}
                onClick={() => onToggleDistanceUnit('km')}
              >
                KM
              </button>
              <button
                type="button"
                class={`fl-unit-btn mono ${distanceUnit === 'nm' ? 'is-active' : ''}`}
                onClick={() => onToggleDistanceUnit('nm')}
              >
                NM
              </button>
            </div>
          )}

          <button type="button" class="fl-action-btn mono" onClick={handleExportClick}>
            Export JSON
          </button>

          <button
            type="button"
            class="fl-action-btn mono"
            onClick={() => fileInputRef.current?.click()}
          >
            Import JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            class="sr-only"
            onChange={(e) => {
              void handleImportFile(e);
            }}
          />
        </div>
      </header>

      {backupStatus && (
        <div
          class={`fl-status-banner mono ${backupStatus.kind === 'err' ? 'is-err' : 'is-ok'}`}
          role="status"
        >
          <span>{backupStatus.message}</span>
          <button
            type="button"
            class="fl-status-close mono"
            aria-label="Dismiss message"
            onClick={() => setBackupStatus(null)}
          >
            ×
          </button>
        </div>
      )}

      {/* KPI STRIP */}
      <div class="fl-kpi-grid">
        <div class="fl-kpi-card">
          <span class="label-board">Total Flight Hours</span>
          <div class="fl-kpi-value mono">
            {kpis.totalHours.toFixed(1)}
            <span class="fl-kpi-unit">HRS</span>
          </div>
        </div>
        <div class="fl-kpi-card">
          <span class="label-board">Total Distance</span>
          <div class="fl-kpi-value mono">
            {distanceDisplay}
            <span class="fl-kpi-unit">{distanceUnit.toUpperCase()}</span>
          </div>
        </div>
        <div class="fl-kpi-card">
          <span class="label-board">Current Streak</span>
          <div class="fl-kpi-value mono">
            {kpis.streakDays}
            <span class="fl-kpi-unit">{kpis.streakDays === 1 ? 'DAY' : 'DAYS'}</span>
          </div>
        </div>
        <div class="fl-kpi-card">
          <span class="label-board">Airports Visited</span>
          <div class="fl-kpi-value mono">{kpis.airportsVisited}</div>
        </div>
        <div class="fl-kpi-card">
          <span class="label-board">Completed Flights</span>
          <div class="fl-kpi-value fl-val-amber mono">{kpis.completedCount}</div>
        </div>
      </div>

      {/* EQUALIZED KILOMETERS FLOWN ODOMETER & MILESTONES */}
      <div class="fl-panel fl-odometer-panel" aria-label="Equalized kilometers flown odometer">
        <div class="fl-odometer-head">
          <div class="fl-odometer-primary">
            <span class="label-board">Odometer &amp; Milestones · 14 km/min Equalized</span>
            <div class="fl-odometer-readout mono">
              <span>{odometer.earnedKm.toLocaleString()}</span>
              <span class="fl-odometer-unit">KM</span>
            </div>
          </div>

          <div class="fl-odometer-airports">
            <span class="label-board">Airports Visited</span>
            <span class="fl-odometer-airports-val mono">
              {odometer.airportsVisited} / {airports.length} airports
            </span>
          </div>
        </div>

        <div class="fl-milestone-list">
          <div class="fl-milestone-row">
            <div class="fl-milestone-head">
              <span class="fl-milestone-name">
                Around the Earth <span class="fl-milestone-ref mono">(40,075 km)</span>
              </span>
              <span class="fl-milestone-val mono">{odometer.earthMultiple.toFixed(2)}× Earth</span>
            </div>
            <div class="fl-milestone-track">
              <div
                class="fl-milestone-fill is-earth"
                style={{ width: `${odometer.earthPct.toFixed(2)}%` }}
              />
            </div>
          </div>

          <div class="fl-milestone-row">
            <div class="fl-milestone-head">
              <span class="fl-milestone-name">
                Earth to the Moon <span class="fl-milestone-ref mono">(384,400 km)</span>
              </span>
              <span class="fl-milestone-val mono">{odometer.moonMultiple.toFixed(3)}× Moon</span>
            </div>
            <div class="fl-milestone-track">
              <div
                class="fl-milestone-fill is-moon"
                style={{ width: `${odometer.moonPct.toFixed(2)}%` }}
              />
            </div>
          </div>
        </div>

        {odometer.unlockedBadges.length > 0 && (
          <div class="fl-odometer-badges" aria-label="Unlocked distance milestones">
            {odometer.unlockedBadges.map((badge) => (
              <span key={badge.label} class="fl-odometer-badge mono">
                {badge.label}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 26-WEEK (182-DAY) ACTIVITY HEATMAP */}
      <div class="fl-panel">
        <div class="fl-panel-head">
          <div class="fl-hm-header-info">
            <span class="label-board">26-Week Focus Activity · Last 182 Days</span>
            <div class="fl-heatmap-readout mono" aria-live="polite">
              {activeDay
                ? formatDayReadout(activeDay)
                : 'Hover or tap any day cell to inspect focus time and routes'}
            </div>
          </div>

          <div class="fl-hm-legend" aria-hidden="true">
            <span class="label-board">Less</span>
            {HEATMAP_BUCKETS.map((color, idx) => (
              <span
                key={idx}
                class="fl-hm-swatch"
                style={{ backgroundColor: color }}
              />
            ))}
            <span class="label-board">More</span>
          </div>
        </div>

        <div class="fl-heatmap-scroll">
          <svg
            class="fl-heatmap-svg"
            viewBox={`0 0 ${HEATMAP_WIDTH} ${HEATMAP_HEIGHT}`}
            role="group"
            aria-label="26-week focus duration contribution heatmap"
          >
            {/* Month Labels */}
            {heatmapData.monthLabels.map((m) => (
              <text
                key={`${m.label}-${m.col}`}
                x={HEATMAP_LEFT_AXIS_W + m.col * HEATMAP_STEP}
                y={12}
                fontSize="10"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {m.label}
              </text>
            ))}

            {/* Left Weekday Axis (Mon, Wed, Fri) */}
            {[
              { row: 1, label: 'Mon' },
              { row: 3, label: 'Wed' },
              { row: 5, label: 'Fri' },
            ].map((axis) => (
              <text
                key={axis.label}
                x={2}
                y={HEATMAP_TOP_AXIS_H + axis.row * HEATMAP_STEP + 11}
                fontSize="9.5"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                {axis.label}
              </text>
            ))}

            {/* Contribution Cells */}
            {heatmapData.days.map((day) => {
              const isActive =
                hoveredDayKey === day.key || selectedDayKey === day.key;
              const strokeColor = isActive
                ? '#F5C542'
                : day.isToday
                  ? '#EAECEF'
                  : '#242933';
              const strokeW = isActive ? 1.6 : day.isToday ? 1.4 : 0.75;
              const label = formatDayReadout(day);

              return (
                <rect
                  key={day.key}
                  class="fl-hm-cell"
                  x={HEATMAP_LEFT_AXIS_W + day.col * HEATMAP_STEP}
                  y={HEATMAP_TOP_AXIS_H + day.row * HEATMAP_STEP}
                  width={HEATMAP_CELL_SIZE}
                  height={HEATMAP_CELL_SIZE}
                  rx={2}
                  fill={HEATMAP_BUCKETS[day.bucket]}
                  stroke={strokeColor}
                  strokeWidth={strokeW}
                  role="button"
                  tabIndex={0}
                  aria-label={label}
                  aria-pressed={selectedDayKey === day.key}
                  onMouseEnter={() => setHoveredDayKey(day.key)}
                  onMouseLeave={() => setHoveredDayKey(null)}
                  onFocus={() => setHoveredDayKey(day.key)}
                  onBlur={() => setHoveredDayKey(null)}
                  onClick={() =>
                    setSelectedDayKey((prev) => (prev === day.key ? null : day.key))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedDayKey((prev) => (prev === day.key ? null : day.key));
                    }
                  }}
                >
                  <title>{label}</title>
                </rect>
              );
            })}
          </svg>
        </div>

        <div class="fl-hm-footer-hint">
          <span class="fl-hm-today-key">
            <span class="fl-hm-today-swatch" aria-hidden="true" />
            <span class="mono">Today</span>
          </span>
          {selectedDayKey && (
            <button
              type="button"
              class="fl-hm-clear mono"
              onClick={() => setSelectedDayKey(null)}
            >
              Clear selection
            </button>
          )}
        </div>
      </div>

      {/* WEEKLY CHART + INTENT BREAKDOWN */}
      <div class="fl-charts-grid">
        <div class="fl-panel">
          <div class="fl-panel-head">
            <span class="label-board">Weekly Duration · Last 8 Weeks</span>
            <span class="fl-panel-hint mono">MIN</span>
          </div>

          <div class="fl-bar-chart-wrap">
            <svg
              class="fl-bar-svg"
              viewBox={`0 0 ${WEEKLY_CHART_W} ${WEEKLY_CHART_H}`}
              role="img"
              aria-label="Weekly focus duration bar chart"
            >
              <line
                x1={WEEKLY_PAD_LEFT}
                y1={WEEKLY_PAD_TOP}
                x2={WEEKLY_PLOT_RIGHT}
                y2={WEEKLY_PAD_TOP}
                stroke="#1E232D"
              />
              <line
                x1={WEEKLY_PAD_LEFT}
                y1={WEEKLY_PAD_TOP + WEEKLY_PLOT_H / 2}
                x2={WEEKLY_PLOT_RIGHT}
                y2={WEEKLY_PAD_TOP + WEEKLY_PLOT_H / 2}
                stroke="#1E232D"
              />
              <line
                x1={WEEKLY_PAD_LEFT}
                y1={WEEKLY_PLOT_BOTTOM}
                x2={WEEKLY_PLOT_RIGHT}
                y2={WEEKLY_PLOT_BOTTOM}
                stroke="#2A303C"
              />

              <text
                x={WEEKLY_PAD_LEFT - 8}
                y={WEEKLY_PAD_TOP + 4}
                textAnchor="end"
                fontSize="11"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {Math.round(weeklyData.maxMin)}
              </text>
              <text
                x={WEEKLY_PAD_LEFT - 8}
                y={WEEKLY_PAD_TOP + WEEKLY_PLOT_H / 2 + 4}
                textAnchor="end"
                fontSize="11"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {Math.round(weeklyData.maxMin / 2)}
              </text>
              <text
                x={WEEKLY_PAD_LEFT - 8}
                y={WEEKLY_PLOT_BOTTOM + 4}
                textAnchor="end"
                fontSize="11"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                0
              </text>

              {weeklyData.weeks.map((week, idx) => {
                const slotCenter = WEEKLY_PAD_LEFT + (idx + 0.5) * slotW;
                const barX = slotCenter - barW / 2;
                const hasData = week.minutes > 0;
                const barH = hasData
                  ? Math.max(3, (week.minutes / weeklyData.maxMin) * WEEKLY_PLOT_H)
                  : 4;
                const barY = WEEKLY_PLOT_BOTTOM - barH;
                const barPath = roundedTopBarPath(barX, barY, barW, barH, hasData ? 4 : 2);
                return (
                  <g key={week.startMs}>
                    <path d={barPath} fill={hasData ? '#F5C542' : '#1D222B'}>
                      <title>{`Week of ${week.label}: ${formatFocusTime(week.minutes)}`}</title>
                    </path>
                    {hasData && (
                      <text
                        x={slotCenter}
                        y={barY - 6}
                        textAnchor="middle"
                        fontSize="11"
                        fill="#EAECEF"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        style={{ fontVariantNumeric: 'tabular-nums' }}
                      >
                        {Math.round(week.minutes)}
                      </text>
                    )}
                    <text
                      x={slotCenter}
                      y={WEEKLY_CHART_H - 14}
                      textAnchor="middle"
                      fontSize="11"
                      fill="#8A93A2"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                      {week.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>

        <div class="fl-panel">
          <div class="fl-panel-head">
            <span class="label-board">Intent Breakdown</span>
            <span class="fl-panel-hint mono">{completedSessions.length} FLIGHTS</span>
          </div>

          {intentBreakdown.length === 0 ? (
            <div class="fl-empty-inline">Complete a flight to view intent distribution.</div>
          ) : (
            <div class="fl-intent-bars">
              {intentBreakdown.map((item) => (
                <div key={item.tag} class="fl-intent-row">
                  <div class="fl-intent-row-head">
                    <span class="fl-intent-name" title={item.tag}>{item.tag}</span>
                    <span class="fl-intent-meta mono">
                      {formatFocusTime(item.minutes)} · {Math.round(item.pct)}%
                    </span>
                  </div>
                  <div class="fl-intent-track">
                    <div
                      class="fl-intent-fill"
                      style={{ width: `${Math.max(2, item.pct).toFixed(1)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* PILOT LOGBOOK — HOURS BY AIRCRAFT */}
      <div class="fl-panel fl-aircraft-panel">
        <div class="fl-panel-head">
          <span class="label-board">Hours by Aircraft · Pilot Logbook</span>
          <span class="fl-panel-hint mono">
            {aircraftBreakdown.length}{' '}
            {aircraftBreakdown.length === 1 ? 'AIRFRAME' : 'AIRFRAMES'}
          </span>
        </div>

        {aircraftBreakdown.length === 0 ? (
          <div class="fl-empty-inline">Complete a flight to log airframe hours.</div>
        ) : (
          <div class="fl-aircraft-list">
            {aircraftBreakdown.map((item) => (
              <div key={item.id} class="fl-aircraft-row">
                <div class="fl-aircraft-row-head">
                  <div class="fl-aircraft-ident">
                    <span class="fl-aircraft-name" title={item.shortName}>
                      {item.shortName}
                    </span>
                    <span class="fl-aircraft-cat mono">{item.category}</span>
                  </div>
                  <div class="fl-aircraft-stats mono">
                    <span class="fl-aircraft-flts">
                      {item.flights} {item.flights === 1 ? 'flt' : 'flts'}
                    </span>
                    <span class="fl-aircraft-sep" aria-hidden="true">·</span>
                    <span class="fl-aircraft-hrs">{formatAirframeHours(item.minutes)}</span>
                    <span class="fl-aircraft-pct">{Math.round(item.pct)}%</span>
                  </div>
                </div>
                <div class="fl-aircraft-track">
                  <div
                    class="fl-aircraft-fill"
                    style={{ width: `${Math.max(2, item.pct).toFixed(1)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ROUTE HISTORY MAP */}
      <div class="fl-panel fl-map-panel">
        <div class="fl-panel-head">
          <span class="label-board">Route History Map</span>
          <span class="fl-panel-hint mono">
            {aggregatedRoutes.length} UNIQUE {aggregatedRoutes.length === 1 ? 'ROUTE' : 'ROUTES'}
          </span>
        </div>
        <div class="fl-history-map-frame">
          {renderHistoryMap(aggregatedRoutes)}
        </div>
      </div>

      {/* COLLECTIBLE STAMPED BOARDING PASS ARCHIVE */}
      <div class="fl-panel">
        <div class="fl-panel-head">
          <span class="label-board">Boarding Pass Archive</span>
          <span class="fl-panel-hint mono">
            {sortedSessions.length} LOGGED · SELECT A PASS TO INSPECT
          </span>
        </div>

        {sortedSessions.length === 0 ? (
          <div class="fl-empty-archive">
            <div class="fl-empty-title">No flights logged yet</div>
            <p class="fl-empty-copy">
              Book your first focus flight and tear the boarding stub to start collecting stamped boarding passes.
            </p>
          </div>
        ) : (
          <div class="fl-archive-list">
            {sortedSessions.map((session) => {
              const origin = airportMap.get(session.originIata);
              const dest = airportMap.get(session.destinationIata);
              const ac = aircraftMap.get(normalizeAircraftId(session.aircraftId));
              const tailReg =
                session.registration?.trim() ||
                getFleetRegistration(session.aircraftId, origin?.country ?? 'India');
              const gate =
                session.gate?.trim().toUpperCase() ||
                deriveBoardingGate(session.originIata, session.flightNumber);
              const distPrimary =
                distanceUnit === 'nm'
                  ? `${Math.round(session.distanceNm).toLocaleString()} nm`
                  : `${Math.round(session.distanceKm).toLocaleString()} km`;
              const isExpanded = expandedId === session.id;
              const bars = buildBarcodeBars(
                `${session.id}-${session.flightNumber}-${gate}-${session.seat}`,
                132,
                34,
              );

              return (
                <article
                  key={session.id}
                  class={`fl-pass-card ${session.aborted ? 'is-aborted' : ''} ${
                    isExpanded ? 'is-expanded' : ''
                  }`}
                >
                  <button
                    type="button"
                    class="fl-pass-trigger"
                    aria-expanded={isExpanded}
                    onClick={() => {
                      setExpandedId((prev) => (prev === session.id ? null : session.id));
                      setConfirmDeleteId(null);
                    }}
                  >
                    {/* Main Pass Body */}
                    <div class="fl-pass-main">
                      <div class="fl-pass-top-bar">
                        <div class="fl-pass-top-left">
                          <span class="fl-pass-brand mono">FLIGHTFOCUS</span>
                          <span class="fl-pass-flight mono">{session.flightNumber}</span>
                        </div>
                        <span class="fl-pass-date mono">
                          {formatShortDate(session.completedAt || session.startedAt)}
                        </span>
                      </div>

                      <div class="fl-pass-route-row">
                        <div class="fl-pass-stop">
                          <span class="fl-pass-iata mono">{session.originIata}</span>
                          <span class="fl-pass-city">{origin?.city ?? session.originIata}</span>
                        </div>

                        <span class="fl-pass-arrow mono" aria-hidden="true">
                          →
                        </span>

                        <div class="fl-pass-stop">
                          <span class="fl-pass-iata mono">{session.destinationIata}</span>
                          <span class="fl-pass-city">{dest?.city ?? session.destinationIata}</span>
                        </div>
                      </div>

                      <div class="fl-pass-meta-grid">
                        <div class="fl-meta-pair">
                          <span class="label-board">Gate</span>
                          <span class="fl-meta-val fl-val-amber mono">{gate}</span>
                        </div>
                        <div class="fl-meta-pair">
                          <span class="label-board">Seat</span>
                          <span class="fl-meta-val mono">{session.seat}</span>
                        </div>
                        <div class="fl-meta-pair">
                          <span class="label-board">Aircraft</span>
                          <span class="fl-meta-val" title={`${ac?.shortName ?? session.aircraftId} · ${tailReg}`}>
                            {ac?.shortName ?? session.aircraftId} · <span class="mono">{tailReg}</span>
                          </span>
                        </div>
                        <div class="fl-meta-pair">
                          <span class="label-board">Intent</span>
                          <span class="fl-meta-val">{session.intentTag}</span>
                        </div>
                        <div class="fl-meta-pair">
                          <span class="label-board">Duration</span>
                          <span class="fl-meta-val mono">
                            {formatFocusTime(session.actualDurationMin)}
                          </span>
                        </div>
                        <div class="fl-meta-pair">
                          <span class="label-board">Distance</span>
                          <span class="fl-meta-val mono">{distPrimary}</span>
                        </div>
                      </div>

                      {/* Collectible Ink Stamp */}
                      <span
                        class={`fl-pass-stamp mono ${
                          session.aborted ? 'is-diverted' : 'is-arrived'
                        }`}
                      >
                        {session.aborted ? 'DIVERTED' : 'ARRIVED'}
                      </span>
                    </div>

                    {/* Vertical Perforated Divider */}
                    <div class="fl-pass-perf" aria-hidden="true">
                      <span class="fl-pass-notch fl-pass-notch-top" />
                      <span class="fl-pass-perf-line" />
                      <span class="fl-pass-notch fl-pass-notch-bottom" />
                    </div>

                    {/* Mini Boarding Stub */}
                    <div class="fl-pass-stub">
                      <div class="fl-stub-route mono">
                        {session.originIata}→{session.destinationIata}
                      </div>
                      <div class="fl-stub-pair-row">
                        <span class="fl-stub-pair mono">
                          <span class="fl-stub-k">GT</span> {gate}
                        </span>
                        <span class="fl-stub-pair mono">
                          <span class="fl-stub-k">ST</span> {session.seat}
                        </span>
                      </div>
                      <svg
                        class="fl-stub-barcode"
                        viewBox="0 0 132 24"
                        preserveAspectRatio="none"
                        aria-hidden="true"
                      >
                        {bars.map((bar, i) => (
                          <rect
                            key={i}
                            x={bar.x}
                            y={0}
                            width={bar.w}
                            height={24}
                            fill="currentColor"
                          />
                        ))}
                      </svg>
                      <span class="fl-stub-fl mono">{session.flightNumber}</span>
                    </div>
                  </button>

                  {/* Expanded Inspection Panel */}
                  {isExpanded && (
                    <div class="fl-pass-drawer">
                      <div class="fl-drawer-grid">
                        <div class="fl-drawer-item">
                          <span class="label-board">Departure Airport</span>
                          <span class="fl-drawer-val">
                            {origin
                              ? `${origin.name} (${origin.icao} · RWY ${origin.runway.designator})`
                              : session.originIata}
                          </span>
                        </div>
                        <div class="fl-drawer-item">
                          <span class="label-board">Arrival Airport</span>
                          <span class="fl-drawer-val">
                            {dest
                              ? `${dest.name} (${dest.icao} · RWY ${dest.runway.designator})`
                              : session.destinationIata}
                          </span>
                        </div>
                        <div class="fl-drawer-item">
                          <span class="label-board">Departed</span>
                          <span class="fl-drawer-val mono">{formatDateTime(session.startedAt)}</span>
                        </div>
                        <div class="fl-drawer-item">
                          <span class="label-board">
                            {session.aborted ? 'Diverted At' : 'Arrived'}
                          </span>
                          <span class="fl-drawer-val mono">
                            {formatDateTime(session.completedAt || session.startedAt)}
                          </span>
                        </div>
                        <div class="fl-drawer-item">
                          <span class="label-board">Planned / Actual</span>
                          <span class="fl-drawer-val mono">
                            {formatFocusTime(session.plannedDurationMin)} /{' '}
                            {formatFocusTime(session.actualDurationMin)}
                          </span>
                        </div>
                        <div class="fl-drawer-item">
                          <span class="label-board">Distance Logged</span>
                          <span class="fl-drawer-val mono">
                            {Math.round(session.distanceKm).toLocaleString()} km ·{' '}
                            {Math.round(session.distanceNm).toLocaleString()} nm
                          </span>
                        </div>
                        <div class="fl-drawer-item">
                          <span class="label-board">Airframe &amp; Tail</span>
                          <span class="fl-drawer-val mono">
                            {ac?.name ?? session.aircraftId} · {tailReg}
                          </span>
                        </div>
                      </div>

                      <div class="fl-drawer-notes-row">
                        <div class="fl-drawer-notes">
                          <span class="label-board">Flight Notes</span>
                          <p class="fl-notes-text">
                            {session.notes?.trim()
                              ? session.notes
                              : 'No notes recorded for this flight.'}
                          </p>
                        </div>

                        {onDeleteSession && (
                          <div class="fl-drawer-actions">
                            {confirmDeleteId === session.id ? (
                              <div class="fl-del-confirm">
                                <button
                                  type="button"
                                  class="fl-del-yes mono"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onDeleteSession(session.id);
                                    setConfirmDeleteId(null);
                                    setExpandedId(null);
                                  }}
                                >
                                  Confirm Delete
                                </button>
                                <button
                                  type="button"
                                  class="fl-del-no mono"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteId(null);
                                  }}
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                class="fl-del-btn mono"
                                aria-label={`Delete flight ${session.flightNumber}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteId(session.id);
                                }}
                              >
                                Remove Pass
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
      {cockpitSecretVisible && (
        <div class="fl-secret-toast mono" role="status" aria-live="polite">
          SQUAWK 7700 CLEARED · 0% KERNEL PANIC
        </div>
      )}
    </section>
  );
}
