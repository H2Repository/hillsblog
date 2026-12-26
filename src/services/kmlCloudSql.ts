import { KmlFileRecord } from '../types';
import {
  deleteLocalKmlFile,
  getAllLocalKmlFiles,
  getLocalMeta,
  saveLocalKmlFile,
  saveMultipleLocalKmlFiles,
  setLocalMeta,
} from '../utils/localDb';
import { mergeKmlFileRecord } from '../utils/kml';
import type { IdTokenGetter } from './diaryCloudSql';

const PENDING_KML_DELETE_KEY = 'hills_kml_pending_deletes_v1';

export async function getPendingKmlDeleteIds(): Promise<string[]> {
  try {
    const fromIdb = await getLocalMeta<string[]>(PENDING_KML_DELETE_KEY);
    if (Array.isArray(fromIdb)) return fromIdb;
  } catch {}
  try {
    const raw = localStorage.getItem(PENDING_KML_DELETE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function savePendingKmlDeleteIds(ids: string[]): Promise<void> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  await setLocalMeta(PENDING_KML_DELETE_KEY, unique).catch(() => {});
  try {
    localStorage.setItem(PENDING_KML_DELETE_KEY, JSON.stringify(unique));
  } catch {}
}

export async function fetchPublicKmlFiles(): Promise<KmlFileRecord[] | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = typeof window !== 'undefined' ? window.setTimeout(() => controller?.abort(), 4000) : null;
  try {
    const res = await fetch('/api/kml', {
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data?.kmlFiles)) return [];
    return data.kmlFiles as KmlFileRecord[];
  } catch {
    return null;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

export async function upsertKmlFileToServer(
  record: KmlFileRecord,
  getIdToken: IdTokenGetter
): Promise<boolean> {
  try {
    const token = await getIdToken();
    if (!token) return false;
    const res = await fetch(`/api/kml/${encodeURIComponent(record.id)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(record),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function patchKmlFileOnServer(
  kmlId: string,
  patch: Partial<
    Pick<
      KmlFileRecord,
      'visibleOnMap' | 'downloadCount' | 'lastDownloadedAt' | 'country' | 'countryCode' | 'name' | 'updatedAt'
    >
  >,
  getIdToken: IdTokenGetter
): Promise<boolean> {
  try {
    const token = await getIdToken();
    if (!token) return false;
    const res = await fetch(`/api/kml/${encodeURIComponent(kmlId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(patch),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteKmlFileFromServer(
  kmlId: string,
  getIdToken: IdTokenGetter
): Promise<boolean> {
  try {
    const token = await getIdToken();
    if (!token) {
      const prev = await getPendingKmlDeleteIds();
      await savePendingKmlDeleteIds([...prev, kmlId]);
      return false;
    }
    const res = await fetch(`/api/kml/${encodeURIComponent(kmlId)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (res.ok || res.status === 404) {
      const prev = await getPendingKmlDeleteIds();
      if (prev.includes(kmlId)) {
        await savePendingKmlDeleteIds(prev.filter((id) => id !== kmlId));
      }
      return true;
    }
    const prev = await getPendingKmlDeleteIds();
    await savePendingKmlDeleteIds([...prev, kmlId]);
    return false;
  } catch {
    const prev = await getPendingKmlDeleteIds();
    await savePendingKmlDeleteIds([...prev, kmlId]);
    return false;
  }
}

export async function syncKmlFilesWithServer(params: {
  isAdmin: boolean;
  getIdToken: IdTokenGetter;
}): Promise<KmlFileRecord[]> {
  const { isAdmin, getIdToken } = params;
  const [localList, pendingDeleteIds] = await Promise.all([
    getAllLocalKmlFiles(),
    getPendingKmlDeleteIds(),
  ]);

  if (isAdmin && pendingDeleteIds.length > 0) {
    const remaining: string[] = [];
    for (const delId of pendingDeleteIds) {
      const ok = await deleteKmlFileFromServer(delId, getIdToken);
      if (!ok) remaining.push(delId);
    }
    await savePendingKmlDeleteIds(remaining);
  }

  const pendingSet = new Set(await getPendingKmlDeleteIds());
  const serverList = await fetchPublicKmlFiles();

  if (!serverList) {
    return localList.filter((item) => !pendingSet.has(item.id));
  }

  const byId = new Map<string, KmlFileRecord>();
  localList.forEach((item) => {
    if (!pendingSet.has(item.id)) {
      byId.set(item.id, item);
    }
  });

  const serverMap = new Map<string, KmlFileRecord>();
  serverList.forEach((item) => {
    if (pendingSet.has(item.id)) return;
    serverMap.set(item.id, item);
    const prev = byId.get(item.id);
    byId.set(item.id, prev ? mergeKmlFileRecord(prev, item) : item);
  });

  const merged = Array.from(byId.values()).sort(
    (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)
  );

  await saveMultipleLocalKmlFiles(merged);

  if (isAdmin) {
    for (const item of merged) {
      const srv = serverMap.get(item.id);
      if (!srv || (item.updatedAt || 0) > (srv.updatedAt || 0)) {
        await upsertKmlFileToServer(item, getIdToken);
      }
    }
  }

  return merged;
}

export async function saveKmlLocalAndSync(
  record: KmlFileRecord,
  options: { isAdmin: boolean; getIdToken: IdTokenGetter }
): Promise<void> {
  await saveLocalKmlFile(record);
  const pending = await getPendingKmlDeleteIds();
  if (pending.includes(record.id)) {
    await savePendingKmlDeleteIds(pending.filter((id) => id !== record.id));
  }
  if (options.isAdmin) {
    await upsertKmlFileToServer(record, options.getIdToken);
  }
}

export async function patchKmlLocalAndSync(
  record: KmlFileRecord,
  patch: Partial<
    Pick<
      KmlFileRecord,
      'visibleOnMap' | 'downloadCount' | 'lastDownloadedAt' | 'country' | 'countryCode' | 'name' | 'updatedAt'
    >
  >,
  options: { isAdmin: boolean; getIdToken: IdTokenGetter }
): Promise<void> {
  await saveLocalKmlFile(record);
  if (options.isAdmin) {
    const ok = await patchKmlFileOnServer(record.id, patch, options.getIdToken);
    if (!ok) {
      await upsertKmlFileToServer(record, options.getIdToken);
    }
  }
}

export async function deleteKmlLocalAndSync(
  kmlId: string,
  options: { isAdmin: boolean; getIdToken: IdTokenGetter }
): Promise<void> {
  await deleteLocalKmlFile(kmlId);
  if (options.isAdmin) {
    await deleteKmlFileFromServer(kmlId, options.getIdToken);
  }
}
