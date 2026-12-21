import { getActiveSlotStartMs, getNextRefreshTimestampMs } from './refreshSchedule.ts';
import { computeIanaUtcOffsetSeconds } from './snapshotService.ts';

const DAY_MS = 86_400_000;

/**
 * The snapshot schedule follows JST, but a city's calendar follows its own
 * timezone. In particular, midnight in China falls inside the first JST slot.
 */
function forecastWindow(now: number, timezone: string | undefined, offset: number) {
  const offsetAt = (ms: number) => 1000 * (
    (timezone ? computeIanaUtcOffsetSeconds(timezone, ms) : null) ?? offset
  );
  const offsetMs = offsetAt(now);
  const day = Math.floor((now + offsetMs) / DAY_MS);
  const tomorrow = (day + 1) * DAY_MS;
  const estimate = tomorrow - offsetMs;
  // An intervening DST change can shorten or lengthen a local day.
  const corrected = tomorrow - offsetAt(estimate);
  const midnight = corrected + offsetAt(corrected) >= tomorrow ? corrected : estimate;
  return {
    day,
    slot: getActiveSlotStartMs(now),
    endsAt: Math.min(midnight, getNextRefreshTimestampMs(now)),
  };
}

/** Pause background work and catch up once on return, even after several slots. */
export function watchForecastWindow(
  timezone: string | undefined,
  utcOffsetSeconds: number,
  onChange: (nowMs: number, dateChanged: boolean) => void,
): () => void {
  let current = forecastWindow(Date.now(), timezone, utcOffsetSeconds);
  let timer: ReturnType<typeof setTimeout>;

  const sync = () => {
    clearTimeout(timer);
    if (document.hidden) return;
    const now = Date.now();
    const next = forecastWindow(now, timezone, utcOffsetSeconds);
    const dateChanged = current.day !== next.day;
    const slotChanged = current.slot !== next.slot;
    current = next;
    if (dateChanged || slotChanged) onChange(now, dateChanged);
    timer = setTimeout(sync, Math.max(1, next.endsAt - now));
  };

  sync();
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pageshow', sync);
  window.addEventListener('focus', sync);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('pageshow', sync);
    window.removeEventListener('focus', sync);
  };
}
