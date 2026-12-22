import type {
  EventForecast,
  FullForecastBundle,
  LocationPoint,
  PublicAccessPolicy,
  WeatherModel,
} from '../engine/types.ts';
import { getNextRefreshTimestampMs } from './refreshSchedule.ts';
import {
  computeIanaUtcOffsetSeconds,
  prepareForecastEvents,
} from './snapshotService.ts';

/**
 * Deployed Cloud Run origin used when the frontend runs on GitHub Pages.
 * Updated automatically after deploying rosysky-observatory to Cloud Run.
 */
export const CLOUD_RUN_API_ORIGIN = 'https://rosysky-observatory-ayoptqacwq-el.a.run.app';

const SHARED_CACHE_TIMEOUT_MS = 4_500;
const SERVER_LIVE_TIMEOUT_MS = 25_000;
const POLICY_TIMEOUT_MS = 4_000;

export class ServerPolicyBlockError extends Error {
  readonly status: number;
  readonly reason: 'disabled' | 'cooldown' | 'quota';
  readonly retryAfterSec: number;
  readonly usedLastHour: number;
  readonly hourlyLimit: number;

  constructor(
    status: number,
    message: string,
    reason: 'disabled' | 'cooldown' | 'quota',
    retryAfterSec: number,
    usedLastHour: number,
    hourlyLimit: number,
  ) {
    super(message);
    this.name = 'ServerPolicyBlockError';
    this.status = status;
    this.reason = reason;
    this.retryAfterSec = retryAfterSec;
    this.usedLastHour = usedLastHour;
    this.hourlyLimit = hourlyLimit;
  }
}

export class SharedServerUnavailableError extends Error {
  readonly status: number;

  constructor(message: string, status = 503) {
    super(message);
    this.name = 'SharedServerUnavailableError';
    this.status = status;
  }
}

/**
 * Returns the base origin for shared-cache / policy HTTP calls, or `null`
 * outside browser runtimes (keeping Node/Vitest tests isolated from network).
 */
export function getSharedApiBase(): string | null {
  if (typeof window === 'undefined' || !window.location?.protocol) {
    return null;
  }
  if (window.location.hostname.endsWith('github.io')) {
    return CLOUD_RUN_API_ORIGIN || null;
  }
  return '';
}

interface SharedCacheHitResponse {
  hit?: boolean;
  bundle?: FullForecastBundle;
}

function adaptServerBundle(
  bundle: FullForecastBundle,
  location: LocationPoint,
  activeModel: WeatherModel,
  requireAlternate: boolean,
  sourceOverride?: FullForecastBundle['source'],
): FullForecastBundle | null {
  const now = Date.now();
  if (!Array.isArray(bundle.events) || bundle.events.length === 0) return null;

  const timezone = location.timezone || bundle.timezone;
  const offset =
    computeIanaUtcOffsetSeconds(timezone, now) ?? bundle.utcOffsetSeconds;
  const distChanged =
    Math.abs(bundle.location.lat - location.lat) > 0.0001 ||
    Math.abs(bundle.location.lon - location.lon) > 0.0001;
  const adapt = distChanged || offset !== bundle.utcOffsetSeconds;

  const prepare = (list: EventForecast[]) =>
    prepareForecastEvents(list, location, timezone, offset, adapt, now);

  const swap = activeModel !== bundle.activeModel;
  const rawMain = swap ? bundle.alternateModelEvents : bundle.events;
  const rawAlt = swap ? bundle.events : bundle.alternateModelEvents;
  if (!rawMain || rawMain[0]?.model !== activeModel) return null;

  const events = prepare(rawMain);
  const alternateModelEvents = rawAlt ? prepare(rawAlt) : undefined;
  if (events.length !== 6) return null;
  if (requireAlternate && (!alternateModelEvents || alternateModelEvents.length !== 6)) {
    return null;
  }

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
    source: sourceOverride ?? bundle.source,
    nextScheduledUpdateMs: getNextRefreshTimestampMs(now),
  };
}

async function getOptionalAuthHeaders(): Promise<Record<string, string>> {
  try {
    const mod = await import('../firebase.ts');
    const user = mod.auth.currentUser;
    if (!user) return {};
    const token = await user.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

/**
 * Queries the read-only cross-user shared forecast cache for the current JST
 * slot (within 12 km of the requested coordinates). Returns `null` on miss/error.
 */
export async function fetchSharedForecastCache(
  location: LocationPoint,
  activeModel: WeatherModel,
  requireAlternate: boolean,
): Promise<FullForecastBundle | null> {
  const base = getSharedApiBase();
  if (base === null || typeof fetch !== 'function') return null;

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), SHARED_CACHE_TIMEOUT_MS);

  try {
    const params = new URLSearchParams({
      lat: location.lat.toFixed(4),
      lon: location.lon.toFixed(4),
      model: activeModel,
      dual: requireAlternate ? '1' : '0',
    });
    const res = await fetch(`${base}/api/cache/forecast?${params.toString()}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) return null;

    const data = (await res.json()) as SharedCacheHitResponse;
    if (!data?.hit || !data.bundle) return null;
    return adaptServerBundle(
      data.bundle,
      location,
      activeModel,
      requireAlternate,
      'cached_live',
    );
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Requests a server-fetched live forecast so only the trusted backend fetches
 * Open-Meteo, validates the bundle, populates the shared slot cache, and enforces
 * rate-limit policy. Throws `ServerPolicyBlockError` on HTTP 403/429 and
 * `SharedServerUnavailableError` on other server/network failures when a shared
 * backend is configured so callers never bypass server policy with direct fetches.
 */
export async function fetchLiveViaSharedServer(
  location: LocationPoint,
  activeModel: WeatherModel,
  lightweight: boolean,
  dual: boolean,
  forceLive: boolean,
): Promise<FullForecastBundle | null> {
  const base = getSharedApiBase();
  if (base === null || typeof fetch !== 'function') return null;

  const authHeaders = await getOptionalAuthHeaders();
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), SERVER_LIVE_TIMEOUT_MS);

  try {
    const params = new URLSearchParams({
      lat: location.lat.toFixed(4),
      lon: location.lon.toFixed(4),
      model: activeModel,
      lite: lightweight ? '1' : '0',
      dual: dual ? '1' : '0',
      force: forceLive ? '1' : '0',
    });
    if (location.name) params.set('name', location.name.slice(0, 80));
    if (location.nameZh) params.set('nameZh', location.nameZh.slice(0, 80));
    if (location.country) params.set('country', location.country.slice(0, 60));

    const res = await fetch(`${base}/api/forecast?${params.toString()}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json', ...authHeaders },
      cache: 'no-store',
    });

    if (res.status === 403 || res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        reason?: string;
        retryAfterSec?: number;
        usedLastHour?: number;
        hourlyLimit?: number;
      };
      const reason =
        body.reason === 'disabled' || body.reason === 'cooldown' || body.reason === 'quota'
          ? body.reason
          : res.status === 403
            ? 'disabled'
            : 'quota';
      throw new ServerPolicyBlockError(
        res.status,
        body.error || 'Public live API rate limit active',
        reason,
        typeof body.retryAfterSec === 'number' ? body.retryAfterSec : 20,
        typeof body.usedLastHour === 'number' ? body.usedLastHour : 0,
        typeof body.hourlyLimit === 'number' ? body.hourlyLimit : 10,
      );
    }

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new SharedServerUnavailableError(
        body.error || 'Shared forecast service unavailable',
        res.status,
      );
    }

    const data = (await res.json()) as {
      hit?: boolean;
      bundle?: FullForecastBundle;
    };
    if (!data?.bundle) {
      throw new SharedServerUnavailableError('Incomplete shared forecast payload', 502);
    }
    const adapted = adaptServerBundle(
      data.bundle,
      location,
      activeModel,
      dual,
      data.hit ? 'cached_live' : data.bundle.source,
    );
    if (!adapted) {
      throw new SharedServerUnavailableError('Incomplete shared forecast payload', 502);
    }
    return adapted;
  } catch (err) {
    if (err instanceof ServerPolicyBlockError || err instanceof SharedServerUnavailableError) {
      throw err;
    }
    throw new SharedServerUnavailableError(
      'Shared forecast service is temporarily unreachable. Please retry shortly.',
      503,
    );
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Fetches the site owner's published access policy (read-only public view).
 */
export async function fetchPublishedAccessPolicy(): Promise<Partial<PublicAccessPolicy> | null> {
  const base = getSharedApiBase();
  if (base === null || typeof fetch !== 'function') return null;

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), POLICY_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/api/policy`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as Partial<PublicAccessPolicy>;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}
