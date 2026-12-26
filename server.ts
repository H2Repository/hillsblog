import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { type AuthRequest, requireAdmin, requireAuth } from './src/middleware/auth.ts';
import { getOrCreateUser, isBlogAdminUser } from './src/db/users.ts';
import {
  createDiaryVisitForDiary,
  deleteDiaryForUser,
  deleteDiaryVisitForUser,
  getDiaryPhotoBinaryForUser,
  getDiaryPhotosListForUser,
  getDiaryVisitsForDiary,
  getDiaryVisitsMapForUser,
  getPublicBlogOwnerUserId,
  getServerDiaryMetaMapForUser,
  getSyncedDiariesForUser,
  importDiaryVisitsForUser,
  includeAllDiariesInDistanceForUser,
  upsertDiaryMetadataForUser,
  upsertDiaryPhotoBinaryForUser,
  type UpsertDiaryInput,
} from './src/db/diaries.ts';
import {
  deleteKmlFileForUser,
  getPublicKmlFilesForUser,
  patchKmlFileForUser,
  upsertKmlFileForUser,
} from './src/db/kml.ts';
import {
  deleteBlogCategoryForUser,
  getPublicBlogCategoriesForUser,
  upsertBlogCategoryForUser,
} from './src/db/categories.ts';
import {
  getSiteSettingsForUser,
  upsertSiteSettingsForUser,
} from './src/db/siteSettings.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveServerPort(): number {
  const portFlagIdx = process.argv.indexOf('--port');
  if (portFlagIdx >= 0 && process.argv[portFlagIdx + 1]) {
    const cliPort = Number(process.argv[portFlagIdx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const envPort = Number(process.env.PORT);
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 3000;
}

const PORT = resolveServerPort();
const MAX_PHOTO_BINARY_BYTES = 12 * 1024 * 1024; // 12MB safe upper bound for legacy & HD photos
const MAX_NORMALIZE_IMAGE_BYTES = 20 * 1024 * 1024; // 20MB cap for raw HEIC/TIFF/camera image conversion
const ALLOWED_VISIT_REACTIONS = new Set(['👣', '❤️', '👏', '📷', '✨']);
const visitRateBuckets = new Map<string, number[]>();
const normalizeRateBuckets = new Map<string, number[]>();
const sourceZipRateBuckets = new Map<string, number[]>();

function isRateLimited(
  buckets: Map<string, number[]>,
  ipKey: string,
  windowMs: number,
  maxRequests: number
): boolean {
  const now = Date.now();
  const recent = (buckets.get(ipKey) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= maxRequests) {
    buckets.set(ipKey, recent);
    return true;
  }
  recent.push(now);
  buckets.set(ipKey, recent);
  if (buckets.size > 500) {
    for (const [k, timestamps] of buckets.entries()) {
      if (timestamps.every((ts) => now - ts >= windowMs)) {
        buckets.delete(k);
      }
    }
  }
  return false;
}

function isVisitRateLimited(ipKey: string): boolean {
  return isRateLimited(visitRateBuckets, ipKey, 5 * 60 * 1000, 20);
}

function decodeHeaderValue(val: string | string[] | undefined): string {
  const raw = Array.isArray(val) ? val[0] : val;
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '12mb' }));

  // Lightweight ping for connectivity diagnostics without hitting SQL pool
  app.get('/api/ping', (_req, res) => {
    res.json({ ok: true, backend: 'cloudsql' });
  });

  // Verify authenticated user's admin status against Cloud SQL blog owner record
  app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid || '';
      const email = req.user?.email || '';
      const isAdmin = await isBlogAdminUser(uid, email);
      res.json({ uid, isAdmin });
    } catch (error: any) {
      console.error('GET /api/auth/me failed:', error);
      res.status(500).json({ error: error?.message || '관리자 권한 확인 실패' });
    }
  });

  // Admin-only: download clean project source files as a ZIP archive (e.g., for Flutter porting)
  app.get('/api/admin/source-zip', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid || 'unknown';
      if (isRateLimited(sourceZipRateBuckets, uid, 5 * 60 * 1000, 10)) {
        res.status(429).json({ error: '소스 다운로드 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
        return;
      }

      const projectRoot = path.resolve(__dirname);
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();

      const ALLOWED_ROOT_FILES = [
        'index.html',
        'package.json',
        'tsconfig.json',
        'vite.config.ts',
        'server.ts',
        'README.md',
        'metadata.json',
        'firebase-applet-config.json',
        'firebase-blueprint.json',
        'firestore.rules',
        '.env.example',
        '.gitignore',
      ];
      const ALLOWED_SOURCE_DIRS = ['src', 'public', 'scripts'];
      const EXCLUDED_DIR_NAMES = new Set(['node_modules', 'dist', '.git', '.aistudio', 'aistudio']);
      const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024;
      const MAX_FILES_COUNT = 1000;
      let addedFilesCount = 0;

      const addSafeFile = (absPath: string, zipRelativePath: string) => {
        if (addedFilesCount >= MAX_FILES_COUNT) return;
        const resolved = path.resolve(absPath);
        if (!resolved.startsWith(projectRoot + path.sep)) return;
        const stat = fs.lstatSync(resolved);
        if (!stat.isFile() || stat.isSymbolicLink()) return;
        if (stat.size > MAX_SINGLE_FILE_BYTES) return;
        zip.file(zipRelativePath.split(path.sep).join('/'), fs.readFileSync(resolved));
        addedFilesCount += 1;
      };

      const walkDir = (absDir: string, relDir: string) => {
        const resolvedDir = path.resolve(absDir);
        if (!resolvedDir.startsWith(projectRoot + path.sep)) return;
        if (!fs.existsSync(resolvedDir)) return;
        const entries = fs.readdirSync(resolvedDir, { withFileTypes: true });
        for (const entry of entries) {
          if (addedFilesCount >= MAX_FILES_COUNT) break;
          if (entry.isSymbolicLink()) continue;
          const name = entry.name;
          if (EXCLUDED_DIR_NAMES.has(name)) continue;
          if (name === '.DS_Store' || name.startsWith('.env')) continue;
          const childAbs = path.join(resolvedDir, name);
          const childRel = path.join(relDir, name);
          if (entry.isDirectory()) {
            // Skip chat attachment screenshots folder under public/assets/aistudio
            if (childRel.split(path.sep).join('/') === 'public/assets/aistudio') continue;
            walkDir(childAbs, childRel);
          } else if (entry.isFile()) {
            if (/\.(zip|log|sh)$/i.test(name)) continue;
            addSafeFile(childAbs, childRel);
          }
        }
      };

      for (const fileName of ALLOWED_ROOT_FILES) {
        const candidate = path.join(projectRoot, fileName);
        if (fs.existsSync(candidate)) {
          addSafeFile(candidate, fileName);
        }
      }

      for (const dirName of ALLOWED_SOURCE_DIRS) {
        const candidateDir = path.join(projectRoot, dirName);
        if (fs.existsSync(candidateDir)) {
          walkDir(candidateDir, dirName);
        }
      }

      const zipBuffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      });

      const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="hills-blog-source-${dateStamp}.zip"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(zipBuffer);
    } catch (error: any) {
      console.error('GET /api/admin/source-zip failed:', error);
      res.status(500).json({ error: error?.message || '소스 파일 압축 생성에 실패했습니다.' });
    }
  });

  // Public read-only: get compact metadata & photo signatures for published blog diaries
  app.get('/api/diaries/meta', async (_req, res) => {
    try {
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.json({ metaMap: {}, count: 0 });
        return;
      }
      const metaMap = await getServerDiaryMetaMapForUser(ownerId);
      res.json({ metaMap, count: Object.keys(metaMap).length });
    } catch (error: any) {
      console.error('GET /api/diaries/meta failed:', error);
      res.status(500).json({ error: error?.message || '서버 메타데이터 조회 실패' });
    }
  });

  // Public read-only: sync missing/updated diaries (returns diary data + cover thumbnails; HD photos fetched lazily)
  app.get('/api/diaries/sync', async (req, res) => {
    try {
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.json({ diaries: [] });
        return;
      }
      const sinceParam = typeof req.query.since === 'string' ? Number(req.query.since) : undefined;
      const idsParam =
        typeof req.query.ids === 'string' && req.query.ids.trim()
          ? req.query.ids
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

      const diaries = await getSyncedDiariesForUser(ownerId, {
        sinceMs: Number.isFinite(sinceParam) && (sinceParam as number) > 0 ? sinceParam : undefined,
        targetIds: idsParam,
      });

      res.json({ diaries });
    } catch (error: any) {
      console.error('GET /api/diaries/sync failed:', error);
      res.status(500).json({ error: error?.message || '일기 동기화 실패' });
    }
  });

  // Admin-only: include all server diaries in cumulative distance
  app.post('/api/diaries/include-all-distance', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const result = await includeAllDiariesInDistanceForUser(dbUser.id);
      res.json({ ok: true, ...result });
    } catch (error: any) {
      console.error('POST /api/diaries/include-all-distance failed:', error);
      res.status(500).json({ error: error?.message || '누적거리 포함 일괄 업데이트 실패' });
    }
  });

  // Admin-only: upsert diary text/location/photo metadata; returns missingPhotoIds requiring binary upload
  app.put('/api/diaries/:diaryId', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const diaryId = String(req.params.diaryId || '').trim();
      if (!diaryId || diaryId.length > 128) {
        res.status(400).json({ error: '유효하지 않은 일기 ID입니다.' });
        return;
      }

      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const body = req.body as Omit<UpsertDiaryInput, 'id'>;
      const result = await upsertDiaryMetadataForUser(dbUser.id, {
        ...body,
        id: diaryId,
        photos: Array.isArray(body?.photos) ? body.photos : [],
      });

      res.json(result);
    } catch (error: any) {
      console.error('PUT /api/diaries/:diaryId failed:', error);
      const status = error?.message === '다른 사용자의 일기를 수정할 수 없습니다.' ? 403 : 500;
      res.status(status).json({ error: error?.message || '일기 저장 실패' });
    }
  });

  // Public helper: normalize HEIC/HEIF/TIFF/large mobile photos into optimized <=3MB JPEG data URL
  app.post(
    '/api/photos/normalize',
    express.raw({ type: () => true, limit: MAX_NORMALIZE_IMAGE_BYTES }),
    async (req, res) => {
      try {
        const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
          .split(',')[0]
          .trim();
        if (isRateLimited(normalizeRateBuckets, clientIp, 5 * 60 * 1000, 60)) {
          res.status(429).json({ error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
          return;
        }

        const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (buffer.length === 0) {
          res.status(400).json({ error: '변환할 사진 데이터가 비어 있습니다.' });
          return;
        }
        if (buffer.length > MAX_NORMALIZE_IMAGE_BYTES) {
          res.status(413).json({ error: '사진 크기가 20MB를 초과해 변환할 수 없습니다.' });
          return;
        }

        const rawMaxDim = Number(req.query.maxDim);
        const maxDim = Number.isFinite(rawMaxDim)
          ? Math.max(320, Math.min(2048, Math.round(rawMaxDim)))
          : 2048;
        const rawMaxBytes = Number(req.query.maxBytes);
        const maxBytes = Number.isFinite(rawMaxBytes)
          ? Math.max(100_000, Math.min(3 * 1024 * 1024, Math.round(rawMaxBytes)))
          : 3 * 1024 * 1024;

        const { default: sharp } = await import('sharp');
        const probe = sharp(buffer, { failOn: 'none', limitInputPixels: 100_000_000 });
        const meta = await probe.metadata();
        if (!meta.width || !meta.height) {
          res.status(400).json({ error: '유효한 이미지 파일이 아닙니다.' });
          return;
        }

        // Account for EXIF orientation swaps when estimating original dimensions
        const swapsAxes = Boolean(meta.orientation && meta.orientation >= 5 && meta.orientation <= 8);
        const originalWidth = swapsAxes ? meta.height : meta.width;
        const originalHeight = swapsAxes ? meta.width : meta.height;

        let currentDim = maxDim;
        let currentQuality = 88;
        let outInfo: { data: Buffer; info: { width: number; height: number } } | null = null;

        for (let attempt = 0; attempt < 8; attempt++) {
          outInfo = await sharp(buffer, { failOn: 'none', limitInputPixels: 100_000_000 })
            .rotate()
            .resize({
              width: currentDim,
              height: currentDim,
              fit: 'inside',
              withoutEnlargement: true,
            })
            .jpeg({ quality: currentQuality, mozjpeg: false })
            .toBuffer({ resolveWithObject: true });

          if (outInfo.data.length <= maxBytes) {
            break;
          }
          currentQuality = Math.max(40, currentQuality - 10);
          if (attempt >= 1) {
            currentDim = Math.max(480, Math.round(currentDim * 0.8));
          }
        }

        if (!outInfo || outInfo.data.length === 0) {
          res.status(422).json({ error: '사진을 JPEG 형식으로 변환하지 못했습니다.' });
          return;
        }

        const dataUrl = `data:image/jpeg;base64,${outInfo.data.toString('base64')}`;
        res.json({
          dataUrl,
          width: outInfo.info.width,
          height: outInfo.info.height,
          originalWidth,
          originalHeight,
          wasScaled: outInfo.info.width !== originalWidth || outInfo.info.height !== originalHeight,
          sizeBytes: outInfo.data.length,
        });
      } catch (error: any) {
        console.error('POST /api/photos/normalize failed:', error);
        res.status(422).json({ error: '지원되지 않는 사진 형식이거나 손상된 이미지입니다.' });
      }
    }
  );

  // Admin-only: upload a single photo as raw binary bytes
  app.put(
    '/api/diaries/:diaryId/photos/:photoId',
    requireAuth,
    requireAdmin,
    express.raw({ type: () => true, limit: MAX_PHOTO_BINARY_BYTES }),
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user?.uid;
        if (!uid) {
          res.status(401).json({ error: '인증 정보가 없습니다.' });
          return;
        }
        const diaryId = String(req.params.diaryId || '').trim();
        const photoId = String(req.params.photoId || '').trim();
        if (!diaryId || !photoId) {
          res.status(400).json({ error: '유효하지 않은 일기 또는 사진 ID입니다.' });
          return;
        }

        const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (buffer.length === 0) {
          res.status(400).json({ error: '업로드할 사진 데이터가 비어 있습니다.' });
          return;
        }
        if (buffer.length > MAX_PHOTO_BINARY_BYTES) {
          res.status(413).json({ error: '사진 크기가 허용 한도를 초과했습니다.' });
          return;
        }

        const dbUser = await getOrCreateUser(uid, req.user?.email || '');
        const orderIndex = Number(req.headers['x-photo-order']) || 0;
        const caption = decodeHeaderValue(req.headers['x-photo-caption']);
        const timestamp = decodeHeaderValue(req.headers['x-photo-timestamp']);
        const isCover = req.headers['x-photo-cover'] === 'true';
        const rawMimeType = String(req.headers['content-type'] || 'image/jpeg').split(';')[0].trim().toLowerCase();
        const mimeType = rawMimeType.startsWith('image/') ? rawMimeType : 'image/jpeg';
        const contentSig = decodeHeaderValue(req.headers['x-photo-sig']);

        let thumbnailUrl: string | undefined;
        try {
          const { default: sharp } = await import('sharp');
          const thumbBuf = await sharp(buffer, { failOn: 'none', limitInputPixels: 100_000_000 })
            .rotate()
            .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 68 })
            .toBuffer();
          if (thumbBuf.length > 0 && thumbBuf.length <= 45_000) {
            thumbnailUrl = `data:image/jpeg;base64,${thumbBuf.toString('base64')}`;
          }
        } catch (thumbErr) {
          console.warn('Server-side thumbnail generation skipped on upload:', thumbErr);
        }

        const fullSig = await upsertDiaryPhotoBinaryForUser(
          dbUser.id,
          diaryId,
          photoId,
          {
            orderIndex,
            caption,
            timestamp,
            isCover,
            mimeType,
            contentSig,
            thumbnailUrl,
          },
          buffer
        );

        res.json({ ok: true, photoId, fullSig, byteSize: buffer.length });
      } catch (error: any) {
        console.error('PUT /api/diaries/:diaryId/photos/:photoId failed:', error);
        const status = error?.message === '일기를 찾을 수 없거나 권한이 없습니다.' ? 404 : 500;
        res.status(status).json({ error: error?.message || '사진 업로드 실패' });
      }
    }
  );

  // Public read-only: list photo metadata for a single diary prior to lazy binary hydration
  app.get('/api/diaries/:diaryId/photos', async (req, res) => {
    try {
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.json({ photos: [] });
        return;
      }
      const photos = await getDiaryPhotosListForUser(ownerId, String(req.params.diaryId || ''));
      res.json({ photos });
    } catch (error: any) {
      console.error('GET /api/diaries/:diaryId/photos failed:', error);
      res.status(500).json({ error: error?.message || '사진 목록 조회 실패' });
    }
  });

  // Public read-only: stream a single binary photo from Cloud SQL bytea column
  app.get('/api/diaries/:diaryId/photos/:photoId/binary', async (req, res) => {
    try {
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.status(404).json({ error: '사진을 찾을 수 없습니다.' });
        return;
      }
      const photo = await getDiaryPhotoBinaryForUser(
        ownerId,
        String(req.params.diaryId || ''),
        String(req.params.photoId || '')
      );
      if (!photo) {
        res.status(404).json({ error: '사진을 찾을 수 없습니다.' });
        return;
      }
      if (photo.externalUrl) {
        res.json({ externalUrl: photo.externalUrl });
        return;
      }
      if (!photo.imageData) {
        res.status(404).json({ error: '저장된 이미지 데이터가 없습니다.' });
        return;
      }
      const isThumb = req.query.thumb === '1' || req.query.thumb === 'true';
      if (isThumb) {
        try {
          const { default: sharp } = await import('sharp');
          const thumbBuf = await sharp(photo.imageData)
            .rotate()
            .resize({ width: 420, height: 420, fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 72 })
            .toBuffer();
          res.setHeader('Content-Type', 'image/jpeg');
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.send(thumbBuf);
          return;
        } catch (thumbErr) {
          console.warn('Thumbnail generation fallback to full binary:', thumbErr);
        }
      }
      res.setHeader('Content-Type', photo.mimeType || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(photo.imageData);
    } catch (error: any) {
      console.error('GET /api/diaries/:diaryId/photos/:photoId/binary failed:', error);
      res.status(500).json({ error: error?.message || '사진 바이너리 조회 실패' });
    }
  });

  // Admin-only: delete a diary (and cascade-delete its photos)
  app.delete('/api/diaries/:diaryId', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const deleted = await deleteDiaryForUser(dbUser.id, String(req.params.diaryId || ''));
      res.json({ ok: true, deleted });
    } catch (error: any) {
      console.error('DELETE /api/diaries/:diaryId failed:', error);
      res.status(500).json({ error: error?.message || '일기 삭제 실패' });
    }
  });

  // Public read-only: batch export visitor records for diaries (optional ?ids=id1,id2)
  app.get('/api/diaries/visits/export', async (req, res) => {
    try {
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.json({ visitsByDiary: {} });
        return;
      }
      const idsParam =
        typeof req.query.ids === 'string' && req.query.ids.trim()
          ? req.query.ids
              .split(',')
              .map((s) => s.trim())
              .filter((s) => s.length > 0 && s.length <= 128)
          : undefined;
      const visitsByDiary = await getDiaryVisitsMapForUser(ownerId, idsParam);
      res.json({ visitsByDiary });
    } catch (error: any) {
      console.error('GET /api/diaries/visits/export failed:', error);
      res.status(500).json({ error: error?.message || '방문자 기록 일괄 조회 실패' });
    }
  });

  // Public read-only: list visitor records for a diary
  app.get('/api/diaries/:diaryId/visits', async (req, res) => {
    try {
      const diaryId = String(req.params.diaryId || '').trim();
      if (!diaryId || diaryId.length > 128) {
        res.status(400).json({ error: '유효하지 않은 일기 ID입니다.' });
        return;
      }
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.json({ visits: [] });
        return;
      }
      const visits = await getDiaryVisitsForDiary(ownerId, diaryId);
      res.json({ visits });
    } catch (error: any) {
      console.error('GET /api/diaries/:diaryId/visits failed:', error);
      res.status(500).json({ error: error?.message || '방문자 기록 조회 실패' });
    }
  });

  // Public: leave a visitor record on a published diary
  app.post('/api/diaries/:diaryId/visits', async (req, res) => {
    try {
      const diaryId = String(req.params.diaryId || '').trim();
      if (!diaryId || diaryId.length > 128) {
        res.status(400).json({ error: '유효하지 않은 일기 ID입니다.' });
        return;
      }

      const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
        .split(',')[0]
        .trim();
      if (isVisitRateLimited(clientIp)) {
        res.status(429).json({ error: '잠시 후 다시 시도해 주세요.' });
        return;
      }

      const safeName =
        typeof req.body?.visitorName === 'string'
          ? req.body.visitorName.trim().slice(0, 40)
          : '';
      const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
      const rawReaction = typeof req.body?.reaction === 'string' ? req.body.reaction.trim() : '👣';

      if (!rawMessage || rawMessage.length > 300) {
        res.status(400).json({ error: '방문 메시지는 1~300자 이내로 입력해 주세요.' });
        return;
      }

      const safeReaction = ALLOWED_VISIT_REACTIONS.has(rawReaction) ? rawReaction : '👣';
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.status(404).json({ error: '일기를 찾을 수 없습니다.' });
        return;
      }

      const visit = await createDiaryVisitForDiary(ownerId, diaryId, {
        visitorName: safeName,
        message: rawMessage,
        reaction: safeReaction,
      });

      if (!visit) {
        res.status(404).json({ error: '서버에 등록된 일기를 찾을 수 없습니다.' });
        return;
      }

      res.status(201).json({ visit });
    } catch (error: any) {
      console.error('POST /api/diaries/:diaryId/visits failed:', error);
      res.status(500).json({ error: error?.message || '방문자 기록 저장 실패' });
    }
  });

  // Admin-only: batch import visitor records (e.g., from JSON backup) onto a server diary
  app.post(
    '/api/diaries/:diaryId/visits/import',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user?.uid;
        if (!uid) {
          res.status(401).json({ error: '인증 정보가 없습니다.' });
          return;
        }
        const diaryId = String(req.params.diaryId || '').trim();
        if (!diaryId || diaryId.length > 128) {
          res.status(400).json({ error: '유효하지 않은 일기 ID입니다.' });
          return;
        }
        const rawList = Array.isArray(req.body?.visits) ? req.body.visits : [];
        if (rawList.length > 500) {
          res.status(400).json({ error: '한 번에 최대 500개의 방문 기록만 가져올 수 있습니다.' });
          return;
        }

        const sanitized = rawList
          .map((item: any) => {
            const message = typeof item?.message === 'string' ? item.message.trim().slice(0, 300) : '';
            if (!message) return null;
            const rawReaction = typeof item?.reaction === 'string' ? item.reaction.trim() : '👣';
            const visitedAtNum = Number(item?.visitedAt);
            return {
              id: typeof item?.id === 'string' ? item.id.trim().slice(0, 128) : undefined,
              visitorName:
                typeof item?.visitorName === 'string' ? item.visitorName.trim().slice(0, 40) : '',
              message,
              reaction: ALLOWED_VISIT_REACTIONS.has(rawReaction) ? rawReaction : '👣',
              visitedAt:
                Number.isFinite(visitedAtNum) && visitedAtNum > 0 ? Math.round(visitedAtNum) : Date.now(),
            };
          })
          .filter((v): v is NonNullable<typeof v> => Boolean(v));

        const dbUser = await getOrCreateUser(uid, req.user?.email || '');
        const result = await importDiaryVisitsForUser(dbUser.id, diaryId, sanitized);
        res.json({ ok: true, ...result });
      } catch (error: any) {
        console.error('POST /api/diaries/:diaryId/visits/import failed:', error);
        const status = error?.message === '일기를 찾을 수 없거나 권한이 없습니다.' ? 404 : 500;
        res.status(status).json({ error: error?.message || '방문자 기록 가져오기 실패' });
      }
    }
  );

  // Admin-only: delete a visitor record from a diary
  app.delete(
    '/api/diaries/:diaryId/visits/:visitId',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user?.uid;
        if (!uid) {
          res.status(401).json({ error: '인증 정보가 없습니다.' });
          return;
        }
        const diaryId = String(req.params.diaryId || '').trim();
        const visitId = String(req.params.visitId || '').trim();
        if (!diaryId || !visitId) {
          res.status(400).json({ error: '유효하지 않은 요청입니다.' });
          return;
        }
        const dbUser = await getOrCreateUser(uid, req.user?.email || '');
        const deleted = await deleteDiaryVisitForUser(dbUser.id, diaryId, visitId);
        res.json({ ok: true, deleted });
      } catch (error: any) {
        console.error('DELETE /api/diaries/:diaryId/visits/:visitId failed:', error);
        res.status(500).json({ error: error?.message || '방문자 기록 삭제 실패' });
      }
    }
  );

  // Road distance batch proxy (queries primary OSRM + FOSSGIS car/bike/foot with alternatives=true, picking first optimal route routes[0])
  type ServerRoadLegResult = {
    distanceMeters: number | null;
    isRoad: boolean;
    profile: 'driving' | 'car' | 'bike' | 'foot' | 'straight' | 'error';
    routeOptionsCount: number;
    updatedAt: number;
  };
  const serverRoadLegCache = new Map<string, ServerRoadLegResult>();

  const isValidCoord = (p: any): p is { lat: number; lng: number } =>
    Boolean(
      p &&
        typeof p.lat === 'number' &&
        typeof p.lng === 'number' &&
        Number.isFinite(p.lat) &&
        Number.isFinite(p.lng) &&
        Math.abs(p.lat) <= 90 &&
        Math.abs(p.lng) <= 180 &&
        !(p.lat === 0 && p.lng === 0)
    );

  const makePairCacheKey = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
    `${a.lat.toFixed(5)},${a.lng.toFixed(5)}->${b.lat.toFixed(5)},${b.lng.toFixed(5)}`;

  const ROAD_ROUTING_PROVIDERS: Array<{
    profile: 'driving' | 'car' | 'bike' | 'foot';
    baseUrl: string;
  }> = [
    { profile: 'driving', baseUrl: 'https://router.project-osrm.org/route/v1/driving' },
    { profile: 'car', baseUrl: 'https://routing.openstreetmap.de/routed-car/route/v1/driving' },
    { profile: 'bike', baseUrl: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving' },
    { profile: 'foot', baseUrl: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving' },
  ];

  async function queryOsrmProvider(
    baseUrl: string,
    waypoints: Array<{ lat: number; lng: number }>,
    timeoutMs = 8000
  ): Promise<
    | { status: 'ok'; distancesMeters: number[]; routeOptionsCount: number }
    | { status: 'no_route' }
    | { status: 'network_error' }
  > {
    const coordStr = waypoints.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
    const url = `${baseUrl}/${coordStr}?overview=false&steps=false&alternatives=true`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': 'HillsTravelBlog/1.0 (+https://openstreetmap.org)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (response.status === 400) return { status: 'no_route' };
      if (!response.ok) return { status: 'network_error' };
      const json = (await response.json()) as {
        code?: string;
        routes?: Array<{ legs?: Array<{ distance?: number }> }>;
      };
      if (json.code === 'NoRoute' || json.code === 'NoSegment') {
        return { status: 'no_route' };
      }
      if (json.code !== 'Ok' || !Array.isArray(json.routes) || json.routes.length === 0) {
        return { status: 'network_error' };
      }
      // Refer to the first optimal route (routes[0]) when multiple route options exist
      const primaryRoute = json.routes[0];
      const legs = primaryRoute?.legs;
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
      clearTimeout(timer);
    }
  }

  async function resolveSingleRoadPair(
    from: { lat: number; lng: number },
    to: { lat: number; lng: number },
    forceRefresh: boolean
  ): Promise<ServerRoadLegResult> {
    const key = makePairCacheKey(from, to);
    const now = Date.now();
    if (!forceRefresh) {
      const cached = serverRoadLegCache.get(key);
      if (cached) {
        const ttl = cached.isRoad ? 24 * 60 * 60 * 1000 : 5 * 60 * 1000;
        if (now - cached.updatedAt < ttl) {
          return cached;
        }
      }
    }

    let hadNetworkError = false;
    for (const provider of ROAD_ROUTING_PROVIDERS) {
      const res = await queryOsrmProvider(provider.baseUrl, [from, to], 7500);
      if (res.status === 'ok') {
        const meters = res.distancesMeters[0] || 0;
        if (meters > 0) {
          const entry: ServerRoadLegResult = {
            distanceMeters: meters,
            isRoad: true,
            profile: provider.profile,
            routeOptionsCount: res.routeOptionsCount,
            updatedAt: Date.now(),
          };
          if (serverRoadLegCache.size > 2000) {
            const oldestKey = serverRoadLegCache.keys().next().value;
            if (oldestKey) serverRoadLegCache.delete(oldestKey);
          }
          serverRoadLegCache.set(key, entry);
          return entry;
        }
      } else if (res.status === 'network_error') {
        hadNetworkError = true;
      }
    }

    const fallbackEntry: ServerRoadLegResult = {
      distanceMeters: null,
      isRoad: false,
      profile: hadNetworkError ? 'error' : 'straight',
      routeOptionsCount: 0,
      updatedAt: Date.now(),
    };
    if (!hadNetworkError) {
      serverRoadLegCache.set(key, fallbackEntry);
    }
    return fallbackEntry;
  }

  app.post('/api/road-distance/batch', async (req, res) => {
    try {
      const rawWaypoints = Array.isArray(req.body?.waypoints) ? req.body.waypoints : [];
      const forceRefresh = Boolean(req.body?.forceRefresh);
      if (rawWaypoints.length < 2 || rawWaypoints.length > 16) {
        res.status(400).json({ error: 'waypoints must contain 2..16 valid coordinates' });
        return;
      }

      const waypoints = rawWaypoints.filter(isValidCoord);
      if (waypoints.length !== rawWaypoints.length) {
        res.status(400).json({ error: 'invalid coordinates in waypoints' });
        return;
      }

      const legCount = waypoints.length - 1;
      const results: Array<ServerRoadLegResult | null> = new Array(legCount).fill(null);
      const now = Date.now();
      let allCached = true;

      if (!forceRefresh) {
        for (let i = 0; i < legCount; i++) {
          const key = makePairCacheKey(waypoints[i], waypoints[i + 1]);
          const cached = serverRoadLegCache.get(key);
          if (cached) {
            const ttl = cached.isRoad ? 24 * 60 * 60 * 1000 : 5 * 60 * 1000;
            if (now - cached.updatedAt < ttl) {
              results[i] = cached;
              continue;
            }
          }
          allCached = false;
        }
      } else {
        allCached = false;
      }

      if (!allCached && waypoints.length > 2) {
        for (const provider of ROAD_ROUTING_PROVIDERS.slice(0, 2)) {
          const batchRes = await queryOsrmProvider(provider.baseUrl, waypoints, 8500);
          if (batchRes.status === 'ok' && batchRes.distancesMeters.every((m) => m > 0)) {
            for (let i = 0; i < legCount; i++) {
              const entry: ServerRoadLegResult = {
                distanceMeters: batchRes.distancesMeters[i],
                isRoad: true,
                profile: provider.profile,
                routeOptionsCount: batchRes.routeOptionsCount,
                updatedAt: Date.now(),
              };
              const key = makePairCacheKey(waypoints[i], waypoints[i + 1]);
              serverRoadLegCache.set(key, entry);
              results[i] = entry;
            }
            res.json({ ok: true, results });
            return;
          }
          if (batchRes.status === 'no_route') break;
        }
      }

      for (let i = 0; i < legCount; i++) {
        if (!results[i]) {
          results[i] = await resolveSingleRoadPair(waypoints[i], waypoints[i + 1], forceRefresh);
        }
      }

      res.json({ ok: true, results });
    } catch (error: any) {
      console.error('POST /api/road-distance/batch failed:', error);
      res.status(500).json({ error: error?.message || '도로 거리 계산 실패' });
    }
  });

  // Public read-only: list saved KML files for blog owner
  app.get('/api/kml', async (_req, res) => {
    try {
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.json({ kmlFiles: [] });
        return;
      }
      const list = await getPublicKmlFilesForUser(ownerId);
      res.json({ kmlFiles: list });
    } catch (error: any) {
      console.error('GET /api/kml failed:', error);
      res.status(500).json({ error: error?.message || 'KML 목록 조회 실패' });
    }
  });

  // Admin-only: upsert a KML file
  app.put('/api/kml/:kmlId', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const kmlId = String(req.params.kmlId || '').trim();
      if (!kmlId || kmlId.length > 128) {
        res.status(400).json({ error: '유효하지 않은 KML ID입니다.' });
        return;
      }
      const body = req.body || {};
      const kmlContent = typeof body.kmlContent === 'string' ? body.kmlContent : '';
      if (!kmlContent.trim() || Buffer.byteLength(kmlContent, 'utf8') > 6 * 1024 * 1024) {
        res.status(400).json({ error: '유효하지 않거나 용량을 초과한 KML 내용입니다.' });
        return;
      }
      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const saved = await upsertKmlFileForUser(dbUser.id, {
        id: kmlId,
        name: String(body.name || 'KML 지도').slice(0, 180),
        fileName: String(body.fileName || 'map.kml').slice(0, 200),
        country: String(body.country || '기타 지역').slice(0, 80),
        countryCode: String(body.countryCode || 'OTHER').slice(0, 16),
        sourceType: body.sourceType === 'country_export' ? 'country_export' : 'uploaded',
        kmlContent,
        pointsCount: Number(body.pointsCount || 0),
        linesCount: Number(body.linesCount || 0),
        byteSize: Number(body.byteSize || Buffer.byteLength(kmlContent, 'utf8')),
        visibleOnMap: body.visibleOnMap !== false,
        downloadCount: Number(body.downloadCount || 0),
        lastDownloadedAt:
          body.lastDownloadedAt !== undefined && body.lastDownloadedAt !== null
            ? Number(body.lastDownloadedAt)
            : null,
        createdAt: Number(body.createdAt || Date.now()),
        updatedAt: Number(body.updatedAt || Date.now()),
      });
      res.json({ ok: true, kmlFile: saved });
    } catch (error: any) {
      console.error('PUT /api/kml/:kmlId failed:', error);
      res.status(500).json({ error: error?.message || 'KML 저장 실패' });
    }
  });

  // Admin-only: patch KML metadata (visibility, download count, country)
  app.patch('/api/kml/:kmlId', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const kmlId = String(req.params.kmlId || '').trim();
      if (!kmlId || kmlId.length > 128) {
        res.status(400).json({ error: '유효하지 않은 KML ID입니다.' });
        return;
      }
      const body = req.body || {};
      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const updated = await patchKmlFileForUser(dbUser.id, kmlId, {
        visibleOnMap: typeof body.visibleOnMap === 'boolean' ? body.visibleOnMap : undefined,
        downloadCount:
          typeof body.downloadCount === 'number' && Number.isFinite(body.downloadCount)
            ? body.downloadCount
            : undefined,
        lastDownloadedAt:
          body.lastDownloadedAt === null || typeof body.lastDownloadedAt === 'number'
            ? body.lastDownloadedAt
            : undefined,
        country: typeof body.country === 'string' ? body.country.slice(0, 80) : undefined,
        countryCode: typeof body.countryCode === 'string' ? body.countryCode.slice(0, 16) : undefined,
        name: typeof body.name === 'string' ? body.name.slice(0, 180) : undefined,
        updatedAt:
          typeof body.updatedAt === 'number' && Number.isFinite(body.updatedAt)
            ? body.updatedAt
            : Date.now(),
      });
      if (!updated) {
        res.status(404).json({ error: 'KML 파일을 찾을 수 없습니다.' });
        return;
      }
      res.json({ ok: true, kmlFile: updated });
    } catch (error: any) {
      console.error('PATCH /api/kml/:kmlId failed:', error);
      res.status(500).json({ error: error?.message || 'KML 정보 수정 실패' });
    }
  });

  // Admin-only: delete a KML file
  app.delete('/api/kml/:kmlId', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const kmlId = String(req.params.kmlId || '').trim();
      if (!kmlId || kmlId.length > 128) {
        res.status(400).json({ error: '유효하지 않은 KML ID입니다.' });
        return;
      }
      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const deleted = await deleteKmlFileForUser(dbUser.id, kmlId);
      if (!deleted) {
        res.status(404).json({ error: '삭제할 KML 파일을 찾을 수 없습니다.' });
        return;
      }
      res.json({ ok: true, deletedId: kmlId });
    } catch (error: any) {
      console.error('DELETE /api/kml/:kmlId failed:', error);
      res.status(500).json({ error: error?.message || 'KML 삭제 실패' });
    }
  });

  // Public read-only: list saved blog categories for blog owner
  app.get('/api/categories', async (_req, res) => {
    try {
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.json({ categories: [] });
        return;
      }
      const list = await getPublicBlogCategoriesForUser(ownerId);
      res.json({ categories: list });
    } catch (error: any) {
      console.error('GET /api/categories failed:', error);
      res.status(500).json({ error: error?.message || '블로그 분류 조회 실패' });
    }
  });

  // Admin-only: upsert a blog category (concept HTML is sanitized inside repository)
  app.put('/api/categories/:categoryId', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const categoryId = String(req.params.categoryId || '').trim();
      if (!categoryId || categoryId.length > 128) {
        res.status(400).json({ error: '유효하지 않은 분류 ID입니다.' });
        return;
      }
      const body = req.body || {};
      const conceptHtml = typeof body.conceptHtml === 'string' ? body.conceptHtml : '';
      if (Buffer.byteLength(conceptHtml, 'utf8') > 512 * 1024) {
        res.status(400).json({ error: '분류 컨셉 HTML 용량이 너무 큽니다. (최대 512KB)' });
        return;
      }
      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const saved = await upsertBlogCategoryForUser(dbUser.id, {
        id: categoryId,
        code: String(body.code || '').slice(0, 40),
        tripDate: String(body.tripDate || ''),
        endDate: body.endDate ? String(body.endDate) : null,
        title: String(body.title || '').slice(0, 120),
        conceptHtml,
        createdAt: Number(body.createdAt || Date.now()),
        updatedAt: Number(body.updatedAt || Date.now()),
      });
      res.json({ ok: true, category: saved });
    } catch (error: any) {
      console.error('PUT /api/categories/:categoryId failed:', error);
      const status =
        error?.message === '다른 사용자의 블로그 분류를 수정할 수 없습니다.'
          ? 403
          : error?.message?.includes('유효한') || error?.message?.includes('입력해')
            ? 400
            : 500;
      res.status(status).json({ error: error?.message || '블로그 분류 저장 실패' });
    }
  });

  // Admin-only: delete a blog category (linked diaries keep existing data with category_id set to NULL)
  app.delete('/api/categories/:categoryId', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const categoryId = String(req.params.categoryId || '').trim();
      if (!categoryId || categoryId.length > 128) {
        res.status(400).json({ error: '유효하지 않은 분류 ID입니다.' });
        return;
      }
      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const deleted = await deleteBlogCategoryForUser(dbUser.id, categoryId);
      if (!deleted) {
        res.status(404).json({ error: '삭제할 블로그 분류를 찾을 수 없습니다.' });
        return;
      }
      res.json({ ok: true, deletedId: categoryId });
    } catch (error: any) {
      console.error('DELETE /api/categories/:categoryId failed:', error);
      res.status(500).json({ error: error?.message || '블로그 분류 삭제 실패' });
    }
  });

  // Public read-only: get site logo PNG, blog title, and blog description
  app.get('/api/site-settings', async (_req, res) => {
    try {
      const ownerId = await getPublicBlogOwnerUserId();
      if (!ownerId) {
        res.json({ settings: null });
        return;
      }
      const settings = await getSiteSettingsForUser(ownerId);
      res.json({ settings });
    } catch (error: any) {
      console.error('GET /api/site-settings failed:', error);
      res.status(500).json({ error: error?.message || '화면 설정 조회 실패' });
    }
  });

  // Admin-only: save site logo PNG, blog title, and blog description
  app.put('/api/site-settings', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const uid = req.user?.uid;
      if (!uid) {
        res.status(401).json({ error: '인증 정보가 없습니다.' });
        return;
      }
      const dbUser = await getOrCreateUser(uid, req.user?.email || '');
      const body = req.body || {};
      const saved = await upsertSiteSettingsForUser(dbUser.id, {
        blogTitle: body.blogTitle,
        blogDescription: body.blogDescription,
        logoDataUrl: body.logoDataUrl,
        updatedAt: body.updatedAt,
      });
      res.json({ ok: true, settings: saved });
    } catch (error: any) {
      console.error('PUT /api/site-settings failed:', error);
      const status =
        error?.message?.includes('PNG') || error?.message?.includes('로고') ? 400 : 500;
      res.status(status).json({ error: error?.message || '화면 설정 저장 실패' });
    }
  });

  // Always return structured JSON on /api body-parser or route errors (e.g. 413 PayloadTooLargeError)
  app.use('/api', (err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = Number(err?.status || err?.statusCode) || 500;
    const isTooLarge = status === 413 || err?.type === 'entity.too.large';
    const message = isTooLarge
      ? '업로드 요청 용량이 서버 제한을 초과했습니다.'
      : status === 400
        ? '요청 형식이 올바르지 않습니다.'
        : '서버 처리 중 오류가 발생했습니다.';
    res.status(isTooLarge ? 413 : status >= 400 && status < 600 ? status : 500).json({ error: message });
  });

  const distDir = path.resolve(__dirname, 'dist');
  const hasBuiltDist = fs.existsSync(path.join(distDir, 'index.html'));
  const isDevServer =
    process.env.NODE_ENV !== 'production' &&
    process.env.npm_lifecycle_event !== 'start' &&
    (process.env.npm_lifecycle_event === 'dev' ||
      process.argv.includes('--port') ||
      !hasBuiltDist);

  if (isDevServer) {
    const devNoStore = (res: express.Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    };

    app.get(['/sw.js', '/hillsblog/sw.js'], (_req, res) => {
      devNoStore(res);
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.send(`
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    try {
      var keys = await caches.keys();
      await Promise.all(
        keys
          .filter(function (k) { return String(k).indexOf('osm-tile-cache') !== 0; })
          .map(function (k) { return caches.delete(k); })
      );
    } catch (e) {}
    try {
      await self.registration.unregister();
    } catch (e) {}
  })());
});
      `.trim());
    });

    app.get(['/manifest.webmanifest', '/hillsblog/manifest.webmanifest'], (_req, res) => {
      devNoStore(res);
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.json({
        name: "Hill's Blog",
        short_name: 'HillsBlog',
        description: '실시간 위치와 사진을 연동하여 자전거 여행 기록과 라이딩 코스를 오프라인에서도 기록하는 블로그',
        start_url: '/',
        display: 'standalone',
        background_color: '#1c1917',
        theme_color: '#1c1917',
        lang: 'en',
        scope: '/',
        id: '/',
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      });
    });

    app.use((req, res, next) => {
      if (req.method === 'GET' && (req.path === '/' || req.path === '/index.html')) {
        devNoStore(res);
      }
      next();
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      base: '/',
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          next();
          return;
        }
        const patchedCode = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled in dev middleware */'
          )
          .replace(/throw new Error\(["']send was called before connect["']\);/g, 'return;');
        res.setHeader('Content-Type', 'application/javascript');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patchedCode);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const setNoStoreHeaders = (res: express.Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    };
    const staticOptions = {
      setHeaders: (res: express.Response, filePath: string) => {
        const base = path.basename(filePath).toLowerCase();
        if (
          base === 'index.html' ||
          base === 'sw.js' ||
          base === 'sw-auto-diary.js' ||
          base === 'manifest.webmanifest' ||
          base.startsWith('workbox-')
        ) {
          setNoStoreHeaders(res);
        }
      },
    };
    app.use('/hillsblog', express.static(distDir, staticOptions));
    app.use(express.static(distDir, staticOptions));
    app.get('*', (req, res) => {
      const reqPath = req.path || '';
      if (reqPath.startsWith('/api/')) {
        res.status(404).json({ error: 'Not Found' });
        return;
      }
      if (
        reqPath.startsWith('/assets/') ||
        reqPath.startsWith('/hillsblog/assets/') ||
        /\.(?:js|mjs|cjs|css|map|json|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|webmanifest)$/i.test(reqPath)
      ) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      setNoStoreHeaders(res);
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    const fallbackPort = Number(process.env.DEFAULT_APP_PORT) || 3000;
    if (
      err.code === 'EADDRINUSE' &&
      process.env.NGINX_PORT &&
      String(PORT) === String(process.env.NGINX_PORT) &&
      fallbackPort !== PORT
    ) {
      console.warn(`Port ${PORT} is used by nginx; falling back to port ${fallbackPort}`);
      app.listen(fallbackPort, '0.0.0.0', () => {
        console.log(`Server listening on http://0.0.0.0:${fallbackPort}`);
      });
      return;
    }
    console.error('Server listen error:', err);
    process.exit(1);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
