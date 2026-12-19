/**
 * CI freshness gate for the scheduled snapshot workflow.
 *
 * Fetches the live manifest and decides whether a refresh is needed for the
 * currently active JST slot. Writes `should_run=true|false` to $GITHUB_OUTPUT.
 *
 * Usage: node scripts/check-freshness.ts [--force]
 */
import { appendFileSync } from 'node:fs';
import {
  getActiveRefreshSlot,
  getActiveSlotStartMs,
} from '../src/services/refreshSchedule.ts';

const MANIFEST_URL =
  process.env.MANIFEST_URL ??
  'https://realzuoc.github.io/sunset-glow-forecast/data/manifest.json';

function emit(shouldRun: boolean, reason: string): void {
  console.log(`[freshness] should_run=${shouldRun} — ${reason}`);
  const outFile = process.env.GITHUB_OUTPUT;
  if (outFile) {
    appendFileSync(outFile, `should_run=${shouldRun}\n`);
  }
}

async function main(): Promise<void> {
  const nowMs = Date.now();
  const slot = getActiveRefreshSlot(nowMs);
  const slotStartMs = getActiveSlotStartMs(nowMs);
  console.log(
    `[freshness] now=${new Date(nowMs).toISOString()} activeSlot=${slot.id} slotStart=${new Date(slotStartMs).toISOString()}`,
  );

  if (process.argv.includes('--force')) {
    emit(true, 'forced (manual dispatch or push)');
    return;
  }

  let manifest: { generatedAtMs?: unknown; slotId?: unknown };
  try {
    const res = await fetch(`${MANIFEST_URL}?t=${nowMs}`, {
      headers: { 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      emit(true, `manifest HTTP ${res.status}`);
      return;
    }
    manifest = (await res.json()) as typeof manifest;
  } catch (err) {
    emit(true, `manifest fetch failed: ${String(err)}`);
    return;
  }

  const generatedAtMs =
    typeof manifest.generatedAtMs === 'number' ? manifest.generatedAtMs : 0;
  const generatedIso = generatedAtMs ? new Date(generatedAtMs).toISOString() : 'n/a';

  if (manifest.slotId === slot.id && generatedAtMs >= slotStartMs) {
    emit(false, `live data already fresh (slot ${slot.id}, generated ${generatedIso})`);
    return;
  }
  emit(
    true,
    `live data stale (manifest slot ${String(manifest.slotId)}, generated ${generatedIso})`,
  );
}

await main();
