import {
  DEFAULT_USER_SETTINGS,
  type ActiveFlightState,
  type FlightSession,
  type MapProjectionMode,
  type MapStyleId,
  type TimeOfDayMode,
  type UserSettings,
  type WindowViewMode,
} from '../types';

const DB_NAME = 'flightfocus_db';
const DB_VERSION = 1;
const STORE_SESSIONS = 'sessions';
const STORE_KV = 'kv';
const KEY_SETTINGS = 'settings';
const KEY_ACTIVE_FLIGHT = 'active_flight';

const LS_SESSIONS = 'flightfocus_sessions_v1';
const LS_SETTINGS = 'flightfocus_settings_v1';
const LS_ACTIVE_FLIGHT = 'flightfocus_active_flight_v1';

const WINDOW_MODES: ReadonlySet<WindowViewMode> = new Set(['wing', 'horizon', 'split', 'pure']);
const MAP_MODES: ReadonlySet<MapProjectionMode> = new Set(['globe', 'flat']);
const MAP_STYLES: ReadonlySet<MapStyleId> = new Set(['dark', 'fiord', 'satellite']);
const TIME_MODES: ReadonlySet<TimeOfDayMode> = new Set(['auto', 'dawn', 'day', 'golden', 'night']);

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
          const store = db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
          store.createIndex('completedAt', 'completedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_KV)) {
          db.createObjectStore(STORE_KV, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function readLocalJson<T>(key: string): T | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeLocalJson<T>(key: string, value: T | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore quota or private-mode failures
  }
}

function sortSessionsNewestFirst(sessions: FlightSession[]): FlightSession[] {
  return [...sessions].sort((a, b) => {
    const diff = (b.completedAt || b.startedAt) - (a.completedAt || a.startedAt);
    return diff !== 0 ? diff : b.startedAt - a.startedAt;
  });
}

function isValidNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeGate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toUpperCase();
  return trimmed ? trimmed : undefined;
}

function normalizeSession(raw: unknown): FlightSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  if (typeof r.originIata !== 'string' || !r.originIata.trim()) return null;
  if (typeof r.destinationIata !== 'string' || !r.destinationIata.trim()) return null;

  const startedAt = isValidNumber(r.startedAt) ? r.startedAt : Date.now();
  const completedAt = isValidNumber(r.completedAt) ? r.completedAt : startedAt;
  const plannedDurationMin = isValidNumber(r.plannedDurationMin)
    ? Math.max(0, r.plannedDurationMin)
    : 0;
  const actualDurationMin = isValidNumber(r.actualDurationMin)
    ? Math.max(0, r.actualDurationMin)
    : plannedDurationMin;
  const distanceKm = isValidNumber(r.distanceKm) ? Math.max(0, r.distanceKm) : 0;
  const distanceNm = isValidNumber(r.distanceNm)
    ? Math.max(0, r.distanceNm)
    : Math.round(distanceKm * 0.539957);
  const gate = normalizeGate(r.gate);
  const registration = normalizeGate(r.registration);

  return {
    id: r.id.trim(),
    flightNumber:
      typeof r.flightNumber === 'string' && r.flightNumber.trim()
        ? r.flightNumber.trim()
        : 'FF 000',
    startedAt,
    completedAt,
    originIata: r.originIata.trim().toUpperCase(),
    destinationIata: r.destinationIata.trim().toUpperCase(),
    aircraftId:
      typeof r.aircraftId === 'string' && r.aircraftId.trim() ? r.aircraftId.trim() : 'a320neo',
    plannedDurationMin,
    actualDurationMin,
    distanceKm,
    distanceNm,
    seat: typeof r.seat === 'string' && r.seat.trim() ? r.seat.trim().toUpperCase() : '12A',
    ...(gate ? { gate } : {}),
    ...(registration ? { registration } : {}),
    intentTag:
      typeof r.intentTag === 'string' && r.intentTag.trim() ? r.intentTag.trim() : 'Deep Work',
    notes: typeof r.notes === 'string' ? r.notes : '',
    aborted: Boolean(r.aborted),
  };
}

function mergeSettings(raw: unknown): UserSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_USER_SETTINGS, customIntentTags: [] };
  }
  const r = raw as Partial<Record<keyof UserSettings, unknown>>;

  const customTags = Array.isArray(r.customIntentTags)
    ? Array.from(
        new Set(
          r.customIntentTags
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter(Boolean),
        ),
      )
    : DEFAULT_USER_SETTINGS.customIntentTags;

  return {
    homeAirportIata:
      typeof r.homeAirportIata === 'string' && r.homeAirportIata.trim()
        ? r.homeAirportIata.trim().toUpperCase()
        : DEFAULT_USER_SETTINGS.homeAirportIata,
    defaultAircraftId:
      typeof r.defaultAircraftId === 'string' && r.defaultAircraftId.trim()
        ? r.defaultAircraftId.trim()
        : DEFAULT_USER_SETTINGS.defaultAircraftId,
    defaultDurationMin: isValidNumber(r.defaultDurationMin)
      ? Math.max(5, Math.min(180, Math.round(r.defaultDurationMin / 5) * 5))
      : DEFAULT_USER_SETTINGS.defaultDurationMin,
    defaultSeat:
      typeof r.defaultSeat === 'string' && r.defaultSeat.trim()
        ? r.defaultSeat.trim().toUpperCase()
        : DEFAULT_USER_SETTINGS.defaultSeat,
    audioEnabled:
      typeof r.audioEnabled === 'boolean' ? r.audioEnabled : DEFAULT_USER_SETTINGS.audioEnabled,
    audioVolume: isValidNumber(r.audioVolume)
      ? Math.max(0, Math.min(1, r.audioVolume))
      : DEFAULT_USER_SETTINGS.audioVolume,
    chimesEnabled:
      typeof r.chimesEnabled === 'boolean' ? r.chimesEnabled : DEFAULT_USER_SETTINGS.chimesEnabled,
    lastWindowMode:
      typeof r.lastWindowMode === 'string' && WINDOW_MODES.has(r.lastWindowMode as WindowViewMode)
        ? (r.lastWindowMode as WindowViewMode)
        : DEFAULT_USER_SETTINGS.lastWindowMode,
    lastMapMode:
      typeof r.lastMapMode === 'string' && MAP_MODES.has(r.lastMapMode as MapProjectionMode)
        ? (r.lastMapMode as MapProjectionMode)
        : DEFAULT_USER_SETTINGS.lastMapMode,
    lastMapStyle:
      typeof r.lastMapStyle === 'string' && MAP_STYLES.has(r.lastMapStyle as MapStyleId)
        ? (r.lastMapStyle as MapStyleId)
        : DEFAULT_USER_SETTINGS.lastMapStyle,
    timeOfDay:
      typeof r.timeOfDay === 'string' && TIME_MODES.has(r.timeOfDay as TimeOfDayMode)
        ? (r.timeOfDay as TimeOfDayMode)
        : DEFAULT_USER_SETTINGS.timeOfDay,
    windowShadeLevel: isValidNumber(r.windowShadeLevel)
      ? Math.max(0, Math.min(1, r.windowShadeLevel))
      : DEFAULT_USER_SETTINGS.windowShadeLevel,
    distanceUnit:
      r.distanceUnit === 'km' || r.distanceUnit === 'nm'
        ? r.distanceUnit
        : DEFAULT_USER_SETTINGS.distanceUnit,
    ecoMode:
      typeof r.ecoMode === 'boolean' ? r.ecoMode : DEFAULT_USER_SETTINGS.ecoMode,
    showTraffic:
      typeof r.showTraffic === 'boolean' ? r.showTraffic : DEFAULT_USER_SETTINGS.showTraffic,
    customIntentTags: customTags,
  };
}

function normalizeActiveFlight(raw: unknown): ActiveFlightState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!r.plan || typeof r.plan !== 'object') return null;
  const plan = r.plan as Record<string, unknown>;
  if (
    typeof plan.originIata !== 'string' ||
    typeof plan.destinationIata !== 'string' ||
    typeof plan.aircraftId !== 'string' ||
    !isValidNumber(r.startedAt) ||
    !isValidNumber(r.totalDurationMs) ||
    (r.status !== 'running' && r.status !== 'paused' && r.status !== 'arrived')
  ) {
    return null;
  }

  const gate = normalizeGate(plan.gate);
  const registration = normalizeGate(plan.registration);
  const cleanPlan: ActiveFlightState['plan'] = {
    originIata: plan.originIata.trim().toUpperCase(),
    destinationIata: plan.destinationIata.trim().toUpperCase(),
    aircraftId: plan.aircraftId.trim(),
    durationMin: isValidNumber(plan.durationMin) ? Math.max(1, plan.durationMin) : 25,
    seat: typeof plan.seat === 'string' && plan.seat.trim() ? plan.seat.trim().toUpperCase() : '12A',
    ...(gate ? { gate } : {}),
    ...(registration ? { registration } : {}),
    intentTag:
      typeof plan.intentTag === 'string' && plan.intentTag.trim()
        ? plan.intentTag.trim()
        : 'Deep Work',
    flightNumber:
      typeof plan.flightNumber === 'string' && plan.flightNumber.trim()
        ? plan.flightNumber.trim()
        : 'FF 000',
    ...(typeof plan.notes === 'string' ? { notes: plan.notes } : {}),
  };

  return {
    plan: cleanPlan,
    startedAt: r.startedAt,
    pausedAt: isValidNumber(r.pausedAt) ? r.pausedAt : null,
    pausedAccumulatedMs: isValidNumber(r.pausedAccumulatedMs)
      ? Math.max(0, r.pausedAccumulatedMs)
      : 0,
    totalDurationMs: r.totalDurationMs,
    status: r.status,
  };
}

async function idbGetKv<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_KV, 'readonly');
      const store = tx.objectStore(STORE_KV);
      const req = store.get(key);
      req.onsuccess = () => {
        const result = req.result as { key: string; value: T } | undefined;
        resolve(result?.value);
      };
      req.onerror = () => reject(req.error);
    } catch (err) {
      reject(err);
    }
  });
}

async function idbPutKv<T>(db: IDBDatabase, key: string, value: T): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const store = tx.objectStore(STORE_KV);
      store.put({ key, value });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    } catch (err) {
      reject(err);
    }
  });
}

async function idbDeleteKv(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const store = tx.objectStore(STORE_KV);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    } catch (err) {
      reject(err);
    }
  });
}

export async function loadSessions(): Promise<FlightSession[]> {
  const db = await openDatabase();
  if (db) {
    try {
      const sessions = await new Promise<FlightSession[]>((resolve, reject) => {
        const tx = db.transaction(STORE_SESSIONS, 'readonly');
        const store = tx.objectStore(STORE_SESSIONS);
        const req = store.getAll();
        req.onsuccess = () => {
          const list = Array.isArray(req.result) ? req.result : [];
          const normalized = list
            .map(normalizeSession)
            .filter((s): s is FlightSession => s !== null);
          resolve(normalized);
        };
        req.onerror = () => reject(req.error);
      });
      return sortSessionsNewestFirst(sessions);
    } catch {
      // Fallback to localStorage below
    }
  }

  const fallback = readLocalJson<unknown[]>(LS_SESSIONS);
  if (!Array.isArray(fallback)) return [];
  const normalized = fallback
    .map(normalizeSession)
    .filter((s): s is FlightSession => s !== null);
  return sortSessionsNewestFirst(normalized);
}

export async function saveSession(session: FlightSession): Promise<void> {
  const clean = normalizeSession(session);
  if (!clean) {
    throw new Error('Invalid flight session payload');
  }

  const db = await openDatabase();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        tx.objectStore(STORE_SESSIONS).put(clean);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return;
    } catch {
      // Fallback to localStorage below
    }
  }

  const existing = readLocalJson<unknown[]>(LS_SESSIONS);
  const list = Array.isArray(existing)
    ? existing.map(normalizeSession).filter((s): s is FlightSession => s !== null)
    : [];
  const map = new Map<string, FlightSession>();
  for (const item of list) map.set(item.id, item);
  map.set(clean.id, clean);
  writeLocalJson(LS_SESSIONS, sortSessionsNewestFirst(Array.from(map.values())));
}

export async function deleteSession(id: string): Promise<void> {
  if (!id.trim()) return;
  const db = await openDatabase();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        tx.objectStore(STORE_SESSIONS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return;
    } catch {
      // Fallback to localStorage below
    }
  }

  const existing = readLocalJson<unknown[]>(LS_SESSIONS);
  if (!Array.isArray(existing)) return;
  const filtered = existing
    .map(normalizeSession)
    .filter((s): s is FlightSession => s !== null && s.id !== id);
  writeLocalJson(LS_SESSIONS, sortSessionsNewestFirst(filtered));
}

export async function loadSettings(): Promise<UserSettings> {
  const db = await openDatabase();
  if (db) {
    try {
      const value = await idbGetKv<unknown>(db, KEY_SETTINGS);
      if (value !== undefined) {
        return mergeSettings(value);
      }
    } catch {
      // Fallback to localStorage below
    }
  }

  const fallback = readLocalJson<unknown>(LS_SETTINGS);
  return mergeSettings(fallback);
}

export async function saveSettings(settings: UserSettings): Promise<void> {
  const clean = mergeSettings(settings);
  const db = await openDatabase();
  if (db) {
    try {
      await idbPutKv(db, KEY_SETTINGS, clean);
      return;
    } catch {
      // Fallback to localStorage below
    }
  }
  writeLocalJson(LS_SETTINGS, clean);
}

export async function loadActiveFlight(): Promise<ActiveFlightState | null> {
  const db = await openDatabase();
  if (db) {
    try {
      const value = await idbGetKv<unknown>(db, KEY_ACTIVE_FLIGHT);
      if (value === undefined || value === null) return null;
      return normalizeActiveFlight(value);
    } catch {
      // Fallback to localStorage below
    }
  }

  const fallback = readLocalJson<unknown>(LS_ACTIVE_FLIGHT);
  return normalizeActiveFlight(fallback);
}

export async function saveActiveFlight(state: ActiveFlightState | null): Promise<void> {
  const clean = state === null ? null : normalizeActiveFlight(state);
  const db = await openDatabase();
  if (db) {
    try {
      if (clean === null) {
        await idbDeleteKv(db, KEY_ACTIVE_FLIGHT);
      } else {
        await idbPutKv(db, KEY_ACTIVE_FLIGHT, clean);
      }
      return;
    } catch {
      // Fallback to localStorage below
    }
  }

  writeLocalJson(LS_ACTIVE_FLIGHT, clean);
}

export async function exportBackupJson(): Promise<string> {
  const [sessions, settings] = await Promise.all([loadSessions(), loadSettings()]);
  const payload = {
    app: 'FlightFocus',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    sessions,
  };
  return JSON.stringify(payload, null, 2);
}

export async function importBackupJson(
  rawJson: string,
): Promise<{ imported: number; total: number }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Backup file is not valid JSON.');
  }

  let candidateSessions: unknown[] = [];
  if (Array.isArray(parsed)) {
    candidateSessions = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (!Array.isArray(obj.sessions)) {
      throw new Error('Backup JSON must contain a "sessions" array.');
    }
    candidateSessions = obj.sessions;
  } else {
    throw new Error('Unsupported backup JSON format.');
  }

  const existingSessions = await loadSessions();
  const existingIds = new Set(existingSessions.map((s) => s.id));

  let imported = 0;
  const toPersist: FlightSession[] = [];
  const seenImportIds = new Set<string>();

  for (const item of candidateSessions) {
    const valid = normalizeSession(item);
    if (!valid) continue;
    if (existingIds.has(valid.id) || seenImportIds.has(valid.id)) continue;
    seenImportIds.add(valid.id);
    toPersist.push(valid);
    imported++;
  }

  if (toPersist.length > 0) {
    const db = await openDatabase();
    let storedInIdb = false;
    if (db) {
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_SESSIONS, 'readwrite');
          const store = tx.objectStore(STORE_SESSIONS);
          for (const session of toPersist) {
            store.put(session);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        storedInIdb = true;
      } catch {
        storedInIdb = false;
      }
    }

    if (!storedInIdb) {
      const merged = sortSessionsNewestFirst([...existingSessions, ...toPersist]);
      writeLocalJson(LS_SESSIONS, merged);
    }
  }

  return {
    imported,
    total: existingSessions.length + imported,
  };
}
