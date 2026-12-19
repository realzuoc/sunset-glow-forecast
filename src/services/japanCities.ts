import { EARTH_RADIUS_KM } from '../engine/types.ts';
import type { LocationPoint } from '../engine/types.ts';

/**
 * Curated preloaded catalog of 10 major Japanese cities and 5 major Chinese
 * cities. All entries have scheduled 5x daily JST precomputed snapshots.
 */
const CITY_CATALOG: LocationPoint[] = [
  // ── Japan ───────────────────────────────────────────────────────────────────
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
    slug: 'hakone',
    name: 'Hakone',
    nameZh: '箱根',
    nameJa: '箱根',
    region: 'Kanto',
    admin: 'Kanagawa',
    country: 'Japan',
    aliases: [
      'hakone',
      '箱根',
      'ashinoko',
      'lake ashi',
      '芦ノ湖',
      '芦之湖',
      'owakudani',
      '大涌谷',
    ],
    lat: 35.2324,
    lon: 139.1069,
    elevationM: 725,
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
    slug: 'kyoto',
    name: 'Kyoto',
    nameZh: '京都',
    nameJa: '京都',
    region: 'Kansai',
    admin: 'Kyoto',
    country: 'Japan',
    aliases: [
      'kyoto',
      '京都',
      'arashiyama',
      '嵐山',
      '岚山',
      'kamogawa',
      '鴨川',
      '鸭川',
      'kiyomizu',
      '清水寺',
      'kansai',
    ],
    lat: 35.0116,
    lon: 135.7681,
    elevationM: 50,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'kobe',
    name: 'Kobe',
    nameZh: '神户',
    nameJa: '神戸',
    region: 'Kansai',
    admin: 'Hyogo',
    country: 'Japan',
    aliases: [
      'kobe',
      '神戸',
      '神户',
      'hyogo',
      '兵庫',
      '兵库',
      'rokko',
      '六甲山',
      'meriken',
      'maiko',
    ],
    lat: 34.6901,
    lon: 135.1955,
    elevationM: 15,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'nara',
    name: 'Nara',
    nameZh: '奈良',
    nameJa: '奈良',
    region: 'Kansai',
    admin: 'Nara',
    country: 'Japan',
    aliases: ['nara', '奈良', 'wakakusa', '若草山', 'todaiji', '東大寺', 'kasuga'],
    lat: 34.6851,
    lon: 135.8048,
    elevationM: 85,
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
    slug: 'shizuoka',
    name: 'Shizuoka',
    nameZh: '静冈',
    nameJa: '静岡',
    region: 'Chubu',
    admin: 'Shizuoka',
    country: 'Japan',
    aliases: [
      'shizuoka',
      '静岡',
      '静冈',
      'miho',
      '三保松原',
      'suruga',
      '駿河湾',
      'nihondaira',
      '日本平',
    ],
    lat: 34.9756,
    lon: 138.3828,
    elevationM: 20,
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
    slug: 'hakodate',
    name: 'Hakodate',
    nameZh: '函馆',
    nameJa: '函館',
    region: 'Hokkaido',
    admin: 'Hokkaido',
    country: 'Japan',
    aliases: ['hakodate', '函館', '函馆', '函館山', 'hokkaido', '北海道', 'goryokaku'],
    lat: 41.7687,
    lon: 140.7288,
    elevationM: 10,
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
    slug: 'kanazawa',
    name: 'Kanazawa',
    nameZh: '金泽',
    nameJa: '金沢',
    region: 'Hokuriku',
    admin: 'Ishikawa',
    country: 'Japan',
    aliases: [
      'kanazawa',
      '金沢',
      '金泽',
      'ishikawa',
      '石川',
      'hokuriku',
      '北陸',
      '北陆',
      'kenrokuen',
      '兼六園',
    ],
    lat: 36.5613,
    lon: 136.6562,
    elevationM: 30,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'nagano',
    name: 'Nagano',
    nameZh: '长野',
    nameJa: '長野',
    region: 'Chubu',
    admin: 'Nagano',
    country: 'Japan',
    aliases: [
      'nagano',
      '長野',
      '长野',
      'shinshu',
      '信州',
      'hakuba',
      '白馬',
      'matsumoto',
      '松本',
      'zenkoji',
    ],
    lat: 36.6485,
    lon: 138.1942,
    elevationM: 370,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'niigata',
    name: 'Niigata',
    nameZh: '新泻',
    nameJa: '新潟',
    region: 'Hokuriku',
    admin: 'Niigata',
    country: 'Japan',
    aliases: [
      'niigata',
      '新潟',
      '新泻',
      'sado',
      '佐渡',
      'sea of japan',
      '日本海',
      'hokuriku',
    ],
    lat: 37.9162,
    lon: 139.0364,
    elevationM: 5,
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
    slug: 'nagasaki',
    name: 'Nagasaki',
    nameZh: '长崎',
    nameJa: '長崎',
    region: 'Kyushu',
    admin: 'Nagasaki',
    country: 'Japan',
    aliases: [
      'nagasaki',
      '長崎',
      '长崎',
      'inasayama',
      '稲佐山',
      '稻佐山',
      'kyushu',
      '九州',
    ],
    lat: 32.7503,
    lon: 129.8777,
    elevationM: 15,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'kumamoto',
    name: 'Kumamoto',
    nameZh: '熊本',
    nameJa: '熊本',
    region: 'Kyushu',
    admin: 'Kumamoto',
    country: 'Japan',
    aliases: ['kumamoto', '熊本', 'aso', '阿蘇', '阿苏', 'amakusa', '天草', 'kyushu'],
    lat: 32.8031,
    lon: 130.7079,
    elevationM: 25,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'kagoshima',
    name: 'Kagoshima',
    nameZh: '鹿儿岛',
    nameJa: '鹿児島',
    region: 'Kyushu',
    admin: 'Kagoshima',
    country: 'Japan',
    aliases: [
      'kagoshima',
      '鹿児島',
      '鹿儿岛',
      'sakurajima',
      '桜島',
      '樱岛',
      'kyushu',
      '九州',
    ],
    lat: 31.5966,
    lon: 130.5571,
    elevationM: 10,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'takamatsu',
    name: 'Takamatsu',
    nameZh: '高松',
    nameJa: '高松',
    region: 'Shikoku',
    admin: 'Kagawa',
    country: 'Japan',
    aliases: [
      'takamatsu',
      '高松',
      'kagawa',
      '香川',
      'shikoku',
      '四国',
      'setouchi',
      '瀬戸内',
      'chichibugahama',
      '父母ヶ浜',
      'naoshima',
      '直島',
    ],
    lat: 34.3428,
    lon: 134.0466,
    elevationM: 10,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },
  {
    slug: 'naha',
    name: 'Naha · Okinawa',
    nameZh: '那霸 · 冲绳',
    nameJa: '那覇・沖縄',
    region: 'Okinawa',
    admin: 'Okinawa',
    country: 'Japan',
    aliases: [
      'naha',
      'okinawa',
      '那覇',
      '那霸',
      '沖縄',
      '冲绳',
      'chatan',
      '北谷',
      'senagajima',
      '瀬長島',
      'ryukyu',
    ],
    lat: 26.2124,
    lon: 127.6809,
    elevationM: 15,
    timezone: 'Asia/Tokyo',
    isPreloaded: true,
  },

  // ── International Showcase Cities (4) ───────────────────────────────────────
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
    slug: 'hong-kong',
    name: 'Hong Kong',
    nameZh: '香港 · 维港',
    nameJa: '香港',
    region: 'South China',
    admin: 'Hong Kong',
    country: 'China',
    aliases: [
      'hong kong',
      'hongkong',
      'hk',
      '香港',
      'victoria harbour',
      '维港',
      '维多利亚港',
    ],
    lat: 22.3193,
    lon: 114.1694,
    elevationM: 12,
    timezone: 'Asia/Hong_Kong',
    isPreloaded: true,
  },
  {
    slug: 'san-francisco',
    name: 'San Francisco',
    nameZh: '旧金山 · 金门',
    nameJa: 'サンフランシスコ',
    region: 'California',
    admin: 'California',
    country: 'United States',
    aliases: [
      'san francisco',
      'sf',
      'golden gate',
      '旧金山',
      '三藩市',
      '金门',
      'サンフランシスコ',
    ],
    lat: 37.8199,
    lon: -122.4783,
    elevationM: 67,
    timezone: 'America/Los_Angeles',
    isPreloaded: true,
  },
  {
    slug: 'reykjavik',
    name: 'Reykjavik',
    nameZh: '雷克雅未克',
    nameJa: 'レイキャビク',
    region: 'Capital Region',
    admin: 'Capital Region',
    country: 'Iceland',
    aliases: [
      'reykjavik',
      'iceland',
      '雷克雅未克',
      '冰岛',
      'レイキャビク',
      'アイスランド',
    ],
    lat: 64.1466,
    lon: -21.9426,
    elevationM: 14,
    timezone: 'Atlantic/Reykjavik',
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

const PRELOADED_CITY_SLUGS = new Set([
  'tokyo',
  'kawaguchiko',
  'kamakura',
  'yokohama',
  'nagoya',
  'sendai',
  'sapporo',
  'osaka',
  'hiroshima',
  'fukuoka',
  'shanghai',
  'beijing',
  'nanchang',
  'guangzhou',
  'shenzhen',
]);

export const PRELOADED_CITIES: LocationPoint[] = CITY_CATALOG.filter(
  (city) => city.slug && PRELOADED_CITY_SLUGS.has(city.slug),
);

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

/**
 * Finds the nearest preloaded city within `maxRadiusKm` (default 18 km), or
 * returns `null` if no preloaded city lies within range.
 */
export function findNearestPreloadedCity(
  lat: number,
  lon: number,
  maxRadiusKm = 18,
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
