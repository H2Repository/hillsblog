import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { siteSettings } from './schema.ts';

export interface SiteSettingsDto {
  blogTitle: string;
  blogDescription: string;
  logoDataUrl: string | null;
  updatedAt: number;
}

const MAX_LOGO_DATA_URL_BYTES = 800 * 1024;

function validateLogoDataUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new Error('유효하지 않은 로고 이미지 형식입니다.');
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('data:image/png;base64,')) {
    throw new Error('로고 이미지는 PNG 파일만 등록할 수 있습니다.');
  }
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_LOGO_DATA_URL_BYTES) {
    throw new Error('로고 PNG 파일 용량이 너무 큽니다. (최대 약 600KB)');
  }
  return trimmed;
}

export async function getSiteSettingsForUser(
  userId: number
): Promise<SiteSettingsDto | null> {
  try {
    const rows = await db
      .select({
        blogTitle: siteSettings.blogTitle,
        blogDescription: siteSettings.blogDescription,
        logoDataUrl: siteSettings.logoDataUrl,
        updatedAtMs: siteSettings.updatedAtMs,
      })
      .from(siteSettings)
      .where(eq(siteSettings.userId, userId))
      .limit(1);

    if (rows.length === 0) return null;
    const row = rows[0];
    return {
      blogTitle: row.blogTitle || '',
      blogDescription: row.blogDescription || '',
      logoDataUrl: row.logoDataUrl || null,
      updatedAt: Number(row.updatedAtMs) || 0,
    };
  } catch (error) {
    console.error('Failed to load site settings:', error);
    throw new Error('화면 설정 정보를 불러오지 못했습니다.', { cause: error });
  }
}

export async function upsertSiteSettingsForUser(
  userId: number,
  input: {
    blogTitle?: unknown;
    blogDescription?: unknown;
    logoDataUrl?: unknown;
    updatedAt?: unknown;
  }
): Promise<SiteSettingsDto> {
  try {
    const blogTitle = String(input.blogTitle ?? '').trim().slice(0, 80);
    const blogDescription = String(input.blogDescription ?? '').trim().slice(0, 240);
    const logoDataUrl = validateLogoDataUrl(input.logoDataUrl);
    const updatedAtMs = Math.max(Number(input.updatedAt) || 0, Date.now());
    const id = `settings_user_${userId}`;

    await db
      .insert(siteSettings)
      .values({
        id,
        userId,
        blogTitle,
        blogDescription,
        logoDataUrl,
        updatedAtMs,
      })
      .onConflictDoUpdate({
        target: siteSettings.userId,
        set: {
          blogTitle,
          blogDescription,
          logoDataUrl,
          updatedAtMs,
          updatedAt: new Date(),
        },
      });

    return {
      blogTitle,
      blogDescription,
      logoDataUrl,
      updatedAt: updatedAtMs,
    };
  } catch (error) {
    console.error('Failed to save site settings:', error);
    if (error instanceof Error && (error.message.includes('PNG') || error.message.includes('로고'))) {
      throw error;
    }
    throw new Error('화면 설정 정보를 저장하지 못했습니다.', { cause: error });
  }
}
