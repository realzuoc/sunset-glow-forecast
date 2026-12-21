import { appendFileSync } from 'node:fs';
import { getSlotEpochKey } from '../src/services/refreshSchedule.ts';
import { hasFreshCoverage, readPublishedJson } from './snapshot-state.ts';

let shouldRun = true;
if (!process.argv.includes('--force')) {
  try {
    const manifest = await readPublishedJson('');
    shouldRun = !hasFreshCoverage(manifest, Date.now());
  } catch (error) {
    // The generator checks the actual published city files before fetching weather.
    console.warn(`[freshness] Manifest unavailable: ${String(error)}`);
  }
}
console.log(`[freshness] slot=${getSlotEpochKey()} should_run=${shouldRun}`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `should_run=${shouldRun}\n`);
}
