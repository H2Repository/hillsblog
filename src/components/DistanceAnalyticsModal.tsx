import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BlogCategoryRecord, DiaryEntry } from '../types';
import { useLanguage } from '../context/LanguageContext';
import { SupportedLanguage } from '../i18n/translations';
import { getLocalizedDiary, useTranslationVersion } from '../utils/translationService';
import {
  getDistanceDiariesChain,
  recalculateRoadDistancesForDiaries,
  sortDiariesChronological,
  useRoadDistances,
} from '../services/roadDistanceService';
import {
  ArrowUpDown,
  Calendar,
  ChevronRight,
  Compass,
  ListOrdered,
  Loader2,
  Map as MapIcon,
  MapPin,
  Route,
  Trophy,
  X,
} from 'lucide-react';

interface DistanceAnalyticsModalProps {
  isOpen: boolean;
  onClose: () => void;
  diaries: DiaryEntry[];
  categories?: BlogCategoryRecord[];
  filterMode?: 'category' | 'period';
  selectedCategoryIds?: string[];
  onSelectDiary: (diary: DiaryEntry) => void;
  onViewOnMap: (diary: DiaryEntry) => void;
}

interface SegmentRankItem {
  id: string;
  fromDiary: DiaryEntry;
  toDiary: DiaryEntry;
  fromLabel: string;
  toLabel: string;
  fromRegion: string;
  toRegion: string;
  distanceKm: number;
  isRoad: boolean;
  routeOptionsCount?: number;
  date: string;
  timeRange: string;
}

interface DailyRankItem {
  date: string;
  distanceKm: number;
  cumulativeKm: number;
  dayNumber: number;
  segmentCount: number;
  hasRoadData: boolean;
  startLabel: string;
  endLabel: string;
  primaryDiary: DiaryEntry;
  segments: SegmentRankItem[];
}

interface ModalCopy {
  title: string;
  subtitle: string;
  closeLabel: string;
  totalCumulative: string;
  topDayLabel: string;
  topSegmentLabel: string;
  tabDaily: string;
  tabSegments: string;
  tabCumulative: string;
  calculatingRoad: string;
  roadBadge: string;
  roadFirstOptionBadge: string;
  straightBadge: string;
  segmentsUnit: string;
  viewDiary: string;
  viewMap: string;
  emptyTitle: string;
  emptyDesc: string;
  rankUnit: string;
  dayUnit: string;
  dailyDistanceLabel: string;
  cumulativeDistanceLabel: string;
  sortOldestFirst: string;
  sortNewestFirst: string;
  recalcBtn: string;
  recalcRunningBtn: string;
  recalcProgressText: string;
  recalcStatusAllRoad: string;
  recalcStatusMixed: string;
  recalcDoneAllRoad: string;
  recalcDoneMixed: string;
  recalcOfflineError: string;
  recalcLocationBasis: string;
  noDataDash: string;
  expandLegs: string;
  collapseLegs: string;
}

const MODAL_COPY: Record<SupportedLanguage, ModalCopy> = {
  ko: {
    title: '거리 측정',
    subtitle: '일자별 누적 거리, 하루 최다 이동 및 구간별 최장 거리를 확인합니다.',
    closeLabel: '닫기',
    totalCumulative: '누적 이동 거리',
    topDayLabel: '하루 최다 이동 (#1)',
    topSegmentLabel: '구간 최장 거리 (#1)',
    tabDaily: '하루 최다 순',
    tabSegments: '구간 최장 순',
    tabCumulative: '일자별 누적',
    calculatingRoad: '도로 거리 계산 중',
    roadBadge: '실제 도로',
    roadFirstOptionBadge: '실제 도로 (1순위)',
    straightBadge: '직선 거리',
    segmentsUnit: '개 구간',
    viewDiary: '일기',
    viewMap: '지도',
    emptyTitle: '비교할 이동 구간이 아직 부족합니다',
    emptyDesc: '위치 좌표가 포함된 여행 일기가 2개 이상 기록되면 일별·구간별·일자별 누적 거리 목록이 표시됩니다.',
    rankUnit: '위',
    dayUnit: '일차',
    dailyDistanceLabel: '당일',
    cumulativeDistanceLabel: '누적',
    sortOldestFirst: '첫날 → 최근순',
    sortNewestFirst: '최근 → 첫날순',
    recalcBtn: '실도로 재계산',
    recalcRunningBtn: '재계산 중...',
    recalcProgressText: '실도로 거리 재계산 중 ({done}/{total}) · 최적 1순위 경로 적용',
    recalcStatusAllRoad: '실도로 {road}/{total}개 구간 반영 · 복수 최적 경로 시 1순위 도로 적용',
    recalcStatusMixed: '실도로 {road}/{total}구간 · 직선 {straight}구간 (복수 최적 경로 시 1순위 적용)',
    recalcDoneAllRoad: '재계산 완료 · 전체 {total}개 구간 실도로(최적 1순위) 반영됨',
    recalcDoneMixed: '재계산 완료 · 실도로 {road}개 / 직선(도로미연결) {straight}개',
    recalcOfflineError: '오프라인 상태에서는 실도로 경로를 재계산할 수 없습니다.',
    recalcLocationBasis: '일기를 적은 위치 기준',
    noDataDash: '-',
    expandLegs: '세부 구간 보기',
    collapseLegs: '접기',
  },
  en: {
    title: 'Distance Analytics',
    subtitle: 'Ranked days, longest segments, and day-by-day cumulative distance.',
    closeLabel: 'Close',
    totalCumulative: 'Cumulative Distance',
    topDayLabel: 'Top Day (#1)',
    topSegmentLabel: 'Longest Segment (#1)',
    tabDaily: 'Top Days',
    tabSegments: 'Longest Legs',
    tabCumulative: 'By Date',
    calculatingRoad: 'Calculating road routes',
    roadBadge: 'Road',
    roadFirstOptionBadge: 'Road (1st route)',
    straightBadge: 'Straight',
    segmentsUnit: 'segments',
    viewDiary: 'Diary',
    viewMap: 'Map',
    emptyTitle: 'Not enough travel segments yet',
    emptyDesc: 'Record at least 2 diary entries with GPS coordinates to view distance rankings and daily cumulative totals.',
    rankUnit: '',
    dayUnit: 'Day ',
    dailyDistanceLabel: 'Day',
    cumulativeDistanceLabel: 'Total',
    sortOldestFirst: 'Oldest → Newest',
    sortNewestFirst: 'Newest → Oldest',
    recalcBtn: 'Recalc Roads',
    recalcRunningBtn: 'Calculating...',
    recalcProgressText: 'Recalculating road routes ({done}/{total}) · 1st optimal route',
    recalcStatusAllRoad: '{road}/{total} road segments · 1st optimal route applied',
    recalcStatusMixed: 'Road {road}/{total} · Straight {straight} (1st optimal route)',
    recalcDoneAllRoad: 'Recalculated · All {total} segments using 1st optimal road route',
    recalcDoneMixed: 'Recalculated · {road} road / {straight} straight (no road link)',
    recalcOfflineError: 'Cannot recalculate road routes while offline.',
    recalcLocationBasis: 'Based on diary locations',
    noDataDash: '-',
    expandLegs: 'Show legs',
    collapseLegs: 'Hide',
  },
  ja: {
    title: '距離測定',
    subtitle: '1日の最大移動、区間最長距離、日付別累計距離を確認できます。',
    closeLabel: '閉じる',
    totalCumulative: '累計移動距離',
    topDayLabel: '1日最大移動 (#1)',
    topSegmentLabel: '最長区間 (#1)',
    tabDaily: '日別最大順',
    tabSegments: '区間最長順',
    tabCumulative: '日付別累計',
    calculatingRoad: '道路距離を計算中',
    roadBadge: '実道路',
    roadFirstOptionBadge: '実道路 (第1案)',
    straightBadge: '直線',
    segmentsUnit: '区間',
    viewDiary: '日記',
    viewMap: '地図',
    emptyTitle: '比較できる移動区間がまだありません',
    emptyDesc: '位置情報付きの日記が2件以上記録されるとランキングと日付別累計距離が表示されます。',
    rankUnit: '位',
    dayUnit: '日目',
    dailyDistanceLabel: '当日',
    cumulativeDistanceLabel: '累計',
    sortOldestFirst: '最初 → 最新順',
    sortNewestFirst: '最新 → 最初順',
    recalcBtn: '実道路再計算',
    recalcRunningBtn: '計算中...',
    recalcProgressText: '実道路距離を再計算中 ({done}/{total}) · 第1最適ルート基準',
    recalcStatusAllRoad: '実道路 {road}/{total}区間反映 · 第1最適ルート適用',
    recalcStatusMixed: '実道路 {road}/{total}区間 · 直線 {straight}区間 (第1最適ルート)',
    recalcDoneAllRoad: '再計算完了 · 全{total}区間を実道路(第1最適ルート)で更新',
    recalcDoneMixed: '再計算完了 · 実道路 {road}件 / 直線 {straight}件',
    recalcOfflineError: 'オフライン中は実道路の再計算ができません。',
    recalcLocationBasis: '日記の位置基準',
    noDataDash: '-',
    expandLegs: '詳細区間',
    collapseLegs: '閉じる',
  },
  vi: {
    title: 'Đo khoảng cách',
    subtitle: 'Xem ngày đi nhiều nhất, chặng dài nhất và lũy kế theo từng ngày.',
    closeLabel: 'Đóng',
    totalCumulative: 'Tổng quãng đường',
    topDayLabel: 'Ngày dài nhất (#1)',
    topSegmentLabel: 'Chặng dài nhất (#1)',
    tabDaily: 'Ngày xa nhất',
    tabSegments: 'Chặng xa nhất',
    tabCumulative: 'Lũy kế ngày',
    calculatingRoad: 'Đang tính đường bộ',
    roadBadge: 'Đường bộ',
    roadFirstOptionBadge: 'Đường bộ (tuyến 1)',
    straightBadge: 'Đường chim bay',
    segmentsUnit: 'chặng',
    viewDiary: 'Nhật ký',
    viewMap: 'Bản đồ',
    emptyTitle: 'Chưa đủ chặng di chuyển để xếp hạng',
    emptyDesc: 'Cần ít nhất 2 nhật ký có tọa độ vị trí để xem xếp hạng và danh sách lũy kế theo ngày.',
    rankUnit: '',
    dayUnit: 'Ngày ',
    dailyDistanceLabel: 'Trong ngày',
    cumulativeDistanceLabel: 'Lũy kế',
    sortOldestFirst: 'Cũ → Mới nhất',
    sortNewestFirst: 'Mới → Cũ nhất',
    recalcBtn: 'Tính lại đường bộ',
    recalcRunningBtn: 'Đang tính...',
    recalcProgressText: 'Đang tính lại đường bộ ({done}/{total}) · chọn tuyến tối ưu đầu tiên',
    recalcStatusAllRoad: 'Đã áp dụng đường bộ {road}/{total} chặng (tuyến tối ưu 1)',
    recalcStatusMixed: 'Đường bộ {road}/{total} · Đường thẳng {straight} (tuyến tối ưu 1)',
    recalcDoneAllRoad: 'Hoàn tất · Cả {total} chặng đã dùng khoảng cách đường bộ',
    recalcDoneMixed: 'Hoàn tất · {road} chặng đường bộ / {straight} đường thẳng',
    recalcOfflineError: 'Không thể tính lại đường bộ khi ngoại tuyến.',
    recalcLocationBasis: 'Theo vị trí viết nhật ký',
    noDataDash: '-',
    expandLegs: 'Xem chặng',
    collapseLegs: 'Thu gọn',
  },
  es: {
    title: 'Medición de distancia',
    subtitle: 'Días récord, tramos más largos y distancia acumulada por fecha.',
    closeLabel: 'Cerrar',
    totalCumulative: 'Distancia acumulada',
    topDayLabel: 'Día récord (#1)',
    topSegmentLabel: 'Tramo más largo (#1)',
    tabDaily: 'Días récord',
    tabSegments: 'Tramos largos',
    tabCumulative: 'Acum. diario',
    calculatingRoad: 'Calculando rutas por carretera',
    roadBadge: 'Carretera',
    roadFirstOptionBadge: 'Carretera (1ª ruta)',
    straightBadge: 'Línea recta',
    segmentsUnit: 'tramos',
    viewDiary: 'Diario',
    viewMap: 'Mapa',
    emptyTitle: 'Aún no hay suficientes tramos de viaje',
    emptyDesc: 'Registra al menos 2 entradas con coordenadas para ver la clasificación y el acumulado diario.',
    rankUnit: 'º',
    dayUnit: 'Día ',
    dailyDistanceLabel: 'Día',
    cumulativeDistanceLabel: 'Acum.',
    sortOldestFirst: 'Antiguo → Reciente',
    sortNewestFirst: 'Reciente → Antiguo',
    recalcBtn: 'Recalcular rutas',
    recalcRunningBtn: 'Calculando...',
    recalcProgressText: 'Recalculando carreteras ({done}/{total}) · 1ª ruta óptima',
    recalcStatusAllRoad: '{road}/{total} tramos por carretera · 1ª ruta óptima',
    recalcStatusMixed: 'Carretera {road}/{total} · Recta {straight} (1ª ruta óptima)',
    recalcDoneAllRoad: 'Recálculo listo · Todos los {total} tramos en carretera real',
    recalcDoneMixed: 'Recálculo listo · {road} carretera / {straight} línea recta',
    recalcOfflineError: 'No se pueden recalcular rutas sin conexión.',
    recalcLocationBasis: 'Según ubicación del diario',
    noDataDash: '-',
    expandLegs: 'Ver tramos',
    collapseLegs: 'Ocultar',
  },
  th: {
    title: 'วิเคราะห์ระยะทาง',
    subtitle: 'ดูวันที่เดินทางไกลที่สุด ช่วงทางที่ยาวที่สุด และระยะทางสะสมรายวัน',
    closeLabel: 'ปิด',
    totalCumulative: 'ระยะทางสะสมรวม',
    topDayLabel: 'วันที่ไกลสุด (#1)',
    topSegmentLabel: 'ช่วงยาวสุด (#1)',
    tabDaily: 'วันที่ไกลสุด',
    tabSegments: 'ช่วงที่ยาวสุด',
    tabCumulative: 'สะสมรายวัน',
    calculatingRoad: 'กำลังคำนวณระยะทางถนน',
    roadBadge: 'ถนนจริง',
    roadFirstOptionBadge: 'ถนนจริง (เส้นทางที่ 1)',
    straightBadge: 'เส้นตรง',
    segmentsUnit: 'ช่วง',
    viewDiary: 'บันทึก',
    viewMap: 'แผนที่',
    emptyTitle: 'ยังไม่มีช่วงการเดินทางเพียงพอสำหรับการเปรียบเทียบ',
    emptyDesc: 'บันทึกการเดินทางที่มีพิกัด GPS อย่างน้อย 2 รายการเพื่อดูอันดับและระยะทางสะสมรายวัน',
    rankUnit: '',
    dayUnit: 'วันที่ ',
    dailyDistanceLabel: 'วันนั้น',
    cumulativeDistanceLabel: 'สะสม',
    sortOldestFirst: 'วันแรก → ล่าสุด',
    sortNewestFirst: 'ล่าสุด → วันแรก',
    recalcBtn: 'คำนวณถนนใหม่',
    recalcRunningBtn: 'กำลังคำนวณ...',
    recalcProgressText: 'กำลังคำนวณระยะทางถนนใหม่ ({done}/{total}) · ใช้เส้นทางที่ 1',
    recalcStatusAllRoad: 'ใช้ถนนจริง {road}/{total} ช่วง · เส้นทางที่เหมาะสมที่สุด',
    recalcStatusMixed: 'ถนนจริง {road}/{total} ช่วง · เส้นตรง {straight} ช่วง',
    recalcDoneAllRoad: 'คำนวณเสร็จสิ้น · ใช้ถนนจริงครบทั้ง {total} ช่วง',
    recalcDoneMixed: 'คำนวณเสร็จสิ้น · ถนนจริง {road} / เส้นตรง {straight} ช่วง',
    recalcOfflineError: 'ไม่สามารถคำนวณเส้นทางถนนใหม่ขณะออฟไลน์ได้',
    recalcLocationBasis: 'อ้างอิงตามตำแหน่งที่บันทึก',
    noDataDash: '-',
    expandLegs: 'ดูช่วงย่อย',
    collapseLegs: 'ซ่อน',
  },
};

function getDisplayLocationName(diary: DiaryEntry): string {
  const title = (diary.title || '').trim();
  const region = (diary.location?.region || '').trim();
  if (title) return title;
  if (region && region !== '알 수 없음') return region;
  return diary.location?.address || diary.date;
}

export const DistanceAnalyticsModal: React.FC<DistanceAnalyticsModalProps> = ({
  isOpen,
  onClose,
  diaries,
  categories = [],
  filterMode = 'category',
  selectedCategoryIds = [],
  onSelectDiary,
  onViewOnMap,
}) => {
  const { language } = useLanguage();
  const translationVersion = useTranslationVersion();
  const copy = MODAL_COPY[language] || MODAL_COPY.ko;

  const isMultiOrPeriodBlocked =
    filterMode === 'period' || selectedCategoryIds.length > 1;

  const effectiveDiaries = useMemo(() => {
    if (isMultiOrPeriodBlocked) return [];
    if (filterMode === 'category' && selectedCategoryIds.length === 1) {
      const targetId = selectedCategoryIds[0];
      return diaries.filter((d) => d.categoryId === targetId);
    }
    return diaries;
  }, [diaries, filterMode, selectedCategoryIds, isMultiOrPeriodBlocked]);

  const effectiveCategories = useMemo(() => {
    if (filterMode === 'category' && selectedCategoryIds.length === 1) {
      const match = categories.filter((c) => c.id === selectedCategoryIds[0]);
      if (match.length > 0) return match;
    }
    return categories;
  }, [categories, filterMode, selectedCategoryIds]);

  const [activeTab, setActiveTab] = useState<'cumulative' | 'daily' | 'segments'>('cumulative');
  const [cumulativeOrder, setCumulativeOrder] = useState<'asc' | 'desc'>('desc');
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const hasAutoRetriedStraightRef = useRef(false);

  const {
    version: roadVersion,
    isCalculatingRoadDistances,
    cumulativeDistanceKm,
    getSegmentDistance,
  } = useRoadDistances(effectiveDiaries);

  useEffect(() => {
    if (!isOpen) {
      hasAutoRetriedStraightRef.current = false;
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const {
    dailyRankings,
    segmentRankings,
    dailyCumulativeList,
    straightSegmentsCount,
    dayOneBaseDate,
  } = useMemo(() => {
    const localized = effectiveDiaries.map((d) => getLocalizedDiary(d, language));
    const sorted = sortDiariesChronological(localized);
    const chain = getDistanceDiariesChain(sorted);

    const segments: SegmentRankItem[] = [];
    const dayMap = new Map<
      string,
      {
        date: string;
        rawKm: number;
        hasRoadData: boolean;
        segments: SegmentRankItem[];
        startLabel: string;
        endLabel: string;
        longestSegmentKm: number;
        primaryDiary: DiaryEntry;
      }
    >();

    for (let i = 1; i < chain.length; i++) {
      const fromDiary = chain[i - 1];
      const toDiary = chain[i];
      const { km, isRoad, routeOptionsCount } = getSegmentDistance(fromDiary.location, toDiary.location);
      const roundedKm = Math.round(km * 10) / 10;
      if (roundedKm <= 0) continue;

      const fromLabel = getDisplayLocationName(fromDiary);
      const toLabel = getDisplayLocationName(toDiary);
      const fromRegion = fromDiary.location?.region || '';
      const toRegion = toDiary.location?.region || '';
      const segDate = toDiary.date || fromDiary.date || '';
      const fromTime = (fromDiary.time || '').slice(0, 5);
      const toTime = (toDiary.time || '').slice(0, 5);
      const timeRange =
        fromDiary.date === toDiary.date && fromTime && toTime
          ? `${fromTime} → ${toTime}`
          : toTime || fromTime || segDate;

      const segItem: SegmentRankItem = {
        id: `${fromDiary.id}__${toDiary.id}`,
        fromDiary,
        toDiary,
        fromLabel,
        toLabel,
        fromRegion,
        toRegion,
        distanceKm: roundedKm,
        isRoad,
        routeOptionsCount,
        date: segDate,
        timeRange,
      };
      segments.push(segItem);

      const existing = dayMap.get(segDate);
      if (!existing) {
        dayMap.set(segDate, {
          date: segDate,
          rawKm: km,
          hasRoadData: isRoad,
          segments: [segItem],
          startLabel: fromLabel,
          endLabel: toLabel,
          longestSegmentKm: roundedKm,
          primaryDiary: toDiary,
        });
      } else {
        existing.rawKm += km;
        existing.hasRoadData = existing.hasRoadData || isRoad;
        existing.segments.push(segItem);
        existing.endLabel = toLabel;
        if (roundedKm >= existing.longestSegmentKm) {
          existing.longestSegmentKm = roundedKm;
          existing.primaryDiary = toDiary;
        }
      }
    }

    const parseDateKeyUtcMs = (dateStr: string): number | null => {
      const m = (dateStr || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (!m) return null;
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
      return Date.UTC(year, month - 1, day);
    };

    // Use the earliest blog category tripDate as Day 1; fall back to earliest diary date if none exist
    let categoryBaseMs: number | null = null;
    let categoryBaseDateStr: string | null = null;
    for (const cat of effectiveCategories) {
      const ms = parseDateKeyUtcMs(cat.tripDate || '');
      if (ms !== null && (categoryBaseMs === null || ms < categoryBaseMs)) {
        categoryBaseMs = ms;
        categoryBaseDateStr = (cat.tripDate || '').trim().slice(0, 10);
      }
    }

    let diaryBaseMs: number | null = null;
    let diaryBaseDateStr: string | null = null;
    for (const d of sorted) {
      const ms = parseDateKeyUtcMs(d.date || '');
      if (ms !== null && (diaryBaseMs === null || ms < diaryBaseMs)) {
        diaryBaseMs = ms;
        diaryBaseDateStr = (d.date || '').trim().slice(0, 10);
      }
    }

    const baseDateMs = categoryBaseMs !== null ? categoryBaseMs : diaryBaseMs;
    const dayOneBaseDate = categoryBaseDateStr || diaryBaseDateStr;

    const chronologicalDays = Array.from(dayMap.values())
      .filter((item) => Math.round(item.rawKm * 10) / 10 > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    let runningRawKm = 0;
    const cumulativeItems: DailyRankItem[] = chronologicalDays.map((item, idx) => {
      runningRawKm += item.rawKm;
      const itemDateMs = parseDateKeyUtcMs(item.date);
      let dayNumber = idx + 1;
      if (baseDateMs !== null && itemDateMs !== null) {
        const diffDays = Math.round((itemDateMs - baseDateMs) / 86_400_000);
        dayNumber = diffDays >= 0 ? diffDays + 1 : diffDays;
      }
      return {
        date: item.date,
        distanceKm: Math.round(item.rawKm * 10) / 10,
        cumulativeKm: Math.round(runningRawKm * 10) / 10,
        dayNumber,
        segmentCount: item.segments.length,
        hasRoadData: item.hasRoadData,
        startLabel: item.startLabel,
        endLabel: item.endLabel,
        primaryDiary: item.primaryDiary,
        segments: item.segments,
      };
    });

    const dailyList: DailyRankItem[] = [...cumulativeItems].sort((a, b) => {
      if (b.distanceKm !== a.distanceKm) return b.distanceKm - a.distanceKm;
      return b.date.localeCompare(a.date);
    });

    const segmentList = [...segments].sort((a, b) => {
      if (b.distanceKm !== a.distanceKm) return b.distanceKm - a.distanceKm;
      return (b.date || '').localeCompare(a.date || '');
    });

    const roadCount = segments.filter((s) => s.isRoad).length;
    const straightCount = segments.length - roadCount;

    return {
      dailyRankings: dailyList,
      segmentRankings: segmentList,
      dailyCumulativeList: cumulativeItems,
      straightSegmentsCount: straightCount,
      dayOneBaseDate,
    };
  }, [effectiveDiaries, effectiveCategories, language, translationVersion, roadVersion, getSegmentDistance]);

  useEffect(() => {
    if (!isOpen || isMultiOrPeriodBlocked || hasAutoRetriedStraightRef.current) return;
    if (straightSegmentsCount > 0 && !isCalculatingRoadDistances) {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        hasAutoRetriedStraightRef.current = true;
        recalculateRoadDistancesForDiaries(effectiveDiaries, { onlyStraightSegments: true }).catch(() => {});
      }
    }
  }, [isOpen, isMultiOrPeriodBlocked, straightSegmentsCount, isCalculatingRoadDistances, effectiveDiaries]);

  if (!isOpen) return null;

  const maxDailyKm = dailyRankings[0]?.distanceKm || 1;
  const maxSegmentKm = segmentRankings[0]?.distanceKm || 1;
  const maxCumulativeKm =
    dailyCumulativeList[dailyCumulativeList.length - 1]?.cumulativeKm || cumulativeDistanceKm || 1;
  const orderedCumulativeList =
    cumulativeOrder === 'desc' ? [...dailyCumulativeList].reverse() : dailyCumulativeList;
  const topDay = dailyRankings[0] || null;
  const topSegment = segmentRankings[0] || null;

  const formatRank = (index: number) => {
    const rank = index + 1;
    return copy.rankUnit ? `${rank}${copy.rankUnit}` : `#${rank}`;
  };

  const formatDayLabel = (dayNumber: number) => {
    if (dayNumber < 0) {
      return `D${dayNumber}`;
    }
    if (copy.dayUnit.endsWith(' ')) {
      return `${copy.dayUnit}${dayNumber}`;
    }
    return `${dayNumber}${copy.dayUnit}`;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-black/70 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="distance-analytics-title"
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 shadow-2xl overflow-hidden text-stone-900 dark:text-stone-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-stone-900 text-white px-4 py-3.5 sm:px-5 flex items-center justify-between gap-3 shrink-0 border-b border-stone-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/35 flex items-center justify-center text-amber-400 shrink-0">
              <Route className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2
                id="distance-analytics-title"
                className="text-base font-bold text-white truncate flex items-center gap-2"
              >
                <span>{copy.title}</span>
                {isCalculatingRoadDistances && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span className="hidden sm:inline">{copy.calculatingRoad}</span>
                  </span>
                )}
              </h2>
              <p className="text-[11px] text-stone-400 truncate">{copy.subtitle}</p>
            </div>
          </div>

          <button
            id="btn-close-distance-analytics"
            type="button"
            onClick={onClose}
            aria-label={copy.closeLabel}
            className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-stone-400 hover:text-white hover:bg-stone-800 transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {isMultiOrPeriodBlocked ? (
          <div className="p-8 sm:p-10 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
              <Calendar className="w-6 h-6" />
            </div>
            <div className="space-y-1.5 max-w-md mx-auto">
              <h3 className="text-base font-bold text-stone-900 dark:text-stone-100">
                거리 측정을 할 수 없습니다
              </h3>
              <p className="text-xs sm:text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                {filterMode === 'period' && selectedCategoryIds.length > 1
                  ? '기간 선택 및 분류 다중 선택 상태에서는 거리 측정을 할 수 없습니다. 블로그 분류를 1개만 선택하거나 기간 선택을 해제해 주세요.'
                  : filterMode === 'period'
                    ? '기간 선택(다중 기간) 상태에서는 거리 측정을 할 수 없습니다. 블로그 분류를 1개만 선택하거나 전체 보기로 전환해 주세요.'
                    : '분류가 다중 선택된 경우 거리 측정을 할 수 없습니다. 블로그 분류를 1개만 선택해 주세요.'}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl bg-stone-900 dark:bg-amber-600 hover:bg-stone-700 dark:hover:bg-amber-500 text-white text-xs font-bold transition cursor-pointer"
            >
              {copy.closeLabel}
            </button>
          </div>
        ) : (
        <>
        {/* Summary KPI Strip */}
        <div className="grid grid-cols-3 gap-2 px-3.5 py-3 sm:px-5 bg-stone-50 dark:bg-stone-950/60 border-b border-stone-200 dark:border-stone-800 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('cumulative')}
            className="p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 hover:border-amber-400 dark:hover:border-amber-500/60 transition text-left min-w-0 cursor-pointer"
          >
            <div className="text-[11px] text-stone-500 dark:text-stone-400 font-medium truncate">{copy.totalCumulative}</div>
            <div className="mt-0.5 text-base sm:text-lg font-extrabold text-stone-900 dark:text-stone-100 font-mono tabular-nums truncate">
              {cumulativeDistanceKm.toLocaleString()} <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">km</span>
            </div>
            {dailyCumulativeList.length > 0 && (
              <div className="text-[10px] text-stone-500 dark:text-stone-400 font-mono truncate">
                {dailyCumulativeList[0]?.date} ~ {dailyCumulativeList[dailyCumulativeList.length - 1]?.date}
              </div>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('daily')}
            className="p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 hover:border-amber-400 dark:hover:border-amber-500/60 transition text-left min-w-0 cursor-pointer"
          >
            <div className="text-[11px] text-stone-500 dark:text-stone-400 font-medium truncate flex items-center gap-1">
              <Trophy className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="truncate">{copy.topDayLabel}</span>
            </div>
            <div className="mt-0.5 text-base sm:text-lg font-extrabold text-stone-900 dark:text-stone-100 font-mono tabular-nums truncate">
              {topDay ? (
                <>
                  {topDay.distanceKm.toLocaleString()}{' '}
                  <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">km</span>
                </>
              ) : (
                copy.noDataDash
              )}
            </div>
            {topDay && (
              <div className="text-[10px] text-stone-500 dark:text-stone-400 font-mono truncate">{topDay.date}</div>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('segments')}
            className="p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 hover:border-amber-400 dark:hover:border-amber-500/60 transition text-left min-w-0 cursor-pointer"
          >
            <div className="text-[11px] text-stone-500 dark:text-stone-400 font-medium truncate flex items-center gap-1">
              <Compass className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="truncate">{copy.topSegmentLabel}</span>
            </div>
            <div className="mt-0.5 text-base sm:text-lg font-extrabold text-stone-900 dark:text-stone-100 font-mono tabular-nums truncate">
              {topSegment ? (
                <>
                  {topSegment.distanceKm.toLocaleString()}{' '}
                  <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">km</span>
                </>
              ) : (
                copy.noDataDash
              )}
            </div>
            {topSegment && (
              <div className="text-[10px] text-stone-500 dark:text-stone-400 truncate">
                {topSegment.fromLabel} → {topSegment.toLabel}
              </div>
            )}
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div className="px-3.5 pt-3 pb-2 sm:px-5 bg-white dark:bg-stone-900 border-b border-stone-200 dark:border-stone-800 shrink-0">
          <div className="grid grid-cols-3 gap-1 p-1 bg-stone-100 dark:bg-stone-950 rounded-xl border border-stone-200 dark:border-stone-800">
            <button
              id="tab-distance-cumulative"
              type="button"
              onClick={() => setActiveTab('cumulative')}
              className={`min-h-[42px] px-1.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-xs font-bold transition whitespace-nowrap flex items-center justify-center gap-1 cursor-pointer ${
                activeTab === 'cumulative'
                  ? 'bg-stone-900 dark:bg-amber-600 text-white shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
              }`}
            >
              <ListOrdered className="hidden sm:inline w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{copy.tabCumulative}</span>
              <span
                className={`text-[10px] sm:text-[11px] font-mono tabular-nums ${
                  activeTab === 'cumulative' ? 'text-sky-300 dark:text-sky-100' : 'text-stone-400 dark:text-stone-500'
                }`}
              >
                ({dailyCumulativeList.length})
              </span>
            </button>

            <button
              id="tab-distance-daily"
              type="button"
              onClick={() => setActiveTab('daily')}
              className={`min-h-[42px] px-1.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-xs font-bold transition whitespace-nowrap flex items-center justify-center gap-1 cursor-pointer ${
                activeTab === 'daily'
                  ? 'bg-stone-900 dark:bg-amber-600 text-white shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
              }`}
            >
              <Calendar className="hidden sm:inline w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{copy.tabDaily}</span>
              <span
                className={`text-[10px] sm:text-[11px] font-mono tabular-nums ${
                  activeTab === 'daily' ? 'text-amber-300 dark:text-amber-100' : 'text-stone-400 dark:text-stone-500'
                }`}
              >
                ({dailyRankings.length})
              </span>
            </button>

            <button
              id="tab-distance-segments"
              type="button"
              onClick={() => setActiveTab('segments')}
              className={`min-h-[42px] px-1.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-xs font-bold transition whitespace-nowrap flex items-center justify-center gap-1 cursor-pointer ${
                activeTab === 'segments'
                  ? 'bg-stone-900 dark:bg-amber-600 text-white shadow-xs'
                  : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
              }`}
            >
              <Route className="hidden sm:inline w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{copy.tabSegments}</span>
              <span
                className={`text-[10px] sm:text-[11px] font-mono tabular-nums ${
                  activeTab === 'segments' ? 'text-amber-300 dark:text-amber-100' : 'text-stone-400 dark:text-stone-500'
                }`}
              >
                ({segmentRankings.length})
              </span>
            </button>
          </div>
        </div>

        {/* Scrollable Rankings Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-5 space-y-2.5 bg-white dark:bg-stone-900">
          {segmentRankings.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-2">
              <div className="w-11 h-11 rounded-2xl bg-stone-100 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 text-stone-400 dark:text-stone-500 flex items-center justify-center mx-auto">
                <MapPin className="w-5 h-5" />
              </div>
              <p className="text-sm font-bold text-stone-800 dark:text-stone-200">{copy.emptyTitle}</p>
              <p className="text-xs text-stone-500 dark:text-stone-400 max-w-sm mx-auto leading-relaxed">{copy.emptyDesc}</p>
            </div>
          ) : activeTab === 'daily' ? (
            dailyRankings.map((day, index) => {
              const ratio = Math.max(4, Math.round((day.distanceKm / maxDailyKm) * 100));
              const isExpanded = expandedDate === day.date;
              const isTopThree = index < 3;

              return (
                <div
                  key={day.date}
                  className="rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-950/60 hover:border-stone-300 dark:hover:border-stone-700 transition overflow-hidden"
                >
                  <div className="p-3 sm:p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span
                          className={`min-w-[34px] h-8 px-1.5 rounded-lg flex items-center justify-center text-xs font-extrabold font-mono tabular-nums shrink-0 ${
                            index === 0
                              ? 'bg-amber-600 text-white'
                              : isTopThree
                                ? 'bg-stone-800 dark:bg-stone-700 text-amber-300'
                                : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300'
                          }`}
                        >
                          {formatRank(index)}
                        </span>

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-stone-900 dark:text-stone-100 font-mono tabular-nums">
                              {day.date}
                            </span>
                            <span className="text-xs text-stone-500 dark:text-stone-400">
                              {day.segmentCount} {copy.segmentsUnit} ·{' '}
                              {day.hasRoadData ? copy.roadBadge : copy.straightBadge}
                            </span>
                          </div>
                          <p className="text-xs text-stone-600 dark:text-stone-400 mt-0.5 truncate">
                            {day.startLabel} → {day.endLabel}
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-base sm:text-lg font-extrabold text-stone-900 dark:text-stone-100 font-mono tabular-nums">
                          {day.distanceKm.toLocaleString()}{' '}
                          <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">km</span>
                        </div>
                      </div>
                    </div>

                    {/* Relative Distance Bar */}
                    <div className="h-1.5 w-full rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-200 ${
                          index === 0 ? 'bg-amber-600' : 'bg-stone-700 dark:bg-stone-500'
                        }`}
                        style={{ width: `${ratio}%` }}
                      />
                    </div>

                    {/* Row Actions */}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setExpandedDate(isExpanded ? null : day.date)}
                        className="min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-semibold text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition flex items-center gap-1 cursor-pointer"
                      >
                        <ChevronRight
                          className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                        />
                        <span>{isExpanded ? copy.collapseLegs : copy.expandLegs}</span>
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onSelectDiary(day.primaryDiary);
                          }}
                          className="min-h-[36px] px-3 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200 text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                        >
                          {copy.viewDiary}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onViewOnMap(day.primaryDiary);
                          }}
                          className="min-h-[36px] px-3 py-1 rounded-lg bg-stone-900 dark:bg-stone-700 hover:bg-amber-600 dark:hover:bg-amber-600 text-white text-xs font-semibold transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <MapIcon className="w-3.5 h-3.5 shrink-0" />
                          <span>{copy.viewMap}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Expanded Daily Legs */}
                  {isExpanded && (
                    <div className="px-3.5 py-2.5 bg-stone-50 dark:bg-stone-900/80 border-t border-stone-200 dark:border-stone-800 space-y-1.5">
                      {day.segments.map((seg, legIdx) => (
                        <button
                          key={seg.id}
                          type="button"
                          onClick={() => {
                            onClose();
                            onSelectDiary(seg.toDiary);
                          }}
                          className="w-full flex items-center justify-between gap-2 py-1.5 px-2 rounded-lg hover:bg-white dark:hover:bg-stone-800 border border-transparent hover:border-stone-200 dark:hover:border-stone-700 text-left transition cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-stone-800 dark:text-stone-200 truncate">
                              {legIdx + 1}. {seg.fromLabel} → {seg.toLabel}
                            </div>
                            <div className="text-[11px] text-stone-500 dark:text-stone-400 truncate">
                              {seg.timeRange} · {seg.isRoad ? copy.roadBadge : copy.straightBadge}
                            </div>
                          </div>
                          <span className="text-xs font-bold text-stone-900 dark:text-stone-100 font-mono tabular-nums shrink-0">
                            {seg.distanceKm.toLocaleString()} km
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          ) : activeTab === 'segments' ? (
            segmentRankings.map((seg, index) => {
              const ratio = Math.max(4, Math.round((seg.distanceKm / maxSegmentKm) * 100));
              const isTopThree = index < 3;

              return (
                <div
                  key={seg.id}
                  className="p-3 sm:p-3.5 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-950/60 hover:border-stone-300 dark:hover:border-stone-700 transition space-y-2"
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className={`min-w-[34px] h-8 px-1.5 rounded-lg flex items-center justify-center text-xs font-extrabold font-mono tabular-nums shrink-0 ${
                          index === 0
                            ? 'bg-emerald-600 text-white'
                            : isTopThree
                              ? 'bg-stone-800 dark:bg-stone-700 text-emerald-300'
                              : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300'
                        }`}
                      >
                        {formatRank(index)}
                      </span>

                      <div className="min-w-0">
                        <div className="text-sm font-bold text-stone-900 dark:text-stone-100 leading-snug break-words">
                          {seg.fromLabel} <span className="text-amber-600 dark:text-amber-400">→</span> {seg.toLabel}
                        </div>
                        <div className="text-xs text-stone-500 dark:text-stone-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono tabular-nums">{seg.date}</span>
                          {seg.timeRange && seg.timeRange !== seg.date && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{seg.timeRange}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>
                            {seg.isRoad
                              ? (seg.routeOptionsCount || 0) > 1
                                ? copy.roadFirstOptionBadge
                                : copy.roadBadge
                              : copy.straightBadge}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-base sm:text-lg font-extrabold text-stone-900 dark:text-stone-100 font-mono tabular-nums">
                        {seg.distanceKm.toLocaleString()}{' '}
                        <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">km</span>
                      </div>
                    </div>
                  </div>

                  {/* Relative Distance Bar */}
                  <div className="h-1.5 w-full rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        index === 0 ? 'bg-emerald-600' : 'bg-stone-700 dark:bg-stone-500'
                      }`}
                      style={{ width: `${ratio}%` }}
                    />
                  </div>

                  {/* Segment Actions */}
                  <div className="flex items-center justify-end gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onSelectDiary(seg.fromDiary);
                      }}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-700 dark:text-stone-300 text-xs font-semibold transition cursor-pointer truncate max-w-[130px]"
                      title={seg.fromLabel}
                    >
                      {copy.viewDiary} (1)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onSelectDiary(seg.toDiary);
                      }}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200 text-xs font-semibold transition cursor-pointer truncate max-w-[130px]"
                      title={seg.toLabel}
                    >
                      {copy.viewDiary} (2)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onViewOnMap(seg.toDiary);
                      }}
                      className="min-h-[36px] px-3 py-1 rounded-lg bg-stone-900 dark:bg-stone-700 hover:bg-amber-600 dark:hover:bg-amber-600 text-white text-xs font-semibold transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <MapIcon className="w-3.5 h-3.5 shrink-0" />
                      <span>{copy.viewMap}</span>
                    </button>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 pb-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-stone-400 font-medium min-w-0">
                  <span>
                    {dailyCumulativeList.length > 0
                      ? `${dailyCumulativeList[0]?.date} ~ ${dailyCumulativeList[dailyCumulativeList.length - 1]?.date}`
                      : ''}
                  </span>
                  {dayOneBaseDate && (
                    <span className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                      (1일차: {dayOneBaseDate})
                    </span>
                  )}
                </div>
                <button
                  id="btn-toggle-cumulative-order"
                  type="button"
                  onClick={() =>
                    setCumulativeOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))
                  }
                  className="min-h-[36px] px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-700 dark:text-stone-200 text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {cumulativeOrder === 'asc'
                      ? copy.sortOldestFirst
                      : copy.sortNewestFirst}
                  </span>
                </button>
              </div>

              {orderedCumulativeList.map((day) => {
                const ratio = Math.max(
                  4,
                  Math.round((day.cumulativeKm / maxCumulativeKm) * 100)
                );
                const isExpanded = expandedDate === day.date;
                const isLatestDay =
                  day.date === dailyCumulativeList[dailyCumulativeList.length - 1]?.date;

                return (
                  <div
                    key={day.date}
                    className="rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-950/60 hover:border-stone-300 dark:hover:border-stone-700 transition overflow-hidden"
                  >
                    <div className="p-3 sm:p-3.5 space-y-2">
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span
                            className={`min-w-[44px] h-8 px-1.5 rounded-lg flex items-center justify-center text-xs font-extrabold font-mono tabular-nums shrink-0 ${
                              isLatestDay
                                ? 'bg-sky-600 text-white'
                                : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300'
                            }`}
                          >
                            {formatDayLabel(day.dayNumber)}
                          </span>

                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-bold text-stone-900 dark:text-stone-100 font-mono tabular-nums">
                                {day.date}
                              </span>
                              <span className="text-xs text-stone-500 dark:text-stone-400">
                                {day.segmentCount} {copy.segmentsUnit} ·{' '}
                                {day.hasRoadData ? copy.roadBadge : copy.straightBadge}
                              </span>
                            </div>
                            <p className="text-xs text-stone-600 dark:text-stone-400 mt-0.5 truncate">
                              {day.startLabel} → {day.endLabel}
                            </p>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-base sm:text-lg font-extrabold text-stone-900 dark:text-stone-100 font-mono tabular-nums">
                            <span className="text-[11px] font-semibold text-stone-500 dark:text-stone-400 mr-1">
                              {copy.cumulativeDistanceLabel}
                            </span>
                            {day.cumulativeKm.toLocaleString()}{' '}
                            <span className="text-xs font-semibold text-sky-600 dark:text-sky-400">km</span>
                          </div>
                          <div className="text-base sm:text-lg font-extrabold text-amber-700 dark:text-amber-400 font-mono tabular-nums">
                            <span className="text-[11px] font-semibold text-stone-500 dark:text-stone-400 mr-1">
                              {copy.dailyDistanceLabel}
                            </span>
                            +{day.distanceKm.toLocaleString()}{' '}
                            <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">km</span>
                          </div>
                        </div>
                      </div>

                      {/* Cumulative Progress Bar */}
                      <div className="h-1.5 w-full rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-200 ${
                            isLatestDay ? 'bg-sky-600' : 'bg-stone-700 dark:bg-stone-500'
                          }`}
                          style={{ width: `${ratio}%` }}
                        />
                      </div>

                      {/* Row Actions */}
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setExpandedDate(isExpanded ? null : day.date)}
                          className="min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-semibold text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition flex items-center gap-1 cursor-pointer"
                        >
                          <ChevronRight
                            className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                          />
                          <span>{isExpanded ? copy.collapseLegs : copy.expandLegs}</span>
                        </button>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onSelectDiary(day.primaryDiary);
                            }}
                            className="min-h-[36px] px-3 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200 text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                          >
                            {copy.viewDiary}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onViewOnMap(day.primaryDiary);
                            }}
                            className="min-h-[36px] px-3 py-1 rounded-lg bg-stone-900 dark:bg-stone-700 hover:bg-amber-600 dark:hover:bg-amber-600 text-white text-xs font-semibold transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <MapIcon className="w-3.5 h-3.5 shrink-0" />
                            <span>{copy.viewMap}</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Expanded Daily Legs */}
                    {isExpanded && (
                      <div className="px-3.5 py-2.5 bg-stone-50 dark:bg-stone-900/80 border-t border-stone-200 dark:border-stone-800 space-y-1.5">
                        {day.segments.map((seg, legIdx) => (
                          <button
                            key={seg.id}
                            type="button"
                            onClick={() => {
                              onClose();
                              onSelectDiary(seg.toDiary);
                            }}
                            className="w-full flex items-center justify-between gap-2 py-1.5 px-2 rounded-lg hover:bg-white dark:hover:bg-stone-800 border border-transparent hover:border-stone-200 dark:hover:border-stone-700 text-left transition cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-stone-800 dark:text-stone-200 truncate">
                                {legIdx + 1}. {seg.fromLabel} → {seg.toLabel}
                              </div>
                              <div className="text-[11px] text-stone-500 dark:text-stone-400 truncate">
                                {seg.timeRange} · {seg.isRoad ? copy.roadBadge : copy.straightBadge}
                              </div>
                            </div>
                            <span className="text-xs font-bold text-stone-900 dark:text-stone-100 font-mono tabular-nums shrink-0">
                              {seg.distanceKm.toLocaleString()} km
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        </>
        )}
      </div>
    </div>
  );
};
