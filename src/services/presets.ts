import type { LocationPoint } from '../engine/types.ts';
import { getPreloadedCityBySlug, PRELOADED_CITIES } from './japanCities.ts';

/**
 * Default Windy Map Forecast API key for the atmospheric map layer.
 * Users may override this in application settings with their own key.
 */
export const DEFAULT_WINDY_API_KEY = 'cPQgKfUHh5uxGmHguCkE11w0DzfS8vgP';

const PRESET_SLUGS = [
  'tokyo',
  'yokohama',
  'kamakura',
  'kawaguchiko',
  'osaka',
  'fukuoka',
  'sapporo',
  'shanghai',
  'beijing',
  'guangzhou',
  'nanchang',
] as const;

/**
 * Quick-select presets for the selected major cities in Japan and China,
 * pulled directly from the preloaded catalog (Tokyo at index 0 is the default).
 */
export const PRESET_LOCATIONS: LocationPoint[] = PRESET_SLUGS.map((slug) => {
  const match = getPreloadedCityBySlug(slug);
  if (!match) {
    return PRELOADED_CITIES[0];
  }
  return {
    ...match,
    isPreloaded: true,
  };
});
