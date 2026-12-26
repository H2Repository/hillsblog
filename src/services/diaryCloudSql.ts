import { DiaryEntry, DiaryVisitRecord, TravelPhoto } from '../types';
import { createThumbnail } from '../utils/imageCompressor';
import {
  deleteLocalDiary,
  getLocalDiaryById,
  getLocalMeta,
  saveLocalDiary,
  saveMultipleLocalDiaries,
  setLocalMeta,
} from '../utils/localDb';
import {
  diaryNeedsPhotoHydration,
  filterValidPhotos,
  isValidPhotoUrl,
  normalizeTitle,
} from '../utils/storage';

export type ServerDiarySyncStatus = 'synced' | 'needs_update' | 'not_on_server';

export interface ServerDiaryMeta {
  id: string;
  updatedAt: number;
  createdAt?: number;
  title?: string;
  date?: string;
  time?: string;
  hasSubcollectionPhotos?: boolean;
  includeInDistance?: boolean;
  categoryId?: string | null;
  photoSigs?: Record<string, string>;
  visitCount?: number;
}

interface ServerSyncState {
  lastWatermark: number;
  lastCheckAt: number;
  lastFullSyncAt: number;
}

const SERVER_META_CACHE_KEY = 'hills_cloudsql_meta_cache_v1';
const SERVER_SYNC_STATE_KEY = 'hills_cloudsql_sync_state_v1';
const PENDING_DELETES_CACHE_KEY = 'hills_cloudsql_pending_deletes_v1';
const MIGRATION_LOCAL_INCLUDE_ALL_KEY = 'hills_migration_include_all_distance_v1';
const MIGRATION_SERVER_INCLUDE_ALL_KEY = 'hills_migration_server_include_all_v1';
const HYDRATION_ATTEMPT_COOLDOWN_MS = 30 * 1000;

export type IdTokenGetter = (forceRefresh?: boolean) => Promise<string | null>;

function computePhotoContentSig(url: string): string {
  const len = url.length;
  let hash = 2166136261;
  const step = Math.max(1, Math.floor(len / 64));
  for (let i = 0; i < len; i += step) {
    hash ^= url.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const tailStart = Math.max(0, len - 32);
  for (let i = tailStart; i < len; i++) {
    hash ^= url.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${len}:${(hash >>> 0).toString(36)}`;
}

function sanitizePhotoCaptionForSig(caption: unknown, maxUnits: number = 120): string {
  const sliced = String(caption ?? '').slice(0, maxUnits);
  return sliced.replace(/[\uD800-\uDFFF]/g, (ch, idx, str) => {
    const code = ch.charCodeAt(0);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(idx + 1);
      return next >= 0xdc00 && next <= 0xdfff ? ch : '';
    }
    const prev = idx > 0 ? str.charCodeAt(idx - 1) : 0;
    return prev >= 0xd800 && prev <= 0xdbff ? ch : '';
  });
}

function computePhotoFullSig(photo: TravelPhoto, order: number): string {
  const contentSig = computePhotoContentSig(String(photo.url || '').trim());
  const safeCaption = sanitizePhotoCaptionForSig(photo.caption, 120);
  return `${contentSig}|${photo.isCover ? 1 : 0}|${order}|${safeCaption}`;
}

function buildDiaryPhotoSigs(photos: TravelPhoto[]): Record<string, string> {
  const sigs: Record<string, string> = {};
  photos.forEach((p, idx) => {
    const pid = String(p?.id || `photo_${idx}`).trim() || `photo_${idx}`;
    const url = String(p?.url || '').trim();
    if (url && !p?.isThumbnailOnly && !url.startsWith('/api/')) {
      sigs[pid] = computePhotoFullSig({ ...p, url }, idx);
    }
  });
  return sigs;
}

export function getCachedServerMetaMap(): {
  metaMap: Record<string, ServerDiaryMeta>;
  hasLoaded: boolean;
} {
  try {
    const raw = localStorage.getItem(SERVER_META_CACHE_KEY);
    if (!raw) return { metaMap: {}, hasLoaded: false };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        metaMap: parsed as Record<string, ServerDiaryMeta>,
        hasLoaded: Object.keys(parsed).length > 0,
      };
    }
  } catch {}
  return { metaMap: {}, hasLoaded: false };
}

export function saveCachedServerMetaMap(metaMap: Record<string, ServerDiaryMeta>): void {
  setLocalMeta(SERVER_META_CACHE_KEY, metaMap).catch(() => {});
  try {
    const json = JSON.stringify(metaMap);
    if (json.length <= 350_000) {
      localStorage.setItem(SERVER_META_CACHE_KEY, json);
    } else {
      const stripped: Record<string, ServerDiaryMeta> = {};
      for (const [k, v] of Object.entries(metaMap)) {
        stripped[k] = {
          id: v.id,
          updatedAt: v.updatedAt,
          ...(v.createdAt !== undefined ? { createdAt: v.createdAt } : {}),
          ...(v.title !== undefined ? { title: v.title } : {}),
          ...(v.date !== undefined ? { date: v.date } : {}),
          ...(v.time !== undefined ? { time: v.time } : {}),
          ...(v.hasSubcollectionPhotos !== undefined
            ? { hasSubcollectionPhotos: v.hasSubcollectionPhotos }
            : {}),
          ...(v.includeInDistance !== undefined
            ? { includeInDistance: v.includeInDistance }
            : {}),
          ...(v.visitCount !== undefined ? { visitCount: v.visitCount } : {}),
        };
      }
      localStorage.setItem(SERVER_META_CACHE_KEY, JSON.stringify(stripped));
    }
  } catch {}
}

function getServerSyncState(): ServerSyncState {
  try {
    const raw = localStorage.getItem(SERVER_SYNC_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        lastWatermark: Number(parsed?.lastWatermark) || 0,
        lastCheckAt: Number(parsed?.lastCheckAt) || 0,
        lastFullSyncAt: Number(parsed?.lastFullSyncAt) || 0,
      };
    }
  } catch {}
  return { lastWatermark: 0, lastCheckAt: 0, lastFullSyncAt: 0 };
}

function saveServerSyncState(patch: Partial<ServerSyncState>): void {
  const next = { ...getServerSyncState(), ...patch };
  setLocalMeta(SERVER_SYNC_STATE_KEY, next).catch(() => {});
  try {
    localStorage.setItem(SERVER_SYNC_STATE_KEY, JSON.stringify(next));
  } catch {}
}

export function getPendingServerDeleteIds(): string[] {
  try {
    const raw = localStorage.getItem(PENDING_DELETES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return Array.from(new Set(parsed.map((v) => String(v || '').trim()).filter(Boolean)));
    }
  } catch {}
  return [];
}

export function savePendingServerDeleteIds(ids: string[]): void {
  const normalized = Array.from(new Set(ids.map((v) => String(v || '').trim()).filter(Boolean)));
  setLocalMeta(PENDING_DELETES_CACHE_KEY, normalized).catch(() => {});
  try {
    localStorage.setItem(PENDING_DELETES_CACHE_KEY, JSON.stringify(normalized));
  } catch {}
}

export function clearServerSyncCaches(): void {
  try {
    localStorage.removeItem(SERVER_META_CACHE_KEY);
    localStorage.removeItem(SERVER_SYNC_STATE_KEY);
    localStorage.removeItem(PENDING_DELETES_CACHE_KEY);
  } catch {}
}

export async function loadDurablePendingServerDeleteIds(): Promise<string[]> {
  const lsList = getPendingServerDeleteIds();
  const idbList = await getLocalMeta<string[]>(PENDING_DELETES_CACHE_KEY);
  const merged = Array.from(
    new Set([
      ...lsList,
      ...(Array.isArray(idbList) ? idbList.map((v) => String(v || '').trim()).filter(Boolean) : []),
    ])
  );
  if (merged.length > lsList.length) {
    try {
      localStorage.setItem(PENDING_DELETES_CACHE_KEY, JSON.stringify(merged));
    } catch {}
  }
  return merged;
}

export async function addPendingServerDeleteId(id: string): Promise<string[]> {
  const trimmed = String(id || '').trim();
  if (!trimmed) return loadDurablePendingServerDeleteIds();
  const current = await loadDurablePendingServerDeleteIds();
  if (current.includes(trimmed)) return current;
  const next = [...current, trimmed];
  savePendingServerDeleteIds(next);
  return next;
}

export async function removePendingServerDeleteIds(idsToRemove: string[]): Promise<string[]> {
  const removeSet = new Set(idsToRemove.map((v) => String(v || '').trim()).filter(Boolean));
  if (removeSet.size === 0) return loadDurablePendingServerDeleteIds();
  const current = await loadDurablePendingServerDeleteIds();
  const next = current.filter((id) => !removeSet.has(id));
  savePendingServerDeleteIds(next);
  return next;
}

export async function restoreDurableSyncCachesFromIdb(): Promise<{
  metaMap: Record<string, ServerDiaryMeta>;
  hasLoaded: boolean;
  pendingDeleteIds: string[];
}> {
  const lsMeta = getCachedServerMetaMap();
  const idbMeta = await getLocalMeta<Record<string, ServerDiaryMeta>>(SERVER_META_CACHE_KEY);
  const idbState = await getLocalMeta<ServerSyncState>(SERVER_SYNC_STATE_KEY);
  const pendingDeleteIds = await loadDurablePendingServerDeleteIds();

  let effectiveMeta = lsMeta.metaMap;
  let hasLoaded = lsMeta.hasLoaded;
  if (idbMeta && Object.keys(idbMeta).length >= Object.keys(lsMeta.metaMap).length) {
    effectiveMeta = idbMeta;
    hasLoaded = Object.keys(idbMeta).length > 0;
    try {
      const json = JSON.stringify(idbMeta);
      if (json.length <= 350_000) {
        localStorage.setItem(SERVER_META_CACHE_KEY, json);
      }
    } catch {}
  }

  const lsState = getServerSyncState();
  if (idbState && (idbState.lastWatermark > lsState.lastWatermark || idbState.lastCheckAt > lsState.lastCheckAt)) {
    try {
      localStorage.setItem(SERVER_SYNC_STATE_KEY, JSON.stringify(idbState));
    } catch {}
  }

  return {
    metaMap: effectiveMeta,
    hasLoaded,
    pendingDeleteIds,
  };
}

export function areDiaryPhotosSyncedWithMeta(
  diary: DiaryEntry,
  serverMeta?: ServerDiaryMeta
): boolean {
  if (!serverMeta) return false;
  if (!serverMeta.photoSigs) return true;
  if (diaryNeedsPhotoHydration(diary)) return true;
  const localSigs = buildDiaryPhotoSigs(filterValidPhotos(diary.photos));
  const localKeys = Object.keys(localSigs);
  const serverKeys = Object.keys(serverMeta.photoSigs);
  if (localKeys.length !== serverKeys.length) return false;
  for (const key of localKeys) {
    if (localSigs[key] !== serverMeta.photoSigs[key]) {
      return false;
    }
  }
  return true;
}

export function findMatchingServerMeta(
  diary: DiaryEntry,
  serverMetaMap: Record<string, ServerDiaryMeta>
): ServerDiaryMeta | undefined {
  if (!diary) return undefined;
  const direct = serverMetaMap[diary.id];
  if (direct) return direct;

  const localTitle = normalizeTitle(diary.title);
  const localDate = (diary.date || '').trim();
  if (!localTitle || !localDate) return undefined;

  for (const meta of Object.values(serverMetaMap)) {
    if ((meta.date || '').trim() !== localDate) continue;
    if (normalizeTitle(meta.title) !== localTitle) continue;

    const sameCreated =
      Boolean(diary.createdAt && meta.createdAt) &&
      Math.abs((diary.createdAt || 0) - (meta.createdAt || 0)) <= 2000;
    const sameTime = Boolean(diary.time && meta.time) && diary.time === meta.time;

    if (sameCreated || sameTime) {
      return meta;
    }
  }
  return undefined;
}

export function getDiaryServerStatus(
  diary: DiaryEntry,
  serverMetaMap: Record<string, ServerDiaryMeta>,
  hasLoadedServerMeta = Object.keys(serverMetaMap).length > 0
): ServerDiarySyncStatus {
  const serverMeta = findMatchingServerMeta(diary, serverMetaMap);
  if (serverMeta) {
    const localUpdatedAt = Number(diary.updatedAt) || Number(diary.createdAt) || 0;
    const serverUpdatedAt = Number(serverMeta.updatedAt) || 0;
    if (localUpdatedAt > serverUpdatedAt) {
      return 'needs_update';
    }
    if (!areDiaryPhotosSyncedWithMeta(diary, serverMeta)) {
      return 'needs_update';
    }
    return 'synced';
  }
  if (diary.localSyncStatus === 'not_on_server') {
    return 'not_on_server';
  }
  if (diary.localSyncStatus === 'needs_update') {
    return 'needs_update';
  }
  if (hasLoadedServerMeta) {
    return 'not_on_server';
  }
  return 'synced';
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 25_000
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const externalSignal = init.signal;
  if (controller && externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }
  const timerId = controller
    ? window.setTimeout(() => controller.abort(), timeoutMs)
    : null;
  try {
    return await fetch(url, {
      ...init,
      signal: controller ? controller.signal : init.signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('서버 요청 시간이 초과되었습니다. 네트워크 상태를 확인해 주세요.');
    }
    throw err;
  } finally {
    if (timerId !== null) window.clearTimeout(timerId);
  }
}

async function fetchPublicOrAuth(
  url: string,
  getIdToken?: IdTokenGetter,
  init: RequestInit = {},
  timeoutMs: number = 25_000
): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (getIdToken) {
    const token = await getIdToken().catch(() => null);
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }
  return fetchWithTimeout(url, { cache: init.cache ?? 'no-store', ...init, headers }, timeoutMs);
}

async function fetchWithAuth(
  url: string,
  getIdToken: IdTokenGetter,
  init: RequestInit = {},
  timeoutMs: number = 25_000
): Promise<Response> {
  const token = await getIdToken();
  if (!token) {
    throw new Error('Google 계정 로그인이 필요합니다.');
  }

  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);

  let res = await fetchWithTimeout(url, { ...init, headers }, timeoutMs);
  if (res.status === 401) {
    const refreshed = await getIdToken(true);
    if (refreshed) {
      headers.set('Authorization', `Bearer ${refreshed}`);
      res = await fetchWithTimeout(url, { ...init, headers }, timeoutMs);
    }
  }
  return res;
}

function dataUrlToBlob(dataUrl: string): { blob: Blob; mimeType: string } {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx <= 0) {
    throw new Error('유효하지 않은 이미지 데이터입니다.');
  }
  const header = dataUrl.slice(0, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/data:([^;]+)/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';

  if (header.includes(';base64')) {
    const bin = atob(body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return { blob: new Blob([bytes], { type: mimeType }), mimeType };
  }
  return { blob: new Blob([decodeURIComponent(body)], { type: mimeType }), mimeType };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('이미지 변환 실패'));
    reader.readAsDataURL(blob);
  });
}

function safeEncodeHeader(value: string, maxChars: number = 120): string {
  const safe = sanitizePhotoCaptionForSig(value, maxChars);
  try {
    return encodeURIComponent(safe);
  } catch {
    return encodeURIComponent(safe.replace(/[\uD800-\uDFFF]/g, ''));
  }
}

async function parseErrorResponse(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (data?.error) return String(data.error);
  } catch {}
  if (res.status === 413) return '업로드 용량이 서버 허용 한도를 초과했습니다.';
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return `서버가 일시적으로 응답하지 않습니다 (HTTP ${res.status}).`;
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function upsertDiaryToServer(
  diary: DiaryEntry,
  getIdToken: IdTokenGetter
): Promise<{
  updatedDiary: DiaryEntry;
  meta: ServerDiaryMeta;
}> {
  const rawValidPhotos = filterValidPhotos(diary.photos);
  const usedIds = new Set<string>();
  const validPhotos = rawValidPhotos.map((p, idx) => {
    let pid = (p.id || `photo_${idx}`).trim();
    if (!pid || usedIds.has(pid)) {
      pid = `photo_${idx}_${Date.now().toString(36).slice(-4)}`;
    }
    usedIds.add(pid);
    const trimmedUrl = String(p.url || '').trim();
    if (pid === p.id && trimmedUrl === p.url) return p;
    return { ...p, id: pid, url: trimmedUrl };
  });

  const photosMeta = await Promise.all(
    validPhotos.map(async (photo, idx) => {
      const trimmedUrl = String(photo.url || '').trim();
      const isServerStub = Boolean(photo.isThumbnailOnly) || trimmedUrl.startsWith('/api/');
      const isDataUrl = !isServerStub && trimmedUrl.startsWith('data:image/');
      const existingValidThumb =
        typeof photo.thumbnailUrl === 'string' &&
        photo.thumbnailUrl.startsWith('data:image/') &&
        photo.thumbnailUrl.length <= 45_000
          ? photo.thumbnailUrl
          : undefined;

      let thumb = existingValidThumb;
      if (isDataUrl && !thumb) {
        try {
          const generated = await createThumbnail(photo.url, 240, 0.62);
          if (generated && generated.startsWith('data:image/') && generated.length <= 28_000) {
            thumb = generated;
          } else {
            const smaller = await createThumbnail(photo.url, 180, 0.5);
            thumb = smaller && smaller.startsWith('data:image/') && smaller.length <= 45_000 ? smaller : undefined;
          }
        } catch {
          thumb = undefined;
        }
      }

      const mimeMatch = isDataUrl ? photo.url.match(/^data:(image\/[a-zA-Z0-9.+-]+);/) : null;
      const detectedMime = mimeMatch?.[1]?.toLowerCase() || 'image/jpeg';

      return {
        photoId: photo.id || `photo_${idx}`,
        orderIndex: idx,
        caption: photo.caption || '',
        timestamp: photo.timestamp || new Date().toISOString(),
        isCover: Boolean(photo.isCover),
        mimeType: detectedMime,
        contentSig: isServerStub ? '__KEEP_SERVER_BINARY__' : computePhotoContentSig(photo.url),
        thumbnailUrl: isServerStub ? (photo.thumbnailUrl || undefined) : thumb,
        externalUrl: isServerStub || isDataUrl ? undefined : photo.url,
        _originalPhoto: photo,
        _isServerStub: isServerStub,
      };
    })
  );

  const nowTs = Math.max(Number(diary.updatedAt) || 0, Number(diary.createdAt) || 0, Date.now());
  const payload = {
    title: diary.title || '제목 없음',
    content: diary.content || '',
    date: diary.date || '',
    time: diary.time || '',
    location: diary.location,
    weather: diary.weather || 'sunny',
    moodTags: Array.isArray(diary.moodTags) ? diary.moodTags : [],
    localInsights: diary.localInsights || { recommendedForSolo: '' },
    rating: diary.rating ?? 5,
    ...(diary.categoryId !== undefined ? { categoryId: diary.categoryId } : {}),
    includeInDistance: diary.includeInDistance ?? diary.location?.includeInDistance ?? true,
    createdAt: Number(diary.createdAt) || nowTs,
    updatedAt: nowTs,
    isModified: Boolean(diary.isModified),
    photos: photosMeta.map(({ _originalPhoto, _isServerStub, ...rest }) => rest),
  };

  const metaRes = await fetchWithAuth(`/api/diaries/${encodeURIComponent(diary.id)}`, getIdToken, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }, 30_000);

  if (!metaRes.ok) {
    throw new Error(await parseErrorResponse(metaRes, '일기 메타데이터 저장 실패'));
  }

  const metaJson = (await metaRes.json()) as {
    diaryId: string;
    missingPhotoIds: string[];
    photoSigs: Record<string, string>;
  };

  const missingSet = new Set(metaJson.missingPhotoIds || []);
  const finalSigs: Record<string, string> = { ...(metaJson.photoSigs || {}) };

  // Upload ONLY new/changed binary photos individually (raw binary, zero Base64 overhead)
  for (const item of photosMeta) {
    if (!missingSet.has(item.photoId) || item._isServerStub) continue;
    const rawUrl = item._originalPhoto.url;
    if (!rawUrl.startsWith('data:image/')) continue;

    const { blob, mimeType } = dataUrlToBlob(rawUrl);
    if (!blob || blob.size === 0) {
      throw new Error(`사진(${item.photoId}) 데이터가 비어 있어 업로드할 수 없습니다.`);
    }
    const safeContentType = mimeType && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';

    let uploadRes: Response | null = null;
    let lastUploadErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        uploadRes = await fetchWithAuth(
          `/api/diaries/${encodeURIComponent(diary.id)}/photos/${encodeURIComponent(item.photoId)}`,
          getIdToken,
          {
            method: 'PUT',
            headers: {
              'Content-Type': safeContentType,
              'x-photo-order': String(item.orderIndex),
              'x-photo-cover': item.isCover ? 'true' : 'false',
              'x-photo-sig': safeEncodeHeader(item.contentSig, 128),
              'x-photo-caption': safeEncodeHeader(item.caption, 120),
              'x-photo-timestamp': safeEncodeHeader(item.timestamp, 64),
            },
            body: blob,
          },
          60_000
        );
        if (uploadRes.ok || (uploadRes.status < 502 && uploadRes.status !== 429)) {
          break;
        }
      } catch (err) {
        lastUploadErr = err;
      }
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    }

    if (!uploadRes) {
      throw lastUploadErr instanceof Error
        ? lastUploadErr
        : new Error(`사진(${item.photoId}) 업로드 중 네트워크 오류가 발생했습니다.`);
    }

    if (!uploadRes.ok) {
      throw new Error(await parseErrorResponse(uploadRes, `사진(${item.photoId}) 업로드 실패`));
    }

    const uploadData = (await uploadRes.json()) as { fullSig?: string };
    if (uploadData.fullSig) {
      finalSigs[item.photoId] = uploadData.fullSig;
    }
  }

  let flushedVisitCount: number | undefined;
  const pendingLocalVisits = getLocalVisitsForDiary(diary.id);
  if (pendingLocalVisits.length > 0) {
    try {
      const importRes = await importDiaryVisitsToServer(diary.id, pendingLocalVisits, getIdToken);
      flushedVisitCount = importRes.totalCount;
      clearLocalVisitsForDiary(diary.id);
    } catch (visitErr) {
      console.warn(`Pending local visits flush skipped for ${diary.id}:`, visitErr);
    }
  }

  const normalizedPhotos = validPhotos.map((p, idx) => ({
    ...p,
    id: p.id || `photo_${idx}`,
    url: String(p.url || '').trim(),
  }));
  const hasStubPhotos = normalizedPhotos.some(
    (p) => Boolean(p.isThumbnailOnly) || p.url.startsWith('/api/')
  );

  const updatedDiary: DiaryEntry = {
    ...diary,
    photos: normalizedPhotos,
    createdAt: Number(diary.createdAt) || nowTs,
    updatedAt: nowTs,
    isModified: false,
    localSyncStatus: 'synced',
    totalPhotosCount: hasStubPhotos
      ? Math.max(diary.totalPhotosCount || 0, normalizedPhotos.length)
      : normalizedPhotos.length,
    hasSubcollectionPhotos: normalizedPhotos.some(
      (p) => p.url.startsWith('data:image/') || Boolean(p.isThumbnailOnly) || p.url.startsWith('/api/')
    ),
  };

  const serverMeta: ServerDiaryMeta = {
    id: diary.id,
    updatedAt: nowTs,
    createdAt: updatedDiary.createdAt,
    title: updatedDiary.title,
    date: updatedDiary.date,
    time: updatedDiary.time,
    hasSubcollectionPhotos: updatedDiary.hasSubcollectionPhotos,
    includeInDistance: updatedDiary.includeInDistance ?? updatedDiary.location?.includeInDistance ?? true,
    categoryId: updatedDiary.categoryId ?? null,
    photoSigs: finalSigs,
    ...(flushedVisitCount !== undefined ? { visitCount: flushedVisitCount } : {}),
  };

  return { updatedDiary, meta: serverMeta };
}

async function hasMigrationFlag(key: string): Promise<boolean> {
  try {
    if (localStorage.getItem(key) === 'done') return true;
  } catch {}
  const idbVal = await getLocalMeta<string>(key).catch(() => null);
  if (idbVal === 'done') {
    try {
      localStorage.setItem(key, 'done');
    } catch {}
    return true;
  }
  return false;
}

async function markMigrationFlag(key: string): Promise<void> {
  try {
    localStorage.setItem(key, 'done');
  } catch {}
  await setLocalMeta(key, 'done').catch(() => {});
}

export async function migrateLocalDiariesIncludeAllDistance(
  entries: DiaryEntry[],
  options?: { force?: boolean }
): Promise<{ entries: DiaryEntry[]; changedCount: number }> {
  if (!options?.force && (await hasMigrationFlag(MIGRATION_LOCAL_INCLUDE_ALL_KEY))) {
    return { entries, changedCount: 0 };
  }

  const changed: DiaryEntry[] = [];
  const nextEntries = entries.map((d) => {
    if (d.location?.includeInDistance === false || d.includeInDistance === false) {
      const updated: DiaryEntry = {
        ...d,
        includeInDistance: true,
        location: {
          ...d.location,
          includeInDistance: true,
        },
      };
      changed.push(updated);
      return updated;
    }
    return d;
  });

  if (changed.length > 0) {
    await saveMultipleLocalDiaries(changed, true);
  }
  await markMigrationFlag(MIGRATION_LOCAL_INCLUDE_ALL_KEY);
  return { entries: nextEntries, changedCount: changed.length };
}

export async function hasCompletedServerIncludeAllMigration(): Promise<boolean> {
  return hasMigrationFlag(MIGRATION_SERVER_INCLUDE_ALL_KEY);
}

export async function markServerIncludeAllMigrationDone(): Promise<void> {
  await markMigrationFlag(MIGRATION_SERVER_INCLUDE_ALL_KEY);
}

export async function includeAllServerDiariesInDistance(
  getIdToken: IdTokenGetter
): Promise<{ updatedCount: number; updatedAtMs: number }> {
  const res = await fetchWithAuth('/api/diaries/include-all-distance', getIdToken, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res, '서버 누적거리 일괄 포함 업데이트 실패'));
  }
  const data = (await res.json()) as { updatedCount?: number; updatedAtMs?: number };
  await markServerIncludeAllMigrationDone();
  return {
    updatedCount: Number(data.updatedCount) || 0,
    updatedAtMs: Number(data.updatedAtMs) || Date.now(),
  };
}

const hydrationInFlight = new Map<string, Promise<DiaryEntry | null>>();
const lastHydrationAttemptAt = new Map<string, number>();

export async function hydrateDiaryPhotosFromServer(
  diary: DiaryEntry,
  getIdToken?: IdTokenGetter,
  options?: { force?: boolean }
): Promise<DiaryEntry | null> {
  if (!diary?.id) return null;
  if (!diaryNeedsPhotoHydration(diary) && !options?.force) {
    return null;
  }

  const existingPromise = hydrationInFlight.get(diary.id);
  if (existingPromise) {
    return existingPromise;
  }

  const lastTry = lastHydrationAttemptAt.get(diary.id) || 0;
  if (!options?.force && Date.now() - lastTry < HYDRATION_ATTEMPT_COOLDOWN_MS) {
    return null;
  }
  lastHydrationAttemptAt.set(diary.id, Date.now());

  const task = (async (): Promise<DiaryEntry | null> => {
    try {
      const listRes = await fetchPublicOrAuth(
        `/api/diaries/${encodeURIComponent(diary.id)}/photos`,
        getIdToken
      );
      if (!listRes.ok) return null;

      const listData = (await listRes.json()) as {
        photos?: Array<{
          photoId: string;
          orderIndex: number;
          caption: string;
          timestamp: string;
          isCover: boolean;
          mimeType: string;
          byteSize: number;
          thumbnailUrl?: string | null;
          externalUrl?: string | null;
        }>;
      };

      const rows = listData.photos || [];
      if (rows.length === 0) {
        if (diary.photos.length === 0 && !diary.hasSubcollectionPhotos) return null;
        return null;
      }

      const existingById = new Map(
        filterValidPhotos(diary.photos)
          .filter((p) => !p.isThumbnailOnly && !p.url.startsWith('/api/'))
          .map((p) => [p.id, p])
      );
      const consumedLocalIds = new Set<string>();

      const hydratedPhotos: TravelPhoto[] = [];
      for (const row of rows) {
        const localFull = existingById.get(row.photoId);
        if (localFull && isValidPhotoUrl(localFull.url)) {
          consumedLocalIds.add(row.photoId);
          hydratedPhotos.push({
            ...localFull,
            caption: row.caption || localFull.caption,
            isCover: row.isCover,
            isThumbnailOnly: false,
          });
          continue;
        }

        if (row.externalUrl) {
          hydratedPhotos.push({
            id: row.photoId,
            url: row.externalUrl,
            caption: row.caption || undefined,
            timestamp: row.timestamp || '',
            isCover: row.isCover,
            thumbnailUrl: row.thumbnailUrl || undefined,
            isThumbnailOnly: false,
          });
          continue;
        }

        if (row.byteSize > 0) {
          const binRes = await fetchPublicOrAuth(
            `/api/diaries/${encodeURIComponent(diary.id)}/photos/${encodeURIComponent(row.photoId)}/binary`,
            getIdToken,
            {},
            45_000
          );
          if (binRes.ok) {
            const blob = await binRes.blob();
            const dataUrl = await blobToDataUrl(blob);
            hydratedPhotos.push({
              id: row.photoId,
              url: dataUrl,
              caption: row.caption || undefined,
              timestamp: row.timestamp || '',
              isCover: row.isCover,
              thumbnailUrl: row.thumbnailUrl || undefined,
              isThumbnailOnly: false,
            });
            continue;
          }
        }

        if (row.thumbnailUrl) {
          hydratedPhotos.push({
            id: row.photoId,
            url: row.thumbnailUrl,
            caption: row.caption || undefined,
            timestamp: row.timestamp || '',
            isCover: row.isCover,
            thumbnailUrl: row.thumbnailUrl,
            isThumbnailOnly: true,
          });
        }
      }

      // Preserve any newly attached local photos that were not on the server yet
      for (const [localId, localPhoto] of existingById.entries()) {
        if (!consumedLocalIds.has(localId) && isValidPhotoUrl(localPhoto.url)) {
          hydratedPhotos.push(localPhoto);
        }
      }

      if (hydratedPhotos.length === 0) return null;

      const updated: DiaryEntry = {
        ...diary,
        photos: hydratedPhotos,
        totalPhotosCount: hydratedPhotos.length,
        hasSubcollectionPhotos: hydratedPhotos.some((p) => p.url.startsWith('data:image/')),
      };

      await saveLocalDiary(updated).catch(() => {});
      return updated;
    } catch (err) {
      console.warn('Cloud SQL photo hydration error:', err);
      return null;
    }
  })().finally(() => {
    hydrationInFlight.delete(diary.id);
  });

  hydrationInFlight.set(diary.id, task);
  return task;
}

export async function syncMissingAndUpdatedFromServer(
  localDiaries: DiaryEntry[],
  getIdToken?: IdTokenGetter,
  options?: { force?: boolean }
): Promise<{
  online: boolean;
  serverMetaMap: Record<string, ServerDiaryMeta>;
  addedCount: number;
  updatedCount: number;
  errorMessage?: string;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      online: false,
      serverMetaMap: getCachedServerMetaMap().metaMap,
      addedCount: 0,
      updatedCount: 0,
    };
  }

  try {
    const metaRes = await fetchPublicOrAuth('/api/diaries/meta', getIdToken);
    if (!metaRes.ok) {
      const msg = await parseErrorResponse(metaRes, '서버 상태 확인 실패');
      return {
        online: metaRes.status !== 503 && metaRes.status !== 502,
        serverMetaMap: getCachedServerMetaMap().metaMap,
        addedCount: 0,
        updatedCount: 0,
        errorMessage: msg,
      };
    }

    const metaData = (await metaRes.json()) as {
      metaMap: Record<string, ServerDiaryMeta>;
    };
    const serverMetaMap = metaData.metaMap || {};
    saveCachedServerMetaMap(serverMetaMap);

    // Protect locally deleted diaries from being re-downloaded until server deletion completes
    const rawPendingDeletes = await loadDurablePendingServerDeleteIds();
    const stillOnServerDeletes = rawPendingDeletes.filter((id) => Boolean(serverMetaMap[id]));
    if (stillOnServerDeletes.length !== rawPendingDeletes.length) {
      savePendingServerDeleteIds(stillOnServerDeletes);
    }
    const pendingDeleteSet = new Set(stillOnServerDeletes);

    const localMap = new Map(localDiaries.map((d) => [d.id, d]));
    let reconciledCount = 0;

    // Reconcile local entries whose IDs diverged from an identical Cloud SQL entry (same date + title + time/createdAt)
    for (const local of localDiaries) {
      if (pendingDeleteSet.has(local.id)) continue;
      // Re-verify from IDB before writing so concurrent edits/uploads during the network fetch are never overwritten
      const latestIdb = await getLocalDiaryById(local.id).catch(() => null);
      if (latestIdb && (Number(latestIdb.updatedAt) || 0) > (Number(local.updatedAt) || 0)) {
        localMap.set(local.id, latestIdb);
        continue;
      }

      if (serverMetaMap[local.id]) {
        const localUpdatedAt = Number(local.updatedAt) || Number(local.createdAt) || 0;
        const serverUpdatedAt = Number(serverMetaMap[local.id].updatedAt) || 0;
        if (local.localSyncStatus !== 'synced' && localUpdatedAt <= serverUpdatedAt) {
          const stamped: DiaryEntry = { ...local, localSyncStatus: 'synced' };
          await saveLocalDiary(stamped).catch(() => {});
          localMap.set(local.id, stamped);
          reconciledCount++;
        }
        continue;
      }
      const matched = findMatchingServerMeta(local, serverMetaMap);
      if (matched && !pendingDeleteSet.has(matched.id) && !localMap.has(matched.id)) {
        // Also ensure matched.id was not concurrently saved into IDB while waiting for /meta
        const existingMatchedInIdb = await getLocalDiaryById(matched.id).catch(() => null);
        if (existingMatchedInIdb) {
          localMap.set(matched.id, existingMatchedInIdb);
          continue;
        }
        const localUpdatedAt = Number(local.updatedAt) || Number(local.createdAt) || 0;
        const serverUpdatedAt = Number(matched.updatedAt) || 0;
        const reconciled: DiaryEntry = {
          ...local,
          id: matched.id,
          createdAt: Math.min(Number(local.createdAt) || Number(matched.createdAt) || Date.now(), Number(matched.createdAt) || Number(local.createdAt) || Date.now()),
          updatedAt: Math.max(localUpdatedAt, serverUpdatedAt),
          localSyncStatus: localUpdatedAt > serverUpdatedAt ? 'needs_update' : 'synced',
        };
        await saveLocalDiary(reconciled).catch(() => {});
        await deleteLocalDiary(local.id).catch(() => {});
        localMap.delete(local.id);
        localMap.set(matched.id, reconciled);
        reconciledCount++;
      } else if (!matched && local.localSyncStatus !== 'not_on_server' && local.localSyncStatus !== 'needs_update') {
        const marked: DiaryEntry = { ...local, localSyncStatus: 'not_on_server' };
        await saveLocalDiary(marked).catch(() => {});
        localMap.set(local.id, marked);
        reconciledCount++;
      }
    }

    const idsToPull: string[] = [];

    for (const [id, meta] of Object.entries(serverMetaMap)) {
      if (pendingDeleteSet.has(id)) {
        continue;
      }
      const local = localMap.get(id);
      if (!local) {
        idsToPull.push(id);
      } else {
        const localUpdatedAt = Number(local.updatedAt) || Number(local.createdAt) || 0;
        const serverUpdatedAt = Number(meta.updatedAt) || 0;
        const missingCoverPreview =
          (local.photos?.length || 0) === 0 && Boolean(meta.hasSubcollectionPhotos);
        if (serverUpdatedAt > localUpdatedAt || missingCoverPreview) {
          idsToPull.push(id);
        }
      }
    }

    if (idsToPull.length === 0) {
      saveServerSyncState({ lastCheckAt: Date.now(), lastFullSyncAt: Date.now() });
      return {
        online: true,
        serverMetaMap,
        addedCount: 0,
        updatedCount: reconciledCount,
      };
    }

    const pulledDiaries: DiaryEntry[] = [];
    // Pull in manageable batches to keep query string short and mobile memory light
    const BATCH_SIZE = 25;
    for (let i = 0; i < idsToPull.length; i += BATCH_SIZE) {
      const batchIds = idsToPull.slice(i, i + BATCH_SIZE);
      const syncRes = await fetchPublicOrAuth(
        `/api/diaries/sync?ids=${encodeURIComponent(batchIds.join(','))}`,
        getIdToken
      );
      if (!syncRes.ok) {
        throw new Error(await parseErrorResponse(syncRes, '일기 동기화 실패'));
      }
      const syncJson = (await syncRes.json()) as { diaries?: DiaryEntry[] };
      if (Array.isArray(syncJson.diaries)) {
        pulledDiaries.push(...syncJson.diaries);
      }
    }

    let addedCount = 0;
    let updatedCount = 0;
    const toSave: DiaryEntry[] = [];

    for (const remote of pulledDiaries) {
      const remoteUpdatedAt = Number(remote.updatedAt) || Number(remote.createdAt) || 0;
      // Check fresh IDB in case local edits/uploads occurred while /api/diaries/sync was in flight
      const freshLocal = await getLocalDiaryById(remote.id).catch(() => null);
      const local = freshLocal || localMap.get(remote.id);
      if (!local) {
        addedCount++;
        toSave.push({
          ...remote,
          localSyncStatus: 'synced',
        });
      } else {
        const localUpdatedAt = Number(local.updatedAt) || Number(local.createdAt) || 0;
        const hasPendingLocalEdit =
          !options?.force &&
          local.localSyncStatus === 'needs_update' &&
          localUpdatedAt >= remoteUpdatedAt;
        if (hasPendingLocalEdit || localUpdatedAt > remoteUpdatedAt) {
          continue;
        }
        const missingCoverPreview =
          (local.photos?.length || 0) === 0 && Boolean(remote.photos?.length);
        if (remoteUpdatedAt > localUpdatedAt || options?.force || missingCoverPreview) {
          // Preserve locally cached HD photos if photo signatures didn't change
          const remoteMeta = serverMetaMap[remote.id];
          const canKeepLocalPhotos =
            !diaryNeedsPhotoHydration(local) &&
            areDiaryPhotosSyncedWithMeta(local, remoteMeta);

          toSave.push({
            ...remote,
            localSyncStatus: 'synced',
            photos: canKeepLocalPhotos ? local.photos : remote.photos,
          });
          updatedCount++;
        }
      }
    }

    if (toSave.length > 0) {
      await saveMultipleLocalDiaries(toSave, true);
    }

    const maxWatermark = Object.values(serverMetaMap).reduce(
      (max, m) => Math.max(max, m.updatedAt || 0),
      0
    );
    saveServerSyncState({
      lastWatermark: maxWatermark,
      lastCheckAt: Date.now(),
      lastFullSyncAt: Date.now(),
    });

    return {
      online: true,
      serverMetaMap,
      addedCount,
      updatedCount: updatedCount + reconciledCount,
    };
  } catch (err: any) {
    return {
      online: typeof navigator !== 'undefined' ? navigator.onLine : false,
      serverMetaMap: getCachedServerMetaMap().metaMap,
      addedCount: 0,
      updatedCount: 0,
      errorMessage: err?.message || 'Cloud SQL 서버와 동기화하지 못했습니다.',
    };
  }
}

export async function deleteDiaryFromServer(
  diaryId: string,
  getIdToken: IdTokenGetter
): Promise<boolean> {
  const res = await fetchWithAuth(`/api/diaries/${encodeURIComponent(diaryId)}`, getIdToken, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res, '서버 일기 삭제 실패'));
  }
  return true;
}

export async function flushPendingDeletesToServer(
  getIdToken: IdTokenGetter
): Promise<{
  deletedIds: string[];
  failedIds: string[];
  authRequired: boolean;
}> {
  const pendingIds = await loadDurablePendingServerDeleteIds();
  if (pendingIds.length === 0) {
    return { deletedIds: [], failedIds: [], authRequired: false };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { deletedIds: [], failedIds: pendingIds, authRequired: false };
  }

  const token = await getIdToken().catch(() => null);
  if (!token) {
    return { deletedIds: [], failedIds: pendingIds, authRequired: true };
  }

  const deletedIds: string[] = [];
  const failedIds: string[] = [];
  let authRequired = false;

  for (const id of pendingIds) {
    try {
      const res = await fetchWithAuth(`/api/diaries/${encodeURIComponent(id)}`, getIdToken, {
        method: 'DELETE',
      });
      if (res.ok || res.status === 404) {
        deletedIds.push(id);
      } else if (res.status === 401 || res.status === 403) {
        authRequired = true;
        failedIds.push(id);
      } else {
        failedIds.push(id);
      }
    } catch {
      failedIds.push(id);
    }
  }

  if (deletedIds.length > 0) {
    await removePendingServerDeleteIds(deletedIds);
    const cached = getCachedServerMetaMap();
    if (cached.hasLoaded) {
      const nextMap = { ...cached.metaMap };
      let changed = false;
      for (const delId of deletedIds) {
        if (nextMap[delId]) {
          delete nextMap[delId];
          changed = true;
        }
      }
      if (changed) {
        saveCachedServerMetaMap(nextMap);
      }
    }
  }

  return { deletedIds, failedIds, authRequired };
}

const LOCAL_DIARY_VISITS_KEY = 'hills_diary_local_visits_v1';
const ALLOWED_VISIT_REACTIONS = new Set(['👣', '❤️', '👏', '📷', '✨']);

function readAllLocalVisitsMap(): Record<string, DiaryVisitRecord[]> {
  try {
    const raw = localStorage.getItem(LOCAL_DIARY_VISITS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, DiaryVisitRecord[]>;
    }
  } catch {}
  return {};
}

function writeAllLocalVisitsMap(map: Record<string, DiaryVisitRecord[]>): void {
  try {
    localStorage.setItem(LOCAL_DIARY_VISITS_KEY, JSON.stringify(map));
  } catch {}
}

export function getLocalVisitsForDiary(diaryId: string): DiaryVisitRecord[] {
  const map = readAllLocalVisitsMap();
  const list = map[diaryId];
  return Array.isArray(list) ? list : [];
}

export function getLocalVisitCountMap(): Record<string, number> {
  const map = readAllLocalVisitsMap();
  const counts: Record<string, number> = {};
  for (const [id, list] of Object.entries(map)) {
    if (Array.isArray(list) && list.length > 0) {
      counts[id] = list.length;
    }
  }
  return counts;
}

export function clearLocalVisitsForDiary(diaryId: string): void {
  const map = readAllLocalVisitsMap();
  if (map[diaryId]) {
    delete map[diaryId];
    writeAllLocalVisitsMap(map);
  }
}

export function sanitizeImportedVisits(diaryId: string, rawVisits: unknown): DiaryVisitRecord[] {
  if (!Array.isArray(rawVisits)) return [];
  const cleaned: DiaryVisitRecord[] = [];
  for (let i = 0; i < rawVisits.length; i++) {
    const raw = rawVisits[i] as any;
    if (!raw || typeof raw !== 'object') continue;
    const message = typeof raw.message === 'string' ? raw.message.trim().slice(0, 300) : '';
    if (!message) continue;
    const rawReaction = typeof raw.reaction === 'string' ? raw.reaction.trim() : '👣';
    const reaction = ALLOWED_VISIT_REACTIONS.has(rawReaction) ? rawReaction : '👣';
    const visitorName = typeof raw.visitorName === 'string' ? raw.visitorName.trim().slice(0, 40) : '';
    const visitedAtRaw = Number(raw.visitedAt);
    const visitedAt = Number.isFinite(visitedAtRaw) && visitedAtRaw > 0 ? Math.round(visitedAtRaw) : Date.now();
    const rawId = typeof raw.id === 'string' ? raw.id.trim().slice(0, 128) : '';
    const id = rawId || `local_visit_${visitedAt}_${i}_${Math.random().toString(36).slice(2, 6)}`;
    cleaned.push({
      id,
      diaryId,
      visitorName,
      message,
      reaction,
      visitedAt,
    });
  }
  return cleaned;
}

export function saveImportedVisitsLocally(
  diaryId: string,
  importedVisits: DiaryVisitRecord[]
): number {
  if (importedVisits.length === 0) return 0;
  const map = readAllLocalVisitsMap();
  const existing = Array.isArray(map[diaryId]) ? map[diaryId] : [];
  const seenIds = new Set(existing.map((v) => v.id));
  const seenKeys = new Set(existing.map((v) => `${v.message.trim()}__${v.visitedAt}`));

  const toAdd: DiaryVisitRecord[] = [];
  for (const item of importedVisits) {
    const key = `${item.message.trim()}__${item.visitedAt}`;
    if (seenIds.has(item.id) || seenKeys.has(key)) continue;
    seenIds.add(item.id);
    seenKeys.add(key);
    toAdd.push({ ...item, diaryId });
  }

  if (toAdd.length === 0) return 0;
  map[diaryId] = [...toAdd, ...existing]
    .sort((a, b) => (b.visitedAt || 0) - (a.visitedAt || 0))
    .slice(0, 500);
  writeAllLocalVisitsMap(map);
  return toAdd.length;
}

export async function fetchVisitsMapForExport(
  diaryIds?: string[]
): Promise<Record<string, DiaryVisitRecord[]>> {
  const localMap = readAllLocalVisitsMap();
  const result: Record<string, DiaryVisitRecord[]> = {};

  const targetIds = diaryIds && diaryIds.length > 0 ? diaryIds : Object.keys(localMap);
  for (const id of targetIds) {
    if (Array.isArray(localMap[id]) && localMap[id].length > 0) {
      result[id] = [...localMap[id]];
    }
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return result;
  }

  try {
    const query =
      diaryIds && diaryIds.length > 0 && diaryIds.length <= 100
        ? `?ids=${encodeURIComponent(diaryIds.join(','))}`
        : '';
    const res = await fetch(`/api/diaries/visits/export${query}`, { cache: 'no-store' });
    if (!res.ok) return result;

    const data = (await res.json()) as { visitsByDiary?: Record<string, DiaryVisitRecord[]> };
    const serverMap = data.visitsByDiary || {};

    const allIds = new Set([...Object.keys(result), ...Object.keys(serverMap)]);
    for (const id of allIds) {
      const serverList = Array.isArray(serverMap[id]) ? serverMap[id] : [];
      const localList = Array.isArray(result[id]) ? result[id] : [];
      const seenKeys = new Set<string>();
      const deduped: DiaryVisitRecord[] = [];
      for (const v of mergeVisitsNewestFirst(serverList, localList)) {
        const key = `${(v.message || '').trim()}__${v.visitedAt || 0}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        deduped.push(v);
      }
      if (deduped.length > 0) {
        result[id] = deduped;
      }
    }
  } catch {}

  return result;
}

export async function importDiaryVisitsToServer(
  diaryId: string,
  visits: DiaryVisitRecord[],
  getIdToken: IdTokenGetter
): Promise<{ importedCount: number; totalCount: number }> {
  const res = await fetchWithAuth(
    `/api/diaries/${encodeURIComponent(diaryId)}/visits/import`,
    getIdToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visits }),
    }
  );
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res, '방문자 기록 서버 가져오기 실패'));
  }
  const data = (await res.json()) as { importedCount?: number; totalCount?: number };
  return {
    importedCount: Number(data.importedCount) || 0,
    totalCount: Number(data.totalCount) || 0,
  };
}

function mergeVisitsNewestFirst(
  serverVisits: DiaryVisitRecord[],
  localVisits: DiaryVisitRecord[]
): DiaryVisitRecord[] {
  const seen = new Set<string>();
  const seenKeys = new Set<string>();
  const merged: DiaryVisitRecord[] = [];
  for (const item of [...serverVisits, ...localVisits]) {
    if (!item?.id || seen.has(item.id)) continue;
    const key = `${(item.message || '').trim()}__${item.visitedAt || 0}`;
    if (seenKeys.has(key)) continue;
    seen.add(item.id);
    seenKeys.add(key);
    merged.push(item);
  }
  return merged.sort((a, b) => (b.visitedAt || 0) - (a.visitedAt || 0));
}

export async function fetchDiaryVisits(
  diaryId: string
): Promise<{ visits: DiaryVisitRecord[]; fromServer: boolean }> {
  const localVisits = getLocalVisitsForDiary(diaryId);
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      visits: mergeVisitsNewestFirst([], localVisits),
      fromServer: false,
    };
  }
  try {
    const res = await fetch(`/api/diaries/${encodeURIComponent(diaryId)}/visits`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      return {
        visits: mergeVisitsNewestFirst([], localVisits),
        fromServer: false,
      };
    }
    const data = (await res.json()) as { visits?: DiaryVisitRecord[] };
    const serverVisits = Array.isArray(data.visits) ? data.visits : [];
    return {
      visits: mergeVisitsNewestFirst(serverVisits, localVisits),
      fromServer: true,
    };
  } catch {
    return {
      visits: mergeVisitsNewestFirst([], localVisits),
      fromServer: false,
    };
  }
}

export async function submitDiaryVisit(
  diaryId: string,
  input: { visitorName?: string; message: string; reaction: string }
): Promise<{
  visit: DiaryVisitRecord;
  savedToServer: boolean;
}> {
  const visitorName = String(input.visitorName || '').trim().slice(0, 40);
  const message = String(input.message || '').trim().slice(0, 300);
  const reaction = ALLOWED_VISIT_REACTIONS.has(input.reaction) ? input.reaction : '👣';

  if (!message) {
    throw new Error('Message is required.');
  }

  const saveLocalFallback = (): DiaryVisitRecord => {
    const localVisit: DiaryVisitRecord = {
      id: `local_visit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      diaryId,
      visitorName,
      message,
      reaction,
      visitedAt: Date.now(),
    };
    const map = readAllLocalVisitsMap();
    const existing = Array.isArray(map[diaryId]) ? map[diaryId] : [];
    map[diaryId] = [localVisit, ...existing].slice(0, 100);
    writeAllLocalVisitsMap(map);
    return localVisit;
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { visit: saveLocalFallback(), savedToServer: false };
  }

  try {
    const res = await fetch(`/api/diaries/${encodeURIComponent(diaryId)}/visits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorName, message, reaction }),
    });

    if (res.ok) {
      const data = (await res.json()) as { visit: DiaryVisitRecord };
      return { visit: data.visit, savedToServer: true };
    }

    if (res.status === 404 || res.status >= 500) {
      // Diary is local-only / not yet uploaded to server or server unavailable: keep locally
      return { visit: saveLocalFallback(), savedToServer: false };
    }

    throw new Error(await parseErrorResponse(res, '방문자 기록 저장 실패'));
  } catch (err: any) {
    if (err instanceof TypeError) {
      return { visit: saveLocalFallback(), savedToServer: false };
    }
    throw err;
  }
}

export async function deleteDiaryVisit(
  diaryId: string,
  visitId: string,
  getIdToken: IdTokenGetter
): Promise<boolean> {
  const map = readAllLocalVisitsMap();
  const existing = Array.isArray(map[diaryId]) ? map[diaryId] : [];
  const hadInLocal = existing.some((v) => v.id === visitId);
  if (hadInLocal) {
    const next = existing.filter((v) => v.id !== visitId);
    if (next.length === 0) {
      delete map[diaryId];
    } else {
      map[diaryId] = next;
    }
    writeAllLocalVisitsMap(map);
  }

  if (visitId.startsWith('local_visit_')) {
    return true;
  }

  const res = await fetchWithAuth(
    `/api/diaries/${encodeURIComponent(diaryId)}/visits/${encodeURIComponent(visitId)}`,
    getIdToken,
    { method: 'DELETE' }
  );
  if (res.status === 404 && hadInLocal) {
    return true;
  }
  if (!res.ok) {
    throw new Error(await parseErrorResponse(res, '방문자 기록 삭제 실패'));
  }
  return true;
}

