import React, { useState, useMemo, useEffect } from 'react';
import { BlogCategoryRecord, BlogCategorySelection, DiaryEntry } from '../types';
import { useLanguage } from '../context/LanguageContext';
import { getLocalizedDiary } from '../utils/translationService';
import { useTranslationVersion } from '../utils/translationService';
import { 
  Search, 
  MapPin, 
  Calendar, 
  Clock, 
  Camera, 
  Star, 
  Sun, 
  Cloud, 
  CloudRain, 
  Snowflake, 
  Wind, 
  Compass, 
  ArrowRight, 
  Sparkles, 
  Edit3, 
  Trash2, 
  Share2,
  Plus,
  ChevronDown,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Loader2,
  CloudOff,
  CheckCircle2,
  RefreshCw,
  Footprints,
  FolderOpen,
  FolderKanban,
  BookOpen,
  CalendarRange,
  ExternalLink
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getDiaryServerStatus, getLocalVisitCountMap, ServerDiaryMeta } from '../services/diaryCloudSql';
import { sortDiariesChronological, useRoadDistances } from '../services/roadDistanceService';
import { filterValidPhotos } from '../utils/storage';
import { useDisplayImageUrl } from '../utils/imageDisplay';
import { buildGoogleMapsUrl, hasValidCoordinates } from '../utils/geo';
import { formatCategoryDateSlash, sanitizeConceptHtml } from '../utils/htmlSanitizer';
import { getSelectedCategoryIds } from '../services/categoryCloudSql';

const INITIAL_VISIBLE_COUNT = 4;
const PAGE_SIZE = 4;

const FeedCoverImage: React.FC<{
  src: string;
  alt: string;
  onError: () => void;
}> = ({ src, alt, onError }) => {
  const displayUrl = useDisplayImageUrl(src, 520, 0.74);
  if (!displayUrl) {
    return <div className="w-full h-full bg-stone-200 dark:bg-stone-800 animate-pulse" />;
  }
  return (
    <img
      src={displayUrl}
      alt={alt}
      className="w-full h-full object-cover group-hover:scale-103 transition-transform duration-500"
      loading="lazy"
      decoding="async"
      onError={onError}
    />
  );
};

interface BlogFeedViewProps {
  diaries: DiaryEntry[];
  serverMetaMap: Record<string, ServerDiaryMeta>;
  hasLoadedServerMeta?: boolean;
  uploadingDiaryIds: Record<string, boolean>;
  isInitialSyncing?: boolean;
  isOffline?: boolean;
  onUploadDiaryToServer: (diary: DiaryEntry) => void;
  onSelectDiary: (diary: DiaryEntry) => void;
  onSelectDiaryVisits?: (diary: DiaryEntry) => void;
  visitSyncVersion?: number;
  onEditDiary: (diary: DiaryEntry) => void;
  onDeleteDiary: (diary: DiaryEntry) => void;
  onViewOnMap: (diary: DiaryEntry) => void;
  onOpenNewDiary: () => void;
  kmlCount?: number;
  onOpenKmlView?: () => void;
  categories?: BlogCategoryRecord[];
  categorySelection?: BlogCategorySelection;
  onUpdateCategorySelection?: (next: BlogCategorySelection) => void;
  onOpenCategoryModal?: () => void;
  canManageCategories?: boolean;
}

export const BlogFeedView: React.FC<BlogFeedViewProps> = ({
  diaries,
  serverMetaMap,
  hasLoadedServerMeta = false,
  uploadingDiaryIds,
  isInitialSyncing = false,
  isOffline = false,
  onUploadDiaryToServer,
  onSelectDiary,
  onSelectDiaryVisits,
  visitSyncVersion = 0,
  onEditDiary,
  onDeleteDiary,
  onViewOnMap,
  onOpenNewDiary,
  kmlCount = 0,
  onOpenKmlView,
  categories = [],
  categorySelection,
  onUpdateCategorySelection,
  onOpenCategoryModal,
  canManageCategories = false,
}) => {
  const { t, language } = useLanguage();
  const { canEditLocal } = useAuth();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRegion, setSelectedRegion] = useState<string>('ALL');
  const [selectedTag, setSelectedTag] = useState<string>('ALL');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const [failedPhotoKeys, setFailedPhotoKeys] = useState<Record<string, boolean>>({});
  const [showConceptPanel, setShowConceptPanel] = useState(false);

  const selectedCategoryIds = useMemo(
    () => getSelectedCategoryIds(categorySelection),
    [categorySelection]
  );

  const selectedCategories = useMemo(
    () => categories.filter((c) => selectedCategoryIds.includes(c.id)),
    [categories, selectedCategoryIds]
  );

  const selectedCategory = selectedCategories.length === 1 ? selectedCategories[0] : null;

  const categoryByIdMap = useMemo(() => {
    const map: Record<string, BlogCategoryRecord> = {};
    categories.forEach((c) => {
      map[c.id] = c;
    });
    return map;
  }, [categories]);

  const activeFilterMode = categorySelection?.filterMode || 'category';
  const isCategoryFilterEmpty = Boolean(
    activeFilterMode === 'category' && selectedCategories.length > 0
  );

  const allLabel = t('filterAll');
  const translationVersion = useTranslationVersion();
  const localVisitCountMap = useMemo(() => getLocalVisitCountMap(), [diaries, serverMetaMap, visitSyncVersion]);

  // Localize diaries according to active language
  const localizedDiaries = useMemo(() => {
    return diaries.map((d) => getLocalizedDiary(d, language));
  }, [diaries, language, translationVersion]);

  // Extract unique regions
  const availableRegions = useMemo(() => {
    const set = new Set<string>();
    localizedDiaries.forEach((d) => {
      const topArea = d.location.region.split(' ')[0] || d.location.region;
      if (topArea) set.add(topArea);
    });
    return ['ALL', ...Array.from(set)];
  }, [localizedDiaries]);

  // Extract unique tags
  const availableTags = useMemo(() => {
    const set = new Set<string>();
    localizedDiaries.forEach((d) => {
      d.moodTags.forEach((t) => set.add(t));
    });
    return ['ALL', ...Array.from(set)];
  }, [localizedDiaries]);

  const { version: roadDistanceVersion, getSegmentDistance } = useRoadDistances(diaries);

  // Pre-calculate real road distance difference from the previous diary in chronological order
  const distanceDiffs = useMemo(() => {
    const sorted = sortDiariesChronological(diaries);

    const diffMap: Record<string, { km: number; isRoad: boolean } | null> = {};
    for (let i = 0; i < sorted.length; i++) {
      const current = sorted[i];
      if (i === 0) {
        diffMap[current.id] = null;
        continue;
      }
      const prev = sorted[i - 1];
      if (
        current.location && prev.location &&
        typeof current.location.lat === 'number' && typeof prev.location.lat === 'number'
      ) {
        diffMap[current.id] = getSegmentDistance(prev.location, current.location);
      } else {
        diffMap[current.id] = null;
      }
    }
    return diffMap;
  }, [diaries, roadDistanceVersion, getSegmentDistance]);

  // Filter & sort diaries (strictly newest travel date/time first by default)
  const filteredDiaries = useMemo(() => {
    const list = localizedDiaries.filter((d) => {
      const q = searchQuery.toLowerCase();
      const matchesSearch =
        !q ||
        d.title.toLowerCase().includes(q) ||
        d.content.toLowerCase().includes(q) ||
        d.location.region.toLowerCase().includes(q) ||
        d.location.address.toLowerCase().includes(q) ||
        d.moodTags.some((t) => t.toLowerCase().includes(q));

      const matchesRegion =
        selectedRegion === 'ALL' ||
        d.location.region.includes(selectedRegion);

      const matchesTag =
        selectedTag === 'ALL' ||
        d.moodTags.includes(selectedTag);

      let matchesCategoryFilter = true;
      if (categorySelection) {
        if (categorySelection.filterMode === 'category' && selectedCategoryIds.length > 0) {
          matchesCategoryFilter = Boolean(d.categoryId && selectedCategoryIds.includes(d.categoryId));
        } else if (categorySelection.filterMode === 'period') {
          const entryDate = (d.date || '').slice(0, 10);
          if (categorySelection.periodStart && entryDate < categorySelection.periodStart) {
            matchesCategoryFilter = false;
          }
          if (categorySelection.periodEnd && entryDate > categorySelection.periodEnd) {
            matchesCategoryFilter = false;
          }
        }
      }

      return matchesSearch && matchesRegion && matchesTag && matchesCategoryFilter;
    });

    return list.sort((a, b) => {
      const dateTimeA = `${a.date || ''} ${a.time || ''}`.trim();
      const dateTimeB = `${b.date || ''} ${b.time || ''}`.trim();

      if (dateTimeA && dateTimeB && dateTimeA !== dateTimeB) {
        return sortOrder === 'newest'
          ? dateTimeB.localeCompare(dateTimeA)
          : dateTimeA.localeCompare(dateTimeB);
      }

      const createdA = a.createdAt || 0;
      const createdB = b.createdAt || 0;
      if (createdA !== createdB) {
        return sortOrder === 'newest' ? createdB - createdA : createdA - createdB;
      }

      const updatedA = a.updatedAt || 0;
      const updatedB = b.updatedAt || 0;
      return sortOrder === 'newest' ? updatedB - updatedA : updatedA - updatedB;
    });
  }, [localizedDiaries, searchQuery, selectedRegion, selectedTag, sortOrder, categorySelection, selectedCategoryIds]);

  // Visible diaries count (initially 2, increments by 2 on '더보기')
  const [visibleCount, setVisibleCount] = useState<number>(INITIAL_VISIBLE_COUNT);

  // Reset pagination back to 2 whenever search query, region, tag, sort order, or category filter changes
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_COUNT);
  }, [searchQuery, selectedRegion, selectedTag, sortOrder, categorySelection]);

  // Paginated slice of diaries to display
  const displayedDiaries = useMemo(() => {
    return filteredDiaries.slice(0, visibleCount);
  }, [filteredDiaries, visibleCount]);

  const weatherIcons: Record<string, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
    sunny: { label: t('editorWeatherSunny'), icon: Sun },
    cloudy: { label: t('editorWeatherCloudy'), icon: Cloud },
    rainy: { label: t('editorWeatherRainy'), icon: CloudRain },
    snowy: { label: 'Snow', icon: Snowflake },
    windy: { label: t('editorWeatherWindy'), icon: Wind },
    foggy: { label: 'Fog', icon: Cloud },
  };

  return (
    <div className="space-y-3">
      {/* Blog Category Overview Bar */}
      {(categories.length > 0 || onOpenCategoryModal) && (
        <div className="bg-white dark:bg-stone-900 rounded-xl px-3 py-2.5 border border-stone-200/90 dark:border-stone-800 shadow-sm space-y-2 transition-colors">
          {selectedCategories.length > 0 ||
          (activeFilterMode === 'period' &&
            (categorySelection?.periodStart || categorySelection?.periodEnd)) ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="p-1.5 rounded-lg bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 shrink-0">
                    {activeFilterMode === 'period' ? (
                      <CalendarRange className="w-4 h-4" />
                    ) : (
                      <BookOpen className="w-4 h-4" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    {activeFilterMode === 'period' ? (
                      <div className="text-xs sm:text-sm font-bold text-stone-900 dark:text-stone-100 truncate">
                        기간 보기: {formatCategoryDateSlash(categorySelection?.periodStart) || '전체'} ~{' '}
                        {formatCategoryDateSlash(categorySelection?.periodEnd) || '전체'}
                      </div>
                    ) : selectedCategory ? (
                      <div className="flex flex-wrap items-baseline gap-1.5">
                        <span className="text-xs font-mono font-bold text-amber-700 dark:text-amber-400">
                          {formatCategoryDateSlash(selectedCategory.tripDate)}
                        </span>
                        <span className="text-xs sm:text-sm font-bold text-stone-900 dark:text-stone-100">
                          {selectedCategory.title}
                        </span>
                        <span className="text-[10px] font-mono text-stone-500 dark:text-stone-400 bg-stone-100 dark:bg-stone-800 px-1.5 py-0.5 rounded">
                          {selectedCategory.code}
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="text-xs font-bold text-stone-900 dark:text-stone-100">
                          {selectedCategories.length}개 분류 선택됨
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {selectedCategories.map((cat) => (
                            <span
                              key={cat.id}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-[10px] font-semibold text-stone-800 dark:text-stone-200"
                            >
                              <span className="font-mono font-bold text-amber-700 dark:text-amber-400">
                                {formatCategoryDateSlash(cat.tripDate)}
                              </span>
                              <span>{cat.title}</span>
                              <span className="font-mono text-[9px] text-stone-500 dark:text-stone-400">
                                ({cat.code})
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {selectedCategory && selectedCategory.conceptHtml && (
                    <button
                      type="button"
                      onClick={() => setShowConceptPanel((prev) => !prev)}
                      className="px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 text-[11px] font-bold hover:bg-amber-100 dark:hover:bg-amber-900/50 transition cursor-pointer"
                    >
                      {showConceptPanel ? '컨셉 접기' : '컨셉 보기'}
                    </button>
                  )}
                  {onOpenCategoryModal && (
                    <button
                      type="button"
                      onClick={onOpenCategoryModal}
                      className="px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-600 bg-stone-50 dark:bg-stone-800 text-stone-700 dark:text-stone-200 text-[11px] font-bold hover:bg-stone-100 dark:hover:bg-stone-700 transition cursor-pointer"
                    >
                      변경
                    </button>
                  )}
                  {onUpdateCategorySelection && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowConceptPanel(false);
                        onUpdateCategorySelection({
                          selectedCategoryId: null,
                          selectedCategoryIds: [],
                          filterMode: 'category',
                          periodStart: '',
                          periodEnd: '',
                        });
                      }}
                      className="px-2.5 py-1 rounded-lg bg-stone-900 dark:bg-stone-700 text-white text-[11px] font-bold hover:bg-stone-700 dark:hover:bg-stone-600 transition cursor-pointer"
                    >
                      전체 보기
                    </button>
                  )}
                </div>
              </div>

              {selectedCategory && selectedCategory.conceptHtml && showConceptPanel && (
                <div
                  className="pt-2.5 mt-1 border-t border-stone-200 dark:border-stone-800 text-xs sm:text-sm text-stone-800 dark:text-stone-100 leading-relaxed [&_h2]:text-base [&_h2]:font-bold [&_h2]:mt-2 [&_h2]:mb-1 [&_h3]:text-sm [&_h3]:font-bold [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-4 [&_blockquote]:border-amber-500 [&_blockquote]:pl-3 [&_a]:text-amber-700 dark:[&_a]:text-amber-400 [&_a]:underline [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded-lg [&_img]:my-2"
                  dangerouslySetInnerHTML={{
                    __html: sanitizeConceptHtml(selectedCategory.conceptHtml),
                  }}
                />
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 flex-1 min-w-0">
                <span className="text-[11px] font-bold text-stone-500 dark:text-stone-400 flex items-center gap-1 shrink-0 mr-1">
                  <FolderKanban className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>분류</span>
                </span>
                {categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setShowConceptPanel(false);
                      onUpdateCategorySelection?.({
                        selectedCategoryId: cat.id,
                        selectedCategoryIds: [cat.id],
                        filterMode: 'category',
                        periodStart: '',
                        periodEnd: '',
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 hover:bg-amber-100 dark:hover:bg-amber-950/60 border border-stone-200 dark:border-stone-700 hover:border-amber-400 text-[11px] font-semibold text-stone-800 dark:text-stone-200 whitespace-nowrap transition cursor-pointer shrink-0"
                  >
                    <span className="font-mono font-bold text-amber-700 dark:text-amber-400">
                      {formatCategoryDateSlash(cat.tripDate)}
                    </span>
                    <span>{cat.title}</span>
                  </button>
                ))}
              </div>
              {onOpenCategoryModal && (
                <button
                  type="button"
                  onClick={onOpenCategoryModal}
                  className="px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-600 bg-stone-50 dark:bg-stone-800 hover:bg-stone-100 dark:hover:bg-stone-700 text-[11px] font-bold text-stone-700 dark:text-stone-200 shrink-0 cursor-pointer"
                >
                  {canManageCategories ? '분류 선택·등록' : '기간·분류 선택'}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Blog Feed Search & Filter Bar */}
      <div className="bg-white dark:bg-stone-900 rounded-xl px-3 py-1.5 border border-stone-200/90 dark:border-stone-800 shadow-sm space-y-1.5 transition-colors">
        <div className="flex flex-col sm:flex-row items-center gap-2">
          {/* Search Input */}
          <div className="relative flex-1 w-full">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400 dark:text-stone-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('searchPlaceholder')}
              className="w-full pl-10 pr-4 py-2 text-base sm:text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-stone-50/50 dark:bg-stone-800 text-stone-900 dark:text-stone-100 dark:placeholder:text-stone-500 focus:bg-white dark:focus:bg-stone-800 focus:outline-none focus:ring-2 focus:ring-amber-500/40 transition"
            />
          </div>

          <div className="flex items-center gap-2.5 w-full sm:w-auto justify-between sm:justify-end">
            {/* Sort Order Selector (Newest First / Oldest First) with Icons */}
            <div className="inline-flex items-center gap-0.5 bg-stone-100 dark:bg-stone-800 p-0.5 rounded-lg border border-stone-200 dark:border-stone-700 text-xs">
              <button
                type="button"
                onClick={() => setSortOrder('newest')}
                className={`p-1.5 rounded transition cursor-pointer flex items-center justify-center ${
                  sortOrder === 'newest'
                    ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-2xs font-bold'
                    : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
                }`}
                title={t('sortLatestTitle')}
                aria-label={t('sortLatestTitle')}
              >
                <ArrowDownWideNarrow className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setSortOrder('oldest')}
                className={`p-1.5 rounded transition cursor-pointer flex items-center justify-center ${
                  sortOrder === 'oldest'
                    ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-2xs font-bold'
                    : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
                }`}
                title={t('sortOldestTitle')}
                aria-label={t('sortOldestTitle')}
              >
                <ArrowUpNarrowWide className="w-3.5 h-3.5" />
              </button>
            </div>



            <span className="text-xs text-stone-500 dark:text-stone-400 whitespace-nowrap">
              {t('totalDiaries', { count: filteredDiaries.length })}
            </span>
          </div>
        </div>

        {/* Region Chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
          <span className="text-stone-400 dark:text-stone-500 font-medium shrink-0 mr-1">
            {t('filterRegionLabel')}
          </span>
          {availableRegions.map((region) => (
            <button
              key={region}
              type="button"
              onClick={() => setSelectedRegion(region)}
              className={`px-2.5 py-0.5 rounded-full text-[11px] whitespace-nowrap transition font-medium cursor-pointer ${
                selectedRegion === region
                  ? 'bg-stone-900 dark:bg-amber-600 text-white shadow-sm'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
              }`}
            >
              {region === 'ALL' ? allLabel : region}
            </button>
          ))}
        </div>

        {/* Mood Tag Chips */}
        {availableTags.length > 1 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pt-1 border-t border-stone-100 dark:border-stone-800 text-xs">
            <span className="text-stone-400 dark:text-stone-500 font-medium shrink-0 mr-1">
              {t('filterTagLabel')}
            </span>
            {availableTags.slice(0, 8).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setSelectedTag(tag)}
                className={`px-2.5 py-0.5 rounded-full text-[11px] whitespace-nowrap transition cursor-pointer ${
                  selectedTag === tag
                    ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200 font-semibold border border-amber-300 dark:border-amber-600/60'
                    : 'bg-stone-50 dark:bg-stone-800/70 text-stone-500 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800'
                }`}
              >
                {tag === 'ALL' ? allLabel : tag}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Diary Feed List */}
      {filteredDiaries.length > 0 ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {displayedDiaries.map((diary) => {
            const originalDiary = diaries.find((item) => item.id === diary.id) || diary;
            const serverStatus = getDiaryServerStatus(originalDiary, serverMetaMap, hasLoadedServerMeta);
            const isUploading = Boolean(uploadingDiaryIds[originalDiary.id]);
            const validPhotos = filterValidPhotos(diary.photos).filter(
              (p) => !failedPhotoKeys[`${diary.id}:${p.id}`]
            );
            const coverPhoto = validPhotos.find((p) => p.isCover) || validPhotos[0];
            const WeatherIcon = weatherIcons[diary.weather]?.icon || Sun;

            return (
              <article
                key={diary.id}
                className="group bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 overflow-hidden shadow-sm hover:shadow-md dark:shadow-none dark:hover:border-stone-700 transition-all duration-300 flex flex-col"
              >
                {/* Cover Image Container */}
                {coverPhoto && (
                  <div
                    className="relative h-60 w-full overflow-hidden bg-stone-100 dark:bg-stone-800 cursor-pointer"
                    onClick={() => onSelectDiary(diary)}
                  >
                    <FeedCoverImage
                      src={coverPhoto.url}
                      alt={diary.title}
                      onError={() =>
                        setFailedPhotoKeys((prev) => ({
                          ...prev,
                          [`${diary.id}:${coverPhoto.id}`]: true,
                        }))
                      }
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-stone-950/60 via-transparent to-transparent opacity-80" />

                    {/* Photo Count Pill */}
                    {(() => {
                      const count = Math.max(diary.totalPhotosCount || 0, diary.photos?.length || 0);
                      if (count <= 1) return null;
                      return (
                        <span 
                          className="absolute top-3 right-3 bg-stone-900/85 backdrop-blur-sm text-white text-[11px] font-semibold px-2.5 py-1 rounded-full flex items-center gap-1.5 border border-white/25 shadow-md"
                          title={t('totalPhotosCount', { count })}
                        >
                          <Camera className="w-3.5 h-3.5 text-amber-300" />
                          <span>{count}</span>
                        </span>
                      );
                    })()}

                    {/* Real-time GPS verification pill */}
                    {diary.location.isRealtimeGps && (
                      <span className="absolute top-3 left-3 bg-emerald-950/80 backdrop-blur-sm text-emerald-300 text-[10px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1 border border-emerald-500/30">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                        <span>{t('realtimeGpsLinked')}</span>
                      </span>
                    )}

                    {/* Region on Cover */}
                    <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between text-white">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-black/40 backdrop-blur-sm border border-white/20 flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 text-amber-400" />
                          {diary.location.region}
                        </span>
                        {(diary.location?.includeInDistance ?? diary.includeInDistance ?? true) === false && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-lg bg-stone-900/80 backdrop-blur-sm border border-stone-400/40 text-stone-200 flex items-center gap-1">
                            <span>🚫</span>
                            <span>{t('cardDistanceExcluded')}</span>
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-stone-300">
                        {diary.date}
                      </span>
                    </div>
                  </div>
                )}

                {/* Content Section */}
                <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                  <div>
                    {/* Top Row: Meta info */}
                    <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400 mb-2">
                      <div className="flex items-center gap-2">
                        <span className="flex items-center gap-1">
                          <WeatherIcon className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          <span>{weatherIcons[diary.weather]?.label}</span>
                        </span>
                        <span>•</span>
                        <span>{diary.time}</span>
                        
                        {/* Distance from Previous Diary (real road distance when routable) */}
                        {distanceDiffs[diary.id] !== null && distanceDiffs[diary.id]!.km > 0 && (
                          <>
                            <span>•</span>
                            <span 
                              className="flex items-center gap-1 text-stone-600 dark:text-stone-300 font-medium bg-stone-100 dark:bg-stone-800 px-2 py-0.5 rounded-full"
                              title={
                                distanceDiffs[diary.id]!.isRoad
                                  ? `이전 일기 위치로부터 실제 도로 거리 ${distanceDiffs[diary.id]!.km}km`
                                  : `이전 일기 위치로부터 직선 거리 ${distanceDiffs[diary.id]!.km}km`
                              }
                            >
                              <Compass className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                              <span>{distanceDiffs[diary.id]!.km}km</span>
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="flex items-center">
                          {[1, 2, 3, 4, 5].map((s) => (
                            <Star
                              key={s}
                              className={`w-3 h-3 ${
                                s <= diary.rating
                                  ? 'text-amber-500 fill-amber-500'
                                  : 'text-stone-300 dark:text-stone-600'
                              }`}
                            />
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Title */}
                    <h2
                      onClick={() => {
                        const original = diaries.find(item => item.id === diary.id) || diary;
                        onSelectDiary(original);
                      }}
                      className="text-lg font-bold text-stone-900 dark:text-stone-100 group-hover:text-amber-700 dark:group-hover:text-amber-400 transition cursor-pointer leading-snug line-clamp-2 mb-2"
                    >
                      {diary.title || t('cardNoTitle')}
                    </h2>

                    {/* Content Snippet */}
                    <p
                      onClick={() => {
                        const original = diaries.find(item => item.id === diary.id) || diary;
                        onSelectDiary(original);
                      }}
                      className="text-xs text-stone-600 dark:text-stone-300 line-clamp-3 leading-relaxed font-serif cursor-pointer whitespace-pre-line"
                    >
                      {diary.content || t('cardNoContent')}
                    </p>
                  </div>

                  {/* Assigned Category Code & Tags */}
                  {( (originalDiary.categoryId && categoryByIdMap[originalDiary.categoryId]) || diary.moodTags.length > 0 ) && (
                    <div className="flex flex-wrap items-center gap-1">
                      {originalDiary.categoryId && categoryByIdMap[originalDiary.categoryId] && (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70"
                          title={`${formatCategoryDateSlash(categoryByIdMap[originalDiary.categoryId].tripDate)} ${categoryByIdMap[originalDiary.categoryId].title}`}
                        >
                          <FolderKanban className="w-2.5 h-2.5 shrink-0" />
                          <span>{categoryByIdMap[originalDiary.categoryId].code}</span>
                        </span>
                      )}
                      {diary.moodTags.slice(0, 4).map((tag) => (
                        <span
                          key={tag}
                          className="text-[10px] px-2 py-0.5 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Card Actions Footer */}
                  <div className="pt-3 border-t border-stone-100 dark:border-stone-800 flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          onViewOnMap(originalDiary);
                        }}
                        className="text-xs font-semibold text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 px-2 py-1 rounded hover:bg-amber-50 dark:hover:bg-amber-950/50 transition flex items-center gap-1 cursor-pointer"
                        title={t('cardViewOnMap')}
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        <span>{t('cardViewOnMap')}</span>
                      </button>

                      {hasValidCoordinates(diary.location?.lat, diary.location?.lng) && (
                        <a
                          href={buildGoogleMapsUrl(diary.location.lat, diary.location.lng, {
                            usePin: true,
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:text-emerald-800 dark:hover:text-emerald-200 px-2 py-1 rounded hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          title="구글맵으로 보기"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>구글맵</span>
                        </a>
                      )}

                      {/* Local Actions: Edit & Delete (only shown when app passcode permission is unlocked) */}
                      {canEditLocal && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              onEditDiary(originalDiary);
                            }}
                            className="p-1.5 rounded transition cursor-pointer text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800"
                            title={t('cardEdit')}
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteDiary(originalDiary);
                            }}
                            className="p-1.5 rounded transition cursor-pointer text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                            title={t('cardDelete')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      {/* Server Status Button */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUploadDiaryToServer(originalDiary);
                        }}
                        disabled={isUploading}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-bold transition cursor-pointer disabled:opacity-60 ${
                          serverStatus === 'not_on_server'
                            ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-300 border-rose-300 dark:border-rose-700/60 hover:bg-rose-100 dark:hover:bg-rose-900/60'
                            : serverStatus === 'needs_update'
                              ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700/60 hover:bg-amber-100 dark:hover:bg-amber-900/60'
                              : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                        }`}
                        title={
                          serverStatus === 'not_on_server'
                            ? t('syncTooltipNotOnServer')
                            : serverStatus === 'needs_update'
                              ? t('syncTooltipNeedsUpdate')
                              : t('syncTooltipSynced')
                        }
                        aria-label={t('syncAriaLabel')}
                      >
                        {isUploading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : serverStatus === 'not_on_server' ? (
                          <CloudOff className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                        ) : serverStatus === 'needs_update' ? (
                          <RefreshCw className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        )}
                        <span>
                          {isUploading
                            ? t('syncStatusUploading')
                            : serverStatus === 'not_on_server'
                              ? t('syncStatusNotOnServer')
                              : serverStatus === 'needs_update'
                                ? t('syncStatusNeedsUpdate')
                                : t('syncStatusSynced')}
                        </span>
                      </button>

                      {/* Visitor Footprints Count Button */}
                      {(() => {
                        const visitCount =
                          (serverMetaMap[originalDiary.id]?.visitCount ?? 0) +
                          (localVisitCountMap[originalDiary.id] ?? 0);
                        return (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onSelectDiaryVisits) {
                                onSelectDiaryVisits(originalDiary);
                              } else {
                                onSelectDiary(originalDiary);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-800 hover:bg-amber-50 dark:hover:bg-amber-950/50 hover:border-amber-300 dark:hover:border-amber-600/60 text-[11px] font-semibold text-stone-600 dark:text-stone-300 hover:text-amber-800 dark:hover:text-amber-300 transition cursor-pointer"
                            title={t('visitCardTooltip', { count: visitCount })}
                            aria-label={t('visitCardTooltip', { count: visitCount })}
                          >
                            <Footprints className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                            <span>{visitCount}</span>
                          </button>
                        );
                      })()}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        const original = diaries.find(item => item.id === diary.id) || diary;
                        onSelectDiary(original);
                      }}
                      className="text-xs font-bold text-stone-900 dark:text-stone-100 group-hover:text-amber-600 dark:group-hover:text-amber-400 flex items-center gap-1 transition cursor-pointer"
                    >
                      <span>
                        {t('readFullStory')}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        {/* Load More (더보기) Button & Status */}
        {filteredDiaries.length > visibleCount && (
          <div className="flex flex-col items-center justify-center pt-2 pb-2">
            <button
              id="btn-load-more-diaries"
              type="button"
              onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
              className="group inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-white dark:bg-stone-900 hover:bg-amber-50/80 dark:hover:bg-stone-800 text-stone-800 dark:text-stone-100 hover:text-amber-800 dark:hover:text-amber-300 font-semibold text-xs sm:text-sm border border-stone-200 dark:border-stone-700 hover:border-amber-300 dark:hover:border-amber-600/60 shadow-xs hover:shadow transition-all duration-200 cursor-pointer active:scale-95"
            >
              <span>{t('loadMoreDiaries')}</span>
              <ChevronDown className="w-4 h-4 text-stone-500 dark:text-stone-400 group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-transform duration-200 group-hover:translate-y-0.5" />
            </button>
            <p className="text-[11px] text-stone-400 dark:text-stone-500 mt-2 font-medium">
              {t('showingDiariesCount', { current: displayedDiaries.length, total: filteredDiaries.length })}
            </p>
          </div>
        )}

        {filteredDiaries.length > INITIAL_VISIBLE_COUNT && visibleCount >= filteredDiaries.length && (
          <div className="text-center py-2 text-xs text-stone-400 dark:text-stone-500 font-medium">
            ✓ {t('allDiariesLoaded')}
          </div>
        )}
      </div>
      ) : isInitialSyncing && diaries.length === 0 ? (
        <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-12 text-center max-w-lg mx-auto space-y-3 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
            <Loader2 className="w-6 h-6 animate-spin" />
          </div>
          <h3 className="text-base font-bold text-stone-900 dark:text-stone-100">
            {t('feedLoadingTitle')}
          </h3>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            {t('feedLoadingDesc')}
          </p>
        </div>
      ) : isCategoryFilterEmpty ? (
        <div className="bg-white dark:bg-stone-900 rounded-2xl border border-dashed border-amber-300 dark:border-amber-700/70 p-10 text-center max-w-lg mx-auto space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
            <BookOpen className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-bold text-stone-900 dark:text-stone-100">
              {selectedCategory
                ? `${formatCategoryDateSlash(selectedCategory.tripDate)} ${selectedCategory.title}`
                : selectedCategories.length > 1
                  ? `선택한 ${selectedCategories.length}개 분류에 연결된 일기가 없습니다`
                  : '선택한 분류에 연결된 일기가 없습니다'}
            </h3>
            <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
              아직 이 분류 코드에 연결된 일기가 없습니다. 기존 일기는 전체 보기 또는 기간(년/월/일) 선택으로 바로 확인하실 수 있습니다.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {onUpdateCategorySelection && (
              <button
                type="button"
                onClick={() =>
                  onUpdateCategorySelection({
                    selectedCategoryId: null,
                    selectedCategoryIds: [],
                    filterMode: 'category',
                    periodStart: '',
                    periodEnd: '',
                  })
                }
                className="px-4 py-2 rounded-xl bg-stone-900 dark:bg-stone-700 hover:bg-stone-700 text-white text-xs font-bold transition cursor-pointer"
              >
                전체 일기 보기
              </button>
            )}
            {onOpenCategoryModal && (
              <button
                type="button"
                onClick={onOpenCategoryModal}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold transition cursor-pointer"
              >
                기간·분류 선택
              </button>
            )}
          </div>
        </div>
      ) : (
        /* Empty State */
        <div className="bg-white dark:bg-stone-900 rounded-2xl border border-dashed border-stone-300 dark:border-stone-700 p-12 text-center max-w-lg mx-auto space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
            <Compass className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-bold text-stone-900 dark:text-stone-100">
              {t('feedEmptyTitle')}
            </h3>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
              {t('feedEmptyDesc')}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              data-skip-keepalive-unlock="true"
              onClick={onOpenNewDiary}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shadow-md transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{t('btnNewDiaryFirst')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
