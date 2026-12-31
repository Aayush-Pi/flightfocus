import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { getAtcCallout } from '../engine/atcTicker';
import { getSimulatedMetar } from '../engine/metarSim';
import { getFleetRegistration } from '../engine/registration';
import {
  getFullscreenState,
  subscribeFullscreenChange,
  toggleFullscreenState,
} from '../platform/fullscreen';
import type {
  ActiveFlightState,
  Aircraft,
  Airport,
  FlightPhase,
  FlightTelemetry,
  MapProjectionMode,
  MapStyleId,
  TimeOfDayMode,
  UserSettings,
  WindowViewMode,
} from '../types';
import './InFlightHUD.css';

export interface InFlightHUDProps {
  flight: ActiveFlightState;
  origin: Airport;
  destination: Airport;
  aircraft: Aircraft;
  telemetry: FlightTelemetry;
  settings: UserSettings;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  onTogglePause: () => void;
  onAbortFlight: () => void;
  onCompleteAcknowledge: (notes: string) => void;
  renderMap: (opts: { compact?: boolean }) => ComponentChildren;
  renderWindow: (opts: { compact?: boolean }) => ComponentChildren;
}

const VIEW_MODES: Array<{ id: WindowViewMode; label: string }> = [
  { id: 'wing', label: 'Wing' },
  { id: 'horizon', label: 'Horizon' },
  { id: 'split', label: 'Split' },
  { id: 'pure', label: 'Pure' },
];

const TIME_MODES: Array<{ id: TimeOfDayMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'dawn', label: 'Dawn' },
  { id: 'day', label: 'Day' },
  { id: 'golden', label: 'Golden' },
  { id: 'night', label: 'Night' },
];

const MAP_STYLES: Array<{ id: MapStyleId; label: string }> = [
  { id: 'dark', label: 'Dark' },
  { id: 'fiord', label: 'Fiord' },
  { id: 'satellite', label: 'Satellite' },
];

const MAP_PROJECTIONS: Array<{ id: MapProjectionMode; label: string }> = [
  { id: 'globe', label: '3D Globe' },
  { id: 'flat', label: '2D Flat' },
];

const PHASE_LABELS: Record<FlightPhase, string> = {
  BOARDING: 'BOARDING',
  TAXI: 'TAXI',
  TAKEOFF_CLIMB: 'CLIMB',
  CRUISE: 'CRUISE',
  DESCENT: 'DESCENT',
  LANDING: 'LANDING',
  ARRIVED: 'ARRIVED',
};

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatEta(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '--:--';
  const d = new Date(timestamp);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function DivertIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4.5 13V3"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeDasharray="2 2"
        strokeLinecap="square"
      />
      <path
        d="M4.5 11L11.5 4.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="square"
      />
      <path
        d="M8.5 4H12V7.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

function CockpitIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2 4H14M2 8H14M2 12H14"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="square"
      />
      <rect
        x="4"
        y="2.5"
        width="3"
        height="3"
        fill="var(--bg-obsidian)"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <rect
        x="9.5"
        y="6.5"
        width="3"
        height="3"
        fill="var(--bg-obsidian)"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <rect
        x="5"
        y="10.5"
        width="3"
        height="3"
        fill="var(--bg-obsidian)"
        stroke="currentColor"
        strokeWidth="1.25"
      />
    </svg>
  );
}

function AudioIcon({ enabled }: { enabled: boolean }) {
  if (enabled) {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2.5 6H5.5L9 3V13L5.5 10H2.5V6Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="miter"
        />
        <path
          d="M11.5 5.5C12.5 6.5 12.5 9.5 11.5 10.5M13.5 3.5C15.2 5.5 15.2 10.5 13.5 12.5"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="square"
        />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 6H5.5L9 3V13L5.5 10H2.5V6Z"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M11.5 6L14.5 10M14.5 6L11.5 10"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="square"
      />
    </svg>
  );
}

function SeatBeltIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="5.5" width="4.5" height="5" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.5" y="5.5" width="4.5" height="5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.5 8H9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
    </svg>
  );
}

function TrafficIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2L9.1 6.3L13.5 8.5V9.6L9.1 8.4V12L10.7 13.2V14L8 13.3L5.3 14V13.2L6.9 12V8.4L2.5 9.6V8.5L6.9 6.3L8 2Z"
        fill="currentColor"
      />
    </svg>
  );
}

function FullscreenIcon({ active }: { active: boolean }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {active ? (
        <path
          d="M6 2.5V6H2.5M10 2.5V6H13.5M6 13.5V10H2.5M10 13.5V10H13.5"
          stroke="currentColor"
          strokeWidth="1.3"
        />
      ) : (
        <path
          d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10V13.5H6M13.5 10V13.5H10"
          stroke="currentColor"
          strokeWidth="1.3"
        />
      )}
    </svg>
  );
}

export function InFlightHUD({
  flight,
  origin,
  destination,
  aircraft,
  telemetry,
  settings,
  onUpdateSettings,
  onTogglePause,
  onAbortFlight,
  onCompleteAcknowledge,
  renderMap,
  renderWindow,
}: InFlightHUDProps) {
  const [mapFull, setMapFull] = useState(false);
  const [abortModalOpen, setAbortModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [metarOverride, setMetarOverride] = useState<'auto' | 'dep' | 'arr'>('auto');
  const [arrivalNotes, setArrivalNotes] = useState(flight.plan.notes ?? '');

  const isArrived = telemetry.phase === 'ARRIVED' || flight.status === 'arrived';
  const isPaused = flight.status === 'paused' && !isArrived;
  const viewMode = settings.lastWindowMode;

  const isSeatBeltLit =
    telemetry.phase === 'BOARDING' ||
    telemetry.phase === 'TAXI' ||
    telemetry.phase === 'TAKEOFF_CLIMB' ||
    telemetry.phase === 'DESCENT' ||
    telemetry.phase === 'LANDING';

  // Reset manual DEP/ARR toggle when booking/changing route
  useEffect(() => {
    setMetarOverride('auto');
  }, [origin.iata, destination.iata]);

  const utcHourBucketMs = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const originMetar = useMemo(
    () => getSimulatedMetar(origin, utcHourBucketMs, flight.startedAt),
    [origin.iata, utcHourBucketMs, flight.startedAt]
  );
  const destMetar = useMemo(
    () => getSimulatedMetar(destination, utcHourBucketMs, flight.startedAt),
    [destination.iata, utcHourBucketMs, flight.startedAt]
  );

  const tailRegistration = useMemo(
    () => flight.plan.registration?.trim() || getFleetRegistration(aircraft.id, origin.country),
    [flight.plan.registration, aircraft.id, origin.country]
  );

  const autoMetarTarget: 'dep' | 'arr' =
    telemetry.phase === 'BOARDING' ||
    telemetry.phase === 'TAXI' ||
    telemetry.phase === 'TAKEOFF_CLIMB'
      ? 'dep'
      : 'arr';
  const activeMetarTarget = metarOverride === 'auto' ? autoMetarTarget : metarOverride;
  const activeMetar = activeMetarTarget === 'dep' ? originMetar : destMetar;

  const atcCallout = useMemo(
    () =>
      getAtcCallout({
        origin,
        destination,
        aircraft,
        flightNumber: flight.plan.flightNumber,
        telemetry,
        gate: flight.plan.gate,
        durationMin: flight.plan.durationMin,
        startedAtMs: flight.startedAt,
      }),
    [
      origin,
      destination,
      aircraft,
      flight.plan.flightNumber,
      flight.plan.gate,
      flight.plan.durationMin,
      flight.startedAt,
      telemetry.phase,
      Math.floor(telemetry.phaseProgress * 20),
      Math.round(telemetry.altitudeFt / 1000),
    ]
  );

  useEffect(() => {
    let active = true;
    void Promise.resolve(getFullscreenState())
      .then((enabled) => {
        if (active) setIsFullscreen(Boolean(enabled));
      })
      .catch(() => {
        // Ignore platform fullscreen query errors
      });
    const unsubscribe = subscribeFullscreenChange((enabled) => {
      if (active) setIsFullscreen(Boolean(enabled));
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    void Promise.resolve(toggleFullscreenState())
      .then((enabled) => {
        if (typeof enabled === 'boolean') {
          setIsFullscreen(enabled);
        }
      })
      .catch(() => {
        // Ignore platform fullscreen toggle errors
      });
  }, []);

  const cycleViewMode = useCallback(() => {
    setMapFull(false);
    const idx = VIEW_MODES.findIndex((m) => m.id === settings.lastWindowMode);
    const next = VIEW_MODES[(idx + 1) % VIEW_MODES.length].id;
    onUpdateSettings({ lastWindowMode: next });
  }, [settings.lastWindowMode, onUpdateSettings]);

  const cycleQuickView = useCallback(() => {
    if (mapFull) {
      setMapFull(false);
      onUpdateSettings({ lastWindowMode: 'split' });
    } else if (viewMode === 'split') {
      setMapFull(false);
      onUpdateSettings({ lastWindowMode: 'wing' });
    } else {
      setMapFull(true);
    }
  }, [mapFull, viewMode, onUpdateSettings]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'Escape') {
        if (abortModalOpen) {
          setAbortModalOpen(false);
        } else if (drawerOpen) {
          setDrawerOpen(false);
        }
        return;
      }

      if (abortModalOpen || isArrived) return;

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        onTogglePause();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        onUpdateSettings({ audioEnabled: !settings.audioEnabled });
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        cycleViewMode();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    abortModalOpen,
    drawerOpen,
    isArrived,
    onTogglePause,
    onUpdateSettings,
    settings.audioEnabled,
    toggleFullscreen,
    cycleViewMode,
  ]);

  const distanceRemaining =
    settings.distanceUnit === 'nm'
      ? `${Math.max(0, Math.round(telemetry.distanceRemainingKm * 0.539957)).toLocaleString()} nm`
      : `${Math.max(0, Math.round(telemetry.distanceRemainingKm)).toLocaleString()} km`;

  const speedDisplay =
    settings.distanceUnit === 'nm'
      ? `${Math.round(telemetry.groundSpeedKts)} kts`
      : `${Math.round(telemetry.groundSpeedKmh)} km/h`;

  const roundedWindKts = Math.round(telemetry.windComponentKts);
  const windCue =
    roundedWindKts === 0
      ? 'CALM'
      : roundedWindKts > 0
        ? `+${roundedWindKts} TW`
        : `${roundedWindKts} HW`;
  const tasSubDisplay = `TAS ${Math.round(telemetry.trueAirspeedKts)} · ${windCue}`;

  const altDisplay = `${Math.round(telemetry.altitudeFt).toLocaleString()} ft`;
  const progressPct = Math.max(0, Math.min(100, telemetry.progress * 100));

  const isPureMode = viewMode === 'pure' && !mapFull;

  const quickViewLabel = mapFull
    ? 'MAP'
    : viewMode === 'split'
      ? 'SPLIT'
      : viewMode === 'horizon'
        ? 'HRZN'
        : viewMode === 'pure'
          ? 'PURE'
          : 'WING';

  const openDivertModal = () => {
    setDrawerOpen(false);
    setAbortModalOpen(true);
  };

  return (
    <section
      class={`hud-root ${isPureMode ? 'is-pure' : ''} ${settings.ecoMode ? 'is-eco' : ''} ${isPaused ? 'is-paused' : ''}`}
      aria-label="In-flight instrument panel"
    >
      {/* EDGE-TO-EDGE FULL-BLEED VIEWPORT STAGE */}
      <div class={`hud-stage ${mapFull ? 'is-map-full' : viewMode === 'split' ? 'is-split' : 'is-window'}`}>
        {mapFull ? (
          <div class="hud-map-full-wrap">
            {renderMap({ compact: false })}
          </div>
        ) : viewMode === 'split' ? (
          <div class="hud-split-grid">
            <div class="hud-split-map">{renderMap({ compact: false })}</div>
            <div class="hud-split-window">{renderWindow({ compact: true })}</div>
          </div>
        ) : (
          <div class="hud-window-full-wrap">
            {renderWindow({ compact: false })}
            {!isPureMode && (
              <button
                type="button"
                class="hud-open-map-pill hud-float-surface mono"
                onClick={() => setMapFull(true)}
                aria-label="Open flight map"
              >
                <span class="hud-open-map-dot" aria-hidden="true" />
                <span>Open Map</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* FLOATING TOP TELEMETRY CLUSTER (hidden completely in ultra-serene Pure View) */}
      {!isPureMode && (
        <header class="hud-top-float">
          <div class="hud-top-card hud-float-surface">
            <div class="hud-top-row">
              <div class="hud-identity">
                <div class="hud-route-pill mono">
                  <span class="hud-route-code">{origin.iata}</span>
                  <span class="hud-route-arrow" aria-hidden="true">→</span>
                  <span class="hud-route-code">{destination.iata}</span>
                  <span class="hud-route-sep" aria-hidden="true">·</span>
                  <span class="hud-route-reg">{tailRegistration}</span>
                </div>

                <div class="hud-badges">
                  <span class="hud-chip mono">{flight.plan.flightNumber}</span>
                  <span class="hud-chip mono">{aircraft.shortName}</span>
                  <span class="hud-chip">{flight.plan.intentTag}</span>
                  <span
                    class={`hud-phase-badge mono ${
                      isPaused ? 'is-paused' : isArrived ? 'is-arrived' : 'is-live'
                    }`}
                  >
                    {isPaused ? 'HOLD' : PHASE_LABELS[telemetry.phase]}
                  </span>
                  <span
                    class={`hud-seatbelt mono ${isSeatBeltLit ? 'is-lit' : 'is-off'}`}
                    title={isSeatBeltLit ? 'Fasten Seat Belt sign ON' : 'Fasten Seat Belt sign OFF'}
                    aria-label={`Seat belt sign ${isSeatBeltLit ? 'on' : 'off'}`}
                  >
                    <SeatBeltIcon />
                    <span>BELT</span>
                  </span>
                </div>
              </div>

              <div class="hud-countdown-block">
                <span class="hud-countdown-label mono">REMAINING</span>
                <div class="hud-countdown mono">{formatCountdown(telemetry.remainingMs)}</div>
              </div>

              <div class="hud-telemetry-metrics">
                <div class="hud-metric">
                  <span class="hud-metric-label mono">ALT</span>
                  <span class="hud-metric-val mono">{altDisplay}</span>
                </div>
                <div class="hud-metric hud-metric--speed">
                  <span class="hud-metric-label mono">GS</span>
                  <span class="hud-metric-val mono">{speedDisplay}</span>
                  <span class="hud-metric-sub mono">{tasSubDisplay}</span>
                </div>
                <div class="hud-metric">
                  <span class="hud-metric-label mono">DIST</span>
                  <span class="hud-metric-val mono">{distanceRemaining}</span>
                </div>
                <div class="hud-metric">
                  <span class="hud-metric-label mono">ETA</span>
                  <span class="hud-metric-val mono">{formatEta(telemetry.etaTimestamp)}</span>
                </div>
              </div>
            </div>

            {/* Hairline 2px Progress Bar */}
            <div
              class="hud-progress-rail"
              role="progressbar"
              aria-label="Flight progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progressPct)}
            >
              <div class="hud-progress-fill" style={{ width: `${progressPct.toFixed(2)}%` }} />
            </div>

            {/* Quiet Single-Line ATC Radio, Next Waypoint & METAR Strip */}
            <div class="hud-comms-strip" aria-label="ATC radio, active waypoint, and weather">
              <div class="hud-atc-line" title={atcCallout.fullLine}>
                <span
                  class={`hud-atc-dot ${isPaused || isArrived ? 'is-idle' : 'is-live'}`}
                  aria-hidden="true"
                />
                <span class="hud-atc-freq mono">{atcCallout.frequency}</span>
                <span class="hud-atc-msg mono">
                  {atcCallout.station} · {atcCallout.message}
                </span>
              </div>

              <div class="hud-comms-right">
                {telemetry.nextWaypointCode && (
                  <span
                    class="hud-wpt-badge mono"
                    title={`Next waypoint ${telemetry.nextWaypointCode}${
                      telemetry.nextWaypointDistNm !== null ? ` (${telemetry.nextWaypointDistNm} NM)` : ''
                    }${telemetry.activeAirway ? ` via ${telemetry.activeAirway}` : ''}`}
                  >
                    <span class="hud-wpt-label">NEXT WPT</span>
                    <span class="hud-wpt-code">{telemetry.nextWaypointCode}</span>
                    {telemetry.nextWaypointDistNm !== null && (
                      <span class="hud-wpt-dist">· {telemetry.nextWaypointDistNm} NM</span>
                    )}
                    {telemetry.activeAirway && (
                      <span class="hud-wpt-via">· VIA {telemetry.activeAirway}</span>
                    )}
                  </span>
                )}

                <button
                  type="button"
                  class="hud-metar-badge mono"
                  title={`${activeMetar.raw} (click to toggle ${activeMetarTarget === 'dep' ? 'ARR' : 'DEP'})`}
                  aria-label={`Weather for ${activeMetar.iata}, ${activeMetar.condition}. Click to switch airport`}
                  onClick={() =>
                    setMetarOverride(activeMetarTarget === 'dep' ? 'arr' : 'dep')
                  }
                >
                  <span class="hud-metar-role">{activeMetarTarget === 'dep' ? 'DEP' : 'ARR'}</span>
                  <span
                    class={`hud-metar-cond is-${activeMetar.condition.toLowerCase()}`}
                  >
                    {activeMetar.condition}
                  </span>
                  <span class="hud-metar-raw">{activeMetar.raw}</span>
                </button>
              </div>
            </div>
          </div>
        </header>
      )}

      {/* FLOATING DESKTOP BOTTOM INSTRUMENT CONTROL DECK (>= 900px) */}
      <footer class="hud-bottom-float">
        <div class="hud-bottom-bar hud-float-surface">
          {/* View Mode + Full Map */}
          <div class="hud-control-group">
            <div class="hud-seg-group" role="group" aria-label="View mode">
              {VIEW_MODES.map((m) => {
                const active = !mapFull && viewMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    class={`hud-seg-btn mono ${active ? 'is-active' : ''}`}
                    onClick={() => {
                      setMapFull(false);
                      onUpdateSettings({ lastWindowMode: m.id });
                    }}
                  >
                    {m.label}
                  </button>
                );
              })}
              <button
                type="button"
                class={`hud-seg-btn mono ${mapFull ? 'is-active' : ''}`}
                aria-pressed={mapFull}
                onClick={() => setMapFull((prev) => !prev)}
              >
                Map
              </button>
            </div>
          </div>

          {/* Time of Day */}
          {!isPureMode && (
            <div class="hud-control-group">
              <div class="hud-seg-group" role="group" aria-label="Time of day">
                {TIME_MODES.map((t) => {
                  const active = settings.timeOfDay === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      class={`hud-seg-btn mono ${active ? 'is-active' : ''}`}
                      onClick={() => onUpdateSettings({ timeOfDay: t.id })}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Audio Controls */}
          <div class="hud-control-group hud-audio-group">
            <button
              type="button"
              class={`hud-icon-btn mono ${settings.audioEnabled ? 'is-active' : ''}`}
              aria-label={settings.audioEnabled ? 'Mute cabin audio' : 'Unmute cabin audio'}
              aria-pressed={settings.audioEnabled}
              title="Mute / Unmute (M)"
              onClick={() => onUpdateSettings({ audioEnabled: !settings.audioEnabled })}
            >
              <AudioIcon enabled={settings.audioEnabled} />
              <span>{settings.audioEnabled ? 'SND' : 'MUTE'}</span>
            </button>

            {!isPureMode && (
              <>
                <input
                  type="range"
                  class="hud-volume-slider"
                  min={0}
                  max={1}
                  step={0.05}
                  value={settings.audioVolume}
                  aria-label="Cabin audio volume"
                  onInput={(e) => {
                    const val = Number((e.currentTarget as HTMLInputElement).value);
                    onUpdateSettings({
                      audioVolume: val,
                      audioEnabled: val > 0 ? true : settings.audioEnabled,
                    });
                  }}
                />
                <button
                  type="button"
                  class={`hud-chime-btn mono ${settings.chimesEnabled ? 'is-active' : ''}`}
                  aria-pressed={settings.chimesEnabled}
                  title="Toggle seatbelt chimes"
                  onClick={() => onUpdateSettings({ chimesEnabled: !settings.chimesEnabled })}
                >
                  Chime
                </button>
              </>
            )}
          </div>

          {/* Actions: Eco, Fullscreen, Pause, Divert */}
          <div class="hud-control-group hud-actions-group">
            <button
              type="button"
              class={`hud-eco-btn mono ${settings.ecoMode ? 'is-active' : ''}`}
              aria-label={settings.ecoMode ? 'Disable Eco Mode' : 'Enable Eco Mode'}
              aria-pressed={settings.ecoMode}
              title="Eco Mode: 12 FPS + static cruise for <5% CPU"
              onClick={() => onUpdateSettings({ ecoMode: !settings.ecoMode })}
            >
              <span class="hud-eco-dot" aria-hidden="true" />
              <span>ECO</span>
            </button>

            <button
              type="button"
              class={`hud-icon-btn mono ${isFullscreen ? 'is-active' : ''}`}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              aria-pressed={isFullscreen}
              title="Fullscreen (F)"
              onClick={toggleFullscreen}
            >
              <FullscreenIcon active={isFullscreen} />
              <span>{isFullscreen ? 'EXIT' : 'FULL'}</span>
            </button>

            <button
              type="button"
              class={`hud-pause-btn mono ${isPaused ? 'is-paused' : ''}`}
              disabled={isArrived}
              title="Pause / Resume (Space)"
              onClick={onTogglePause}
            >
              {isPaused ? 'Resume' : 'Pause'}
            </button>

            <button
              type="button"
              class="hud-divert-btn mono"
              disabled={isArrived}
              onClick={openDivertModal}
            >
              <DivertIcon />
              <span>Divert</span>
            </button>
          </div>
        </div>
      </footer>

      {/* FLOATING MOBILE COMPACT SINGLE-ROW BOTTOM DOCK (< 900px, >= 44px tap targets) */}
      <footer class="hud-mobile-float" aria-label="Mobile flight controls">
        <div class="hud-mobile-bar hud-float-surface">
          <button
            type="button"
            class="hud-mobile-view-btn mono"
            aria-label={`View mode: ${quickViewLabel}. Tap to cycle`}
            onClick={cycleQuickView}
          >
            <span class="hud-mobile-view-dot" aria-hidden="true" />
            <span>{quickViewLabel}</span>
          </button>

          <button
            type="button"
            class={`hud-mobile-cockpit-btn mono ${drawerOpen ? 'is-active' : ''}`}
            aria-expanded={drawerOpen}
            aria-controls="hud-cockpit-drawer"
            onClick={() => setDrawerOpen((prev) => !prev)}
          >
            <CockpitIcon />
            <span>Cockpit</span>
          </button>

          <button
            type="button"
            class={`hud-mobile-pause-btn mono ${isPaused ? 'is-paused' : ''}`}
            disabled={isArrived}
            onClick={onTogglePause}
          >
            {isPaused ? 'Resume' : 'Pause'}
          </button>

          <button
            type="button"
            class="hud-divert-btn hud-mobile-divert-btn mono"
            disabled={isArrived}
            onClick={openDivertModal}
          >
            <DivertIcon />
            <span>Divert</span>
          </button>
        </div>
      </footer>

      {/* SLIDE-UP COCKPIT DRAWER (flat obsidian scrim, zero blur, zero shadow) */}
      <div
        class={`hud-drawer-scrim ${drawerOpen ? 'is-open' : ''}`}
        aria-hidden="true"
        onClick={() => setDrawerOpen(false)}
      />
      <div
        id="hud-cockpit-drawer"
        class={`hud-drawer ${drawerOpen ? 'is-open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="hud-drawer-title"
        aria-hidden={!drawerOpen}
      >
        <div class="hud-drawer-handle-wrap" aria-hidden="true">
          <span class="hud-drawer-handle" />
        </div>
        <div class="hud-drawer-head">
          <span id="hud-drawer-title" class="hud-drawer-title mono">
            Cockpit Controls
          </span>
          <button
            type="button"
            class="hud-drawer-close mono"
            aria-label="Close cockpit controls"
            onClick={() => setDrawerOpen(false)}
          >
            ×
          </button>
        </div>

        <div class="hud-drawer-body">
          <div class="hud-drawer-section">
            <span class="label-board hud-drawer-label">View Mode</span>
            <div class="hud-seg-group hud-drawer-seg-5" role="group" aria-label="View mode">
              {VIEW_MODES.map((m) => {
                const active = !mapFull && viewMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    class={`hud-seg-btn mono ${active ? 'is-active' : ''}`}
                    onClick={() => {
                      setMapFull(false);
                      onUpdateSettings({ lastWindowMode: m.id });
                    }}
                  >
                    {m.label}
                  </button>
                );
              })}
              <button
                type="button"
                class={`hud-seg-btn mono ${mapFull ? 'is-active' : ''}`}
                aria-pressed={mapFull}
                onClick={() => setMapFull((prev) => !prev)}
              >
                Map
              </button>
            </div>
          </div>

          <div class="hud-drawer-section">
            <span class="label-board hud-drawer-label">Map &amp; Traffic</span>
            <div class="hud-drawer-map-stack">
              <div class="hud-seg-group hud-drawer-seg-3" role="group" aria-label="Map style">
                {MAP_STYLES.map((s) => {
                  const active = settings.lastMapStyle === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      class={`hud-seg-btn mono ${active ? 'is-active' : ''}`}
                      aria-pressed={active}
                      onClick={() => onUpdateSettings({ lastMapStyle: s.id })}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>

              <div class="hud-drawer-map-row">
                <div class="hud-seg-group hud-drawer-seg-2" role="group" aria-label="Map projection">
                  {MAP_PROJECTIONS.map((p) => {
                    const active = settings.lastMapMode === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        class={`hud-seg-btn mono ${active ? 'is-active' : ''}`}
                        aria-pressed={active}
                        onClick={() => onUpdateSettings({ lastMapMode: p.id })}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  class={`hud-eco-btn hud-drawer-tfc-btn mono ${settings.showTraffic ? 'is-active' : ''}`}
                  aria-label={settings.showTraffic ? 'Hide ambient traffic' : 'Show ambient traffic'}
                  aria-pressed={settings.showTraffic}
                  onClick={() => onUpdateSettings({ showTraffic: !settings.showTraffic })}
                >
                  <TrafficIcon />
                  <span>TFC</span>
                </button>
              </div>
            </div>
          </div>

          <div class="hud-drawer-section">
            <span class="label-board hud-drawer-label">Sky / Time of Day</span>
            <div class="hud-seg-group hud-drawer-seg-5" role="group" aria-label="Sky time of day">
              {TIME_MODES.map((t) => {
                const active = settings.timeOfDay === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    class={`hud-seg-btn mono ${active ? 'is-active' : ''}`}
                    onClick={() => onUpdateSettings({ timeOfDay: t.id })}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div class="hud-drawer-section">
            <span class="label-board hud-drawer-label">Cabin Audio</span>
            <div class="hud-drawer-audio-row">
              <button
                type="button"
                class={`hud-icon-btn hud-drawer-btn mono ${settings.audioEnabled ? 'is-active' : ''}`}
                aria-label={settings.audioEnabled ? 'Mute cabin audio' : 'Unmute cabin audio'}
                aria-pressed={settings.audioEnabled}
                onClick={() => onUpdateSettings({ audioEnabled: !settings.audioEnabled })}
              >
                <AudioIcon enabled={settings.audioEnabled} />
                <span>{settings.audioEnabled ? 'SND' : 'MUTE'}</span>
              </button>

              <input
                type="range"
                class="hud-volume-slider hud-drawer-slider"
                min={0}
                max={1}
                step={0.05}
                value={settings.audioVolume}
                aria-label="Cabin audio volume"
                onInput={(e) => {
                  const val = Number((e.currentTarget as HTMLInputElement).value);
                  onUpdateSettings({
                    audioVolume: val,
                    audioEnabled: val > 0 ? true : settings.audioEnabled,
                  });
                }}
              />

              <button
                type="button"
                class={`hud-chime-btn hud-drawer-btn mono ${settings.chimesEnabled ? 'is-active' : ''}`}
                aria-pressed={settings.chimesEnabled}
                onClick={() => onUpdateSettings({ chimesEnabled: !settings.chimesEnabled })}
              >
                Chime
              </button>
            </div>
          </div>

          <div class="hud-drawer-section">
            <span class="label-board hud-drawer-label">System</span>
            <div class="hud-drawer-sys-row">
              <button
                type="button"
                class={`hud-eco-btn hud-drawer-sys-btn mono ${settings.ecoMode ? 'is-active' : ''}`}
                aria-label={settings.ecoMode ? 'Disable Eco Mode' : 'Enable Eco Mode'}
                aria-pressed={settings.ecoMode}
                onClick={() => onUpdateSettings({ ecoMode: !settings.ecoMode })}
              >
                <span class="hud-eco-dot" aria-hidden="true" />
                <span>ECO</span>
              </button>

              <button
                type="button"
                class={`hud-icon-btn hud-drawer-sys-btn mono ${isFullscreen ? 'is-active' : ''}`}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                aria-pressed={isFullscreen}
                onClick={toggleFullscreen}
              >
                <FullscreenIcon active={isFullscreen} />
                <span>{isFullscreen ? 'EXIT' : 'FULL'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* DIVERT CONFIRMATION MODAL (No window.confirm) */}
      {abortModalOpen && (
        <div
          class="hud-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hud-abort-title"
        >
          <div class="hud-modal">
            <div class="hud-modal-stripe is-alert" />
            <div class="hud-modal-body">
              <div class="hud-modal-eyebrow-row">
                <span class="label-board hud-alert-label">Flight Diversion</span>
                <span class="hud-modal-route mono">
                  {origin.iata} → {destination.iata}
                </span>
              </div>
              <h2 id="hud-abort-title" class="hud-modal-title">
                DIVERT FLIGHT?
              </h2>
              <p class="hud-modal-copy">
                {flight.plan.flightNumber} is currently {Math.round(progressPct)}% en route from{' '}
                {origin.city} ({origin.iata}) to {destination.city} ({destination.iata}). Ending
                now will divert and log this session as aborted.
              </p>
              <div class="hud-modal-actions">
                <button
                  type="button"
                  class="hud-btn-secondary mono"
                  onClick={() => setAbortModalOpen(false)}
                >
                  Stay on Course
                </button>
                <button
                  type="button"
                  class="hud-btn-danger mono"
                  onClick={() => {
                    setAbortModalOpen(false);
                    onAbortFlight();
                  }}
                >
                  <DivertIcon />
                  <span>Confirm Diversion / End Flight</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ARRIVAL SUMMARY OVERLAY */}
      {isArrived && (
        <div
          class="hud-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hud-arrival-title"
        >
          <div class="hud-modal hud-arrival-modal">
            <div class="hud-modal-stripe is-nominal" />
            <div class="hud-modal-body">
              <div class="hud-arrival-head">
                <div>
                  <span class="label-board hud-nominal-label">Arrived at Gate</span>
                  <h2 id="hud-arrival-title" class="hud-modal-title">
                    Welcome to {destination.city}
                  </h2>
                </div>
                <span class="hud-arrival-iata mono">{destination.iata}</span>
              </div>

              <div class="hud-arrival-stats">
                <div class="hud-arrival-stat">
                  <span class="label-board">Route</span>
                  <span class="hud-arrival-val mono">
                    {origin.iata} → {destination.iata}
                  </span>
                </div>
                <div class="hud-arrival-stat">
                  <span class="label-board">Duration</span>
                  <span class="hud-arrival-val mono">{flight.plan.durationMin} min</span>
                </div>
                <div class="hud-arrival-stat">
                  <span class="label-board">Distance</span>
                  <span class="hud-arrival-val mono">
                    {settings.distanceUnit === 'nm'
                      ? `${Math.round(telemetry.distanceTotalNm).toLocaleString()} nm`
                      : `${Math.round(telemetry.distanceTotalKm).toLocaleString()} km`}
                  </span>
                </div>
                <div class="hud-arrival-stat">
                  <span class="label-board">Aircraft</span>
                  <span class="hud-arrival-val">
                    {aircraft.shortName} · <span class="mono">{tailRegistration}</span>
                  </span>
                </div>
              </div>

              <label class="label-board hud-notes-label" htmlFor="hud-arrival-notes">
                Flight Notes (Optional)
              </label>
              <textarea
                id="hud-arrival-notes"
                class="hud-notes-input"
                rows={3}
                placeholder="What did you finish on this flight?"
                value={arrivalNotes}
                onInput={(e) => setArrivalNotes((e.currentTarget as HTMLTextAreaElement).value)}
              />

              <div class="hud-modal-actions">
                <button
                  type="button"
                  class="hud-btn-primary mono"
                  onClick={() => onCompleteAcknowledge(arrivalNotes.trim())}
                >
                  Log Flight &amp; Disembark
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
