import type { Locale, RefreshSlotId } from '../engine/types.ts';

export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export interface RefreshSlotSpec {
  readonly id: RefreshSlotId;
  readonly jstHour: number;
  readonly jstMinute: number;
  readonly jstTimeStr: string;
  readonly labelEn: string;
  readonly labelZh: string;
}

/**
 * Five daily JST (UTC+9) fixed forecast refresh slots timed around Japanese
 * NWP cycles and sunrise/sunset photography windows.
 */
export const REFRESH_SLOTS_JST: readonly RefreshSlotSpec[] = [
  {
    id: 'late_night',
    jstHour: 1,
    jstMinute: 0,
    jstTimeStr: '01:00 JST',
    labelEn: 'Late Night (01:00 JST)',
    labelZh: '深夜刷新 (01:00 JST)',
  },
  {
    id: 'before_sunrise',
    jstHour: 4,
    jstMinute: 30,
    jstTimeStr: '04:30 JST',
    labelEn: 'Before Sunrise (04:30 JST)',
    labelZh: '日出前刷新 (04:30 JST)',
  },
  {
    id: 'morning',
    jstHour: 9,
    jstMinute: 0,
    jstTimeStr: '09:00 JST',
    labelEn: 'Morning (09:00 JST)',
    labelZh: '上午刷新 (09:00 JST)',
  },
  {
    id: 'afternoon',
    jstHour: 13,
    jstMinute: 30,
    jstTimeStr: '13:30 JST',
    labelEn: 'Afternoon (13:30 JST)',
    labelZh: '午后刷新 (13:30 JST)',
  },
  {
    id: 'before_sunset',
    jstHour: 15,
    jstMinute: 30,
    jstTimeStr: '15:30 JST',
    labelEn: 'Before Sunset (15:30 JST)',
    labelZh: '日落前刷新 (15:30 JST)',
  },
] as const;

export const REFRESH_SCHEDULE_JST_STRINGS: readonly string[] =
  REFRESH_SLOTS_JST.map((slot) => slot.jstTimeStr);

function toJstCalendarParts(utcMs: number): {
  year: number;
  month: number; // 0-indexed
  day: number;
  hour: number;
  minute: number;
} {
  const d = new Date(utcMs + JST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

function formatJstDateISO(utcMs: number): string {
  const d = new Date(utcMs + JST_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function slotToUtcMs(
  jstYear: number,
  jstMonthZeroIndexed: number,
  jstDay: number,
  slot: RefreshSlotSpec,
): number {
  return (
    Date.UTC(jstYear, jstMonthZeroIndexed, jstDay, slot.jstHour, slot.jstMinute) -
    JST_OFFSET_MS
  );
}

/**
 * Returns the active (most recently elapsed) JST refresh slot for `nowMs`.
 * Between 00:00 JST and 00:59 JST, the active slot is the previous day's
 * `before_sunset` (15:30 JST) window.
 */
export function getActiveRefreshSlot(nowMs = Date.now()): RefreshSlotSpec {
  const { year, month, day } = toJstCalendarParts(nowMs);

  let activeSlot: RefreshSlotSpec | null = null;
  for (const slot of REFRESH_SLOTS_JST) {
    if (slotToUtcMs(year, month, day, slot) <= nowMs) {
      activeSlot = slot;
    }
  }

  return activeSlot ?? REFRESH_SLOTS_JST[REFRESH_SLOTS_JST.length - 1];
}

/**
 * Returns the UTC epoch timestamp (ms) at which the active slot began.
 * Between 00:00 JST and 00:59 JST this is the previous JST day's
 * `before_sunset` (15:30 JST) slot.
 */
export function getActiveSlotStartMs(nowMs = Date.now()): number {
  const { year, month, day } = toJstCalendarParts(nowMs);
  let startMs: number | null = null;
  for (const slot of REFRESH_SLOTS_JST) {
    const candidateMs = slotToUtcMs(year, month, day, slot);
    if (candidateMs <= nowMs) {
      startMs = candidateMs;
    }
  }
  return (
    startMs ??
    slotToUtcMs(year, month, day - 1, REFRESH_SLOTS_JST[REFRESH_SLOTS_JST.length - 1])
  );
}

/**
 * Returns the UTC epoch timestamp (ms) of the next scheduled JST refresh slot
 * strictly after `nowMs`.
 */
export function getNextRefreshTimestampMs(nowMs = Date.now()): number {
  const { year, month, day } = toJstCalendarParts(nowMs);

  for (const slot of REFRESH_SLOTS_JST) {
    const candidateMs = slotToUtcMs(year, month, day, slot);
    if (candidateMs > nowMs) {
      return candidateMs;
    }
  }

  // All of today's JST slots have passed; next refresh is tomorrow's first slot (01:00 JST).
  return slotToUtcMs(year, month, day + 1, REFRESH_SLOTS_JST[0]);
}

/**
 * Returns a deterministic slot-aligned epoch key such as `"2026-12-19:before_sunset"`
 * used to align client live-forecast caching with the 5x daily JST refresh cadence.
 * Between 00:00 JST and 00:59 JST, uses the previous JST date's `before_sunset` key
 * so caches do not prematurely bust at midnight before the 01:00 JST slot.
 */
export function getSlotEpochKey(nowMs = Date.now()): string {
  const { year, month, day } = toJstCalendarParts(nowMs);
  const firstSlotMs = slotToUtcMs(year, month, day, REFRESH_SLOTS_JST[0]);

  if (nowMs < firstSlotMs) {
    const prevDateISO = formatJstDateISO(nowMs - 86_400_000);
    const lastSlot = REFRESH_SLOTS_JST[REFRESH_SLOTS_JST.length - 1];
    return `${prevDateISO}:${lastSlot.id}`;
  }

  const slot = getActiveRefreshSlot(nowMs);
  const todayISO = formatJstDateISO(nowMs);
  return `${todayISO}:${slot.id}`;
}

/**
 * Formats a `RefreshSlotId` into its localized English or Chinese label.
 */
export function formatRefreshSlotLabel(
  slotId: RefreshSlotId,
  locale: Locale,
): string {
  const spec = REFRESH_SLOTS_JST.find((slot) => slot.id === slotId);
  if (!spec) {
    return slotId;
  }
  return locale === 'zh' ? spec.labelZh : spec.labelEn;
}
