import { relations } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export interface LocalInsightsRow {
  recommendedForSolo: string;
  localFood?: string;
  transportTip?: string;
  soloTravelTip?: string;
}

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const blogCategories = pgTable('blog_categories', {
  id: text('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  code: text('code').notNull().unique(),
  tripDate: text('trip_date').notNull(),
  endDate: text('end_date'),
  title: text('title').notNull(),
  conceptHtml: text('concept_html').notNull().default(''),
  createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const diaries = pgTable('diaries', {
  id: text('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  categoryId: text('category_id').references(() => blogCategories.id, {
    onDelete: 'set null',
  }),
  title: text('title').notNull(),
  content: text('content').notNull(),
  date: text('date').notNull(),
  time: text('time').notNull(),
  lat: doublePrecision('lat').notNull().default(0),
  lng: doublePrecision('lng').notNull().default(0),
  accuracy: doublePrecision('accuracy'),
  address: text('address').notNull().default(''),
  region: text('region').notNull().default(''),
  landmark: text('landmark'),
  isRealtimeGps: boolean('is_realtime_gps').default(false),
  includeInDistance: boolean('include_in_distance').default(true),
  weather: text('weather').notNull().default('sunny'),
  moodTags: jsonb('mood_tags').$type<string[]>().notNull().default([]),
  localInsights: jsonb('local_insights')
    .$type<LocalInsightsRow>()
    .notNull()
    .default({ recommendedForSolo: '' }),
  rating: integer('rating').notNull().default(5),
  totalPhotosCount: integer('total_photos_count').notNull().default(0),
  isModified: boolean('is_modified').default(false),
  createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const diaryPhotos = pgTable('diary_photos', {
  id: text('id').primaryKey(),
  diaryId: text('diary_id')
    .references(() => diaries.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  photoId: text('photo_id').notNull(),
  orderIndex: integer('order_index').notNull().default(0),
  caption: text('caption').notNull().default(''),
  timestamp: text('timestamp').notNull().default(''),
  isCover: boolean('is_cover').notNull().default(false),
  mimeType: text('mime_type').notNull().default('image/jpeg'),
  byteSize: integer('byte_size').notNull().default(0),
  contentSig: text('content_sig').notNull().default(''),
  thumbnailUrl: text('thumbnail_url'),
  imageData: bytea('image_data'),
  externalUrl: text('external_url'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const diaryVisits = pgTable('diary_visits', {
  id: text('id').primaryKey(),
  diaryId: text('diary_id')
    .references(() => diaries.id, { onDelete: 'cascade' })
    .notNull(),
  visitorName: text('visitor_name').notNull(),
  message: text('message').notNull().default(''),
  reaction: text('reaction').notNull().default('👣'),
  visitedAtMs: bigint('visited_at_ms', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const kmlFiles = pgTable('kml_files', {
  id: text('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  name: text('name').notNull(),
  fileName: text('file_name').notNull(),
  country: text('country').notNull().default('기타 지역'),
  countryCode: text('country_code').notNull().default('OTHER'),
  sourceType: text('source_type').notNull().default('uploaded'),
  kmlContent: text('kml_content').notNull(),
  pointsCount: integer('points_count').notNull().default(0),
  linesCount: integer('lines_count').notNull().default(0),
  byteSize: integer('byte_size').notNull().default(0),
  visibleOnMap: boolean('visible_on_map').notNull().default(true),
  downloadCount: integer('download_count').notNull().default(0),
  lastDownloadedAtMs: bigint('last_downloaded_at_ms', { mode: 'number' }),
  createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const siteSettings = pgTable('site_settings', {
  id: text('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  blogTitle: text('blog_title').notNull().default(''),
  blogDescription: text('blog_description').notNull().default(''),
  logoDataUrl: text('logo_data_url'),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const usersRelations = relations(users, ({ many, one }) => ({
  blogCategories: many(blogCategories),
  diaries: many(diaries),
  kmlFiles: many(kmlFiles),
  siteSettings: one(siteSettings),
}));

export const blogCategoriesRelations = relations(blogCategories, ({ one, many }) => ({
  author: one(users, {
    fields: [blogCategories.userId],
    references: [users.id],
  }),
  diaries: many(diaries),
}));

export const diariesRelations = relations(diaries, ({ one, many }) => ({
  author: one(users, {
    fields: [diaries.userId],
    references: [users.id],
  }),
  category: one(blogCategories, {
    fields: [diaries.categoryId],
    references: [blogCategories.id],
  }),
  photos: many(diaryPhotos),
  visits: many(diaryVisits),
}));

export const diaryPhotosRelations = relations(diaryPhotos, ({ one }) => ({
  diary: one(diaries, {
    fields: [diaryPhotos.diaryId],
    references: [diaries.id],
  }),
  author: one(users, {
    fields: [diaryPhotos.userId],
    references: [users.id],
  }),
}));

export const diaryVisitsRelations = relations(diaryVisits, ({ one }) => ({
  diary: one(diaries, {
    fields: [diaryVisits.diaryId],
    references: [diaries.id],
  }),
}));

export const kmlFilesRelations = relations(kmlFiles, ({ one }) => ({
  author: one(users, {
    fields: [kmlFiles.userId],
    references: [users.id],
  }),
}));

export const siteSettingsRelations = relations(siteSettings, ({ one }) => ({
  owner: one(users, {
    fields: [siteSettings.userId],
    references: [users.id],
  }),
}));
