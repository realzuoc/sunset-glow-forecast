import { EARTH_RADIUS_KM } from '../engine/types.ts';
import type { LocationPoint } from '../engine/types.ts';

/**
 * Curated preloaded catalog of 10 major Japanese cities and 5 major Chinese
 * cities. All entries have scheduled 5x daily JST precomputed snapshots.
 */
export const PRELOADED_CITIES: LocationPoint[] = [
  {
    slug: 'tokyo',
    name: 'Tokyo',
    nameZh: '东京',
    nameJa: '東京',
    region: 'Kanto',
    admin: 'Tokyo',
    country: 'Japan',
    aliases: [
      'tokyo',
      '東京',
      '东京',
      'shibuya',
      'shinjuku',
      'odaiba',
      'skytree',
      'tokyo tower',
      'kanto',
      '関東',
      '关东',
    ],
    lat: 35.6762,
    lon: 139.6503,
    elevationM: 40,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'kawaguchiko',
    name: 'Mt. Fuji · Kawaguchiko',
    nameZh: '富士山 · 河口湖',
    nameJa: '富士山・河口湖',
    region: 'Chubu',
    admin: 'Yamanashi',
    country: 'Japan',
    aliases: [
      'kawaguchiko',
      'fujikawaguchiko',
      'mt fuji',
      'mount fuji',
      'fuji',
      '富士山',
      '河口湖',
      '富士五湖',
      'yamanashi',
      '山梨',
      'chureito',
      '新倉山',
    ],
    lat: 35.502,
    lon: 138.765,
    elevationM: 830,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'kamakura',
    name: 'Kamakura · Enoshima',
    nameZh: '镰仓 · 江之岛',
    nameJa: '鎌倉・江ノ島',
    region: 'Kanto',
    admin: 'Kanagawa',
    country: 'Japan',
    aliases: [
      'kamakura',
      'enoshima',
      'shonan',
      '鎌倉',
      '江ノ島',
      '江之岛',
      '镰仓',
      '湘南',
      'shichirigahama',
      '七里ヶ浜',
      'inamura',
    ],
    lat: 35.3,
    lon: 139.48,
    elevationM: 8,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'yokohama',
    name: 'Yokohama',
    nameZh: '横滨',
    nameJa: '横浜',
    region: 'Kanto',
    admin: 'Kanagawa',
    country: 'Japan',
    aliases: [
      'yokohama',
      '横浜',
      '横滨',
      'minato mirai',
      'みなとみらい',
      'kanagawa',
      '神奈川',
      'osanbashi',
    ],
    lat: 35.4437,
    lon: 139.638,
    elevationM: 12,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'nagoya',
    name: 'Nagoya',
    nameZh: '名古屋',
    nameJa: '名古屋',
    region: 'Chubu',
    admin: 'Aichi',
    country: 'Japan',
    aliases: [
      'nagoya',
      '名古屋',
      'aichi',
      '愛知',
      '爱知',
      'chubu',
      '中部',
      'sakae',
      '栄',
    ],
    lat: 35.1815,
    lon: 136.9066,
    elevationM: 15,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'sendai',
    name: 'Sendai',
    nameZh: '仙台',
    nameJa: '仙台',
    region: 'Tohoku',
    admin: 'Miyagi',
    country: 'Japan',
    aliases: [
      'sendai',
      '仙台',
      'miyagi',
      '宮城',
      '宫城',
      'tohoku',
      '東北',
      '东北',
      'matsushima',
      '松島',
    ],
    lat: 38.2682,
    lon: 140.8694,
    elevationM: 45,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'sapporo',
    name: 'Sapporo',
    nameZh: '札幌',
    nameJa: '札幌',
    region: 'Hokkaido',
    admin: 'Hokkaido',
    country: 'Japan',
    aliases: [
      'sapporo',
      '札幌',
      'hokkaido',
      '北海道',
      'moiwa',
      '藻岩山',
      'odori',
      'otaru',
      '小樽',
    ],
    lat: 43.0618,
    lon: 141.3545,
    elevationM: 26,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'osaka',
    name: 'Osaka',
    nameZh: '大阪',
    nameJa: '大阪',
    region: 'Kansai',
    admin: 'Osaka',
    country: 'Japan',
    aliases: [
      'osaka',
      '大阪',
      'kansai',
      '関西',
      '关西',
      'umeda',
      'namba',
      'abeno',
      '梅田',
      '难波',
    ],
    lat: 34.6937,
    lon: 135.5023,
    elevationM: 12,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'hiroshima',
    name: 'Hiroshima',
    nameZh: '广岛',
    nameJa: '広島',
    region: 'Chugoku',
    admin: 'Hiroshima',
    country: 'Japan',
    aliases: [
      'hiroshima',
      '広島',
      '广岛',
      'miyajima',
      '宮島',
      '宫岛',
      'itsukushima',
      '厳島',
      'setouchi',
      '瀬戸内',
    ],
    lat: 34.3853,
    lon: 132.4553,
    elevationM: 8,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'fukuoka',
    name: 'Fukuoka',
    nameZh: '福冈',
    nameJa: '福岡',
    region: 'Kyushu',
    admin: 'Fukuoka',
    country: 'Japan',
    aliases: [
      'fukuoka',
      '福岡',
      '福冈',
      'hakata',
      '博多',
      'tenjin',
      'itoshima',
      '糸島',
      'kyushu',
      '九州',
    ],
    lat: 33.5902,
    lon: 130.4017,
    elevationM: 10,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'shanghai',
    name: 'Shanghai',
    nameZh: '上海 · 外滩',
    nameJa: '上海',
    region: 'East China',
    admin: 'Shanghai',
    country: 'China',
    aliases: ['shanghai', '上海', 'bund', '外滩', 'lujiazui', '陆家嘴'],
    lat: 31.2304,
    lon: 121.4737,
    elevationM: 4,
    timezone: 'Asia/Shanghai',
    isPreloaded: true,
  },
  {
    slug: 'beijing',
    name: 'Beijing',
    nameZh: '北京',
    nameJa: '北京',
    region: 'North China',
    admin: 'Beijing',
    country: 'China',
    aliases: ['beijing', '北京', 'peking', 'pek'],
    lat: 39.9042,
    lon: 116.4074,
    elevationM: 43,
    timezone: 'Asia/Shanghai',
    isPreloaded: true,
  },
  {
    slug: 'nanchang',
    name: 'Nanchang',
    nameZh: '南昌',
    nameJa: '南昌',
    region: 'East China',
    admin: 'Jiangxi',
    country: 'China',
    aliases: ['nanchang', '南昌', 'jiangxi', '江西'],
    lat: 28.6829,
    lon: 115.8582,
    elevationM: 37,
    timezone: 'Asia/Shanghai',
    isPreloaded: true,
  },
  {
    slug: 'guangzhou',
    name: 'Guangzhou',
    nameZh: '广州',
    nameJa: '広州',
    region: 'South China',
    admin: 'Guangdong',
    country: 'China',
    aliases: ['guangzhou', '广州', '廣州', 'canton', 'guangdong', '广东'],
    lat: 23.1291,
    lon: 113.2644,
    elevationM: 21,
    timezone: 'Asia/Shanghai',
    isPreloaded: true,
  },
  {
    slug: 'shenzhen',
    name: 'Shenzhen',
    nameZh: '深圳',
    nameJa: '深圳',
    region: 'South China',
    admin: 'Guangdong',
    country: 'China',
    aliases: ['shenzhen', '深圳', '深セン', 'guangdong', '广东'],
    lat: 22.5431,
    lon: 114.0579,
    elevationM: 30,
    timezone: 'Asia/Shanghai',
    isPreloaded: true,
  },
];

const PRELOADED_BY_SLUG = new Map<string, LocationPoint>(
  PRELOADED_CITIES.filter((c): c is LocationPoint & { slug: string } =>
    Boolean(c.slug),
  ).map((c) => [c.slug, c]),
);

/**
 * Looks up a preloaded city by exact slug (case-insensitive).
 */
export function getPreloadedCityBySlug(
  slug: string,
): LocationPoint | undefined {
  return PRELOADED_BY_SLUG.get(slug.trim().toLowerCase());
}

/**
 * Computes great-circle distance (km) between two WGS-84 coordinates using the
 * Haversine formula.
 */
export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

function scoreCatalogMatch(city: LocationPoint, normalizedQuery: string): number {
  const primaryFields = [
    city.slug,
    city.name,
    city.nameZh,
    city.nameJa,
    ...(city.aliases ?? []),
  ]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .map((v) => v.toLowerCase());

  const secondaryFields = [city.region, city.admin, city.country]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .map((v) => v.toLowerCase());

  let baseScore = 0;

  for (const field of primaryFields) {
    if (field === normalizedQuery) {
      baseScore = Math.max(baseScore, 100);
    } else if (field.startsWith(normalizedQuery)) {
      baseScore = Math.max(baseScore, 80);
    } else if (field.includes(normalizedQuery)) {
      baseScore = Math.max(baseScore, 60);
    }
  }

  if (baseScore === 0) {
    for (const field of secondaryFields) {
      if (field === normalizedQuery) {
        baseScore = Math.max(baseScore, 45);
      } else if (field.startsWith(normalizedQuery)) {
        baseScore = Math.max(baseScore, 35);
      } else if (field.includes(normalizedQuery)) {
        baseScore = Math.max(baseScore, 25);
      }
    }
  }

  if (baseScore === 0) return 0;

  // Prioritize Japanese cities ahead of international showcase cities on comparable matches.
  const japanBonus = city.country === 'Japan' ? 15 : 0;
  return baseScore + japanBonus;
}

/**
 * Instant case-insensitive substring/prefix search across `name`, `nameZh`,
 * `nameJa`, `slug`, `region`, `admin`, `country`, and `aliases`, prioritizing
 * Japanese cities first.
 */
export function searchPreloadedCatalog(query: string): LocationPoint[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];

  const scored: Array<{ city: LocationPoint; score: number; index: number }> = [];

  for (let i = 0; i < PRELOADED_CITIES.length; i++) {
    const city = PRELOADED_CITIES[i];
    const score = scoreCatalogMatch(city, normalized);
    if (score > 0) {
      scored.push({ city, score, index: i });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aJapan = a.city.country === 'Japan' ? 1 : 0;
    const bJapan = b.city.country === 'Japan' ? 1 : 0;
    if (bJapan !== aJapan) return bJapan - aJapan;
    return a.index - b.index;
  });

  return scored.map((item) => item.city);
}

/** Preloaded stations serve nearby urban searches, GPS fixes, and map clicks within this radius. */
export const NEAREST_CITY_RADIUS_KM = 25;

/**
 * Finds the nearest preloaded city within `maxRadiusKm` (default 25 km), or
 * returns `null` if no preloaded city lies within range.
 */
export function findNearestPreloadedCity(
  lat: number,
  lon: number,
  maxRadiusKm = NEAREST_CITY_RADIUS_KM,
): LocationPoint | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || maxRadiusKm <= 0) {
    return null;
  }

  let bestCity: LocationPoint | null = null;
  let bestDistanceKm = maxRadiusKm;

  for (const city of PRELOADED_CITIES) {
    const distKm = haversineDistanceKm(lat, lon, city.lat, city.lon);
    if (distKm <= bestDistanceKm) {
      bestDistanceKm = distKm;
      bestCity = city;
    }
  }

  return bestCity;
}
