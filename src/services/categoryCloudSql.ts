import { BlogCategoryRecord, BlogCategorySelection } from '../types';
import {
  deleteLocalBlogCategory,
  getAllLocalBlogCategories,
  getLocalMeta,
  saveLocalBlogCategory,
  saveMultipleLocalBlogCategories,
  setLocalMeta,
} from '../utils/localDb';
import { sanitizeConceptHtml } from '../utils/htmlSanitizer';
import type { IdTokenGetter } from './diaryCloudSql';

const PENDING_CATEGORY_DELETE_KEY = 'hills_category_pending_deletes_v1';
const SAVED_CATEGORY_SELECTION_KEY = 'hills_selected_blog_category_v1';

export const DEFAULT_CATEGORY_SELECTION: BlogCategorySelection = {
  selectedCategoryId: null,
  selectedCategoryIds: [],
  filterMode: 'category',
  periodStart: '',
  periodEnd: '',
};

export function getSelectedCategoryIds(selection?: BlogCategorySelection | null): string[] {
  if (!selection) return [];
  if (selection.selectedCategoryId && selection.selectedCategoryId.trim()) {
    return [selection.selectedCategoryId.trim()];
  }
  if (Array.isArray(selection.selectedCategoryIds)) {
    const first = selection.selectedCategoryIds
      .map((id) => String(id || '').trim())
      .find(Boolean);
    if (first) return [first];
  }
  return [];
}

function normalizeCategorySelection(parsed: any): BlogCategorySelection {
  if (!parsed || typeof parsed !== 'object') {
    return { ...DEFAULT_CATEGORY_SELECTION };
  }
  const mode = parsed.filterMode === 'period' ? 'period' : 'category';
  const legacySingle =
    typeof parsed.selectedCategoryId === 'string' && parsed.selectedCategoryId.trim()
      ? parsed.selectedCategoryId.trim()
      : null;
  const arrayFirst = Array.isArray(parsed.selectedCategoryIds)
    ? parsed.selectedCategoryIds.find(
        (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0
      )?.trim() || null
    : null;
  const singleId = legacySingle || arrayFirst || null;
  return {
    selectedCategoryId: singleId,
    selectedCategoryIds: singleId ? [singleId] : [],
    filterMode: mode,
    periodStart: typeof parsed.periodStart === 'string' ? parsed.periodStart : '',
    periodEnd: typeof parsed.periodEnd === 'string' ? parsed.periodEnd : '',
  };
}

export function loadSavedCategorySelection(): BlogCategorySelection {
  try {
    const raw = localStorage.getItem(SAVED_CATEGORY_SELECTION_KEY);
    if (!raw) return { ...DEFAULT_CATEGORY_SELECTION };
    return normalizeCategorySelection(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CATEGORY_SELECTION };
  }
}

export async function loadSavedCategorySelectionDurable(): Promise<BlogCategorySelection | null> {
  try {
    const fromIdb = await getLocalMeta<BlogCategorySelection>(SAVED_CATEGORY_SELECTION_KEY);
    if (fromIdb && typeof fromIdb === 'object') {
      return normalizeCategorySelection(fromIdb);
    }
  } catch {}
  return null;
}

export function saveCategorySelection(selection: BlogCategorySelection): void {
  const normalized = normalizeCategorySelection(selection);
  try {
    localStorage.setItem(SAVED_CATEGORY_SELECTION_KEY, JSON.stringify(normalized));
  } catch {}
  setLocalMeta(SAVED_CATEGORY_SELECTION_KEY, normalized).catch(() => {});
}

export function sortCategories(list: BlogCategoryRecord[]): BlogCategoryRecord[] {
  return [...list].sort((a, b) => {
    const dateCmp = String(b.tripDate || '').localeCompare(String(a.tripDate || ''));
    if (dateCmp !== 0) return dateCmp;
    return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  });
}

export function generateCategoryCode(tripDate: string, existing: BlogCategoryRecord[]): string {
  const digits = tripDate.replace(/[^0-9]/g, '').slice(0, 8) || '00000000';
  const existingCodes = new Set(existing.map((c) => c.code));
  for (let seq = 1; seq <= 99; seq++) {
    const candidate = `${digits}-${String(seq).padStart(2, '0')}`;
    if (!existingCodes.has(candidate)) {
      return candidate;
    }
  }
  return `${digits}-${Date.now().toString(36).slice(-3).toUpperCase()}`;
}

export async function getPendingCategoryDeleteIds(): Promise<string[]> {
  try {
    const fromIdb = await getLocalMeta<string[]>(PENDING_CATEGORY_DELETE_KEY);
    if (Array.isArray(fromIdb)) return fromIdb;
  } catch {}
  try {
    const raw = localStorage.getItem(PENDING_CATEGORY_DELETE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function savePendingCategoryDeleteIds(ids: string[]): Promise<void> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  await setLocalMeta(PENDING_CATEGORY_DELETE_KEY, unique).catch(() => {});
  try {
    localStorage.setItem(PENDING_CATEGORY_DELETE_KEY, JSON.stringify(unique));
  } catch {}
}

export async function fetchPublicBlogCategories(): Promise<BlogCategoryRecord[] | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    typeof window !== 'undefined' ? window.setTimeout(() => controller?.abort(), 5000) : null;
  try {
    const res = await fetch('/api/categories', {
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data?.categories)) return [];
    return (data.categories as BlogCategoryRecord[]).map((item) => ({
      ...item,
      conceptHtml: sanitizeConceptHtml(item.conceptHtml || ''),
    }));
  } catch {
    return null;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

export async function upsertBlogCategoryToServer(
  record: BlogCategoryRecord,
  getIdToken: IdTokenGetter
): Promise<boolean> {
  try {
    const token = await getIdToken();
    if (!token) return false;
    const safeRecord: BlogCategoryRecord = {
      ...record,
      conceptHtml: sanitizeConceptHtml(record.conceptHtml || ''),
    };
    const res = await fetch(`/api/categories/${encodeURIComponent(record.id)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(safeRecord),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteBlogCategoryFromServer(
  categoryId: string,
  getIdToken: IdTokenGetter
): Promise<boolean> {
  try {
    const token = await getIdToken();
    if (!token) {
      const prev = await getPendingCategoryDeleteIds();
      await savePendingCategoryDeleteIds([...prev, categoryId]);
      return false;
    }
    const res = await fetch(`/api/categories/${encodeURIComponent(categoryId)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (res.ok || res.status === 404) {
      const prev = await getPendingCategoryDeleteIds();
      if (prev.includes(categoryId)) {
        await savePendingCategoryDeleteIds(prev.filter((id) => id !== categoryId));
      }
      return true;
    }
    const prev = await getPendingCategoryDeleteIds();
    await savePendingCategoryDeleteIds([...prev, categoryId]);
    return false;
  } catch {
    const prev = await getPendingCategoryDeleteIds();
    await savePendingCategoryDeleteIds([...prev, categoryId]);
    return false;
  }
}

export async function syncBlogCategoriesWithServer(params: {
  isAdmin: boolean;
  getIdToken: IdTokenGetter;
}): Promise<BlogCategoryRecord[]> {
  const { isAdmin, getIdToken } = params;
  const [localList, pendingDeleteIds] = await Promise.all([
    getAllLocalBlogCategories(),
    getPendingCategoryDeleteIds(),
  ]);

  if (isAdmin && pendingDeleteIds.length > 0) {
    const remaining: string[] = [];
    for (const delId of pendingDeleteIds) {
      const ok = await deleteBlogCategoryFromServer(delId, getIdToken);
      if (!ok) remaining.push(delId);
    }
    await savePendingCategoryDeleteIds(remaining);
  }

  const pendingSet = new Set(await getPendingCategoryDeleteIds());
  const serverList = await fetchPublicBlogCategories();

  if (!serverList) {
    return sortCategories(localList.filter((item) => !pendingSet.has(item.id)));
  }

  const byId = new Map<string, BlogCategoryRecord>();
  localList.forEach((item) => {
    if (!pendingSet.has(item.id)) {
      byId.set(item.id, item);
    }
  });

  const serverMap = new Map<string, BlogCategoryRecord>();
  serverList.forEach((item) => {
    if (pendingSet.has(item.id)) return;
    serverMap.set(item.id, item);
    const prev = byId.get(item.id);
    if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
      byId.set(item.id, item);
    }
  });

  const merged = sortCategories(Array.from(byId.values()));
  await saveMultipleLocalBlogCategories(merged);

  if (isAdmin) {
    for (const item of merged) {
      const srv = serverMap.get(item.id);
      if (!srv || (item.updatedAt || 0) > (srv.updatedAt || 0)) {
        await upsertBlogCategoryToServer(item, getIdToken);
      }
    }
  }

  return merged;
}

export async function saveBlogCategoryLocalAndSync(
  record: BlogCategoryRecord,
  options: { isAdmin: boolean; getIdToken: IdTokenGetter }
): Promise<{ syncedToServer: boolean }> {
  const safeRecord: BlogCategoryRecord = {
    ...record,
    conceptHtml: sanitizeConceptHtml(record.conceptHtml || ''),
  };
  await saveLocalBlogCategory(safeRecord);
  const pending = await getPendingCategoryDeleteIds();
  if (pending.includes(safeRecord.id)) {
    await savePendingCategoryDeleteIds(pending.filter((id) => id !== safeRecord.id));
  }
  if (options.isAdmin) {
    const ok = await upsertBlogCategoryToServer(safeRecord, options.getIdToken);
    return { syncedToServer: ok };
  }
  return { syncedToServer: false };
}

export async function deleteBlogCategoryLocalAndSync(
  categoryId: string,
  options: { isAdmin: boolean; getIdToken: IdTokenGetter }
): Promise<{ syncedToServer: boolean }> {
  await deleteLocalBlogCategory(categoryId);
  if (options.isAdmin) {
    const ok = await deleteBlogCategoryFromServer(categoryId, options.getIdToken);
    return { syncedToServer: ok };
  }
  return { syncedToServer: false };
}
