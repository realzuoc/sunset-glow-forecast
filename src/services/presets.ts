import type { LocationPoint } from '../engine/types.ts';

/**
 * Default Windy Map Forecast API key for the atmospheric map layer.
 * Users may override this in application settings with their own key.
 */
export const DEFAULT_WINDY_API_KEY = 'cPQgKfUHh5uxGmHguCkE11w0DzfS8vgP';

/**
 * Eight iconic global sunrise/sunset photography locations with bilingual names,
 * verified coordinates, approximate elevations, and IANA timezones.
 */
export const PRESET_LOCATIONS: LocationPoint[] = [
  {
    name: 'Shanghai',
    nameZh: '上海 · 外滩',
    admin: 'Shanghai',
    country: 'China',
    lat: 31.2304,
    lon: 121.4737,
    elevationM: 4,
    timezone: 'Asia/Shanghai',
  },
  {
    name: 'Tokyo · Fuji',
    nameZh: '东京 · 富士山',
    admin: 'Tokyo',
    country: 'Japan',
    lat: 35.6762,
    lon: 139.6503,
    elevationM: 40,
    timezone: 'Asia/Tokyo',
  },
  {
    name: 'San Francisco',
    nameZh: '旧金山 · 金门',
    admin: 'California',
    country: 'United States',
    lat: 37.8199,
    lon: -122.4783,
    elevationM: 67,
    timezone: 'America/Los_Angeles',
  },
  {
    name: 'Hong Kong',
    nameZh: '香港 · 维港',
    admin: 'Hong Kong',
    country: 'China',
    lat: 22.3193,
    lon: 114.1694,
    elevationM: 12,
    timezone: 'Asia/Hong_Kong',
  },
  {
    name: 'Banff',
    nameZh: '班夫 · 露易丝湖',
    admin: 'Alberta',
    country: 'Canada',
    lat: 51.4254,
    lon: -116.1773,
    elevationM: 1600,
    timezone: 'America/Edmonton',
  },
  {
    name: 'Hangzhou',
    nameZh: '杭州 · 西湖',
    admin: 'Zhejiang',
    country: 'China',
    lat: 30.259,
    lon: 120.149,
    elevationM: 15,
    timezone: 'Asia/Shanghai',
  },
  {
    name: 'New York',
    nameZh: '纽约 · 曼哈顿',
    admin: 'New York',
    country: 'United States',
    lat: 40.7128,
    lon: -74.006,
    elevationM: 10,
    timezone: 'America/New_York',
  },
  {
    name: 'Reykjavik',
    nameZh: '雷克雅未克',
    admin: 'Capital Region',
    country: 'Iceland',
    lat: 64.1466,
    lon: -21.9426,
    elevationM: 14,
    timezone: 'Atlantic/Reykjavik',
  },
];
