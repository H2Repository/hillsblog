import React, { useState, useMemo } from 'react';
import { DiaryEntry } from '../types';
import { useLanguage } from '../context/LanguageContext';
import { getLocalizedDiary } from '../utils/translationService';
import { useTranslationVersion } from '../utils/translationService';
import { useRoadDistances } from '../services/roadDistanceService';
import { filterValidPhotos } from '../utils/storage';
import { 
  MapPin, 
  Calendar, 
  Clock, 
  ArrowDown, 
  ArrowUp, 
  Compass, 
  Camera, 
  Route, 
  ChevronRight,
  Sparkles,
  ExternalLink
} from 'lucide-react';
import { buildGoogleMapsUrl, hasValidCoordinates } from '../utils/geo';

interface TimelineViewProps {
  diaries: DiaryEntry[];
  onSelectDiary: (diary: DiaryEntry) => void;
  onViewOnMap: (diary: DiaryEntry) => void;
}

export const TimelineView: React.FC<TimelineViewProps> = ({
  diaries,
  onSelectDiary,
  onViewOnMap,
}) => {
  const { t, language } = useLanguage();
  const [ascending, setAscending] = useState(true);
  const [failedPhotoKeys, setFailedPhotoKeys] = useState<Record<string, boolean>>({});
  const translationVersion = useTranslationVersion();
  const { getSegmentDistance } = useRoadDistances(diaries);

  // Localize diaries
  const localizedDiaries = useMemo(() => {
    return diaries.map((d) => getLocalizedDiary(d, language));
  }, [diaries, language, translationVersion]);

  // Sort chronological
  const sorted = useMemo(() => {
    return [...localizedDiaries].sort((a, b) => {
      const timeA = new Date(`${a.date}T${a.time}`).getTime();
      const timeB = new Date(`${b.date}T${b.time}`).getTime();
      return ascending ? timeA - timeB : timeB - timeA;
    });
  }, [localizedDiaries, ascending]);

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Header Bar */}
      <div className="bg-white dark:bg-stone-900 rounded-2xl p-4 sm:p-5 border border-stone-200 dark:border-stone-800 shadow-sm flex items-center justify-between">
        <div>
          <h2 className="text-base font-bold text-stone-900 dark:text-stone-100 flex items-center gap-2">
            <Compass className="w-5 h-5 text-amber-600 dark:text-amber-400" />
            <span>{t('timelineTitle')}</span>
          </h2>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            {t('timelineSubtitle')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setAscending(!ascending)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-700 dark:text-stone-200 text-xs font-semibold transition cursor-pointer"
        >
          {ascending ? (
            <>
              <ArrowDown className="w-3.5 h-3.5" />
              <span>{t('timelineAsc')}</span>
            </>
          ) : (
            <>
              <ArrowUp className="w-3.5 h-3.5" />
              <span>{t('timelineDesc')}</span>
            </>
          )}
        </button>
      </div>

      {/* Timeline List */}
      <div className="relative pl-6 sm:pl-8 space-y-8 before:absolute before:left-3 sm:before:left-4 before:top-4 before:bottom-4 before:w-0.5 before:bg-amber-300 dark:before:bg-amber-700/60">
        {sorted.map((diary, idx) => {
          const validPhotos = filterValidPhotos(diary.photos).filter(
            (p) => !failedPhotoKeys[`${diary.id}:${p.id}`]
          );
          const coverPhoto = validPhotos.find(p => p.isCover) || validPhotos[0];
          const isIncluded = (diary.location?.includeInDistance ?? diary.includeInDistance ?? true) !== false;
          let distFromPrev: number | null = null;

          if (idx > 0 && isIncluded) {
            // Find closest previous stop that is also included in cumulative distance
            for (let pIdx = idx - 1; pIdx >= 0; pIdx--) {
              const pDiary = sorted[pIdx];
              if ((pDiary.location?.includeInDistance ?? pDiary.includeInDistance ?? true) !== false) {
                distFromPrev = getSegmentDistance(pDiary.location, diary.location).km;
                break;
              }
            }
          }

          const originalDiary = diaries.find(item => item.id === diary.id) || diary;

          return (
            <div key={diary.id} className="relative group">
              {/* Timeline Pin Marker on the line */}
              <div className="absolute -left-6 sm:-left-8 top-1.5 w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-amber-600 border-2 border-white dark:border-stone-900 shadow-md text-white flex items-center justify-center text-[10px] sm:text-xs font-bold ring-4 ring-amber-100 dark:ring-amber-950/60">
                {ascending ? idx + 1 : sorted.length - idx}
              </div>

              {/* Distance from previous stop badge or Excluded indicator */}
              {!isIncluded ? (
                <div className="mb-3 -mt-4 inline-flex items-center gap-1.5 text-[11px] font-semibold text-stone-600 dark:text-stone-300 bg-stone-100 dark:bg-stone-800 border border-stone-300 dark:border-stone-700 px-2.5 py-0.5 rounded-full shadow-xs">
                  <span>📍 누적 주행거리 제외 위치</span>
                </div>
              ) : distFromPrev !== null && distFromPrev > 0 ? (
                <div className="mb-3 -mt-4 inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-50/90 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800/60 px-2.5 py-0.5 rounded-full shadow-xs">
                  <Route className="w-3 h-3" />
                  <span>{t('timelineMovedDist', { dist: distFromPrev })}</span>
                </div>
              ) : null}

              {/* Card */}
              <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 overflow-hidden shadow-xs hover:shadow-md transition duration-200">
                <div className="p-4 sm:p-5 flex flex-col sm:flex-row gap-4">
                  {/* Photo Thumbnail */}
                  {coverPhoto && (
                    <div
                      className="w-full sm:w-44 h-36 sm:h-32 rounded-xl overflow-hidden bg-stone-100 dark:bg-stone-800 shrink-0 cursor-pointer relative"
                      onClick={() => onSelectDiary(originalDiary)}
                    >
                      <img
                        src={coverPhoto.url}
                        alt=""
                        className="w-full h-full object-cover group-hover:scale-103 transition duration-300"
                        decoding="async"
                        onError={() =>
                          setFailedPhotoKeys((prev) => ({
                            ...prev,
                            [`${diary.id}:${coverPhoto.id}`]: true,
                          }))
                        }
                      />
                      {validPhotos.length > 1 && (
                        <span className="absolute bottom-2 right-2 bg-black/60 text-white text-[10px] px-1.5 py-0.5 rounded backdrop-blur">
                          +{validPhotos.length}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Content Info */}
                  <div className="flex-1 min-w-0 flex flex-col justify-between space-y-2">
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500 dark:text-stone-400 mb-1">
                        <span className="flex items-center gap-1 text-amber-700 dark:text-amber-300 font-bold bg-amber-50 dark:bg-amber-950/50 px-2 py-0.5 rounded">
                          <MapPin className="w-3 h-3" />
                          {diary.location.region}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="flex items-center gap-1">
                            <Calendar className="w-3 h-3" />
                            {diary.date} {diary.time}
                          </span>
                        </div>
                      </div>

                      <h3
                        onClick={() => onSelectDiary(originalDiary)}
                        className="text-base font-bold text-stone-900 dark:text-stone-100 group-hover:text-amber-700 dark:group-hover:text-amber-400 transition cursor-pointer"
                      >
                        {diary.title}
                      </h3>

                      <p
                        onClick={() => onSelectDiary(originalDiary)}
                        className="text-xs text-stone-600 dark:text-stone-300 line-clamp-2 mt-1 font-serif cursor-pointer leading-relaxed"
                      >
                        {diary.content}
                      </p>
                    </div>

                    {/* Regional Tip and Controls */}
                    <div className="pt-2 border-t border-stone-100 dark:border-stone-800 flex items-center justify-between text-xs">
                      <span className="text-[11px] text-stone-500 dark:text-stone-400 truncate max-w-[200px]">
                        📍 {diary.location.landmark || diary.location.address}
                      </span>

                      <div className="flex items-center gap-2">
                        {hasValidCoordinates(diary.location?.lat, diary.location?.lng) && (
                          <a
                            href={buildGoogleMapsUrl(diary.location.lat, diary.location.lng, {
                              usePin: true,
                            })}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition whitespace-nowrap"
                            title="구글맵으로 보기"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>구글맵</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onViewOnMap(originalDiary)}
                          className="font-semibold text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 cursor-pointer"
                        >
                          {t('timelineViewOnMap')}
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectDiary(originalDiary)}
                          className="font-bold text-stone-900 dark:text-stone-100 hover:text-amber-600 dark:hover:text-amber-400 flex items-center cursor-pointer"
                        >
                          <span>{t('timelineReadMore')}</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
