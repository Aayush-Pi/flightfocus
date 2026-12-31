import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BookFlight } from './components/BookFlight';
import { CabinWindow } from './components/CabinWindow';
import { FlightLog } from './components/FlightLog';
import { FlightMap } from './components/FlightMap';
import { InFlightHUD } from './components/InFlightHUD';
import { AIRCRAFT, AIRPORTS, getAircraftById, getAirportByIata } from './data';
import { CabinAudioEngine } from './engine/cabinAudio';
import {
  computeFlightTelemetry,
  computeRealFlightMinutes,
  generateFlightNumber,
  haversineDistanceKm,
  kmToNm,
  pickRandomRoute,
  recommendRoutes,
} from './engine/flightMath';
import { getSimulatedMetar } from './engine/metarSim';
import { getFleetRegistration } from './engine/registration';
import { createKeepAwakeController } from './platform/keepAwake';
import {
  deleteSession,
  exportBackupJson,
  importBackupJson,
  loadActiveFlight,
  loadSessions,
  loadSettings,
  saveActiveFlight,
  saveSession,
  saveSettings,
} from './storage/flightStore';
import {
  DEFAULT_USER_SETTINGS,
  type ActiveFlightState,
  type Aircraft,
  type Airport,
  type AppScreen,
  type FlightPhase,
  type FlightPlan,
  type FlightSession,
  type MapProjectionMode,
  type MapStyleId,
  type UserSettings,
} from './types';
import './App.css';

const TIMER_TICK_MS = 1000; // Strict 1 Hz timer loop (never 500ms, never RAF)

function computeElapsedMs(flight: ActiveFlightState, nowMs: number): number {
  if (flight.status === 'arrived') {
    return flight.totalDurationMs;
  }
  const refTime = flight.status === 'paused' ? (flight.pausedAt ?? nowMs) : nowMs;
  return Math.max(0, refTime - flight.startedAt - flight.pausedAccumulatedMs);
}

function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ff-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolveFlightEntities(
  originIata: string,
  destinationIata: string,
  aircraftId: string,
): { origin: Airport; destination: Airport; aircraft: Aircraft } {
  const origin = getAirportByIata(originIata) ?? AIRPORTS[0];
  const destination =
    getAirportByIata(destinationIata) ??
    AIRPORTS.find((a) => a.iata !== origin.iata) ??
    AIRPORTS[0];
  const aircraft = getAircraftById(aircraftId) ?? AIRCRAFT[0];
  return { origin, destination, aircraft };
}

export function App() {
  const [hydrated, setHydrated] = useState(false);
  const [screen, setScreen] = useState<AppScreen>('book');
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_USER_SETTINGS);
  const [sessions, setSessions] = useState<FlightSession[]>([]);
  const [activeFlight, setActiveFlight] = useState<ActiveFlightState | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const audioRef = useRef<CabinAudioEngine | null>(null);
  const prevPhaseRef = useRef<FlightPhase | null>(null);
  const lastAudioPhaseRef = useRef<FlightPhase | null>(null);
  const lastAudioStatusRef = useRef<ActiveFlightState['status'] | null>(null);
  const lastAudioEngineTypeRef = useRef<Aircraft['engineType'] | null>(null);
  const keepAwakeRef = useRef(createKeepAwakeController());
  const settingsRef = useRef<UserSettings>(DEFAULT_USER_SETTINGS);
  settingsRef.current = settings;
  const activeFlightRef = useRef<ActiveFlightState | null>(null);
  activeFlightRef.current = activeFlight;

  const getAudioEngine = useCallback((): CabinAudioEngine => {
    if (!audioRef.current) {
      const engine = new CabinAudioEngine();
      const current = settingsRef.current;
      engine.setEnabled(current.audioEnabled);
      engine.setVolume(current.audioVolume);
      engine.setChimesEnabled(current.chimesEnabled);
      audioRef.current = engine;
    }
    return audioRef.current;
  }, []);

  // Hydrate persisted state on mount.
  useEffect(() => {
    let cancelled = false;

    async function hydrate() {
      const [loadedSettings, loadedSessions, loadedActive] = await Promise.all([
        loadSettings(),
        loadSessions(),
        loadActiveFlight(),
      ]);

      if (cancelled) return;

      settingsRef.current = loadedSettings;
      setSettings(loadedSettings);
      setSessions(loadedSessions);

      if (loadedActive) {
        const currentNow = Date.now();
        setNowMs(currentNow);
        const elapsed = computeElapsedMs(loadedActive, currentNow);
        let restored: ActiveFlightState = loadedActive;

        if (loadedActive.status === 'running' && elapsed >= loadedActive.totalDurationMs) {
          restored = { ...loadedActive, status: 'arrived' };
          void saveActiveFlight(restored);
        }

        const { origin, destination, aircraft } = resolveFlightEntities(
          restored.plan.originIata,
          restored.plan.destinationIata,
          restored.plan.aircraftId,
        );
        const initialTelemetry = computeFlightTelemetry(
          origin,
          destination,
          aircraft,
          restored.totalDurationMs,
          elapsed,
          currentNow,
        );
        prevPhaseRef.current = initialTelemetry.phase;

        setActiveFlight(restored);
        setScreen('inflight');
      }

      setHydrated(true);
    }

    void hydrate();

    return () => {
      cancelled = true;
    };
  }, []);

  // Clean up audio engine on unmount.
  useEffect(() => {
    return () => {
      audioRef.current?.dispose();
      audioRef.current = null;
    };
  }, []);

  // Sync audio parameters whenever settings change.
  useEffect(() => {
    const engine = audioRef.current;
    if (!engine) return;
    engine.setEnabled(settings.audioEnabled);
    engine.setVolume(settings.audioVolume);
    engine.setChimesEnabled(settings.chimesEnabled);
  }, [settings.audioEnabled, settings.audioVolume, settings.chimesEnabled]);

  // Derived active flight entities and telemetry.
  const activeContext = useMemo(() => {
    if (!activeFlight) return null;
    const { origin, destination, aircraft } = resolveFlightEntities(
      activeFlight.plan.originIata,
      activeFlight.plan.destinationIata,
      activeFlight.plan.aircraftId,
    );
    const elapsedMs = computeElapsedMs(activeFlight, nowMs);
    const telemetry = computeFlightTelemetry(
      origin,
      destination,
      aircraft,
      activeFlight.totalDurationMs,
      elapsedMs,
      nowMs,
    );
    return { origin, destination, aircraft, elapsedMs, telemetry };
  }, [activeFlight, nowMs]);

  const utcHourBucketMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
  const activeOrigin = activeContext?.origin ?? null;
  const activeDestination = activeContext?.destination ?? null;
  const activeStartedAt = activeFlight?.startedAt;
  const originMetar = useMemo(
    () => (activeOrigin ? getSimulatedMetar(activeOrigin, utcHourBucketMs, activeStartedAt) : null),
    [activeOrigin?.iata, utcHourBucketMs, activeStartedAt]
  );
  const destMetar = useMemo(
    () =>
      activeDestination
        ? getSimulatedMetar(activeDestination, utcHourBucketMs, activeStartedAt)
        : null,
    [activeDestination?.iata, utcHourBucketMs, activeStartedAt]
  );

  const activeRegistration = useMemo(() => {
    if (!activeFlight || !activeContext) return undefined;
    return (
      activeFlight.plan.registration?.trim() ||
      getFleetRegistration(activeContext.aircraft.id, activeContext.origin.country)
    );
  }, [activeFlight?.plan.registration, activeContext?.aircraft.id, activeContext?.origin.country]);

  const blendedWeather = useMemo(() => {
    if (!originMetar || !destMetar || !activeContext) {
      return { cloudDensity: 0.45, hazeDensity: 0.2 };
    }
    const t = Math.max(0, Math.min(1, activeContext.telemetry.progress));
    return {
      cloudDensity:
        originMetar.cloudDensity + (destMetar.cloudDensity - originMetar.cloudDensity) * t,
      hazeDensity:
        originMetar.hazeDensity + (destMetar.hazeDensity - originMetar.hazeDensity) * t,
    };
  }, [originMetar, destMetar, Math.round((activeContext?.telemetry.progress ?? 0) * 100)]);

  // Drift-free strict 1 Hz timer + pause when hidden + immediate visibilitychange resync.
  useEffect(() => {
    if (!activeFlight || activeFlight.status !== 'running') {
      return;
    }

    let intervalId: number | null = null;
    const tick = () => {
      setNowMs(Date.now());
    };
    const startInterval = () => {
      if (intervalId !== null || document.hidden) return;
      intervalId = window.setInterval(tick, TIMER_TICK_MS);
    };
    const stopInterval = () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };

    if (!document.hidden) {
      tick();
      startInterval();
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopInterval();
      } else {
        tick();
        startInterval();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stopInterval();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [activeFlight?.startedAt, activeFlight?.pausedAccumulatedMs, activeFlight?.status]);

  // Screen WakeLock / optional Capacitor keep-awake while actively in flight and running.
  useEffect(() => {
    const keepAwake = keepAwakeRef.current;
    const shouldHold =
      screen === 'inflight' && activeFlight !== null && activeFlight.status === 'running';

    if (!shouldHold) {
      keepAwake.release();
      return;
    }

    void keepAwake.acquire();
    const onVisibilityChange = () => {
      if (document.hidden) {
        keepAwake.release();
      } else {
        void keepAwake.acquire();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      keepAwake.release();
    };
  }, [screen, activeFlight?.status]);

  // Derived active flight entities and telemetry (memoized above timer effect).

  // Automatically transition running flight to 'arrived' once duration completes.
  useEffect(() => {
    if (!activeFlight || activeFlight.status !== 'running' || !activeContext) {
      return;
    }
    if (activeContext.elapsedMs >= activeFlight.totalDurationMs) {
      const arrivedState: ActiveFlightState = { ...activeFlight, status: 'arrived' };
      setActiveFlight(arrivedState);
      void saveActiveFlight(arrivedState);
    }
  }, [activeFlight, activeContext]);

  // Sync CabinAudioEngine only on discrete phase/status/aircraft transitions (never every second in cruise).
  useEffect(() => {
    if (!activeFlight || !activeContext) {
      prevPhaseRef.current = null;
      lastAudioPhaseRef.current = null;
      lastAudioStatusRef.current = null;
      lastAudioEngineTypeRef.current = null;
      return;
    }

    const { phase, altitudeFt, groundSpeedKts } = activeContext.telemetry;
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = phase;

    const engine = audioRef.current;
    if (!engine) return;

    const engineType = activeContext.aircraft.engineType;
    if (lastAudioEngineTypeRef.current !== engineType) {
      engine.setAircraftProfile(engineType);
      lastAudioEngineTypeRef.current = engineType;
    }

    if (activeFlight.status === 'running') {
      if (lastAudioPhaseRef.current !== phase || lastAudioStatusRef.current !== 'running') {
        engine.updatePhase(phase, altitudeFt, groundSpeedKts);
        lastAudioPhaseRef.current = phase;
        lastAudioStatusRef.current = 'running';
      }
    } else if (activeFlight.status === 'arrived') {
      if (lastAudioPhaseRef.current !== 'ARRIVED' || lastAudioStatusRef.current !== 'arrived') {
        engine.updatePhase('ARRIVED', 0, 0);
        lastAudioPhaseRef.current = 'ARRIVED';
        lastAudioStatusRef.current = 'arrived';
      }
    } else if (activeFlight.status === 'paused') {
      lastAudioStatusRef.current = 'paused';
    }

    if (prevPhase !== null && prevPhase !== phase) {
      if (phase === 'TAKEOFF_CLIMB') {
        engine.playSeatbeltChime(false);
      } else if (phase === 'ARRIVED') {
        engine.playSeatbeltChime(true);
      }
    }
  }, [activeFlight, activeContext]);

  const handleUpdateSettings = useCallback((patch: Partial<UserSettings>) => {
    setSettings((prev) => {
      const next: UserSettings = { ...prev, ...patch };
      settingsRef.current = next;
      void saveSettings(next);
      return next;
    });
  }, []);

  const handleStartFlight = useCallback(
    (plan: FlightPlan) => {
      const startedAt = Date.now();
      const totalDurationMs = Math.max(1, Math.round(plan.durationMin)) * 60_000;
      const nextFlight: ActiveFlightState = {
        plan,
        startedAt,
        pausedAt: null,
        pausedAccumulatedMs: 0,
        totalDurationMs,
        status: 'running',
      };

      // Update user defaults to match the booked flight.
      handleUpdateSettings({
        homeAirportIata: plan.originIata,
        defaultAircraftId: plan.aircraftId,
        defaultDurationMin: plan.durationMin,
        defaultSeat: plan.seat,
      });

      prevPhaseRef.current = 'BOARDING';
      lastAudioPhaseRef.current = null;
      lastAudioStatusRef.current = null;
      lastAudioEngineTypeRef.current = null;
      setNowMs(startedAt);
      setActiveFlight(nextFlight);
      setScreen('inflight');
      void saveActiveFlight(nextFlight);

      // Start procedural cabin audio within the user gesture.
      const aircraft = getAircraftById(plan.aircraftId) ?? AIRCRAFT[0];
      const engine = getAudioEngine();
      engine.setEnabled(settingsRef.current.audioEnabled);
      engine.setVolume(settingsRef.current.audioVolume);
      engine.setChimesEnabled(settingsRef.current.chimesEnabled);
      engine.setAircraftProfile(aircraft.engineType);
      void engine.start();
      if (settingsRef.current.chimesEnabled) {
        engine.playSeatbeltChime(false);
      }
    },
    [getAudioEngine, handleUpdateSettings],
  );

  const handleTogglePause = useCallback(() => {
    const prev = activeFlightRef.current;
    if (!prev || prev.status === 'arrived') return;

    const currentNow = Date.now();
    let next: ActiveFlightState;

    if (prev.status === 'running') {
      next = {
        ...prev,
        status: 'paused',
        pausedAt: currentNow,
      };
      activeFlightRef.current = next;
      lastAudioStatusRef.current = 'paused';
      setNowMs(currentNow);
      setActiveFlight(next);
      void saveActiveFlight(next);
      audioRef.current?.stop();
    } else {
      const pausedDuration = prev.pausedAt ? Math.max(0, currentNow - prev.pausedAt) : 0;
      next = {
        ...prev,
        status: 'running',
        pausedAt: null,
        pausedAccumulatedMs: prev.pausedAccumulatedMs + pausedDuration,
      };
      activeFlightRef.current = next;
      lastAudioPhaseRef.current = null;
      lastAudioStatusRef.current = null;
      setNowMs(currentNow);
      setActiveFlight(next);
      void saveActiveFlight(next);
      const aircraft = getAircraftById(next.plan.aircraftId) ?? AIRCRAFT[0];
      const engine = getAudioEngine();
      engine.setAircraftProfile(aircraft.engineType);
      lastAudioEngineTypeRef.current = aircraft.engineType;
      void engine.start();
    }
  }, [getAudioEngine]);

  const finalizeFlight = useCallback(
    (aborted: boolean, notes: string, nextScreen: AppScreen) => {
      if (!activeFlight || !activeContext) return;

      audioRef.current?.stop();

      const completedAt = Date.now();
      const actualElapsedMs = computeElapsedMs(activeFlight, completedAt);
      const actualDurationMin = Math.max(
        0,
        Math.round((actualElapsedMs / 60_000) * 10) / 10,
      );
      const distanceKm = aborted
        ? activeContext.telemetry.distanceCoveredKm
        : activeContext.telemetry.distanceTotalKm;
      const distanceNm = aborted
        ? activeContext.telemetry.distanceCoveredNm
        : activeContext.telemetry.distanceTotalNm;

      const session: FlightSession = {
        id: createSessionId(),
        flightNumber: activeFlight.plan.flightNumber,
        registration:
          activeFlight.plan.registration?.trim() ||
          getFleetRegistration(activeContext.aircraft.id, activeContext.origin.country),
        startedAt: activeFlight.startedAt,
        completedAt,
        originIata: activeFlight.plan.originIata,
        destinationIata: activeFlight.plan.destinationIata,
        aircraftId: activeFlight.plan.aircraftId,
        plannedDurationMin: activeFlight.plan.durationMin,
        actualDurationMin,
        distanceKm,
        distanceNm,
        seat: activeFlight.plan.seat,
        gate: activeFlight.plan.gate,
        intentTag: activeFlight.plan.intentTag,
        notes: notes.trim() || activeFlight.plan.notes?.trim() || '',
        aborted,
      };

      setActiveFlight(null);
      prevPhaseRef.current = null;
      setSessions((prev) => [session, ...prev]);
      setScreen(nextScreen);

      void saveSession(session);
      void saveActiveFlight(null);
    },
    [activeFlight, activeContext],
  );

  const handleAbortFlight = useCallback(() => {
    finalizeFlight(true, '', 'book');
  }, [finalizeFlight]);

  const handleCompleteAcknowledge = useCallback(
    (notes: string) => {
      finalizeFlight(false, notes, 'log');
    },
    [finalizeFlight],
  );

  const handleExportJson = useCallback(() => {
    void (async () => {
      const json = await exportBackupJson();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const dateStamp = new Date().toISOString().slice(0, 10);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `flightfocus-backup-${dateStamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    })();
  }, []);

  const handleImportJson = useCallback(async (jsonText: string) => {
    const result = await importBackupJson(jsonText);
    const [reloadedSessions, reloadedSettings] = await Promise.all([
      loadSessions(),
      loadSettings(),
    ]);
    setSessions(reloadedSessions);
    settingsRef.current = reloadedSettings;
    setSettings(reloadedSettings);
    return result;
  }, []);

  const handleDeleteSession = useCallback((id: string) => {
    setSessions((prev) => prev.filter((session) => session.id !== id));
    void deleteSession(id);
  }, []);

  // Dependency-injected helpers for BookFlight.
  const getRecommendations = useCallback(
    (originIata: string, durationMin: number, aircraft: Aircraft) =>
      recommendRoutes(originIata, durationMin, aircraft, AIRPORTS, 6),
    [],
  );

  const getRandomRoute = useCallback(
    (aircraft: Aircraft, durationMin?: number, preferredOriginIata?: string) =>
      pickRandomRoute(AIRPORTS, aircraft, durationMin, preferredOriginIata),
    [],
  );

  const computeRouteStats = useCallback(
    (origin: Airport, destination: Airport, aircraft: Aircraft) => {
      const distanceKm = haversineDistanceKm(origin, destination);
      return {
        distanceKm,
        distanceNm: kmToNm(distanceKm),
        realDurationMin: computeRealFlightMinutes(distanceKm, aircraft),
      };
    },
    [],
  );

  const handleMapModeChange = useCallback(
    (mode: MapProjectionMode) => {
      handleUpdateSettings({ lastMapMode: mode });
    },
    [handleUpdateSettings],
  );

  const handleMapStyleChange = useCallback(
    (mapStyle: MapStyleId) => {
      handleUpdateSettings({ lastMapStyle: mapStyle });
    },
    [handleUpdateSettings],
  );

  const completedCount = useMemo(
    () => sessions.filter((session) => !session.aborted).length,
    [sessions],
  );

  if (!hydrated) {
    return (
      <div class="app-loading" role="status" aria-live="polite">
        Initializing Flight Deck
      </div>
    );
  }

  const showTopBar = screen !== 'inflight' || !activeFlight || !activeContext;

  return (
    <div class="app-shell">
      {showTopBar && (
        <header class="app-topbar">
          <div class="app-topbar-inner">
            <button
              type="button"
              class="app-brand"
              onClick={() => setScreen('book')}
              aria-label="FlightFocus home"
            >
              <svg
                class="app-brand-mark"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M12 2.5C12.7 2.5 13.1 3.1 13.1 4V9L19.5 13.1V14.7L13.1 12.2V16.8L15.4 18.6V19.9L12 18.8L8.6 19.9V18.6L10.9 16.8V12.2L4.5 14.7V13.1L10.9 9V4C10.9 3.1 11.3 2.5 12 2.5Z"
                  fill="#F5C542"
                />
              </svg>
              <span class="app-brand-wordmark">FlightFocus</span>
            </button>

            <nav class="app-nav" aria-label="Primary navigation">
              <button
                type="button"
                class={`app-nav-tab ${screen === 'book' ? 'is-active' : ''}`}
                aria-current={screen === 'book' ? 'page' : undefined}
                onClick={() => setScreen('book')}
              >
                Book Flight
              </button>
              <button
                type="button"
                class={`app-nav-tab ${screen === 'log' ? 'is-active' : ''}`}
                aria-current={screen === 'log' ? 'page' : undefined}
                onClick={() => setScreen('log')}
              >
                <span>Flight Log</span>
                <span class="app-nav-count tabular">{completedCount}</span>
              </button>
            </nav>

            {activeFlight && activeContext ? (
              <button
                type="button"
                class="app-resume-pill"
                onClick={() => setScreen('inflight')}
              >
                <span
                  class={`app-resume-dot ${activeFlight.status === 'paused' ? 'is-paused' : ''}`}
                  aria-hidden="true"
                />
                <span>Resume</span>
                <span class="app-resume-route tabular">
                  {activeContext.origin.iata} → {activeContext.destination.iata}
                </span>
              </button>
            ) : null}
          </div>
        </header>
      )}

      <main class={`app-main ${!showTopBar ? 'app-main--inflight' : ''}`}>
        {screen === 'book' && (
          <BookFlight
            airports={AIRPORTS}
            aircraftList={AIRCRAFT}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            getRecommendations={getRecommendations}
            getRandomRoute={getRandomRoute}
            computeRouteStats={computeRouteStats}
            generateFlightNumber={generateFlightNumber}
            onStartFlight={handleStartFlight}
          />
        )}

        {screen === 'inflight' && activeFlight && activeContext && (
          <InFlightHUD
            flight={activeFlight}
            origin={activeContext.origin}
            destination={activeContext.destination}
            aircraft={activeContext.aircraft}
            telemetry={activeContext.telemetry}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onTogglePause={handleTogglePause}
            onAbortFlight={handleAbortFlight}
            onCompleteAcknowledge={handleCompleteAcknowledge}
            renderMap={({ compact }) => (
              <FlightMap
                origin={activeContext.origin}
                destination={activeContext.destination}
                aircraft={activeContext.aircraft}
                flightNumber={activeFlight.plan.flightNumber}
                registration={activeRegistration}
                airports={AIRPORTS}
                telemetry={activeContext.telemetry}
                mode={settings.lastMapMode}
                onModeChange={handleMapModeChange}
                mapStyle={settings.lastMapStyle}
                onMapStyleChange={handleMapStyleChange}
                compact={compact}
                ecoMode={settings.ecoMode}
                showTraffic={settings.showTraffic}
                onToggleTraffic={(enabled) => handleUpdateSettings({ showTraffic: enabled })}
                interactive={!compact}
              />
            )}
            renderWindow={({ compact }) => (
              <CabinWindow
                aircraft={activeContext.aircraft}
                origin={activeContext.origin}
                destination={activeContext.destination}
                telemetry={activeContext.telemetry}
                registration={activeRegistration}
                viewMode={settings.lastWindowMode}
                timeOfDay={settings.timeOfDay}
                shadeLevel={settings.windowShadeLevel}
                onShadeChange={(level) => handleUpdateSettings({ windowShadeLevel: level })}
                paused={activeFlight.status === 'paused'}
                compact={compact}
                ecoMode={settings.ecoMode}
                showTraffic={settings.showTraffic}
                weatherCloudDensity={blendedWeather.cloudDensity}
                weatherHazeDensity={blendedWeather.hazeDensity}
              />
            )}
          />
        )}

        {screen === 'log' && (
          <FlightLog
            sessions={sessions}
            airports={AIRPORTS}
            aircraftList={AIRCRAFT}
            distanceUnit={settings.distanceUnit}
            onToggleDistanceUnit={(unit) => handleUpdateSettings({ distanceUnit: unit })}
            onExportJson={handleExportJson}
            onImportJson={handleImportJson}
            onDeleteSession={handleDeleteSession}
            renderHistoryMap={(routes) => (
              <FlightMap
                mode={settings.lastMapMode}
                onModeChange={handleMapModeChange}
                mapStyle={settings.lastMapStyle}
                onMapStyleChange={handleMapStyleChange}
                airports={AIRPORTS}
                historyRoutes={routes}
                ecoMode={settings.ecoMode}
                interactive
              />
            )}
          />
        )}
      </main>
    </div>
  );
}
