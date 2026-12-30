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

function toLocalDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDayHuman(date: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

function formatShortDate(timestamp: number): string {
  const d = new Date(timestamp);
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  return `${String(d.getDate()).padStart(2, '0')} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

function formatWeekLabel(weekStart: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[weekStart.getMonth()]} ${weekStart.getDate()}`;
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

  // If no flight yet today, allow streak counting backwards from yesterday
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
  const [hoveredDay, setHoveredDay] = useState<{
    key: string;
    label: string;
    minutes: number;
    flights: number;
  } | null>(null);
  const [backupStatus, setBackupStatus] = useState<{
    kind: 'ok' | 'err';
    message: string;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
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

  // 90-day Heatmap grid (aligned in 7-row columns, ending today)
  const heatmapData = useMemo(() => {
    const minutesByDay = new Map<string, { minutes: number; flights: number }>();
    for (const s of completedSessions) {
      const key = toLocalDayKey(new Date(s.completedAt || s.startedAt));
      const prev = minutesByDay.get(key) ?? { minutes: 0, flights: 0 };
      minutesByDay.set(key, {
        minutes: prev.minutes + Math.max(0, s.actualDurationMin),
        flights: prev.flights + 1,
      });
    }

    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const days: Array<{
      key: string;
      label: string;
      minutes: number;
      flights: number;
      col: number;
      row: number;
      bucket: number;
    }> = [];

    const start = new Date(today);
    start.setDate(start.getDate() - 89);
    const startWeekday = start.getDay(); // 0=Sun

    for (let i = 0; i < 90; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const key = toLocalDayKey(d);
      const entry = minutesByDay.get(key) ?? { minutes: 0, flights: 0 };
      const offset = startWeekday + i;
      days.push({
        key,
        label: formatDayHuman(d),
        minutes: Math.round(entry.minutes),
        flights: entry.flights,
        col: Math.floor(offset / 7),
        row: offset % 7,
        bucket: getBucketIndex(entry.minutes),
      });
    }

    const numCols = days.length > 0 ? days[days.length - 1].col + 1 : 13;
    return { days, numCols };
  }, [completedSessions]);

  // Last 8 weeks bar chart
  const weeklyData = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dow = today.getDay(); // 0=Sun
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
    const items = Array.from(map.entries())
      .map(([tag, minutes]) => ({
        tag,
        minutes: Math.round(minutes),
        pct: total > 0 ? (minutes / total) * 100 : 0,
      }))
      .sort((a, b) => b.minutes - a.minutes)
      .slice(0, 6);
    return items;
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

  // Heatmap SVG dimensions
  const cellSize = 14;
  const cellGap = 4;
  const step = cellSize + cellGap;
  const hmWidth = heatmapData.numCols * step - cellGap + 24;
  const hmHeight = 7 * step - cellGap + 4;

  // Weekly bar SVG dimensions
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

      {/* 90-DAY HEATMAP */}
      <div class="fl-panel">
        <div class="fl-panel-head">
          <div>
            <span class="label-board">90-Day Focus Activity</span>
            <div class="fl-heatmap-readout mono">
              {hoveredDay
                ? `${hoveredDay.label} · ${hoveredDay.minutes} min · ${hoveredDay.flights} flight${
                    hoveredDay.flights === 1 ? '' : 's'
                  }`
                : 'Hover a day cell to inspect focus duration'}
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
            role="img"
            aria-label="90-day focus duration heatmap"
          >
            {['S', '', 'T', '', 'T', '', 'S'].map((lbl, r) =>
              lbl ? (
                <text
                  key={r}
                  x={2}
                  y={r * step + 12}
                  fontSize="9"
                  fill="#8A93A2"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {lbl}
                </text>
              ) : null,
            )}
            {heatmapData.days.map((day) => (
              <rect
                key={day.key}
                x={20 + day.col * step}
                y={2 + day.row * step}
                width={cellSize}
                height={cellSize}
                rx={2}
                fill={HEATMAP_BUCKETS[day.bucket]}
                stroke={
                  hoveredDay?.key === day.key ? '#F5C542' : '#242933'
                }
                strokeWidth={hoveredDay?.key === day.key ? 1.5 : 0.75}
                onMouseEnter={() =>
                  setHoveredDay({
                    key: day.key,
                    label: day.label,
                    minutes: day.minutes,
                    flights: day.flights,
                  })
                }
                onMouseLeave={() => setHoveredDay(null)}
              >
                <title>{`${day.label}: ${day.minutes} min (${day.flights} flights)`}</title>
              </rect>
            ))}
          </svg>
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
              {/* Baseline & mid guide */}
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
                      <title>{`Week of ${week.label}: ${Math.round(week.minutes)} min`}</title>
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
                      {item.minutes}m · {Math.round(item.pct)}%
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

      {/* PAST BOARDING PASS ARCHIVE */}
      <div class="fl-panel">
        <div class="fl-panel-head">
          <span class="label-board">Boarding Pass Archive</span>
          <span class="fl-panel-hint mono">{sortedSessions.length} LOGGED</span>
        </div>

        {sortedSessions.length === 0 ? (
          <div class="fl-empty-archive">
            <div class="fl-empty-title">No flights logged yet</div>
            <p class="fl-empty-copy">
              Book your first focus flight and tear the boarding stub to start building your flight record.
            </p>
          </div>
        ) : (
          <div class="fl-archive-list">
            {sortedSessions.map((session) => {
              const origin = airportMap.get(session.originIata);
              const dest = airportMap.get(session.destinationIata);
              const ac = aircraftMap.get(session.aircraftId);
              const distText =
                distanceUnit === 'nm'
                  ? `${Math.round(session.distanceNm).toLocaleString()} nm`
                  : `${Math.round(session.distanceKm).toLocaleString()} km`;
              return (
                <article
                  key={session.id}
                  class={`fl-pass-row ${session.aborted ? 'is-aborted' : ''}`}
                >
                  <div class="fl-pass-route-col">
                    <div class="fl-pass-codes mono">
                      <span>{session.originIata}</span>
                      <span class="fl-arrow" aria-hidden="true">→</span>
                      <span>{session.destinationIata}</span>
                    </div>
                    <div class="fl-pass-cities">
                      {origin?.city ?? session.originIata} to {dest?.city ?? session.destinationIata}
                    </div>
                  </div>

                  <div class="fl-pass-meta-col">
                    <div class="fl-meta-pair">
                      <span class="label-board">Flight</span>
                      <span class="fl-meta-val mono">{session.flightNumber}</span>
                    </div>
                    <div class="fl-meta-pair">
                      <span class="label-board">Date</span>
                      <span class="fl-meta-val mono">
                        {formatShortDate(session.completedAt || session.startedAt)}
                      </span>
                    </div>
                    <div class="fl-meta-pair">
                      <span class="label-board">Duration</span>
                      <span class="fl-meta-val mono">{Math.round(session.actualDurationMin)}m</span>
                    </div>
                    <div class="fl-meta-pair">
                      <span class="label-board">Distance</span>
                      <span class="fl-meta-val mono">{distText}</span>
                    </div>
                    <div class="fl-meta-pair">
                      <span class="label-board">Aircraft</span>
                      <span class="fl-meta-val">{ac?.shortName ?? session.aircraftId}</span>
                    </div>
                    <div class="fl-meta-pair">
                      <span class="label-board">Seat / Intent</span>
                      <span class="fl-meta-val mono">
                        {session.seat} · {session.intentTag}
                      </span>
                    </div>
                  </div>

                  <div class="fl-pass-right-col">
                    <span
                      class={`fl-status-pill mono ${
                        session.aborted ? 'is-aborted' : 'is-complete'
                      }`}
                    >
                      {session.aborted ? 'DIVERTED' : 'ARRIVED'}
                    </span>

                    {onDeleteSession && (
                      confirmDeleteId === session.id ? (
                        <div class="fl-del-confirm">
                          <button
                            type="button"
                            class="fl-del-yes mono"
                            onClick={() => {
                              onDeleteSession(session.id);
                              setConfirmDeleteId(null);
                            }}
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            class="fl-del-no mono"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          class="fl-del-btn mono"
                          aria-label={`Delete flight ${session.flightNumber}`}
                          onClick={() => setConfirmDeleteId(session.id)}
                        >
                          Remove
                        </button>
                      )
                    )}
                  </div>

                  {session.notes && (
                    <div class="fl-pass-notes">
                      <span class="label-board">Notes</span>
                      <p class="fl-notes-text">{session.notes}</p>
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
