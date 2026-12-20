import { describe, expect, it } from 'vitest';
import {
  PRELOADED_CITIES,
  getPreloadedCityBySlug,
  searchPreloadedCatalog,
} from '../japanCities.ts';
import { PRESET_LOCATIONS } from '../presets.ts';

describe('preloaded city catalog', () => {
  it('contains only the selected Japanese and Chinese cities', () => {
    expect(PRELOADED_CITIES.map((city) => city.slug).sort()).toEqual(
      [
        'beijing',
        'fukuoka',
        'guangzhou',
        'hiroshima',
        'kamakura',
        'kawaguchiko',
        'nagoya',
        'nanchang',
        'osaka',
        'sapporo',
        'sendai',
        'shanghai',
        'shenzhen',
        'tokyo',
        'yokohama',
      ].sort(),
    );
    expect(searchPreloadedCatalog('Reykjavik')).toEqual([]);
  });

  it('provides preloaded locations for the added Chinese cities', () => {
    expect(getPreloadedCityBySlug('beijing')?.timezone).toBe('Asia/Shanghai');
    expect(getPreloadedCityBySlug('nanchang')?.country).toBe('China');
    expect(getPreloadedCityBySlug('guangzhou')?.country).toBe('China');
    expect(getPreloadedCityBySlug('shenzhen')?.country).toBe('China');
  });

  it('shows only the requested cities in the Observatory Presets list', () => {
    expect(PRESET_LOCATIONS.map((city) => city.slug)).toEqual([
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
    ]);
  });
});
