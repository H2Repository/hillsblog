import { SiteSettings } from '../types';
import { getLocalMeta, setLocalMeta } from '../utils/localDb';

const SITE_SETTINGS_KEY = 'hills_site_settings_v1';
const MAX_LOGO_DIMENSION = 256;
const MAX_LOGO_BYTES = 750 * 1024;

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  blogTitle: '',
  blogDescription: '',
  logoDataUrl: null,
  updatedAt: 0,
};

function normalizeSiteSettings(raw: any): SiteSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SITE_SETTINGS };
  }
  const logo =
    typeof raw.logoDataUrl === 'string' && raw.logoDataUrl.startsWith('data:image/png;base64,')
      ? raw.logoDataUrl
      : null;
  return {
    blogTitle: typeof raw.blogTitle === 'string' ? raw.blogTitle.trim().slice(0, 80) : '',
    blogDescription:
      typeof raw.blogDescription === 'string' ? raw.blogDescription.trim().slice(0, 240) : '',
    logoDataUrl: logo,
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

export function loadSavedSiteSettings(): SiteSettings {
  try {
    const raw = localStorage.getItem(SITE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SITE_SETTINGS };
    return normalizeSiteSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SITE_SETTINGS };
  }
}

export async function loadSavedSiteSettingsDurable(): Promise<SiteSettings | null> {
  try {
    const fromIdb = await getLocalMeta<SiteSettings>(SITE_SETTINGS_KEY);
    if (fromIdb && typeof fromIdb === 'object') {
      return normalizeSiteSettings(fromIdb);
    }
  } catch {}
  return null;
}

export async function loadLocalSiteSettings(): Promise<SiteSettings> {
  const fromStorage = loadSavedSiteSettings();
  const fromIdb = await loadSavedSiteSettingsDurable();
  if (fromIdb && fromIdb.updatedAt >= fromStorage.updatedAt) {
    return fromIdb;
  }
  return fromStorage;
}

export function saveSiteSettingsLocally(settings: SiteSettings): SiteSettings {
  const normalized = normalizeSiteSettings({
    ...settings,
    updatedAt: settings.updatedAt || Date.now(),
  });
  try {
    localStorage.setItem(SITE_SETTINGS_KEY, JSON.stringify(normalized));
  } catch {}
  setLocalMeta(SITE_SETTINGS_KEY, normalized).catch(() => {});
  return normalized;
}

export async function readAndResizePngLogo(file: File): Promise<string> {
  const isPngMime = file.type === 'image/png';
  const isPngName = /\.png$/i.test(file.name || '');
  if (!isPngMime && !isPngName) {
    throw new Error('PNG 파일(.png)만 업로드할 수 있습니다.');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('파일 크기는 10MB 이하의 PNG 파일만 선택해 주세요.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('PNG 파일을 읽지 못했습니다.'));
    reader.readAsDataURL(file);
  });

  if (!rawDataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('올바른 PNG 이미지 파일이 아닙니다.');
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('PNG 이미지를 불러올 수 없습니다.'));
    el.src = rawDataUrl;
  });

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) {
    throw new Error('이미지 크기를 확인할 수 없습니다.');
  }

  // Keep transparent PNG crisp while resizing large logos down to <= 256px
  const sizes = [MAX_LOGO_DIMENSION, 192, 128, 96];
  for (const maxDim of sizes) {
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const out = canvas.toDataURL('image/png');
    if (out.length <= MAX_LOGO_BYTES) {
      return out;
    }
  }

  if (rawDataUrl.length <= MAX_LOGO_BYTES) {
    return rawDataUrl;
  }
  throw new Error('PNG 용량이 너무 큽니다. 더 작은 해상도의 PNG 파일을 사용해 주세요.');
}
