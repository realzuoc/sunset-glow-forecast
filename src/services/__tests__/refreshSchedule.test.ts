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

  it.each([
    [0, 'midnight', 270],
    [270, 'before_sunrise', 540],
    [540, 'morning', 810],
    [810, 'afternoon', 930],
    [930, 'before_sunset', 1440],
  ] as const)('changes the dated cache window exactly at JST minute %i', (minute, id, end) => {
    const startMs = midnightJst + minute * 60_000;
    const endMs = midnightJst + end * 60_000;
    expect(getActiveRefreshSlot(startMs).id).toBe(id);
    expect(getActiveSlotStartMs(startMs)).toBe(startMs);
    expect(getNextRefreshTimestampMs(startMs)).toBe(endMs);
    expect(getSlotEpochKey(endMs - 1)).toBe(getSlotEpochKey(startMs));
    expect(getSlotEpochKey(endMs)).not.toBe(getSlotEpochKey(startMs));
  });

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
