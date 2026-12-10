import { useEffect, useMemo, useState } from 'react';
import { DiaryEntry } from '../types';
import { calculateDistanceKm } from '../utils/geo';
import { getLocalMeta, setLocalMeta } from '../utils/localDb';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface RoadSegmentResult {
  distanceKm: number;
  isRoad: boolean;
  updatedAt: number;
  profile?: 'driving' | 'car' | 'bike' | 'foot' | 'straight';
  routeOptionsCount?: number;
}

const ROAD_CACHE_META_KEY = 'hills_road_distance_cache_v1';
const ROAD_CACHE_LS_KEY = 'hills_road_distance_cache_v1';
const CLIENT_OSRM_FALLBACK_URLS: Array<{ profile: 'driving' | 'car' | 'bike' | 'foot'; url: string }> = [
  { profile: 'driving', url: 'https://router.project-osrm.org/route/v1/driving' },
  { profile: 'car', url: 'https://routing.openstreetmap.de/routed-car/route/v1/driving' },
  { profile: 'bike', url: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving' },
  { profile: 'foot', url: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving' },
];
const MAX_BATCH_WAYPOINTS = 12;
const MAX_ROAD_CANDIDATE_STRAIGHT_KM = 1500;
const RETRY_COOLDOWN_MS = 60 * 1000;
const NO_ROUTE_TTL_MS = 60 * 60 * 1000;

const segmentCache = new Map<string, RoadSegmentResult>();
const listeners = new Set<() => void>();
const retryCooldownMap = new Map<string, number>();

let idbLoaded = false;
let idbLoadPromise: Promise<void> | null = null;
let lsLoaded = false;
let cacheVersion = 0;
let queueProcessing = false;
let activeInFlightCount = 0;
let onlineListenerAttached = false;

interface PendingPair {
  key: string;
  from: LatLngPoint;
  to: LatLngPoint;
}

const pendingQueue = new Map<string, PendingPair>();

function roundCoord(val: number): string {
  return Number(val).toFixed(5);
}

export function makeSegmentKey(from: LatLngPoint, to: LatLngPoint): string {
  return `${roundCoord(from.lat)},${roundCoord(from.lng)}->${roundCoord(to.lat)},${roundCoord(to.lng)}`;
}

function isValidLatLng(p?: LatLngPoint | null): p is LatLngPoint {
  return Boolean(
    p &&
      typeof p.lat === 'number' &&
      typeof p.lng === 'number' &&
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lng) &&
      Math.abs(p.lat) <= 90 &&
      Math.abs(p.lng) <= 180 &&
      !(p.lat === 0 && p.lng === 0)
  );
}

function notifyListeners(): void {
  cacheVersion++;
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

function loadLocalStorageCacheSync(): void {
  if (lsLoaded) return;
  lsLoaded = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(ROAD_CACHE_LS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, RoadSegmentResult>;
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.distanceKm === 'number' && !segmentCache.has(k)) {
          segmentCache.set(k, v);
        }
      }
    }
  } catch {}
}

let persistTimer: number | null = null;
function schedulePersistCache(): void {
  if (typeof window === 'undefined') return;
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
  }
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    const obj: Record<string, RoadSegmentResult> = {};
    for (const [k, v] of segmentCache.entries()) {
      obj[k] = v;
    }
    setLocalMeta(ROAD_CACHE_META_KEY, obj).catch(() => {});
    try {
      const entries = Object.entries(obj).slice(-350);
      localStorage.setItem(ROAD_CACHE_LS_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {}
  }, 300);
}

async function ensureIdbCacheLoaded(): Promise<void> {
  loadLocalStorageCacheSync();
  if (idbLoaded) return;
  if (idbLoadPromise) return idbLoadPromise;

  idbLoadPromise = (async () => {
    try {
      const stored = await getLocalMeta<Record<string, RoadSegmentResult>>(ROAD_CACHE_META_KEY);
      if (stored && typeof stored === 'object') {
        let added = 0;
        for (const [k, v] of Object.entries(stored)) {
          if (v && typeof v.distanceKm === 'number' && !segmentCache.has(k)) {
            segmentCache.set(k, v);
            added++;
          }
        }
        if (added > 0) {
          notifyListeners();
        }
      }
    } catch {}
    idbLoaded = true;
  })();

  return idbLoadPromise;
}

function getCachedEntry(key: string): RoadSegmentResult | undefined {
  loadLocalStorageCacheSync();
  const cached = segmentCache.get(key);
  if (!cached) return undefined;
  if (!cached.isRoad && Date.now() - (cached.updatedAt || 0) > NO_ROUTE_TTL_MS) {
    return undefined;
  }
  return cached;
}

export function getSegmentDistanceSync(
  from?: LatLngPoint | null,
  to?: LatLngPoint | null
): { km: number; isRoad: boolean; routeOptionsCount?: number; profile?: string } {
  if (!isValidLatLng(from) || !isValidLatLng(to)) {
    return { km: 0, isRoad: false };
  }
  const straightKm = calculateDistanceKm(from.lat, from.lng, to.lat, to.lng);
  if (straightKm < 0.05) {
    return { km: 0, isRoad: true };
  }
  if (straightKm > MAX_ROAD_CANDIDATE_STRAIGHT_KM) {
    return { km: straightKm, isRoad: false };
  }

  const key = makeSegmentKey(from, to);
  const cached = getCachedEntry(key);
  if (cached) {
    return {
      km: cached.distanceKm,
      isRoad: cached.isRoad,
      routeOptionsCount: cached.routeOptionsCount,
      profile: cached.profile,
    };
  }
  return { km: straightKm, isRoad: false };
}

interface ResolvedLegOutcome {
  distanceMeters: number | null;
  isRoad: boolean;
  profile: 'driving' | 'car' | 'bike' | 'foot' | 'straight' | 'error';
  routeOptionsCount: number;
}

async function fetchOsrmDirectLegs(
  baseUrl: string,
  waypoints: LatLngPoint[]
): Promise<
  | { status: 'ok'; distancesMeters: number[]; routeOptionsCount: number }
  | { status: 'no_route' }
  | { status: 'network_error' }
> {
  if (waypoints.length < 2) {
    return { status: 'ok', distancesMeters: [], routeOptionsCount: 0 };
  }
  const coordStr = waypoints.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  const url = `${baseUrl}/${coordStr}?overview=false&steps=false&alternatives=true`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeout =
    typeof window !== 'undefined' && controller
      ? window.setTimeout(() => controller.abort(), 8000)
      : null;

  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller?.signal,
    });
    if (res.status === 400) {
      return { status: 'no_route' };
    }
    if (!res.ok) {
      return { status: 'network_error' };
    }
    const json = (await res.json()) as {
      code?: string;
      routes?: Array<{ legs?: Array<{ distance?: number }> }>;
    };
    if (json.code === 'NoRoute' || json.code === 'NoSegment') {
      return { status: 'no_route' };
    }
    if (json.code !== 'Ok' || !Array.isArray(json.routes) || json.routes.length === 0) {
      return { status: 'network_error' };
    }
    // Use the first optimal route (routes[0]) when multiple route options exist
    const legs = json.routes[0]?.legs;
    if (!Array.isArray(legs) || legs.length !== waypoints.length - 1) {
      return { status: 'no_route' };
    }
    return {
      status: 'ok',
      distancesMeters: legs.map((leg) => Number(leg?.distance) || 0),
      routeOptionsCount: json.routes.length,
    };
  } catch {
    return { status: 'network_error' };
  } finally {
    if (timeout !== null && typeof window !== 'undefined') {
      window.clearTimeout(timeout);
    }
  }
}

async function fetchRoadLegsWithFallback(
  waypoints: LatLngPoint[],
  forceRefresh = false
): Promise<ResolvedLegOutcome[] | null> {
  if (waypoints.length < 2) return [];

  // 1. Try server-side proxy first (no browser CORS, multi-provider driving/car/bike/foot fallback)
  if (typeof fetch !== 'undefined') {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout =
      typeof window !== 'undefined' && controller
        ? window.setTimeout(() => controller.abort(), 22_000)
        : null;
    try {
      const res = await fetch('/api/road-distance/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ waypoints, forceRefresh }),
        signal: controller?.signal,
      });
      if (res.ok) {
        const json = (await res.json()) as { ok?: boolean; results?: ResolvedLegOutcome[] };
        if (json.ok && Array.isArray(json.results) && json.results.length === waypoints.length - 1) {
          return json.results;
        }
      }
    } catch {
      // Fall back to direct client OSRM requests
    } finally {
      if (timeout !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeout);
      }
    }
  }

  // 2. Direct client fallback across providers
  for (const provider of CLIENT_OSRM_FALLBACK_URLS.slice(0, 2)) {
    const batchRes = await fetchOsrmDirectLegs(provider.url, waypoints);
    if (batchRes.status === 'ok') {
      const allPositive = batchRes.distancesMeters.every((m) => m > 0);
      if (allPositive) {
        return batchRes.distancesMeters.map((m) => ({
          distanceMeters: m,
          isRoad: true,
          profile: provider.profile,
          routeOptionsCount: batchRes.routeOptionsCount,
        }));
      }
      break;
    }
    if (batchRes.status === 'no_route') break;
  }

  // Pairwise multi-profile fallback
  const pairResults: ResolvedLegOutcome[] = [];
  for (let i = 1; i < waypoints.length; i++) {
    const from = waypoints[i - 1];
    const to = waypoints[i];
    let resolved: ResolvedLegOutcome | null = null;
    let hadNetErr = false;

    for (const provider of CLIENT_OSRM_FALLBACK_URLS) {
      const single = await fetchOsrmDirectLegs(provider.url, [from, to]);
      if (single.status === 'ok' && (single.distancesMeters[0] || 0) > 0) {
        resolved = {
          distanceMeters: single.distancesMeters[0],
          isRoad: true,
          profile: provider.profile,
          routeOptionsCount: single.routeOptionsCount,
        };
        break;
      }
      if (single.status === 'network_error') {
        hadNetErr = true;
      }
    }

    pairResults.push(
      resolved || {
        distanceMeters: null,
        isRoad: false,
        profile: hadNetErr ? 'error' : 'straight',
        routeOptionsCount: 0,
      }
    );
  }
  return pairResults;
}

function applyLegOutcomesToBatch(
  batch: PendingPair[],
  outcomes: ResolvedLegOutcome[]
): { updatedCount: number; roadCount: number; multiOptionCount: number } {
  let updatedCount = 0;
  let roadCount = 0;
  let multiOptionCount = 0;

  batch.forEach((pair, idx) => {
    const outcome = outcomes[idx];
    const straightKm = calculateDistanceKm(pair.from.lat, pair.from.lng, pair.to.lat, pair.to.lng);
    if (!outcome || outcome.profile === 'error') {
      retryCooldownMap.set(pair.key, Date.now() + RETRY_COOLDOWN_MS);
      return;
    }

    if (outcome.isRoad && typeof outcome.distanceMeters === 'number' && outcome.distanceMeters > 0) {
      const roadKm = Math.round((outcome.distanceMeters / 1000) * 10) / 10;
      const finalKm = roadKm > 0 ? roadKm : straightKm;
      const isRoad = roadKm > 0;
      segmentCache.set(pair.key, {
        distanceKm: finalKm,
        isRoad,
        updatedAt: Date.now(),
        profile: isRoad ? (outcome.profile as RoadSegmentResult['profile']) : 'straight',
        routeOptionsCount: outcome.routeOptionsCount || 1,
      });
      retryCooldownMap.delete(pair.key);
      updatedCount++;
      if (isRoad) roadCount++;
      if ((outcome.routeOptionsCount || 0) > 1) multiOptionCount++;
    } else {
      segmentCache.set(pair.key, {
        distanceKm: straightKm,
        isRoad: false,
        updatedAt: Date.now(),
        profile: 'straight',
        routeOptionsCount: 0,
      });
      updatedCount++;
    }
  });

  return { updatedCount, roadCount, multiOptionCount };
}

function buildContiguousBatch(sourceQueue: Map<string, PendingPair>, skipCached: boolean): PendingPair[] {
  const allPending = Array.from(sourceQueue.values());
  const now = Date.now();
  const batch: PendingPair[] = [];

  for (const item of allPending) {
    sourceQueue.delete(item.key);
    if (skipCached && getCachedEntry(item.key)) continue;
    if (skipCached) {
      const cooldownUntil = retryCooldownMap.get(item.key) || 0;
      if (cooldownUntil > now) continue;
    }

    if (batch.length === 0) {
      batch.push(item);
    } else {
      const prev = batch[batch.length - 1];
      const isContiguous =
        roundCoord(prev.to.lat) === roundCoord(item.from.lat) &&
        roundCoord(prev.to.lng) === roundCoord(item.from.lng);
      if (isContiguous && batch.length + 1 < MAX_BATCH_WAYPOINTS) {
        batch.push(item);
      } else {
        sourceQueue.set(item.key, item);
        break;
      }
    }
  }

  return batch;
}

async function processQueue(): Promise<void> {
  if (queueProcessing) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  queueProcessing = true;
  activeInFlightCount++;
  notifyListeners();

  try {
    await ensureIdbCacheLoaded();

    while (pendingQueue.size > 0) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) break;

      const batch = buildContiguousBatch(pendingQueue, true);
      if (batch.length === 0) continue;

      const waypoints: LatLngPoint[] = [batch[0].from, ...batch.map((b) => b.to)];
      const outcomes = await fetchRoadLegsWithFallback(waypoints, false);

      if (outcomes) {
        const { updatedCount } = applyLegOutcomesToBatch(batch, outcomes);
        if (updatedCount > 0) {
          schedulePersistCache();
          notifyListeners();
        }
      } else {
        batch.forEach((pair) => {
          retryCooldownMap.set(pair.key, Date.now() + RETRY_COOLDOWN_MS);
        });
      }

      if (pendingQueue.size > 0) {
        await new Promise((r) => setTimeout(r, 120));
      }
    }
  } finally {
    queueProcessing = false;
    activeInFlightCount = Math.max(0, activeInFlightCount - 1);
    notifyListeners();
  }
}

export async function recalculateRoadDistancesForDiaries(
  diaries: DiaryEntry[],
  options?: {
    onlyStraightSegments?: boolean;
    onProgress?: (processed: number, total: number) => void;
  }
): Promise<{
  totalSegments: number;
  resolvedRoadCount: number;
  straightFallbackCount: number;
  updatedCount: number;
  multiOptionCount: number;
}> {
  await ensureIdbCacheLoaded();

  const sorted = sortDiariesChronological(diaries);
  const chain = getDistanceDiariesChain(sorted);
  const targetQueue = new Map<string, PendingPair>();
  let existingRoadCount = 0;

  for (let i = 1; i < chain.length; i++) {
    const from = chain[i - 1]?.location;
    const to = chain[i]?.location;
    if (!isValidLatLng(from) || !isValidLatLng(to)) continue;
    const straightKm = calculateDistanceKm(from.lat, from.lng, to.lat, to.lng);
    if (straightKm < 0.05 || straightKm > MAX_ROAD_CANDIDATE_STRAIGHT_KM) continue;

    const key = makeSegmentKey(from, to);
    const existing = segmentCache.get(key);
    if (options?.onlyStraightSegments && existing?.isRoad) {
      existingRoadCount++;
      continue;
    }
    retryCooldownMap.delete(key);
    if (!targetQueue.has(key)) {
      targetQueue.set(key, { key, from, to });
    }
  }

  const totalToProcess = targetQueue.size;
  if (totalToProcess === 0) {
    return {
      totalSegments: existingRoadCount,
      resolvedRoadCount: existingRoadCount,
      straightFallbackCount: 0,
      updatedCount: 0,
      multiOptionCount: 0,
    };
  }

  activeInFlightCount++;
  notifyListeners();

  let processed = 0;
  let updatedCount = 0;
  let resolvedRoadCount = existingRoadCount;
  let multiOptionCount = 0;

  try {
    options?.onProgress?.(0, totalToProcess);
    while (targetQueue.size > 0) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) break;
      const batch = buildContiguousBatch(targetQueue, false);
      if (batch.length === 0) break;

      const waypoints: LatLngPoint[] = [batch[0].from, ...batch.map((b) => b.to)];
      const outcomes = await fetchRoadLegsWithFallback(waypoints, true);

      if (outcomes) {
        const res = applyLegOutcomesToBatch(batch, outcomes);
        updatedCount += res.updatedCount;
        resolvedRoadCount += res.roadCount;
        multiOptionCount += res.multiOptionCount;
        if (res.updatedCount > 0) {
          schedulePersistCache();
          notifyListeners();
        }
      }

      processed += batch.length;
      options?.onProgress?.(processed, totalToProcess);

      if (targetQueue.size > 0) {
        await new Promise((r) => setTimeout(r, 80));
      }
    }
  } finally {
    activeInFlightCount = Math.max(0, activeInFlightCount - 1);
    notifyListeners();
  }

  const totalSegments = existingRoadCount + totalToProcess;
  return {
    totalSegments,
    resolvedRoadCount,
    straightFallbackCount: Math.max(0, totalSegments - resolvedRoadCount),
    updatedCount,
    multiOptionCount,
  };
}

export function enqueueRoadDistancePairs(pairs: Array<{ from: LatLngPoint; to: LatLngPoint }>): void {
  if (pairs.length === 0) return;
  if (typeof window !== 'undefined' && !onlineListenerAttached) {
    onlineListenerAttached = true;
    window.addEventListener('online', () => {
      retryCooldownMap.clear();
      if (pendingQueue.size > 0) {
        processQueue().catch(() => {});
      }
    });
  }

  ensureIdbCacheLoaded().then(() => {
    const now = Date.now();
    let enqueued = 0;

    for (const { from, to } of pairs) {
      if (!isValidLatLng(from) || !isValidLatLng(to)) continue;
      const straightKm = calculateDistanceKm(from.lat, from.lng, to.lat, to.lng);
      if (straightKm < 0.05 || straightKm > MAX_ROAD_CANDIDATE_STRAIGHT_KM) continue;

      const key = makeSegmentKey(from, to);
      if (getCachedEntry(key)) continue;
      const cooldownUntil = retryCooldownMap.get(key) || 0;
      if (cooldownUntil > now) continue;
      if (!pendingQueue.has(key)) {
        pendingQueue.set(key, { key, from, to });
        enqueued++;
      }
    }

    if (enqueued > 0 && (typeof navigator === 'undefined' || navigator.onLine)) {
      processQueue().catch(() => {});
    }
  });
}

function normalizeTimeForSort(timeStr?: string): string {
  if (!timeStr) return '00:00';
  const parts = String(timeStr).trim().split(':');
  if (parts.length < 2) return '00:00';
  const hh = parts[0].padStart(2, '0');
  const mm = parts[1].slice(0, 2).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function sortDiariesChronological<T extends DiaryEntry>(diaries: T[]): T[] {
  return [...diaries].sort((a, b) => {
    const dtA = `${a.date || ''} ${normalizeTimeForSort(a.time)}`.trim();
    const dtB = `${b.date || ''} ${normalizeTimeForSort(b.time)}`.trim();
    if (dtA !== dtB) return dtA.localeCompare(dtB);
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
}

export function getDistanceDiariesChain(diaries: DiaryEntry[]): DiaryEntry[] {
  const sorted = sortDiariesChronological(diaries);
  if (sorted.length === 0) return [];
  const startIndex = sorted.findIndex(
    (d) =>
      (d.date && d.date.includes('10-23')) ||
      (d.title &&
        (d.title.includes('자전거') ||
          d.title.includes('가게') ||
          d.title.includes('가계') ||
          d.title.includes('샵'))) ||
      (d.content &&
        (d.content.includes('자전거') ||
          d.content.includes('가게') ||
          d.content.includes('가계')))
  );
  const relevant = sorted.slice(startIndex !== -1 ? startIndex : 0);
  return relevant.filter(
    (d) => (d.location?.includeInDistance ?? d.includeInDistance ?? true) !== false
  );
}

export function useRoadDistances(diaries: DiaryEntry[]): {
  version: number;
  isCalculatingRoadDistances: boolean;
  cumulativeDistanceKm: number;
  cumulativeHasRoadData: boolean;
  getSegmentDistance: (
    from?: LatLngPoint | null,
    to?: LatLngPoint | null
  ) => { km: number; isRoad: boolean; routeOptionsCount?: number; profile?: string };
} {
  const [version, setVersion] = useState(cacheVersion);

  useEffect(() => {
    const onUpdate = () => setVersion(cacheVersion);
    listeners.add(onUpdate);
    ensureIdbCacheLoaded();
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const { allPairs, cumulativeChain } = useMemo(() => {
    const sorted = sortDiariesChronological(diaries);
    const chain = getDistanceDiariesChain(sorted);
    const pairs: Array<{ from: LatLngPoint; to: LatLngPoint }> = [];

    for (let i = 1; i < sorted.length; i++) {
      const from = sorted[i - 1]?.location;
      const to = sorted[i]?.location;
      if (isValidLatLng(from) && isValidLatLng(to)) {
        pairs.push({ from, to });
      }
    }

    for (let i = 1; i < chain.length; i++) {
      const from = chain[i - 1]?.location;
      const to = chain[i]?.location;
      if (isValidLatLng(from) && isValidLatLng(to)) {
        pairs.push({ from, to });
      }
    }

    return { allPairs: pairs, cumulativeChain: chain };
  }, [diaries]);

  useEffect(() => {
    if (allPairs.length > 0) {
      enqueueRoadDistancePairs(allPairs);
    }
  }, [allPairs]);

  const { cumulativeDistanceKm, cumulativeHasRoadData } = useMemo(() => {
    let total = 0;
    let hasRoad = false;
    for (let i = 1; i < cumulativeChain.length; i++) {
      const res = getSegmentDistanceSync(
        cumulativeChain[i - 1]?.location,
        cumulativeChain[i]?.location
      );
      total += res.km;
      if (res.isRoad && res.km > 0) hasRoad = true;
    }
    return {
      cumulativeDistanceKm: Math.round(total * 10) / 10,
      cumulativeHasRoadData: hasRoad,
    };
  }, [cumulativeChain, version]);

  return {
    version,
    isCalculatingRoadDistances: activeInFlightCount > 0,
    cumulativeDistanceKm,
    cumulativeHasRoadData,
    getSegmentDistance: getSegmentDistanceSync,
  };
}
