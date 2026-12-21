import type { LocationPoint } from '../engine/types.ts';
import { PRELOADED_CITIES } from './japanCities.ts';

/**
 * Default Windy Map Forecast API key for the atmospheric map layer.
 * Users may override this in application settings with their own key.
 */
export const DEFAULT_WINDY_API_KEY = 'cPQgKfUHh5uxGmHguCkE11w0DzfS8vgP';

// Keep the quick-select bar and scheduled catalog identical. Tokyo is the default.
export const PRESET_LOCATIONS: LocationPoint[] = PRELOADED_CITIES;
