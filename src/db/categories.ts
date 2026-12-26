import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { blogCategories } from './schema.ts';
import { normalizeCategoryDate, sanitizeConceptHtml } from '../utils/htmlSanitizer.ts';

export interface BlogCategoryDto {
  id: string;
  code: string;
  tripDate: string;
  endDate?: string | null;
  title: string;
  conceptHtml: string;
  createdAt: number;
  updatedAt: number;
}

function mapRowToDto(row: typeof blogCategories.$inferSelect): BlogCategoryDto {
  return {
    id: row.id,
    code: row.code,
    tripDate: row.tripDate,
    endDate: row.endDate || null,
    title: row.title,
    conceptHtml: row.conceptHtml || '',
    createdAt: Number(row.createdAtMs || Date.now()),
    updatedAt: Number(row.updatedAtMs || Date.now()),
  };
}

function buildFallbackCode(tripDate: string, id: string): string {
  const datePart = tripDate.replace(/-/g, '') || '00000000';
  const suffix = id.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || '01';
  return `${datePart}-${suffix}`;
}

export async function getPublicBlogCategoriesForUser(userId: number): Promise<BlogCategoryDto[]> {
  const rows = await db
    .select()
    .from(blogCategories)
    .where(eq(blogCategories.userId, userId))
    .orderBy(desc(blogCategories.tripDate), desc(blogCategories.updatedAtMs));
  return rows.map(mapRowToDto);
}

export async function upsertBlogCategoryForUser(
  userId: number,
  input: BlogCategoryDto
): Promise<BlogCategoryDto> {
  const existing = await db
    .select({ id: blogCategories.id, userId: blogCategories.userId })
    .from(blogCategories)
    .where(eq(blogCategories.id, input.id))
    .limit(1);

  if (existing[0] && existing[0].userId !== userId) {
    throw new Error('다른 사용자의 블로그 분류를 수정할 수 없습니다.');
  }

  const tripDate = normalizeCategoryDate(input.tripDate);
  if (!tripDate) {
    throw new Error('유효한 년/월/일 형식이 아닙니다.');
  }

  const endDate = input.endDate ? normalizeCategoryDate(input.endDate) || null : null;
  const title = String(input.title || '').trim().slice(0, 120);
  if (!title) {
    throw new Error('분류 여행 내용을 입력해 주세요.');
  }

  const safeCode =
    String(input.code || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 40) || buildFallbackCode(tripDate, input.id);
  const conceptHtml = sanitizeConceptHtml(input.conceptHtml || '');
  const now = Date.now();
  const createdAtMs = Number(input.createdAt) > 0 ? Number(input.createdAt) : now;
  const updatedAtMs = Number(input.updatedAt) > 0 ? Number(input.updatedAt) : now;

  await db
    .insert(blogCategories)
    .values({
      id: input.id,
      userId,
      code: safeCode,
      tripDate,
      endDate,
      title,
      conceptHtml,
      createdAtMs,
      updatedAtMs,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: blogCategories.id,
      set: {
        code: safeCode,
        tripDate,
        endDate,
        title,
        conceptHtml,
        updatedAtMs,
        updatedAt: new Date(),
      },
    });

  const rows = await db
    .select()
    .from(blogCategories)
    .where(and(eq(blogCategories.id, input.id), eq(blogCategories.userId, userId)))
    .limit(1);

  return rows[0] ? mapRowToDto(rows[0]) : { ...input, code: safeCode, tripDate, endDate, title, conceptHtml };
}

export async function deleteBlogCategoryForUser(
  userId: number,
  categoryId: string
): Promise<boolean> {
  const deleted = await db
    .delete(blogCategories)
    .where(and(eq(blogCategories.id, categoryId), eq(blogCategories.userId, userId)))
    .returning({ id: blogCategories.id });
  return deleted.length > 0;
}
