import type { ComponentChildren } from 'preact';
import { useMemo, useRef, useState } from 'preact/hooks';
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

function formatWeekLabel(weekStart: Date): string {
  return `${MONTH_ABBR[weekStart.getMonth()]} ${weekStart.getDate()}`;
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
  const fileInputRef = useRef<HTMLInputElement>(null);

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

    for (let col = 0; col < HEATMAP_WEEKS; col++) {
      const colDate = new Date(start);
      colDate.setDate(start.getDate() + col * 7);
      const colMonth = colDate.getMonth();
      if (colMonth !== lastMonth) {
        // Avoid crowded label at col 0 if col 1 immediately starts a new month
        if (col === 0) {
          const nextColDate = new Date(start);
          nextColDate.setDate(start.getDate() + 7);
          if (nextColDate.getMonth() === colMonth) {
            monthLabels.push({ col, label: MONTH_ABBR[colMonth] });
          }
        } else {
          monthLabels.push({ col, label: MONTH_ABBR[colMonth] });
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

    const maxMin = Math.max(60, ...weeks.map((w) => w.minutes));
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

  // Heatmap SVG layout (26 weeks × 7 days)
  const cellSize = 15;
  const cellGap = 4;
  const step = cellSize + cellGap;
  const leftAxisW = 34;
  const topAxisH = 20;
  const hmWidth = leftAxisW + HEATMAP_WEEKS * step - cellGap + 6;
  const hmHeight = topAxisH + 7 * step - cellGap + 6;

  // Weekly bar SVG layout
  const barW = 28;
  const barGap = 16;
  const chartW = weeklyData.weeks.length * (barW + barGap) - barGap + 48;
  const chartH = 148;
  const plotTop = 18;
  const plotBottom = 116;
  const plotHeight = plotBottom - plotTop;

  const distanceDisplay =
    distanceUnit === 'nm'
      ? Math.round(kpis.totalNm).toLocaleString()
      : Math.round(kpis.totalKm).toLocaleString();

  return (
    <section class="fl-root" aria-label="Flight logbook and analytics">
      {/* Header Row */}
      <header class="fl-header">
        <div>
          <span class="label-board">Logbook &amp; Archive</span>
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
            viewBox={`0 0 ${hmWidth} ${hmHeight}`}
            role="group"
            aria-label="26-week focus duration contribution heatmap"
          >
            {/* Month Labels */}
            {heatmapData.monthLabels.map((m) => (
              <text
                key={`${m.label}-${m.col}`}
                x={leftAxisW + m.col * step}
                y={12}
                fontSize="10"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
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
                y={topAxisH + axis.row * step + 11}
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
                  x={leftAxisW + day.col * step}
                  y={topAxisH + day.row * step}
                  width={cellSize}
                  height={cellSize}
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
              viewBox={`0 0 ${chartW} ${chartH}`}
              role="img"
              aria-label="Weekly focus duration bar chart"
            >
              <line
                x1={32}
                y1={plotTop}
                x2={chartW - 4}
                y2={plotTop}
                stroke="#242933"
                strokeDasharray="3 3"
              />
              <line
                x1={32}
                y1={plotTop + plotHeight / 2}
                x2={chartW - 4}
                y2={plotTop + plotHeight / 2}
                stroke="#242933"
                strokeDasharray="3 3"
              />
              <line
                x1={32}
                y1={plotBottom}
                x2={chartW - 4}
                y2={plotBottom}
                stroke="#323946"
              />

              <text
                x={26}
                y={plotTop + 3}
                textAnchor="end"
                fontSize="9"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                {Math.round(weeklyData.maxMin)}
              </text>
              <text
                x={26}
                y={plotTop + plotHeight / 2 + 3}
                textAnchor="end"
                fontSize="9"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                {Math.round(weeklyData.maxMin / 2)}
              </text>
              <text
                x={26}
                y={plotBottom + 3}
                textAnchor="end"
                fontSize="9"
                fill="#8A93A2"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
              >
                0
              </text>

              {weeklyData.weeks.map((week, idx) => {
                const x = 40 + idx * (barW + barGap);
                const h = Math.max(0, (week.minutes / weeklyData.maxMin) * plotHeight);
                const y = plotBottom - h;
                return (
                  <g key={week.label}>
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={h}
                      rx={2}
                      fill={week.minutes > 0 ? '#F5C542' : '#242933'}
                    >
                      <title>{`Week of ${week.label}: ${formatFocusTime(week.minutes)}`}</title>
                    </rect>
                    {week.minutes > 0 && (
                      <text
                        x={x + barW / 2}
                        y={y - 4}
                        textAnchor="middle"
                        fontSize="9"
                        fill="#EAECEF"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {Math.round(week.minutes)}
                      </text>
                    )}
                    <text
                      x={x + barW / 2}
                      y={plotBottom + 16}
                      textAnchor="middle"
                      fontSize="9"
                      fill="#8A93A2"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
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
                    <span class="fl-intent-name">{item.tag}</span>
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
              const ac = aircraftMap.get(session.aircraftId);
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
                          <span class="fl-meta-val">{ac?.shortName ?? session.aircraftId}</span>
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
    </section>
  );
}
