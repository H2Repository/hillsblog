import L from 'leaflet';
import { getLocalMeta, setLocalMeta } from './localDb';

export const OSM_TILE_CACHE_NAME = 'osm-tile-cache-v2';
export const OSM_TILE_MAX_ENTRIES = 35000;
const OFFLINE_COUNTRY_MAPS_META_KEY = 'hills_offline_country_maps_v1';
const OFFLINE_TILE_COUNT_LS_KEY = 'hills_offline_tile_count_v1';

export type OfflineMapResolution = 'standard' | '5x' | '7x';

const OSM_SUBDOMAINS = ['a', 'b', 'c'] as const;

let tileCachePromise: Promise<Cache> | null = null;
const TILE_MEMORY_CACHE_LIMIT = 320;
const tileMemoryObjectUrlCache = new Map<string, string>();
const PARENT_BLOB_CACHE_LIMIT = 24;
const parentTileBlobCache = new Map<string, Blob>();
let consecutiveNetFailures = 0;
let networkCooldownUntil = 0;

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    consecutiveNetFailures = 0;
    networkCooldownUntil = 0;
  });
}

function getTileCache(): Promise<Cache> | null {
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  if (!tileCachePromise) {
    tileCachePromise = caches.open(OSM_TILE_CACHE_NAME).catch((err) => {
      tileCachePromise = null;
      throw err;
    });
  }
  return tileCachePromise;
}

function rememberMemoryTileUrl(tileKey: string, objectUrl: string) {
  if (tileMemoryObjectUrlCache.has(tileKey)) {
    const existing = tileMemoryObjectUrlCache.get(tileKey);
    tileMemoryObjectUrlCache.delete(tileKey);
    if (existing && existing !== objectUrl) {
      window.setTimeout(() => URL.revokeObjectURL(existing), 5000);
    }
  }
  tileMemoryObjectUrlCache.set(tileKey, objectUrl);
  while (tileMemoryObjectUrlCache.size > TILE_MEMORY_CACHE_LIMIT) {
    const oldestKey = tileMemoryObjectUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = tileMemoryObjectUrlCache.get(oldestKey);
    tileMemoryObjectUrlCache.delete(oldestKey);
    if (oldestUrl) {
      window.setTimeout(() => URL.revokeObjectURL(oldestUrl), 5000);
    }
  }
}

function getMemoryTileUrl(tileKey: string): string | undefined {
  const found = tileMemoryObjectUrlCache.get(tileKey);
  if (found) {
    tileMemoryObjectUrlCache.delete(tileKey);
    tileMemoryObjectUrlCache.set(tileKey, found);
  }
  return found;
}

function clearMemoryTileCaches() {
  for (const url of tileMemoryObjectUrlCache.values()) {
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  tileMemoryObjectUrlCache.clear();
  parentTileBlobCache.clear();
}

function writeCachedTileCountFast(count: number) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(OFFLINE_TILE_COUNT_LS_KEY, String(Math.max(0, Math.floor(count))));
    }
  } catch {}
}

export function getCachedOfflineTileCountFast(): number {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(OFFLINE_TILE_COUNT_LS_KEY);
      const parsed = raw ? Number(raw) : 0;
      return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
    }
  } catch {}
  return 0;
}

function isEffectivelyOffline(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  return Date.now() < networkCooldownUntil;
}

export interface TileCoord {
  x: number;
  y: number;
  z: number;
}

export interface OfflineTileDownloadProgress {
  total: number;
  completed: number;
  downloaded: number;
  skipped: number;
  failed: number;
}

export interface OfflineTileDownloadResult extends OfflineTileDownloadProgress {
  cachedTileKeys: string[];
}

export interface OfflineCountryMapRecord {
  countryCode: string;
  countryName: string;
  flag: string;
  tileKeys: string[];
  tileCount: number;
  updatedAt: number;
  resolution?: OfflineMapResolution;
}

export function getOsmTileUrl(x: number, y: number, z: number): string {
  const s = OSM_SUBDOMAINS[Math.abs(x + y) % OSM_SUBDOMAINS.length];
  return `https://${s}.tile.openstreetmap.org/${z}/${x}/${y}.png`;
}

function getAllOsmTileCandidateUrls(x: number, y: number, z: number): string[] {
  const primary = getOsmTileUrl(x, y, z);
  const candidates = [primary];
  for (const s of OSM_SUBDOMAINS) {
    const url = `https://${s}.tile.openstreetmap.org/${z}/${x}/${y}.png`;
    if (url !== primary) candidates.push(url);
  }
  candidates.push(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`);
  return candidates;
}

async function matchTileInCache(
  cache: Cache,
  x: number,
  y: number,
  z: number
): Promise<Response | undefined> {
  const candidates = getAllOsmTileCandidateUrls(x, y, z);
  const primaryMatch = await cache.match(candidates[0]);
  if (primaryMatch) return primaryMatch;
  if (candidates.length <= 1) return undefined;
  const fallbackMatches = await Promise.all(
    candidates.slice(1).map((url) => cache.match(url).catch(() => undefined))
  );
  return fallbackMatches.find((m): m is Response => Boolean(m));
}

export function latLngToTile(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

function addCenteredBoxTilesAtZoom(
  seen: Set<string>,
  result: TileCoord[],
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  centerX: number,
  centerY: number,
  z: number,
  maxTotal: number
): boolean {
  const candidates: Array<{ x: number; y: number; distSq: number }> = [];
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      const dx = x - centerX;
      const dy = y - centerY;
      candidates.push({ x, y, distSq: dx * dx + dy * dy });
    }
  }
  candidates.sort((a, b) => a.distSq - b.distSq);

  for (const { x, y } of candidates) {
    if (result.length >= maxTotal) return false;
    const key = `${z}/${x}/${y}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ x, y, z });
    }
  }
  return result.length < maxTotal;
}

export function collectBoundsTileCoords(
  bounds: L.LatLngBounds,
  currentZoom: number,
  maxTiles?: number,
  resolution: OfflineMapResolution = '7x'
): TileCoord[] {
  const is7x = resolution === '7x';
  const is5x = resolution === '5x';
  const isHighRes = is7x || is5x;
  const tileLimit = maxTiles ?? (is7x ? 7000 : is5x ? 4500 : 900);
  const maxAllowedZoom = is7x ? 19 : is5x ? 18 : 15;
  const sw = bounds.getSouthWest();
  const ne = bounds.getNorthEast();
  const center = bounds.getCenter();
  const clampedBaseZoom = Math.max(6, Math.min(maxAllowedZoom, Math.round(currentZoom)));

  const zoomCandidates = is7x
    ? Array.from(
        new Set([
          Math.max(6, clampedBaseZoom - 1),
          clampedBaseZoom,
          Math.min(maxAllowedZoom, clampedBaseZoom + 1),
          Math.min(maxAllowedZoom, clampedBaseZoom + 2),
          Math.min(maxAllowedZoom, clampedBaseZoom + 3),
          Math.min(maxAllowedZoom, clampedBaseZoom + 4),
        ])
      ).sort((a, b) => a - b)
    : is5x
      ? Array.from(
          new Set([
            Math.max(6, clampedBaseZoom - 1),
            clampedBaseZoom,
            Math.min(maxAllowedZoom, clampedBaseZoom + 1),
            Math.min(maxAllowedZoom, clampedBaseZoom + 2),
            Math.min(maxAllowedZoom, clampedBaseZoom + 3),
          ])
        ).sort((a, b) => a - b)
      : Array.from(
          new Set([
            Math.max(6, clampedBaseZoom - 2),
            Math.max(6, clampedBaseZoom - 1),
            clampedBaseZoom,
            Math.min(maxAllowedZoom, clampedBaseZoom + 1),
            Math.min(maxAllowedZoom, clampedBaseZoom + 2),
          ])
        ).sort((a, b) => a - b);

  const seen = new Set<string>();
  const result: TileCoord[] = [];

  for (const z of zoomCandidates) {
    const minTile = latLngToTile(ne.lat, sw.lng, z);
    const maxTile = latLngToTile(sw.lat, ne.lng, z);
    const minX = Math.max(0, Math.min(minTile.x, maxTile.x));
    const maxX = Math.max(minTile.x, maxTile.x);
    const minY = Math.max(0, Math.min(minTile.y, maxTile.y));
    const maxY = Math.max(minTile.y, maxTile.y);

    const spanCount = (maxX - minX + 1) * (maxY - minY + 1);
    if (result.length > 0 && result.length + spanCount > tileLimit) {
      if (isHighRes && result.length < tileLimit) {
        // Reserve budget across remaining higher zoom levels so center reaches +3~+4 zoom (up to z19)
        const remainingZooms = zoomCandidates.filter((cand) => cand >= z).length;
        const remainingBudget = tileLimit - result.length;
        const perZoomCap = Math.max(64, Math.floor(remainingBudget / Math.max(1, remainingZooms)));
        const layerTargetTotal = Math.min(tileLimit, result.length + perZoomCap);
        const centerTile = latLngToTile(center.lat, center.lng, z);
        addCenteredBoxTilesAtZoom(
          seen,
          result,
          minX,
          maxX,
          minY,
          maxY,
          centerTile.x,
          centerTile.y,
          z,
          layerTargetTotal
        );
        continue;
      }
      break;
    }

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        const key = `${z}/${x}/${y}`;
        if (!seen.has(key)) {
          seen.add(key);
          result.push({ x, y, z });
          if (result.length >= tileLimit) return result;
        }
      }
    }
  }

  return result;
}

function addTileNeighborhood(
  seen: Set<string>,
  result: TileCoord[],
  lat: number,
  lng: number,
  z: number,
  radius: number,
  maxTiles: number
): boolean {
  const n = Math.pow(2, z);
  const center = latLngToTile(lat, lng, z);
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      const tx = center.x + dx;
      const ty = center.y + dy;
      if (tx < 0 || tx >= n || ty < 0 || ty >= n) continue;
      const key = `${z}/${tx}/${ty}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({ x: tx, y: ty, z });
        if (result.length >= maxTiles) return false;
      }
    }
  }
  return true;
}

function interpolateRouteSegments(
  segments: Array<Array<[number, number]>>,
  stepDeg: number = 0.015
): Array<[number, number]> {
  const sampled: Array<[number, number]> = [];
  for (const seg of segments) {
    if (seg.length === 0) continue;
    sampled.push(seg[0]);
    for (let i = 1; i < seg.length; i++) {
      const [lat1, lng1] = seg[i - 1];
      const [lat2, lng2] = seg[i];
      const dLat = lat2 - lat1;
      const dLng = lng2 - lng1;
      const dist = Math.hypot(dLat, dLng);
      if (dist > stepDeg) {
        const steps = Math.min(500, Math.ceil(dist / stepDeg));
        for (let s = 1; s < steps; s++) {
          const ratio = s / steps;
          sampled.push([lat1 + dLat * ratio, lng1 + dLng * ratio]);
        }
      }
      sampled.push([lat2, lng2]);
    }
  }
  return sampled;
}

export function collectRouteTileCoords(params: {
  standalonePoints: Array<[number, number]>;
  routeSegments: Array<Array<[number, number]>>;
  maxTiles?: number;
  resolution?: OfflineMapResolution;
}): TileCoord[] {
  const res = params.resolution ?? '7x';
  const is7x = res === '7x';
  const is5x = res === '5x';
  const maxTiles = params.maxTiles ?? (is7x ? 9000 : is5x ? 6000 : 1800);
  const standalonePoints = params.standalonePoints.filter(
    ([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng)
  );
  const allSampledPoints = [
    ...standalonePoints,
    ...interpolateRouteSegments(params.routeSegments, is7x ? 0.0025 : is5x ? 0.004 : 0.012),
  ].filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng));

  if (allSampledPoints.length === 0) return [];

  const seen = new Set<string>();
  const result: TileCoord[] = [];

  // 1. Wide overview zooms (8, 9, 10, 11) so zoomed-out route maps always render
  const overviewZooms: Array<{ z: number; radius: number }> = [
    { z: 8, radius: 1 },
    { z: 9, radius: 1 },
    { z: 10, radius: 1 },
    { z: 11, radius: 1 },
  ];
  for (const { z, radius } of overviewZooms) {
    for (const [lat, lng] of allSampledPoints) {
      if (!addTileNeighborhood(seen, result, lat, lng, z, radius, maxTiles)) {
        return result;
      }
    }
  }

  // 2. Lock in building/alley zooms around exact diary & KML waypoints first (7x reaches z19)
  if ((is7x || is5x) && standalonePoints.length > 0) {
    const waypointZooms: Array<{ z: number; radius: number }> = is7x
      ? [
          { z: 14, radius: 1 },
          { z: 15, radius: 1 },
          { z: 16, radius: 1 },
          { z: 17, radius: 1 },
          { z: 18, radius: 1 },
          { z: 19, radius: 0 },
        ]
      : [
          { z: 14, radius: 1 },
          { z: 15, radius: 1 },
          { z: 16, radius: 0 },
          { z: 17, radius: 0 },
          { z: 18, radius: 0 },
        ];
    const waypointCap = Math.min(maxTiles, result.length + (is7x ? 3600 : 2200));
    for (const { z, radius } of waypointZooms) {
      let stopped = false;
      for (const [lat, lng] of standalonePoints) {
        if (!addTileNeighborhood(seen, result, lat, lng, z, radius, waypointCap)) {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
    }
  }

  // 3. Corridor detail zooms along routes & points (7x reaches z18 corridor-wide)
  const detailZooms: Array<{ z: number; radius: number }> = is7x
    ? [
        { z: 12, radius: 1 },
        { z: 13, radius: 1 },
        { z: 14, radius: 1 },
        { z: 15, radius: 1 },
        { z: 16, radius: 1 },
        { z: 17, radius: 0 },
        { z: 18, radius: 0 },
      ]
    : is5x
      ? [
          { z: 12, radius: 1 },
          { z: 13, radius: 1 },
          { z: 14, radius: 1 },
          { z: 15, radius: 1 },
          { z: 16, radius: 0 },
          { z: 17, radius: 0 },
        ]
      : [
          { z: 12, radius: 1 },
          { z: 13, radius: 1 },
          { z: 14, radius: 0 },
        ];
  for (const { z, radius } of detailZooms) {
    for (const [lat, lng] of allSampledPoints) {
      if (!addTileNeighborhood(seen, result, lat, lng, z, radius, maxTiles)) {
        return result;
      }
    }
  }

  return result;
}

export interface LatLngBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export const COUNTRY_OFFLINE_MAP_BOUNDS: Record<string, LatLngBox> = {
  KR: { minLat: 33.0, maxLat: 38.7, minLng: 124.5, maxLng: 131.9 },
  TH: { minLat: 5.6, maxLat: 20.5, minLng: 97.3, maxLng: 105.7 },
  VN: { minLat: 8.4, maxLat: 23.4, minLng: 102.1, maxLng: 109.5 },
  JP: { minLat: 24.0, maxLat: 45.6, minLng: 122.9, maxLng: 146.0 },
  TW: { minLat: 21.8, maxLat: 25.4, minLng: 119.3, maxLng: 122.1 },
  LA: { minLat: 13.9, maxLat: 22.51, minLng: 100.08, maxLng: 107.7 },
  KH: { minLat: 10.4, maxLat: 14.7, minLng: 102.3, maxLng: 107.7 },
  MY: { minLat: 0.85, maxLat: 7.4, minLng: 99.6, maxLng: 119.3 },
  SG: { minLat: 1.15, maxLat: 1.48, minLng: 103.6, maxLng: 104.05 },
  CN: { minLat: 18.1, maxLat: 53.6, minLng: 73.5, maxLng: 134.8 },
  ID: { minLat: -11.0, maxLat: 6.1, minLng: 95.0, maxLng: 141.0 },
  PH: { minLat: 4.6, maxLat: 21.1, minLng: 116.9, maxLng: 126.6 },
  NL: { minLat: 50.7, maxLat: 53.6, minLng: 3.3, maxLng: 7.25 },
  AT: { minLat: 46.37, maxLat: 49.02, minLng: 9.53, maxLng: 17.17 },
  DE: { minLat: 47.27, maxLat: 55.06, minLng: 5.87, maxLng: 15.04 },
  FR: { minLat: 41.33, maxLat: 51.09, minLng: -5.14, maxLng: 9.56 },
  CH: { minLat: 45.82, maxLat: 47.81, minLng: 5.96, maxLng: 10.49 },
  IT: { minLat: 36.65, maxLat: 47.09, minLng: 6.63, maxLng: 18.52 },
  ES: { minLat: 36.0, maxLat: 43.79, minLng: -9.3, maxLng: 4.33 },
  GB: { minLat: 49.9, maxLat: 60.86, minLng: -8.65, maxLng: 1.77 },
  US: { minLat: 24.5, maxLat: 49.4, minLng: -124.8, maxLng: -66.9 },
  AU: { minLat: -43.7, maxLat: -10.0, minLng: 113.0, maxLng: 153.7 },
  NZ: { minLat: -47.3, maxLat: -34.3, minLng: 166.4, maxLng: 178.6 },
};

export function getCountryOfflineBounds(
  countryCode: string,
  fallbackPoints: Array<[number, number]> = []
): LatLngBox | null {
  const known = COUNTRY_OFFLINE_MAP_BOUNDS[countryCode.toUpperCase()];
  if (known) return known;

  const valid = fallbackPoints.filter(
    ([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)
  );
  if (valid.length === 0) return null;

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const [lat, lng] of valid) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  const pad = 0.25;
  return {
    minLat: Math.max(-85, minLat - pad),
    maxLat: Math.min(85, maxLat + pad),
    minLng: Math.max(-180, minLng - pad),
    maxLng: Math.min(180, maxLng + pad),
  };
}

function addBoxTilesAtZoom(
  seen: Set<string>,
  result: TileCoord[],
  box: LatLngBox,
  z: number,
  maxTotal: number,
  allowPartialFromCenter: boolean = false
): boolean {
  const minTile = latLngToTile(box.maxLat, box.minLng, z);
  const maxTile = latLngToTile(box.minLat, box.maxLng, z);
  const minX = Math.max(0, Math.min(minTile.x, maxTile.x));
  const maxX = Math.max(minTile.x, maxTile.x);
  const minY = Math.max(0, Math.min(minTile.y, maxTile.y));
  const maxY = Math.max(minTile.y, maxTile.y);

  const spanCount = (maxX - minX + 1) * (maxY - minY + 1);
  if (result.length > 0 && result.length + spanCount > maxTotal) {
    if (allowPartialFromCenter && result.length < maxTotal) {
      const centerLat = (box.minLat + box.maxLat) / 2;
      const centerLng = (box.minLng + box.maxLng) / 2;
      const centerTile = latLngToTile(centerLat, centerLng, z);
      return addCenteredBoxTilesAtZoom(
        seen,
        result,
        minX,
        maxX,
        minY,
        maxY,
        centerTile.x,
        centerTile.y,
        z,
        maxTotal
      );
    }
    return false;
  }

  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      const key = `${z}/${x}/${y}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({ x, y, z });
        if (result.length >= maxTotal) return false;
      }
    }
  }
  return true;
}

export function collectCountryTileCoords(params: {
  countryCode: string;
  standalonePoints?: Array<[number, number]>;
  routeSegments?: Array<Array<[number, number]>>;
  maxTiles?: number;
  resolution?: OfflineMapResolution;
}): TileCoord[] {
  const res = params.resolution ?? '7x';
  const is7x = res === '7x';
  const is5x = res === '5x';
  const maxTiles = params.maxTiles ?? (is7x ? 10000 : is5x ? 6500 : 1800);
  const standalonePoints = (params.standalonePoints || []).filter(
    ([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng)
  );
  const routeSegments = params.routeSegments || [];
  const sampledPoints = [
    ...standalonePoints,
    ...interpolateRouteSegments(routeSegments, is7x ? 0.0025 : is5x ? 0.004 : 0.012),
  ];

  const box = getCountryOfflineBounds(params.countryCode, sampledPoints);
  if (!box && sampledPoints.length === 0) return [];

  const seen = new Set<string>();
  const result: TileCoord[] = [];

  // 1. Country-wide overview zooms (5, 6, 7, 8)
  if (box) {
    for (const z of [5, 6, 7, 8]) {
      if (!addBoxTilesAtZoom(seen, result, box, z, maxTiles)) break;
    }
  }

  // 2. High-detail zooms along user's diary/KML routes inside this country (7x reaches z19)
  if (sampledPoints.length > 0) {
    if ((is7x || is5x) && standalonePoints.length > 0) {
      const waypointCap = Math.min(maxTiles, result.length + (is7x ? 2400 : 1400));
      const waypointZooms: Array<{ z: number; radius: number }> = is7x
        ? [
            { z: 14, radius: 1 },
            { z: 15, radius: 1 },
            { z: 16, radius: 1 },
            { z: 17, radius: 1 },
            { z: 18, radius: 1 },
            { z: 19, radius: 0 },
          ]
        : [
            { z: 14, radius: 1 },
            { z: 15, radius: 1 },
            { z: 16, radius: 0 },
            { z: 17, radius: 0 },
            { z: 18, radius: 0 },
          ];
      for (const { z, radius } of waypointZooms) {
        let stopped = false;
        for (const [lat, lng] of standalonePoints) {
          if (!addTileNeighborhood(seen, result, lat, lng, z, radius, waypointCap)) {
            stopped = true;
            break;
          }
        }
        if (stopped) break;
      }
    }

    const detailCap = Math.min(maxTiles, result.length + (is7x ? 4800 : is5x ? 3200 : 900));
    const routeZooms: Array<{ z: number; radius: number }> = is7x
      ? [
          { z: 11, radius: 1 },
          { z: 12, radius: 1 },
          { z: 13, radius: 1 },
          { z: 14, radius: 1 },
          { z: 15, radius: 1 },
          { z: 16, radius: 1 },
          { z: 17, radius: 0 },
          { z: 18, radius: 0 },
        ]
      : is5x
        ? [
            { z: 11, radius: 1 },
            { z: 12, radius: 1 },
            { z: 13, radius: 1 },
            { z: 14, radius: 1 },
            { z: 15, radius: 1 },
            { z: 16, radius: 0 },
            { z: 17, radius: 0 },
          ]
        : [
            { z: 11, radius: 1 },
            { z: 12, radius: 1 },
            { z: 13, radius: 1 },
            { z: 14, radius: 0 },
          ];
    for (const { z, radius } of routeZooms) {
      let stopped = false;
      for (const [lat, lng] of sampledPoints) {
        if (!addTileNeighborhood(seen, result, lat, lng, z, radius, detailCap)) {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
    }
  }

  // 3. Fill remaining budget with country-wide regional zooms
  if (box) {
    const regionalZooms = is7x
      ? [9, 10, 11, 12, 13, 14, 15]
      : is5x
        ? [9, 10, 11, 12, 13, 14]
        : [9, 10, 11, 12];
    for (const z of regionalZooms) {
      if (!addBoxTilesAtZoom(seen, result, box, z, maxTiles, is7x || is5x)) break;
    }
  }

  return result;
}

export async function getSavedOfflineCountryMaps(): Promise<OfflineCountryMapRecord[]> {
  try {
    const raw = await getLocalMeta<OfflineCountryMapRecord[]>(OFFLINE_COUNTRY_MAPS_META_KEY);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item.countryCode === 'string')
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  } catch {
    return [];
  }
}

export async function saveOfflineCountryMapRecord(
  record: OfflineCountryMapRecord
): Promise<OfflineCountryMapRecord[]> {
  const existing = await getSavedOfflineCountryMaps();
  const code = record.countryCode.toUpperCase();
  const next = [
    { ...record, countryCode: code },
    ...existing.filter((item) => item.countryCode.toUpperCase() !== code),
  ].sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  await setLocalMeta(OFFLINE_COUNTRY_MAPS_META_KEY, next);
  return next;
}

export async function deleteOfflineCountryMap(countryCode: string): Promise<{
  records: OfflineCountryMapRecord[];
  deletedTiles: number;
}> {
  const targetCode = countryCode.toUpperCase();
  const existing = await getSavedOfflineCountryMaps();
  const target = existing.find((item) => item.countryCode.toUpperCase() === targetCode);
  const remaining = existing.filter((item) => item.countryCode.toUpperCase() !== targetCode);
  await setLocalMeta(OFFLINE_COUNTRY_MAPS_META_KEY, remaining);

  if (!target || typeof window === 'undefined' || !('caches' in window)) {
    return { records: remaining, deletedTiles: 0 };
  }

  const protectedKeys = new Set<string>();
  remaining.forEach((item) => {
    item.tileKeys?.forEach((key) => protectedKeys.add(key));
  });

  let deletedTiles = 0;
  try {
    const cache = await (getTileCache() || caches.open(OSM_TILE_CACHE_NAME));
    for (const key of target.tileKeys || []) {
      if (protectedKeys.has(key)) continue;
      const parts = key.split('/');
      if (parts.length !== 3) continue;
      const z = Number(parts[0]);
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      if (!Number.isFinite(z) || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      const candidates = getAllOsmTileCandidateUrls(x, y, z);
      let deletedThisTile = false;
      for (const url of candidates) {
        const removed = await cache.delete(url);
        if (removed) deletedThisTile = true;
      }
      if (deletedThisTile) deletedTiles += 1;
    }
  } catch {}

  clearMemoryTileCaches();
  return { records: remaining, deletedTiles };
}

export async function getOfflineTileCount(): Promise<number> {
  if (typeof window === 'undefined' || !('caches' in window)) return 0;
  try {
    const cache = await (getTileCache() || caches.open(OSM_TILE_CACHE_NAME));
    const keys = await cache.keys();
    writeCachedTileCountFast(keys.length);
    return keys.length;
  } catch {
    return getCachedOfflineTileCountFast();
  }
}

export async function clearOfflineTileCache(): Promise<void> {
  try {
    await setLocalMeta(OFFLINE_COUNTRY_MAPS_META_KEY, []);
  } catch {}
  clearMemoryTileCaches();
  tileCachePromise = null;
  writeCachedTileCountFast(0);
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    await caches.delete(OSM_TILE_CACHE_NAME);
  } catch {}
}

export async function downloadOfflineTiles(params: {
  coords: TileCoord[];
  signal?: AbortSignal;
  concurrency?: number;
  forceRefresh?: boolean;
  onProgress?: (progress: OfflineTileDownloadProgress) => void;
}): Promise<OfflineTileDownloadResult> {
  const { coords, signal, concurrency = 4, forceRefresh = false, onProgress } = params;
  const progress: OfflineTileDownloadProgress = {
    total: coords.length,
    completed: 0,
    downloaded: 0,
    skipped: 0,
    failed: 0,
  };
  const cachedTileKeys: string[] = [];

  if (coords.length === 0 || typeof window === 'undefined' || !('caches' in window)) {
    onProgress?.({ ...progress });
    return { ...progress, cachedTileKeys };
  }

  const cache = await (getTileCache() || caches.open(OSM_TILE_CACHE_NAME));
  let cursor = 0;
  let lastEmitAt = 0;

  const emitProgress = (force = false) => {
    const now = Date.now();
    if (force || progress.completed >= coords.length || now - lastEmitAt >= 80) {
      lastEmitAt = now;
      onProgress?.({ ...progress });
    }
  };
  emitProgress(true);

  const worker = async () => {
    while (cursor < coords.length) {
      if (signal?.aborted) break;
      const idx = cursor++;
      const { x, y, z } = coords[idx];
      const url = getOsmTileUrl(x, y, z);
      const tileKey = `${z}/${x}/${y}`;

      try {
        if (!forceRefresh) {
          const existing = await matchTileInCache(cache, x, y, z);
          if (existing) {
            cachedTileKeys.push(tileKey);
            progress.skipped += 1;
            progress.completed += 1;
            emitProgress();
            continue;
          }
        }

        let res: Response | null = null;
        try {
          const corsRes = await fetch(url, { mode: 'cors', cache: 'reload', signal });
          if (corsRes.ok) {
            res = corsRes;
          }
        } catch (err: any) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
        }

        if (!res) {
          const opaqueRes = await fetch(url, { mode: 'no-cors', cache: 'reload', signal });
          if (opaqueRes.type === 'opaque' || opaqueRes.ok) {
            res = opaqueRes;
          }
        }

        if (res) {
          await cache.put(url, res);
          cachedTileKeys.push(tileKey);
          progress.downloaded += 1;
        } else {
          progress.failed += 1;
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || signal?.aborted) break;
        progress.failed += 1;
      }

      progress.completed += 1;
      emitProgress();
    }
  };

  const workerCount = Math.min(Math.max(1, concurrency), coords.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (progress.downloaded > 0) {
    clearMemoryTileCaches();
  }
  emitProgress(true);

  return { ...progress, cachedTileKeys };
}

function rememberParentBlob(key: string, blob: Blob) {
  if (parentTileBlobCache.has(key)) {
    parentTileBlobCache.delete(key);
  }
  parentTileBlobCache.set(key, blob);
  while (parentTileBlobCache.size > PARENT_BLOB_CACHE_LIMIT) {
    const oldest = parentTileBlobCache.keys().next().value;
    if (!oldest) break;
    parentTileBlobCache.delete(oldest);
  }
}

async function renderUpscaledSubTileBlob(
  parentBlob: Blob,
  x: number,
  y: number,
  shift: number
): Promise<Blob | null> {
  if (typeof document === 'undefined' || shift <= 0) return null;
  const scale = 1 << shift;
  const subX = ((x % scale) + scale) % scale;
  const subY = ((y % scale) + scale) % scale;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  let bitmap: ImageBitmap | null = null;
  let fallbackImgUrl: string | null = null;
  try {
    let source: CanvasImageSource;
    let srcWidth = 256;
    let srcHeight = 256;

    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(parentBlob);
      source = bitmap;
      srcWidth = bitmap.width || 256;
      srcHeight = bitmap.height || 256;
    } else {
      const img = new Image();
      fallbackImgUrl = URL.createObjectURL(parentBlob);
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Parent tile image decode failed'));
        img.src = fallbackImgUrl!;
      });
      source = img;
      srcWidth = img.naturalWidth || 256;
      srcHeight = img.naturalHeight || 256;
    }

    const sW = srcWidth / scale;
    const sH = srcHeight / scale;
    const sx = subX * sW;
    const sy = subY * sH;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(source, sx, sy, sW, sH, 0, 0, 256, 256);

    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((outBlob) => resolve(outBlob), 'image/png');
    });
  } catch {
    return null;
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
    if (fallbackImgUrl) {
      URL.revokeObjectURL(fallbackImgUrl);
    }
  }
}

async function tryBuildAncestorTileObjectUrl(
  cache: Cache,
  x: number,
  y: number,
  z: number,
  targetTileKey: string
): Promise<string | null> {
  const minAncestorZoom = Math.max(4, z - 6);
  for (let pz = z - 1; pz >= minAncestorZoom; pz--) {
    const shift = z - pz;
    const scale = 1 << shift;
    const px = Math.floor(x / scale);
    const py = Math.floor(y / scale);
    const parentKey = `${pz}/${px}/${py}`;

    let parentBlob = parentTileBlobCache.get(parentKey);
    if (!parentBlob) {
      const parentRes = await matchTileInCache(cache, px, py, pz);
      if (!parentRes || parentRes.type === 'opaque') continue;
      const blob = await parentRes.blob();
      if (!blob || blob.size === 0) continue;
      parentBlob = blob;
      rememberParentBlob(parentKey, blob);
    }

    const subBlob = await renderUpscaledSubTileBlob(parentBlob, x, y, shift);
    if (!subBlob) continue;
    const objectUrl = URL.createObjectURL(subBlob);
    rememberMemoryTileUrl(targetTileKey, objectUrl);
    return objectUrl;
  }
  return null;
}

export function createOfflineOsmTileLayer(): L.TileLayer {
  const OfflineTileLayerClass = L.TileLayer.extend({
    createTile(this: L.TileLayer, coords: L.Coords, done: L.DoneCallback) {
      const tile = document.createElement('img');
      tile.alt = '';
      tile.draggable = false;
      tile.setAttribute('role', 'presentation');

      const z = coords.z;
      const x = coords.x;
      const y = coords.y;
      const tileKey = `${z}/${x}/${y}`;
      const primaryUrl = getOsmTileUrl(x, y, z);
      let isCancelled = false;
      const fetchAbortController = new AbortController();

      const loadFromObjectUrl = (objectUrl: string) => {
        if (isCancelled) return;
        tile.onload = () => {
          if (!isCancelled) done(undefined, tile);
        };
        tile.onerror = () => {
          if (!isCancelled) done(new Error('Tile decode failed'), tile);
        };
        tile.src = objectUrl;
      };

      const loadViaStandardImg = () => {
        if (isCancelled) return;
        tile.onload = () => {
          if (!isCancelled) done(undefined, tile);
        };
        tile.onerror = () => {
          if (!isCancelled) done(new Error('Tile load failed'), tile);
        };
        tile.src = primaryUrl;
      };

      const loadFromBlobResponse = async (res: Response) => {
        const blob = await res.blob();
        if (isCancelled) return;
        if (!blob || blob.size === 0) {
          throw new Error('Empty tile blob');
        }
        const objectUrl = URL.createObjectURL(blob);
        rememberMemoryTileUrl(tileKey, objectUrl);
        loadFromObjectUrl(objectUrl);
      };

      const memHit = getMemoryTileUrl(tileKey);
      if (memHit) {
        loadFromObjectUrl(memHit);
        tile.addEventListener('remove', () => {
          isCancelled = true;
        });
        return tile;
      }

      (async () => {
        let cache: Cache | null = null;
        try {
          const cachePromise = getTileCache();
          if (cachePromise) {
            cache = await cachePromise;
            if (isCancelled) return;

            const cached = await matchTileInCache(cache, x, y, z);
            if (isCancelled) return;
            if (cached) {
              if (cached.type !== 'opaque') {
                await loadFromBlobResponse(cached);
                return;
              }
              const hasSwController =
                typeof navigator !== 'undefined' && Boolean(navigator.serviceWorker?.controller);
              if (hasSwController || !isEffectivelyOffline()) {
                loadViaStandardImg();
                return;
              }
            }
          }
        } catch {}

        if (isCancelled) return;

        if (isEffectivelyOffline()) {
          if (cache) {
            const ancestorUrl = await tryBuildAncestorTileObjectUrl(cache, x, y, z, tileKey);
            if (isCancelled) return;
            if (ancestorUrl) {
              loadFromObjectUrl(ancestorUrl);
              return;
            }
          }
          done(new Error('Offline and tile not cached'), tile);
          return;
        }

        const timeoutId = window.setTimeout(() => {
          fetchAbortController.abort();
        }, 2800);

        try {
          const netRes = await fetch(primaryUrl, {
            mode: 'cors',
            signal: fetchAbortController.signal,
          });
          window.clearTimeout(timeoutId);
          if (isCancelled) return;
          if (netRes.ok) {
            consecutiveNetFailures = 0;
            networkCooldownUntil = 0;
            if (cache) {
              cache.put(primaryUrl, netRes.clone()).catch(() => {});
            }
            await loadFromBlobResponse(netRes);
            return;
          }
          if (netRes.type === 'opaque') {
            loadViaStandardImg();
            return;
          }
        } catch {
          window.clearTimeout(timeoutId);
          if (isCancelled) return;
          consecutiveNetFailures += 1;
          if (consecutiveNetFailures >= 2) {
            networkCooldownUntil = Date.now() + 12000;
          }
          if (cache) {
            const ancestorUrl = await tryBuildAncestorTileObjectUrl(cache, x, y, z, tileKey);
            if (isCancelled) return;
            if (ancestorUrl) {
              loadFromObjectUrl(ancestorUrl);
              return;
            }
          }
          done(new Error('Tile fetch timed out or unreachable'), tile);
          return;
        }

        loadViaStandardImg();
      })();

      tile.addEventListener('remove', () => {
        isCancelled = true;
        fetchAbortController.abort();
      });

      return tile;
    },
  }) as unknown as new (urlTemplate: string, options?: L.TileLayerOptions) => L.TileLayer;

  return new OfflineTileLayerClass('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
    subdomains: ['a', 'b', 'c'],
    updateWhenZooming: false,
    keepBuffer: 2,
  });
}
