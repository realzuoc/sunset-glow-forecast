import { describe, expect, it } from 'vitest';
import {
  getActiveRefreshSlot,
  getActiveSlotStartMs,
  getNextRefreshTimestampMs,
  getSlotEpochKey,
  JST_OFFSET_MS,
} from '../refreshSchedule.ts';

describe('JST refresh schedule', () => {
  const midnightJst = Date.UTC(2026, 0, 1) - JST_OFFSET_MS;

  it('starts the daily schedule and cache epoch at midnight JST', () => {
    expect(getActiveRefreshSlot(midnightJst).id).toBe('midnight');
    expect(getActiveSlotStartMs(midnightJst)).toBe(midnightJst);
    expect(getSlotEpochKey(midnightJst)).toBe('2026-01-01:midnight');
    expect(getNextRefreshTimestampMs(midnightJst)).toBe(
      midnightJst + 4.5 * 60 * 60 * 1000,
    );
  });

  it('keeps the previous sunset slot active until midnight JST', () => {
    expect(getActiveRefreshSlot(midnightJst - 1).id).toBe('before_sunset');
    expect(getNextRefreshTimestampMs(midnightJst - 1)).toBe(midnightJst);
    expect(getSlotEpochKey(midnightJst - 1)).toBe('2025-12-31:before_sunset');
  });
});
