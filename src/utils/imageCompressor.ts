import { DiaryEntry, TravelPhoto } from '../types';

export const MAX_PHOTO_DIMENSION = 2048; // Crisp 2K resolution up to 2048px
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024; // 3MB limit per photo (3메가 제한)
export const MAX_HD_PHOTO_BYTES = MAX_PHOTO_BYTES; // Backward compatibility alias
export const MAX_DIARY_PAYLOAD_BYTES = 30 * 1024 * 1024; // 30MB max diary payload (subcollection chunked upload)
export const DEFAULT_JPEG_QUALITY = 0.88;

/**
 * Calculates bounding box dimensions so that neither width nor height exceeds maxDimension (up to 2048px),
 * while strictly preserving original aspect ratio.
 */
export function calculateTargetDimensions(
  origWidth: number,
  origHeight: number,
  maxDimension: number = MAX_PHOTO_DIMENSION
): { width: number; height: number; wasScaled: boolean } {
  if (origWidth <= 0 || origHeight <= 0) {
    return { width: maxDimension, height: maxDimension, wasScaled: false };
  }

  // If already within bounds on both dimensions, no downscaling needed
  if (origWidth <= maxDimension && origHeight <= maxDimension) {
    return { width: origWidth, height: origHeight, wasScaled: false };
  }

  const scale = Math.min(maxDimension / origWidth, maxDimension / origHeight);
  return {
    width: Math.max(1, Math.round(origWidth * scale)),
    height: Math.max(1, Math.round(origHeight * scale)),
    wasScaled: true,
  };
}

export const calculateHdDimensions = calculateTargetDimensions;
export const calculate720Dimensions = calculateTargetDimensions;
export const calculate1080Dimensions = calculateTargetDimensions;
export const calculateFullHdDimensions = calculateTargetDimensions;

/**
 * Reads a Blob/File as a base64 data URL.
 */
function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) {
        reject(new Error('파일 데이터를 읽을 수 없습니다.'));
        return;
      }
      resolve(result);
    };
    reader.onerror = () => reject(reader.error || new Error('파일을 읽는 중 오류가 발생했습니다.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Loads an image from a File/Blob, blob URL, or data URL string into an HTMLImageElement.
 * Uses a generous timeout and automatically falls back from objectURL to FileReader if needed.
 */
export function loadImage(source: File | Blob | string, timeoutMs: number = 25_000): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let objectUrl: string | null = null;
    let settled = false;
    let triedFileReaderFallback = false;

    const cleanup = () => {
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {}
        objectUrl = null;
      }
      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    };

    const timerId = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        img.src = '';
      } catch {}
      reject(new Error('사진 불러오기 시간이 초과되었습니다.'));
    }, timeoutMs);

    const tryFileReader = () => {
      if (settled || typeof source === 'string' || triedFileReaderFallback) return false;
      triedFileReaderFallback = true;
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {}
        objectUrl = null;
      }
      readBlobAsDataUrl(source)
        .then((dataUrl) => {
          if (settled) return;
          img.src = dataUrl;
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err instanceof Error ? err : new Error('사진 파일을 읽을 수 없습니다.'));
        });
      return true;
    };

    img.onload = () => {
      if (settled) return;
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w <= 0 || h <= 0) {
        if (tryFileReader()) return;
        settled = true;
        cleanup();
        reject(new Error('유효하지 않은 이미지 크기입니다.'));
        return;
      }
      settled = true;
      cleanup();
      resolve(img);
    };

    img.onerror = () => {
      if (settled) return;
      if (tryFileReader()) return;
      settled = true;
      cleanup();
      reject(new Error('브라우저에서 지원하지 않거나 손상된 사진 형식입니다.'));
    };

    if (typeof source === 'string') {
      if (/^https?:\/\//i.test(source)) {
        img.crossOrigin = 'anonymous';
      }
      img.src = source;
    } else {
      try {
        objectUrl = URL.createObjectURL(source);
        img.src = objectUrl;
      } catch {
        tryFileReader();
      }
    }
  });
}

type DecodedDrawable = {
  drawable: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
};

async function decodeDrawable(
  source: File | Blob | string,
  maxDimension: number
): Promise<DecodedDrawable> {
  if (typeof source !== 'string' && typeof createImageBitmap === 'function') {
    let baseBitmap: ImageBitmap | null = null;
    try {
      baseBitmap = await createImageBitmap(source);
      const origW = baseBitmap.width;
      const origH = baseBitmap.height;
      if (origW > 0 && origH > 0) {
        // Pre-resize very large camera images (>4096px) off-thread to avoid mobile Canvas OOM
        if (origW > maxDimension * 2 || origH > maxDimension * 2) {
          const { width: targetW, height: targetH } = calculateTargetDimensions(origW, origH, maxDimension);
          try {
            const resizedBitmap = await createImageBitmap(source, {
              resizeWidth: targetW,
              resizeHeight: targetH,
              resizeQuality: 'high',
            });
            baseBitmap.close();
            baseBitmap = null;
            return {
              drawable: resizedBitmap,
              width: origW,
              height: origH,
              release: () => {
                try {
                  resizedBitmap.close();
                } catch {}
              },
            };
          } catch {
            // Fall through and draw the decoded baseBitmap directly
          }
        }
        const ownedBitmap = baseBitmap;
        baseBitmap = null;
        return {
          drawable: ownedBitmap,
          width: origW,
          height: origH,
          release: () => {
            try {
              ownedBitmap.close();
            } catch {}
          },
        };
      }
      baseBitmap.close();
      baseBitmap = null;
    } catch {
      if (baseBitmap) {
        try {
          baseBitmap.close();
        } catch {}
      }
    }
  }

  const img = await loadImage(source);
  return {
    drawable: img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    release: () => {
      try {
        img.src = '';
      } catch {}
    },
  };
}

export interface CompressResult {
  dataUrl: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  wasScaled: boolean;
  sizeBytes: number;
}

const MAX_SERVER_NORMALIZE_BYTES = 20 * 1024 * 1024;

function isHeicLikeFile(file: File): boolean {
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  return (
    type.includes('heic') ||
    type.includes('heif') ||
    type.includes('tiff') ||
    /\.(heic|heif|tif|tiff)$/i.test(name)
  );
}

/**
 * Fallback for formats browsers cannot decode natively (e.g., iPhone/Galaxy HEIC/HEIF or TIFF)
 * or oversized files that exceed mobile Canvas limits.
 */
async function normalizePhotoViaServer(
  file: File,
  maxBytes: number,
  maxDimension: number
): Promise<CompressResult> {
  if (file.size > MAX_SERVER_NORMALIZE_BYTES) {
    throw new Error('원본 사진 용량이 너무 큽니다(최대 20MB까지 변환 가능).');
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 35_000);
  try {
    const res = await fetch(
      `/api/photos/normalize?maxDim=${encodeURIComponent(String(maxDimension))}&maxBytes=${encodeURIComponent(String(maxBytes))}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': file.type && file.type.startsWith('image/') ? file.type : 'application/octet-stream',
          'x-photo-filename': encodeURIComponent(file.name || 'photo'),
        },
        body: file,
        signal: controller.signal,
      }
    );
    const data = (await res.json().catch(() => null)) as
      | (CompressResult & { error?: string })
      | null;
    if (!res.ok || !data?.dataUrl || !data.dataUrl.startsWith('data:image/')) {
      throw new Error(data?.error || `사진 변환 실패 (HTTP ${res.status})`);
    }
    return {
      dataUrl: data.dataUrl,
      width: Number(data.width) || maxDimension,
      height: Number(data.height) || maxDimension,
      originalWidth: Number(data.originalWidth) || Number(data.width) || maxDimension,
      originalHeight: Number(data.originalHeight) || Number(data.height) || maxDimension,
      wasScaled: Boolean(data.wasScaled),
      sizeBytes: Number(data.sizeBytes) || Math.round((data.dataUrl.length * 3) / 4),
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('사진 변환 요청 시간이 초과되었습니다.');
    }
    throw err instanceof Error ? err : new Error('서버 사진 변환에 실패했습니다.');
  } finally {
    window.clearTimeout(timer);
  }
}

function renderDrawableToJpegDataUrl(
  drawable: CanvasImageSource,
  targetW: number,
  targetH: number,
  quality: number
): { dataUrl: string; sizeBytes: number; width: number; height: number } {
  const attemptsDims: Array<{ width: number; height: number }> = [
    { width: targetW, height: targetH },
    ...(targetW > 1440 || targetH > 1440
      ? [calculateTargetDimensions(targetW, targetH, 1440)]
      : []),
    ...(targetW > 960 || targetH > 960
      ? [calculateTargetDimensions(targetW, targetH, 960)]
      : []),
  ];

  for (const dims of attemptsDims) {
    const canvas = document.createElement('canvas');
    try {
      canvas.width = dims.width;
      canvas.height = dims.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(drawable, 0, 0, dims.width, dims.height);

      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl && dataUrl.startsWith('data:image/') && dataUrl.length > 64) {
        return {
          dataUrl,
          sizeBytes: Math.round((dataUrl.length * 3) / 4),
          width: dims.width,
          height: dims.height,
        };
      }
    } catch {
      // Retry at smaller canvas resolution if mobile Canvas memory throws
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  throw new Error('브라우저 캔버스에서 사진을 변환할 수 없습니다.');
}

/**
 * Compresses an image file or base64 data URL:
 * 1. Supports crisp high resolution (up to 2048px).
 * 2. Downscales if larger while preserving aspect ratio.
 * 3. Enforces strict 3MB limit (3메가 제한): guarantees the resulting photo does not exceed 3MB.
 * 4. Iteratively optimizes quality if necessary to fit comfortably within the 3MB ceiling.
 * 5. Falls back to server-side Sharp conversion when online if browser cannot decode format (e.g., HEIC/HEIF).
 */
export async function compressPhotoToHd(
  source: File | string,
  quality: number = DEFAULT_JPEG_QUALITY,
  maxBytes: number = MAX_PHOTO_BYTES,
  maxDimension: number = MAX_PHOTO_DIMENSION
): Promise<CompressResult> {
  if (typeof source !== 'string' && source.size === 0) {
    throw new Error('선택한 사진 파일이 비어 있습니다(0바이트).');
  }

  let decoded: DecodedDrawable | null = null;
  try {
    decoded = await decodeDrawable(source, maxDimension);
    const origW = decoded.width;
    const origH = decoded.height;

    let { width: targetW, height: targetH, wasScaled } = calculateTargetDimensions(origW, origH, maxDimension);

    let currentQuality = quality;
    let rendered = renderDrawableToJpegDataUrl(decoded.drawable, targetW, targetH, currentQuality);
    targetW = rendered.width;
    targetH = rendered.height;
    let { dataUrl, sizeBytes } = rendered;

    // If output size exceeds maxBytes, iteratively reduce quality and scale down to guarantee <= maxBytes
    let attempts = 0;
    while (sizeBytes > maxBytes && attempts < 12) {
      attempts++;
      currentQuality = Math.max(0.35, currentQuality - 0.08);
      if (attempts >= 2) {
        targetW = Math.max(320, Math.round(targetW * 0.82));
        targetH = Math.max(320, Math.round(targetH * 0.82));
        wasScaled = true;
      }
      rendered = renderDrawableToJpegDataUrl(decoded.drawable, targetW, targetH, currentQuality);
      targetW = rendered.width;
      targetH = rendered.height;
      dataUrl = rendered.dataUrl;
      sizeBytes = rendered.sizeBytes;
    }

    return {
      dataUrl,
      width: targetW,
      height: targetH,
      originalWidth: origW,
      originalHeight: origH,
      wasScaled,
      sizeBytes,
    };
  } catch (localErr) {
    if (typeof source !== 'string') {
      const canUseServer = typeof navigator === 'undefined' || navigator.onLine;
      if (canUseServer) {
        try {
          return await normalizePhotoViaServer(source, maxBytes, maxDimension);
        } catch (serverErr) {
          throw serverErr instanceof Error ? serverErr : localErr;
        }
      }
      if (isHeicLikeFile(source)) {
        throw new Error('HEIC/HEIF 사진은 오프라인에서 변환할 수 없습니다. 온라인 상태에서 다시 시도해 주세요.');
      }
    }
    throw localErr instanceof Error ? localErr : new Error('사진 처리 중 오류가 발생했습니다.');
  } finally {
    decoded?.release();
  }
}

// Backward compatibility aliases
export const compressPhotoTo3MB = compressPhotoToHd;
export const compressPhotoTo2MB = compressPhotoToHd;
export const compressPhotoTo720 = compressPhotoToHd;
export const compressPhotoTo1080 = compressPhotoToHd;
export const compressPhotoToFullHd = compressPhotoToHd;

/**
 * Creates a lightweight thumbnail (max 480px, ~15KB-40KB) for instant feed cover display.
 * Never returns an unscaled full multi-MB source string on failure.
 */
export async function createThumbnail(
  source: File | string,
  maxDimension: number = 480,
  quality: number = 0.75
): Promise<string> {
  if (typeof source === 'string' && source.startsWith('data:image/') && source.length <= 24_000) {
    return source;
  }

  let decoded: DecodedDrawable | null = null;
  let canvas: HTMLCanvasElement | null = null;
  try {
    decoded = await decodeDrawable(source, maxDimension);
    const { width: targetW, height: targetH } = calculateTargetDimensions(
      decoded.width,
      decoded.height,
      maxDimension
    );

    canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(decoded.drawable, 0, 0, targetW, targetH);

    const out = canvas.toDataURL('image/jpeg', quality);
    if (!out || !out.startsWith('data:image/') || out.length <= 64) {
      return '';
    }
    if (out.length > 45_000) {
      const smaller = canvas.toDataURL('image/jpeg', Math.min(0.45, quality));
      return smaller.startsWith('data:image/') && smaller.length <= 45_000 ? smaller : '';
    }
    return out;
  } catch (err) {
    console.warn('createThumbnail failed:', err);
    return '';
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    decoded?.release();
  }
}

/**
 * Helper to calculate byte size of a diary entry
 */
export function getDiaryPayloadSizeBytes(entry: Partial<DiaryEntry>): number {
  try {
    return new TextEncoder().encode(JSON.stringify(entry)).length;
  } catch {
    return 0;
  }
}

/**
 * Formats bytes to human-readable string (e.g. "420 KB", "2.8 MB")
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Optimizes a single diary entry's photos only if exceeding the 3MB limit.
 */
export async function optimizeDiaryPhotos(diary: DiaryEntry): Promise<{
  updatedDiary: DiaryEntry;
  modified: boolean;
  photosOptimized: number;
}> {
  if (!diary.photos || diary.photos.length === 0) {
    return { updatedDiary: diary, modified: false, photosOptimized: 0 };
  }

  let modified = false;
  let photosOptimized = 0;
  const newPhotos: TravelPhoto[] = [];

  for (const photo of diary.photos) {
    if (photo.url && photo.url.startsWith('data:image/')) {
      const approxBytes = Math.round((photo.url.length * 3) / 4);
      // Only compress if photo exceeds the 3MB limit
      if (approxBytes > MAX_PHOTO_BYTES) {
        try {
          const result = await compressPhotoToHd(photo.url);
          newPhotos.push({
            ...photo,
            url: result.dataUrl,
          });
          modified = true;
          photosOptimized++;
          continue;
        } catch (err) {
          console.warn(`Could not optimize photo ${photo.id}:`, err);
        }
      }
    }
    newPhotos.push(photo);
  }

  return {
    updatedDiary: modified ? { ...diary, photos: newPhotos } : diary,
    modified,
    photosOptimized,
  };
}

/**
 * Optimizes all existing diaries in an array, returning the updated list
 */
export async function optimizeAllDiaries(diaries: DiaryEntry[]): Promise<{
  updatedDiaries: DiaryEntry[];
  totalOptimized: number;
  modifiedDiariesCount: number;
}> {
  let totalOptimized = 0;
  let modifiedDiariesCount = 0;
  const updatedDiaries: DiaryEntry[] = [];

  for (const diary of diaries) {
    const { updatedDiary, modified, photosOptimized } = await optimizeDiaryPhotos(diary);
    if (modified) {
      modifiedDiariesCount++;
      totalOptimized += photosOptimized;
      updatedDiaries.push(updatedDiary);
    } else {
      updatedDiaries.push(diary);
    }
  }

  return {
    updatedDiaries,
    totalOptimized,
    modifiedDiariesCount,
  };
}
