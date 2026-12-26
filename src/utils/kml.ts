import JSZip from 'jszip';
import { DiaryEntry, KmlFileRecord, KmlPathFeature, KmlPointFeature, ParsedKmlData } from '../types';
import { sortDiariesChronological } from '../services/roadDistanceService';

export const MAX_KML_BYTES = 6 * 1024 * 1024; // 6MB max raw KML size

export interface CountryInfo {
  code: string;
  nameKo: string;
  nameEn: string;
  flag: string;
  aliases: string[];
  bounds?: { minLat: number; maxLat: number; minLng: number; maxLng: number };
}

export const KNOWN_COUNTRIES: CountryInfo[] = [
  {
    code: 'KR',
    nameKo: '대한민국',
    nameEn: 'South Korea',
    flag: '🇰🇷',
    aliases: [
      '대한민국', '한국', 'south korea', 'republic of korea', 'korea',
      '서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종',
      '경기도', '강원도', '강원특별자치도', '충청북도', '충청남도', '전라북도', '전북특별자치도',
      '전라남도', '경상북도', '경상남도', '제주특별자치도', '제주도', '제주',
      'jeju', 'seoul', 'busan', 'gyeonggi', 'gangwon',
    ],
    bounds: { minLat: 33.0, maxLat: 38.7, minLng: 124.5, maxLng: 131.9 },
  },
  {
    code: 'TH',
    nameKo: '태국',
    nameEn: 'Thailand',
    flag: '🇹🇭',
    aliases: [
      '태국', 'thailand', 'ประเทศไทย', '방콕', 'bangkok', 'กรุงเทพ',
      '싱부리', '싱부리주', 'sing buri', 'singburi',
      '차이낫', '차이낫주', 'chai nat', 'chainat',
      '아유타야', 'ayutthaya', '치앙마이', 'chiang mai', '파타야', 'pattaya',
      '푸켓', 'phuket', '나콘사완', 'nakhon sawan', '롭부리', 'lopburi',
      '사라부리', 'saraburi', '빠툼타니', 'pathum thani', '논타부리', 'nonthaburi',
      '수코타이', 'sukhothai', '치앙라이', 'chiang rai',
    ],
    bounds: { minLat: 5.6, maxLat: 20.5, minLng: 97.3, maxLng: 105.7 },
  },
  {
    code: 'VN',
    nameKo: '베트남',
    nameEn: 'Vietnam',
    flag: '🇻🇳',
    aliases: [
      '베트남', 'vietnam', 'việt nam', 'viet nam', '하노이', 'hanoi', 'hà nội',
      '호치민', 'ho chi minh', 'hồ chí minh', '다낭', 'da nang', 'đà nẵng',
      '나트랑', 'nha trang', 'sầm sơn', 'thanh hóa', '호이안', 'hội an', 'huế',
    ],
    bounds: { minLat: 8.4, maxLat: 23.4, minLng: 102.1, maxLng: 109.5 },
  },
  {
    code: 'JP',
    nameKo: '일본',
    nameEn: 'Japan',
    flag: '🇯🇵',
    aliases: [
      '일본', 'japan', '日本', '도쿄', 'tokyo', '오사카', 'osaka', '교토', 'kyoto',
      '후쿠오카', 'fukuoka', '시마나미', 'shimanami', 'しまなみ', '이마바리', '今治',
      '히로시마', '広島', '오노미치', '尾道', '愛媛', '홋카이도', '北海道', '오키나와', '沖縄',
    ],
    bounds: { minLat: 24.0, maxLat: 45.6, minLng: 122.9, maxLng: 146.0 },
  },
  {
    code: 'TW',
    nameKo: '대만',
    nameEn: 'Taiwan',
    flag: '🇹🇼',
    aliases: [
      '대만', '타이완', 'taiwan', '台灣', '臺灣', '타이베이', 'taipei', '台北',
      '타이중', 'taichung', '가오슝', 'kaohsiung', '화롄', 'hualien', '르웨탄', '日月潭', '南投',
    ],
    bounds: { minLat: 21.8, maxLat: 25.4, minLng: 119.3, maxLng: 122.1 },
  },
  {
    code: 'LA',
    nameKo: '라오스',
    nameEn: 'Laos',
    flag: '🇱🇦',
    aliases: [
      '라오스', '라오', 'laos', 'lao pdr', "lao people's democratic republic",
      'lao people’s democratic republic', 'sathalanalat paxathipatai paxaxon lao',
      'ລາວ', 'ສປປ ລາວ', 'ラオス', '老挝', '寮國',
      '비엔티안', 'vientiane', 'ວຽງຈັນ', 'ນະຄອນຫຼວງວຽງຈັນ',
      '루앙프라방', 'luang prabang', 'louangphabang', 'ຫຼວງພະບາງ',
      '방비엥', 'vang vieng', 'ວັງວຽງ',
      '사완나켓', 'savannakhet', 'ສະຫວັນນະເຂດ',
      '팍세', 'pakse', 'pakxe', '짬빠삭', 'champasak', 'ຈຳປາສັກ',
      '타켁', 'thakhek', '캄무안', 'khammouane', 'ຄຳມ່ວນ',
      '폰사반', 'phonsavan', '시엥쿠앙', 'xiangkhouang', 'xieng khouang', 'ຊຽງຂວາງ',
      '팍산', 'pakxan', 'paksan', '볼리캄사이', 'bolikhamsai', 'ບໍລິຄຳໄຊ',
      '루앙남타', 'luang namtha', 'ຫຼວງນ້ຳທາ',
      '우돔싸이', 'oudomxay', 'muang xai', 'ອຸດົມໄຊ',
      '보께오', 'bokeo', '후아이싸이', 'huay xai', 'houayxay', 'ບໍ່ແກ້ວ',
      '사야부리', 'sainyabuli', 'xayaburi', 'ໄຊຍະບູລີ',
      '후아판', 'huaphanh', 'houaphanh', '삼느아', 'xam neua', 'sam neua', 'ຫົວພັນ',
      '농키아우', 'nong khiaw', 'muang khoua', 'attapeu', 'sekong', 'salavan', 'phongsaly',
      'ອັດຕະປື', 'ເຊກອງ', 'ສາລະວັນ', 'ຜົ້ງສາລີ', 'ໄຊສົມບູນ',
    ],
    bounds: { minLat: 13.9, maxLat: 22.51, minLng: 100.08, maxLng: 107.7 },
  },
  {
    code: 'KH',
    nameKo: '캄보디아',
    nameEn: 'Cambodia',
    flag: '🇰🇭',
    aliases: ['캄보디아', 'cambodia', 'កម្ពុជា', '프놈펜', 'phnom penh', '시엠립', 'siem reap'],
    bounds: { minLat: 10.4, maxLat: 14.7, minLng: 102.3, maxLng: 107.7 },
  },
  {
    code: 'MY',
    nameKo: '말레이시아',
    nameEn: 'Malaysia',
    flag: '🇲🇾',
    aliases: ['말레이시아', 'malaysia', '쿠알라룸푸르', 'kuala lumpur', '페낭', 'penang', '조호바루', 'johor'],
    bounds: { minLat: 0.85, maxLat: 7.4, minLng: 99.6, maxLng: 119.3 },
  },
  {
    code: 'SG',
    nameKo: '싱가포르',
    nameEn: 'Singapore',
    flag: '🇸🇬',
    aliases: ['싱가포르', 'singapore'],
    bounds: { minLat: 1.15, maxLat: 1.48, minLng: 103.6, maxLng: 104.05 },
  },
  {
    code: 'CN',
    nameKo: '중국',
    nameEn: 'China',
    flag: '🇨🇳',
    aliases: ['중국', 'china', '中国', '中國', '베이징', 'beijing', '상하이', 'shanghai', '청두', 'chengdu', '윈난', 'yunnan'],
  },
  {
    code: 'ID',
    nameKo: '인도네시아',
    nameEn: 'Indonesia',
    flag: '🇮🇩',
    aliases: ['인도네시아', 'indonesia', '자카르타', 'jakarta', '발리', 'bali'],
  },
  {
    code: 'PH',
    nameKo: '필리핀',
    nameEn: 'Philippines',
    flag: '🇵🇭',
    aliases: ['필리핀', 'philippines', '마닐라', 'manila', '세부', 'cebu'],
  },
  {
    code: 'NL',
    nameKo: '네덜란드',
    nameEn: 'Netherlands',
    flag: '🇳🇱',
    aliases: ['네덜란드', 'netherlands', 'nederland', '암스테르담', 'amsterdam', '로테르담', 'rotterdam'],
    bounds: { minLat: 50.7, maxLat: 53.6, minLng: 3.3, maxLng: 7.25 },
  },
  {
    code: 'AT',
    nameKo: '오스트리아',
    nameEn: 'Austria',
    flag: '🇦🇹',
    aliases: ['오스트리아', 'austria', 'österreich', '빈', 'vienna', 'wien', 'melk', '잘츠부르크', 'salzburg'],
    bounds: { minLat: 46.37, maxLat: 49.02, minLng: 9.53, maxLng: 17.17 },
  },
  {
    code: 'DE',
    nameKo: '독일',
    nameEn: 'Germany',
    flag: '🇩🇪',
    aliases: ['독일', 'germany', 'deutschland', '베를린', 'berlin', '뮌헨', 'munich', 'münchen'],
  },
  {
    code: 'FR',
    nameKo: '프랑스',
    nameEn: 'France',
    flag: '🇫🇷',
    aliases: ['프랑스', 'france', '파리', 'paris'],
  },
  {
    code: 'CH',
    nameKo: '스위스',
    nameEn: 'Switzerland',
    flag: '🇨🇭',
    aliases: ['스위스', 'switzerland', 'schweiz', 'suisse', '취리히', 'zurich'],
  },
  {
    code: 'IT',
    nameKo: '이탈리아',
    nameEn: 'Italy',
    flag: '🇮🇹',
    aliases: ['이탈리아', 'italy', 'italia', '로마', 'rome', '밀라노', 'milan'],
  },
  {
    code: 'ES',
    nameKo: '스페인',
    nameEn: 'Spain',
    flag: '🇪🇸',
    aliases: ['스페인', 'spain', 'españa', '마드리드', 'madrid', '바르셀로나', 'barcelona'],
  },
  {
    code: 'GB',
    nameKo: '영국',
    nameEn: 'United Kingdom',
    flag: '🇬🇧',
    aliases: ['영국', 'united kingdom', 'uk', 'great britain', 'london', '런던'],
  },
  {
    code: 'US',
    nameKo: '미국',
    nameEn: 'United States',
    flag: '🇺🇸',
    aliases: ['미국', 'united states', 'usa', 'california', 'new york', 'san francisco'],
  },
  {
    code: 'AU',
    nameKo: '호주',
    nameEn: 'Australia',
    flag: '🇦🇺',
    aliases: ['호주', 'australia', 'sydney', 'melbourne'],
  },
  {
    code: 'NZ',
    nameKo: '뉴질랜드',
    nameEn: 'New Zealand',
    flag: '🇳🇿',
    aliases: ['뉴질랜드', 'new zealand', 'auckland'],
  },
];

export interface DetectedCountry {
  country: string;
  countryCode: string;
  flag: string;
}

export function getCountryFlagByCode(code?: string): string {
  if (!code) return '🌍';
  const found = KNOWN_COUNTRIES.find((c) => c.code === code.toUpperCase());
  return found?.flag || '🌍';
}

function isPointInPolygon(lat: number, lng: number, poly: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const yi = poly[i][0];
    const xi = poly[i][1];
    const yj = poly[j][0];
    const xj = poly[j][1];
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// Accurate border polygons for overlapping Mainland Southeast Asia neighbors (LA / KH / VN / TH)
const LAOS_BORDER_POLYGON: ReadonlyArray<readonly [number, number]> = [
  [20.35, 100.08], // Golden Triangle (MM/TH/LA)
  [21.45, 100.90],
  [22.50, 101.75], // Phongsaly north
  [22.38, 102.15], // LA/CN/VN tripoint
  [21.12, 103.10],
  [20.78, 104.50], // Huaphanh / Son La
  [19.95, 104.88],
  [19.22, 104.12], // Nghe An border dip
  [18.42, 105.12],
  [17.75, 105.78], // Khammouane / Ha Tinh
  [16.65, 106.58], // Lao Bao
  [15.95, 107.35],
  [14.68, 107.56], // LA/VN/KH tripoint
  [14.35, 106.50], // Stung Treng / Attapeu
  [13.91, 105.92], // 4000 Islands / Khong
  [14.34, 105.21], // Emerald Triangle (TH/LA/KH)
  [15.20, 105.50], // Chong Mek / Pakse west
  [16.05, 105.05], // Khemmarat
  [16.55, 104.735], // Savannakhet / Mukdahan
  [17.40, 104.79], // Thakhek / Nakhon Phanom
  [17.92, 104.22], // Bung Kan
  [18.42, 103.65], // Pakxan
  [18.18, 103.05], // Phon Phisai
  [17.89, 102.70], // Nong Khai / Vientiane
  [17.95, 102.48],
  [18.06, 102.15], // Sangkhom
  [17.75, 101.42], // Chiang Khan / Sainyabuli bend
  [18.30, 101.18], // Nan / Sainyabuli
  [19.45, 101.28], // Huai Kon
  [19.65, 100.45], // Chiang Khong south
  [20.25, 100.42], // Chiang Saen / Huay Xai
];

const CAMBODIA_BORDER_POLYGON: ReadonlyArray<readonly [number, number]> = [
  [14.34, 105.21],
  [13.91, 105.92],
  [14.68, 107.56],
  [12.30, 107.55],
  [11.00, 105.85],
  [10.42, 104.45],
  [11.65, 102.92],
  [12.95, 102.45],
  [14.30, 103.10],
];

export function detectCountryFromText(text?: string | null): DetectedCountry | null {
  const normalized = String(text || '').trim().toLowerCase();
  if (!normalized) return null;

  for (const country of KNOWN_COUNTRIES) {
    for (const alias of country.aliases) {
      const lower = alias.toLowerCase();
      if (/^[a-z]{2,3}$/.test(lower)) {
        const wordRegex = new RegExp(`(^|[^a-z])${lower}([^a-z]|$)`);
        if (wordRegex.test(normalized)) {
          return {
            country: country.nameKo,
            countryCode: country.code,
            flag: country.flag,
          };
        }
      } else if (normalized.includes(lower)) {
        return {
          country: country.nameKo,
          countryCode: country.code,
          flag: country.flag,
        };
      }
    }
  }
  return null;
}

export function detectCountryFromCoords(lat?: number, lng?: number): DetectedCountry | null {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  if (lat === 0 && lng === 0) return null;

  // Check overlapping Indochina borders accurately before falling back to bounding boxes
  if (lat >= 13.85 && lat <= 22.55 && lng >= 100.05 && lng <= 107.75) {
    if (isPointInPolygon(lat, lng, LAOS_BORDER_POLYGON)) {
      return { country: '라오스', countryCode: 'LA', flag: '🇱🇦' };
    }
  }
  if (lat >= 10.35 && lat <= 14.75 && lng >= 102.30 && lng <= 107.65) {
    if (isPointInPolygon(lat, lng, CAMBODIA_BORDER_POLYGON)) {
      return { country: '캄보디아', countryCode: 'KH', flag: '🇰🇭' };
    }
  }

  // Prefer smaller / more specific country boxes first (e.g., SG before MY, TW before CN)
  const ordered = [
    'SG', 'TW', 'KR', 'JP', 'TH', 'VN', 'MY', 'NL', 'AT',
  ];
  for (const code of ordered) {
    const c = KNOWN_COUNTRIES.find((item) => item.code === code);
    if (!c?.bounds) continue;
    const b = c.bounds;
    if (lat >= b.minLat && lat <= b.maxLat && lng >= b.minLng && lng <= b.maxLng) {
      return { country: c.nameKo, countryCode: c.code, flag: c.flag };
    }
  }
  return null;
}

export function detectCountryFromDiary(diary: DiaryEntry): DetectedCountry {
  const address = String(diary.location?.address || '').trim();
  const region = String(diary.location?.region || '').trim();
  const landmark = String(diary.location?.landmark || '').trim();

  // Check last segments of Nominatim address first (country usually sits at the end)
  const addressParts = address
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  for (let i = addressParts.length - 1; i >= 0; i--) {
    const matched = detectCountryFromText(addressParts[i]);
    if (matched) return matched;
  }

  const fromRegion = detectCountryFromText(`${region} ${landmark} ${diary.title || ''}`);
  if (fromRegion) return fromRegion;

  const fromCoords = detectCountryFromCoords(diary.location?.lat, diary.location?.lng);
  if (fromCoords) return fromCoords;

  // Fallback: if address has multiple comma segments and last segment isn't numeric/coord, use it
  const lastSeg = addressParts[addressParts.length - 1];
  if (lastSeg && !/^-?\d+(\.\d+)?$/.test(lastSeg) && lastSeg.length >= 2 && lastSeg.length <= 40) {
    return {
      country: lastSeg,
      countryCode: lastSeg.slice(0, 8).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'OTHER',
      flag: '🌍',
    };
  }

  return { country: '기타 지역', countryCode: 'OTHER', flag: '🌍' };
}

export function detectCountryFromKml(
  parsed: ParsedKmlData,
  fileName?: string,
  preferredCountryCode?: string
): DetectedCountry {
  if (preferredCountryCode && preferredCountryCode !== 'AUTO') {
    const chosen = KNOWN_COUNTRIES.find((c) => c.code === preferredCountryCode);
    if (chosen) {
      return { country: chosen.nameKo, countryCode: chosen.code, flag: chosen.flag };
    }
  }

  const textMatch = detectCountryFromText(`${fileName || ''} ${parsed.documentName || ''}`);
  if (textMatch) return textMatch;

  // Sample coordinates from parsed points and paths
  const counts = new Map<string, { info: DetectedCountry; count: number }>();
  const addCoord = (lat: number, lng: number) => {
    const c = detectCountryFromCoords(lat, lng);
    if (!c) return;
    const prev = counts.get(c.countryCode);
    counts.set(c.countryCode, { info: c, count: (prev?.count || 0) + 1 });
  };

  parsed.points.slice(0, 120).forEach((p) => addCoord(p.lat, p.lng));
  parsed.paths.slice(0, 20).forEach((path) => {
    if (path.coordinates.length > 0) {
      addCoord(path.coordinates[0][0], path.coordinates[0][1]);
    }
  });

  let best: { info: DetectedCountry; count: number } | null = null;
  counts.forEach((entry) => {
    if (!best || entry.count > best.count) {
      best = entry;
    }
  });
  if (best) return (best as { info: DetectedCountry; count: number }).info;

  return { country: '기타 지역', countryCode: 'OTHER', flag: '🌍' };
}

function stripHtmlToText(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) return '';
  try {
    if (typeof DOMParser !== 'undefined') {
      const doc = new DOMParser().parseFromString(raw, 'text/html');
      return (doc.body?.textContent || '').replace(/\s+\n/g, '\n').trim();
    }
  } catch {}
  return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseKmlCoordinatesText(coordText: string): Array<[number, number, number?]> {
  const tokens = String(coordText || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const coords: Array<[number, number, number?]> = [];
  for (const token of tokens) {
    const parts = token.split(',').map((v) => Number(v.trim()));
    if (parts.length < 2) continue;
    const lng = parts[0];
    const lat = parts[1];
    const alt = parts.length >= 3 && Number.isFinite(parts[2]) ? parts[2] : undefined;
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180 &&
      (lat !== 0 || lng !== 0)
    ) {
      coords.push(alt !== undefined ? [lat, lng, alt] : [lat, lng]);
    }
  }
  return coords;
}

function getDirectChildText(parent: Element, localName: string): string {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName || child.nodeName.endsWith(`:${localName}`)) {
      return (child.textContent || '').trim();
    }
  }
  return '';
}

function findFolderAncestorName(el: Element): string | undefined {
  let curr: Element | null = el.parentElement;
  while (curr) {
    if (curr.localName === 'Folder') {
      const name = getDirectChildText(curr, 'name');
      if (name) return stripHtmlToText(name);
    }
    curr = curr.parentElement;
  }
  return undefined;
}

export function parseKmlContent(kmlXml: string): ParsedKmlData {
  const xml = String(kmlXml || '').trim();
  if (!xml) {
    throw new Error('KML 파일 내용이 비어 있습니다.');
  }
  if (typeof DOMParser === 'undefined') {
    throw new Error('현재 환경에서 KML 파싱을 지원하지 않습니다.');
  }

  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('올바른 KML(XML) 파일 형식이 아닙니다.');
  }

  const root = doc.documentElement;
  if (!root || (root.localName !== 'kml' && !doc.getElementsByTagName('Placemark').length)) {
    throw new Error('유효한 KML 문서를 찾을 수 없습니다.');
  }

  const docEl = doc.getElementsByTagName('Document')[0];
  const documentName = docEl ? stripHtmlToText(getDirectChildText(docEl, 'name')) : undefined;

  const placemarks = Array.from(doc.getElementsByTagName('Placemark'));
  const points: KmlPointFeature[] = [];
  const paths: KmlPathFeature[] = [];

  placemarks.forEach((pm, pmIndex) => {
    const rawName = getDirectChildText(pm, 'name');
    const rawDesc = getDirectChildText(pm, 'description');
    const name = stripHtmlToText(rawName) || `포인트 ${pmIndex + 1}`;
    const description = stripHtmlToText(rawDesc) || undefined;
    const folder = findFolderAncestorName(pm);

    // 1. Points
    const pointEls = Array.from(pm.getElementsByTagName('Point'));
    pointEls.forEach((ptEl, ptIdx) => {
      const coordEl = ptEl.getElementsByTagName('coordinates')[0];
      if (!coordEl?.textContent) return;
      const parsed = parseKmlCoordinatesText(coordEl.textContent);
      if (parsed.length > 0) {
        const [lat, lng, altitude] = parsed[0];
        points.push({
          id: `kml-pt-${pmIndex}-${ptIdx}`,
          name,
          description,
          lat,
          lng,
          altitude,
          folder,
        });
      }
    });

    // 2. LineStrings
    const lineEls = Array.from(pm.getElementsByTagName('LineString'));
    lineEls.forEach((lineEl, lineIdx) => {
      const coordEl = lineEl.getElementsByTagName('coordinates')[0];
      if (!coordEl?.textContent) return;
      const parsed = parseKmlCoordinatesText(coordEl.textContent);
      if (parsed.length >= 2) {
        paths.push({
          id: `kml-line-${pmIndex}-${lineIdx}`,
          name,
          description,
          coordinates: parsed.map(([lat, lng]) => [lat, lng]),
          isPolygon: false,
          folder,
        });
      }
    });

    // 3. Polygons
    const polyEls = Array.from(pm.getElementsByTagName('Polygon'));
    polyEls.forEach((polyEl, polyIdx) => {
      const coordEl = polyEl.getElementsByTagName('coordinates')[0];
      if (!coordEl?.textContent) return;
      const parsed = parseKmlCoordinatesText(coordEl.textContent);
      if (parsed.length >= 3) {
        paths.push({
          id: `kml-poly-${pmIndex}-${polyIdx}`,
          name,
          description,
          coordinates: parsed.map(([lat, lng]) => [lat, lng]),
          isPolygon: true,
          folder,
        });
      }
    });

    // 4. gx:Track (Google Earth / GPS tracks)
    const gxTracks = Array.from(pm.getElementsByTagName('*')).filter(
      (el) => el.localName === 'Track'
    );
    gxTracks.forEach((trackEl, trackIdx) => {
      const gxCoords = Array.from(trackEl.getElementsByTagName('*')).filter(
        (el) => el.localName === 'coord'
      );
      const trackPts: Array<[number, number]> = [];
      gxCoords.forEach((c) => {
        const parts = (c.textContent || '').trim().split(/\s+/).map(Number);
        if (parts.length >= 2) {
          const [lng, lat] = parts;
          if (
            Number.isFinite(lat) &&
            Number.isFinite(lng) &&
            lat >= -90 &&
            lat <= 90 &&
            lng >= -180 &&
            lng <= 180 &&
            (lat !== 0 || lng !== 0)
          ) {
            trackPts.push([lat, lng]);
          }
        }
      });
      if (trackPts.length >= 2) {
        paths.push({
          id: `kml-track-${pmIndex}-${trackIdx}`,
          name,
          description,
          coordinates: trackPts,
          isPolygon: false,
          folder,
        });
      } else if (trackPts.length === 1) {
        points.push({
          id: `kml-track-pt-${pmIndex}-${trackIdx}`,
          name,
          description,
          lat: trackPts[0][0],
          lng: trackPts[0][1],
          folder,
        });
      }
    });
  });

  if (points.length === 0 && paths.length === 0) {
    throw new Error('KML 파일에서 유효한 좌표(포인트/경로)를 찾지 못했습니다.');
  }

  return {
    documentName,
    points,
    paths,
  };
}

function escapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildCountryKmlXml(params: {
  country: string;
  countryCode: string;
  diaries: DiaryEntry[];
}): string {
  const { country, diaries } = params;
  const sorted = sortDiariesChronological(diaries).filter(
    (d) =>
      d.location &&
      Number.isFinite(d.location.lat) &&
      Number.isFinite(d.location.lng) &&
      (d.location.lat !== 0 || d.location.lng !== 0)
  );

  const docTitle = `Hill's Blog - ${country} 지도 (${sorted.length}개 포인트)`;
  const placemarksXml = sorted
    .map((d, idx) => {
      const title = d.title || `${d.location.region || '여행 포인트'} #${idx + 1}`;
      const descLines = [
        `날짜: ${d.date} ${d.time || ''}`.trim(),
        d.location.region ? `지역: ${d.location.region}` : '',
        d.location.address ? `주소: ${d.location.address}` : '',
        d.location.landmark ? `장소: ${d.location.landmark}` : '',
        d.content ? `기록: ${d.content.slice(0, 320)}` : '',
      ].filter(Boolean);
      const timeIso = d.date ? `${d.date}T${(d.time || '00:00').slice(0, 5)}:00` : '';
      return `    <Placemark>
      <name>${escapeXml(title)}</name>
      <description>${escapeXml(descLines.join('\n'))}</description>${
        timeIso ? `\n      <TimeStamp><when>${escapeXml(timeIso)}</when></TimeStamp>` : ''
      }
      <styleUrl>#hills-point-style</styleUrl>
      <Point>
        <coordinates>${d.location.lng},${d.location.lat},0</coordinates>
      </Point>
    </Placemark>`;
    })
    .join('\n');

  const routeDiaries = sorted.filter(
    (d) => (d.location?.includeInDistance ?? d.includeInDistance ?? true) !== false
  );
  const routeXml =
    routeDiaries.length >= 2
      ? `
    <Placemark>
      <name>${escapeXml(`${country} 이동 경로 (${routeDiaries.length}지점)`)}</name>
      <description>${escapeXml(`${country} 여행 경로`)}</description>
      <styleUrl>#hills-route-style</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>
          ${routeDiaries.map((d) => `${d.location.lng},${d.location.lat},0`).join(' ')}
        </coordinates>
      </LineString>
    </Placemark>`
      : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(docTitle)}</name>
    <description>${escapeXml(`Hill's Blog에서 내보낸 ${country} 여행 KML 지도 파일`)}</description>
    <Style id="hills-point-style">
      <IconStyle>
        <color>ff0677d9</color>
        <scale>1.1</scale>
        <Icon>
          <href>https://maps.google.com/mapfiles/kml/paddle/ylw-circle.png</href>
        </Icon>
      </IconStyle>
    </Style>
    <Style id="hills-route-style">
      <LineStyle>
        <color>ff0677d9</color>
        <width>1.75</width>
      </LineStyle>
    </Style>
${placemarksXml}${routeXml}
  </Document>
</kml>`;
}

export function buildEditedKmlXml(params: {
  documentName: string;
  country: string;
  points: KmlPointFeature[];
  paths: KmlPathFeature[];
  rebuildRouteFromPoints?: boolean;
}): string {
  const { documentName, country, points, paths, rebuildRouteFromPoints = false } = params;

  const placemarksXml = points
    .filter((pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lng))
    .map((pt, idx) => {
      const name = (pt.name || `포인트 ${idx + 1}`).trim();
      const descXml = pt.description
        ? `\n      <description>${escapeXml(pt.description)}</description>`
        : '';
      const alt = typeof pt.altitude === 'number' && Number.isFinite(pt.altitude) ? pt.altitude : 0;
      return `    <Placemark>
      <name>${escapeXml(name)}</name>${descXml}
      <styleUrl>#hills-point-style</styleUrl>
      <Point>
        <coordinates>${pt.lng},${pt.lat},${alt}</coordinates>
      </Point>
    </Placemark>`;
    })
    .join('\n');

  let finalPaths = paths.filter((p) => p.coordinates.length >= (p.isPolygon ? 3 : 2));
  if (rebuildRouteFromPoints && points.length >= 2) {
    const polygons = finalPaths.filter((p) => p.isPolygon);
    const existingLine = finalPaths.find((p) => !p.isPolygon);
    const rebuiltLine: KmlPathFeature = {
      id: existingLine?.id || 'kml-edited-route',
      name: existingLine?.name || `${country || documentName} 이동 경로 (${points.length}지점)`,
      description: existingLine?.description || `${country || documentName} 수정된 이동 경로`,
      coordinates: points.map((pt) => [pt.lat, pt.lng] as [number, number]),
      isPolygon: false,
      folder: existingLine?.folder,
    };
    finalPaths = [rebuiltLine, ...polygons];
  }

  const pathsXml = finalPaths
    .map((path, idx) => {
      const coordStr = path.coordinates.map(([lat, lng]) => `${lng},${lat},0`).join(' ');
      const descXml = path.description
        ? `\n      <description>${escapeXml(path.description)}</description>`
        : '';
      if (path.isPolygon) {
        return `
    <Placemark>
      <name>${escapeXml(path.name || `영역 ${idx + 1}`)}</name>${descXml}
      <styleUrl>#hills-route-style</styleUrl>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${coordStr}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>`;
      }
      return `
    <Placemark>
      <name>${escapeXml(path.name || `이동 경로 ${idx + 1}`)}</name>${descXml}
      <styleUrl>#hills-route-style</styleUrl>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${coordStr}</coordinates>
      </LineString>
    </Placemark>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(documentName || `${country} 지도`)}</name>
    <description>${escapeXml(`Hill's Blog에서 편집한 ${country} 여행 KML 지도 파일`)}</description>
    <Style id="hills-point-style">
      <IconStyle>
        <color>ff0677d9</color>
        <scale>1.1</scale>
        <Icon>
          <href>https://maps.google.com/mapfiles/kml/paddle/ylw-circle.png</href>
        </Icon>
      </IconStyle>
    </Style>
    <Style id="hills-route-style">
      <LineStyle>
        <color>ff0677d9</color>
        <width>1.75</width>
      </LineStyle>
    </Style>
${placemarksXml}${pathsXml}
  </Document>
</kml>`;
}

export async function readKmlOrKmzFile(file: File): Promise<{ kmlContent: string; baseName: string }> {
  if (!file) {
    throw new Error('파일이 선택되지 않았습니다.');
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.kmz')) {
    if (file.size > MAX_KML_BYTES * 2) {
      throw new Error('KMZ 파일 크기가 너무 큽니다 (최대 12MB).');
    }
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const kmlEntries = Object.values(zip.files).filter(
      (entry) => !entry.dir && entry.name.toLowerCase().endsWith('.kml')
    );
    if (kmlEntries.length === 0) {
      throw new Error('KMZ 압축 파일 내부에 .kml 파일이 없습니다.');
    }
    const preferred =
      kmlEntries.find((e) => e.name.toLowerCase() === 'doc.kml') || kmlEntries[0];
    const kmlContent = await preferred.async('string');
    if (new Blob([kmlContent]).size > MAX_KML_BYTES) {
      throw new Error('KML 내용이 너무 큽니다 (최대 6MB).');
    }
    return {
      kmlContent,
      baseName: file.name.replace(/\.(kmz|kml)$/i, ''),
    };
  }

  if (file.size > MAX_KML_BYTES) {
    throw new Error('KML 파일 크기가 너무 큽니다 (최대 6MB).');
  }
  const kmlContent = await file.text();
  return {
    kmlContent,
    baseName: file.name.replace(/\.(kml|xml)$/i, ''),
  };
}

export function sanitizeKmlFileName(name: string): string {
  const cleaned = String(name || 'map')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '_');
  const base = cleaned.replace(/\.kml$/i, '') || 'map';
  return `${base}.kml`;
}

export function triggerKmlFileDownload(fileName: string, kmlContent: string): void {
  const safeName = sanitizeKmlFileName(fileName);
  const blob = new Blob([kmlContent], {
    type: 'application/vnd.google-earth.kml+xml;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatKmlBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function mergeKmlFileRecord(a: KmlFileRecord, b: KmlFileRecord): KmlFileRecord {
  return (a.updatedAt || 0) >= (b.updatedAt || 0) ? a : b;
}
