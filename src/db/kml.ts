import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { kmlFiles } from './schema.ts';

export interface KmlFileDto {
  id: string;
  name: string;
  fileName: string;
  country: string;
  countryCode: string;
  sourceType: 'uploaded' | 'country_export';
  kmlContent: string;
  pointsCount: number;
  linesCount: number;
  byteSize: number;
  visibleOnMap: boolean;
  downloadCount: number;
  lastDownloadedAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

function mapRowToDto(row: typeof kmlFiles.$inferSelect): KmlFileDto {
  return {
    id: row.id,
    name: row.name,
    fileName: row.fileName,
    country: row.country,
    countryCode: row.countryCode,
    sourceType: row.sourceType === 'country_export' ? 'country_export' : 'uploaded',
    kmlContent: row.kmlContent,
    pointsCount: Number(row.pointsCount || 0),
    linesCount: Number(row.linesCount || 0),
    byteSize: Number(row.byteSize || 0),
    visibleOnMap: row.visibleOnMap !== false,
    downloadCount: Number(row.downloadCount || 0),
    lastDownloadedAt: row.lastDownloadedAtMs ?? null,
    createdAt: Number(row.createdAtMs || Date.now()),
    updatedAt: Number(row.updatedAtMs || Date.now()),
  };
}

export async function getPublicKmlFilesForUser(userId: number): Promise<KmlFileDto[]> {
  const rows = await db
    .select()
    .from(kmlFiles)
    .where(eq(kmlFiles.userId, userId))
    .orderBy(desc(kmlFiles.updatedAtMs), desc(kmlFiles.createdAtMs));
  return rows.map(mapRowToDto);
}

export async function upsertKmlFileForUser(
  userId: number,
  input: KmlFileDto
): Promise<KmlFileDto> {
  const now = Date.now();
  const createdAtMs = Number(input.createdAt) > 0 ? Number(input.createdAt) : now;
  const updatedAtMs = Number(input.updatedAt) > 0 ? Number(input.updatedAt) : now;
  const lastDownloadedAtMs =
    input.lastDownloadedAt && Number(input.lastDownloadedAt) > 0
      ? Number(input.lastDownloadedAt)
      : null;

  await db
    .insert(kmlFiles)
    .values({
      id: input.id,
      userId,
      name: input.name,
      fileName: input.fileName,
      country: input.country || '기타 지역',
      countryCode: input.countryCode || 'OTHER',
      sourceType: input.sourceType === 'country_export' ? 'country_export' : 'uploaded',
      kmlContent: input.kmlContent,
      pointsCount: Math.max(0, Math.round(Number(input.pointsCount || 0))),
      linesCount: Math.max(0, Math.round(Number(input.linesCount || 0))),
      byteSize: Math.max(0, Math.round(Number(input.byteSize || 0))),
      visibleOnMap: input.visibleOnMap !== false,
      downloadCount: Math.max(0, Math.round(Number(input.downloadCount || 0))),
      lastDownloadedAtMs,
      createdAtMs,
      updatedAtMs,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: kmlFiles.id,
      set: {
        name: input.name,
        fileName: input.fileName,
        country: input.country || '기타 지역',
        countryCode: input.countryCode || 'OTHER',
        sourceType: input.sourceType === 'country_export' ? 'country_export' : 'uploaded',
        kmlContent: input.kmlContent,
        pointsCount: Math.max(0, Math.round(Number(input.pointsCount || 0))),
        linesCount: Math.max(0, Math.round(Number(input.linesCount || 0))),
        byteSize: Math.max(0, Math.round(Number(input.byteSize || 0))),
        visibleOnMap: input.visibleOnMap !== false,
        downloadCount: Math.max(0, Math.round(Number(input.downloadCount || 0))),
        lastDownloadedAtMs,
        updatedAtMs,
        updatedAt: new Date(),
      },
    });

  const rows = await db
    .select()
    .from(kmlFiles)
    .where(and(eq(kmlFiles.id, input.id), eq(kmlFiles.userId, userId)))
    .limit(1);

  return rows[0] ? mapRowToDto(rows[0]) : input;
}

export async function patchKmlFileForUser(
  userId: number,
  kmlId: string,
  patch: {
    visibleOnMap?: boolean;
    downloadCount?: number;
    lastDownloadedAt?: number | null;
    country?: string;
    countryCode?: string;
    name?: string;
    updatedAt?: number;
  }
): Promise<KmlFileDto | null> {
  const existing = await db
    .select()
    .from(kmlFiles)
    .where(and(eq(kmlFiles.id, kmlId), eq(kmlFiles.userId, userId)))
    .limit(1);

  if (!existing[0]) return null;

  const updatedAtMs = Number(patch.updatedAt) > 0 ? Number(patch.updatedAt) : Date.now();
  await db
    .update(kmlFiles)
    .set({
      visibleOnMap:
        patch.visibleOnMap !== undefined ? Boolean(patch.visibleOnMap) : existing[0].visibleOnMap,
      downloadCount:
        patch.downloadCount !== undefined
          ? Math.max(0, Math.round(Number(patch.downloadCount)))
          : existing[0].downloadCount,
      lastDownloadedAtMs:
        patch.lastDownloadedAt !== undefined
          ? patch.lastDownloadedAt
          : existing[0].lastDownloadedAtMs,
      country: patch.country !== undefined ? patch.country : existing[0].country,
      countryCode: patch.countryCode !== undefined ? patch.countryCode : existing[0].countryCode,
      name: patch.name !== undefined ? patch.name : existing[0].name,
      updatedAtMs,
      updatedAt: new Date(),
    })
    .where(and(eq(kmlFiles.id, kmlId), eq(kmlFiles.userId, userId)));

  const refreshed = await db
    .select()
    .from(kmlFiles)
    .where(and(eq(kmlFiles.id, kmlId), eq(kmlFiles.userId, userId)))
    .limit(1);

  return refreshed[0] ? mapRowToDto(refreshed[0]) : null;
}

export async function deleteKmlFileForUser(userId: number, kmlId: string): Promise<boolean> {
  const deleted = await db
    .delete(kmlFiles)
    .where(and(eq(kmlFiles.id, kmlId), eq(kmlFiles.userId, userId)))
    .returning({ id: kmlFiles.id });
  return deleted.length > 0;
}
