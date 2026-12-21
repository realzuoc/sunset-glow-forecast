import type {
  EventForecast,
  FullForecastBundle,
  LocationPoint,
  WeatherModel,
} from '../engine/types.ts';
import { haversineDistanceKm } from './japanCities.ts';
import { getActiveSlotStartMs, getNextRefreshTimestampMs } from './refreshSchedule.ts';
import { computeIanaUtcOffsetSeconds, prepareForecastEvents } from './snapshotService.ts';

export const LIVE_CACHE_RADIUS_KM = 10;
const NAMESPACE = 'rosysky:forecast:';
const PREFIX = `${NAMESPACE}v4:`;
const STORE = 'forecasts';

// A single record can hold both models. Keep the coordinates in the key so
// nearest-neighbor searches never deserialize the whole atmospheric archive.
function slotPrefix(nowMs: number): string {
  return PREFIX + new Date(getActiveSlotStartMs(nowMs)).toISOString() + ':';
}

function keyFor(bundle: FullForecastBundle): string {
  const { lat, lon } = bundle.location;
  const models = bundle.alternateModelEvents?.length ? 'ecmwf,gfs' : bundle.activeModel;
  return slotPrefix(bundle.generatedAtMs) + [lat, lon, models].join(',');
}

// Use memory only when persistence fails. Always consult durable storage so
// another tab's latest forecasts are visible without reloading this page.
const transient = new Map<string, FullForecastBundle>();
let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('rosysky-forecasts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error('Forecast database is blocked'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
  });
}

async function stored<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  let connection: IDBDatabase | undefined;
  try {
    if (typeof indexedDB === 'undefined') return;
    const db = await openDatabase();
    connection = db;
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = operation(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {
    // A disabled or quota-limited database should never break a live forecast.
    connection?.close();
    database = undefined;
    return;
  }
}

function storageKeys(storage: Storage | undefined): string[] {
  const keys: string[] = [];
  if (storage) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(NAMESPACE)) keys.push(key);
    }
  }
  return keys;
}

function fallbackKeys(prefix: string): string[] {
  for (const key of transient.keys()) {
    if (key < prefix) transient.delete(key);
  }
  try {
    const keys = storageKeys(globalThis.localStorage);
    for (const key of keys) {
      if (key < prefix) localStorage.removeItem(key);
    }
    return keys.filter((key) => key.startsWith(prefix));
  } catch {
    return [];
  }
}

function compact(events: EventForecast[]): EventForecast[] {
  // Rebuild the large, deterministic grids from the stored atmospheric columns.
  return events.map((event) => ({
    ...event,
    crossSection: {
      distancesKm: [], altitudesKm: [], rhGrid: [], cloudGrid: [],
      tempGrid: [], extinctionGrid: [], terrainKm: [],
    },
  }));
}

export async function writeForecastCache(bundle: FullForecastBundle): Promise<void> {
  const now = Date.now();
  const start = getActiveSlotStartMs(now);
  // Never move the cache origin by saving a nearby hit, or carry a late
  // response from a previous slot forward into the next one.
  if (
    (bundle.source !== 'live' && bundle.source !== 'live_lite') ||
    !(bundle.generatedAtMs >= start && bundle.generatedAtMs <= now)
  ) return;

  const prefix = slotPrefix(now);
  const key = keyFor(bundle);
  const value = {
    ...bundle,
    events: compact(bundle.events),
    alternateModelEvents: bundle.alternateModelEvents && compact(bundle.alternateModelEvents),
  };
  const { lat, lon } = bundle.location;
  const superseded = value.alternateModelEvents?.length
    ? ['gfs', 'ecmwf'].map((model) => prefix + [lat, lon, model].join(','))
    : [];
  const saved = await stored('readwrite', (store) => {
    store.delete(IDBKeyRange.upperBound(prefix, true));
    for (const old of superseded) store.delete(old);
    return store.put(value, key);
  });

  fallbackKeys(prefix);
  if (!saved) {
    try {
      // Never clear other locations to make room for a new forecast.
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      transient.set(key, value);
      return;
    }
  }
  transient.delete(key);
  for (const old of superseded) {
    transient.delete(old);
    try {
      localStorage.removeItem(old);
    } catch {
      // Browser storage is optional.
    }
  }
}

export async function readForecastCache(
  location: LocationPoint,
  activeModel: WeatherModel,
  requireAlternate: boolean,
): Promise<FullForecastBundle | null> {
  const prefix = slotPrefix(Date.now());
  const persisted = await stored('readonly', (store) =>
    store.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')),
  );
  const keys = new Set([...(persisted ?? []), ...fallbackKeys(prefix), ...transient.keys()]);
  const candidates = [];
  for (const key of keys) {
    if (typeof key !== 'string' || !key.startsWith(prefix)) continue;
    const [lat, lon, ...models] = key.slice(prefix.length).split(',');
    if (!models.includes(activeModel) || (requireAlternate && models.length < 2)) continue;
    const km = haversineDistanceKm(location.lat, location.lon, Number(lat), Number(lon));
    if (km <= LIVE_CACHE_RADIUS_KM) candidates.push({ key, km, models: models.length });
  }
  candidates.sort((a, b) => a.km - b.km || b.models - a.models);

  for (const { key, km } of candidates) {
    try {
      const record = transient.get(key) ?? (persisted?.includes(key)
        ? await stored('readonly', (store) => store.get(key))
        : undefined);
      const bundle: FullForecastBundle | undefined = record ??
        JSON.parse(localStorage.getItem(key) ?? 'null');
      const now = Date.now();
      if (!bundle || bundle.generatedAtMs > now || keyFor(bundle) !== key ||
          slotPrefix(now) !== prefix) continue;

      const timezone = location.timezone || bundle.timezone;
      const offset = computeIanaUtcOffsetSeconds(timezone, now) ?? bundle.utcOffsetSeconds;
      const adapt = km > 0 || offset !== bundle.utcOffsetSeconds;
      const prepare = (list: EventForecast[]) =>
        prepareForecastEvents(list, location, timezone, offset, adapt, now);
      const swap = activeModel !== bundle.activeModel;
      const main = swap ? bundle.alternateModelEvents : bundle.events;
      const alt = swap ? bundle.events : bundle.alternateModelEvents;
      if (main?.[0]?.model !== activeModel) continue;
      const events = prepare(main);
      const alternateModelEvents = alt && prepare(alt);
      if (events.length !== 6 || (requireAlternate && alternateModelEvents?.length !== 6)) continue;

      return {
        ...bundle,
        location: {
          ...location,
          timezone,
          elevationM: location.elevationM ?? bundle.location.elevationM,
        },
        timezone,
        utcOffsetSeconds: offset,
        activeModel,
        events,
        alternateModelEvents,
        source: 'cached_live',
        nextScheduledUpdateMs: getNextRefreshTimestampMs(now),
      };
    } catch {
      // A corrupt or evicted record should not hide other nearby hits.
    }
  }
  return null;
}

export async function clearLocalForecastCache(): Promise<void> {
  transient.clear();
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = globalThis[name];
      for (const key of storageKeys(storage)) storage.removeItem(key);
    } catch {
      // Access to either storage can be blocked independently.
    }
  }
  await stored('readwrite', (store) => store.clear());
}
